import { EmailClient, KnownEmailSendStatus } from "@azure/communication-email";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { Resend } from "resend";

import { openTotpSecret } from "@/lib/auth/totp";
import { renderSimulationAttachments, type SimulationAttachmentPayload } from "@/lib/attachments/renderers";
import { renderCampaignEmail } from "@/lib/email/campaign-renderer";
import { SENDING_TRANSPORT_LABELS, type SendingTransportName } from "@/lib/email/transport-names";

export { SENDING_TRANSPORT_LABELS, type SendingTransportName };

export type CampaignSendInput = {
  organisationName: string;
  template: {
    subject: string;
    htmlBody: string;
    textBody: string;
    category?: string | null;
  };
  employee: {
    email: string;
    firstName: string;
    lastName: string;
    department?: string | null;
  };
  token: string;
};

export type CampaignSendResult = {
  transport: SendingTransportName;
  messageId: string | null;
  subject: string;
  html: string;
  text: string;
  clickUrl: string;
  qrUrl: string;
  pixelUrl: string;
  reportUrl: string;
  replyAddress: string;
  headers: Record<string, string>;
  attachments?: Array<SimulationAttachmentPayload["metadata"]>;
};

export interface CampaignTransport {
  readonly name: SendingTransportName;
  send(input: CampaignSendInput): Promise<CampaignSendResult>;
  verify(): Promise<void>;
}

/**
 * Thrown when the provider reports a transient failure (throttling, rate
 * limits) and the sender should back off and retry later. Callers — the campaign
 * dispatcher in particular — should treat this as "leave target unsent, retry
 * on the next tick" rather than a permanent error.
 */
export class TransientSendError extends Error {
  readonly transport: SendingTransportName;
  readonly code: string | number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(input: {
    transport: SendingTransportName;
    message: string;
    code?: string | number;
    retryAfterMs?: number;
    cause?: unknown;
  }) {
    super(input.message);
    this.name = "TransientSendError";
    this.transport = input.transport;
    this.code = input.code;
    this.retryAfterMs = input.retryAfterMs;
    if (input.cause !== undefined) {
      (this as { cause?: unknown }).cause = input.cause;
    }
  }
}

type ResendTransportConfig = {
  apiKey: string;
  from: string;
  organisationName: string;
};

function attachmentMailParts(attachments: SimulationAttachmentPayload[]) {
  return attachments.map((attachment) => ({
    filename: attachment.filename,
    content: attachment.content,
    contentType: attachment.contentType,
  }));
}

function attachmentMetadata(attachments: SimulationAttachmentPayload[]) {
  return attachments.map((attachment) => attachment.metadata);
}

function attachmentBytes(attachment: SimulationAttachmentPayload): Buffer {
  return typeof attachment.content === "string"
    ? Buffer.from(attachment.content, "utf8")
    : attachment.content;
}

type RenderedCampaignMessage = {
  rendered: ReturnType<typeof renderCampaignEmail>;
  attachments: SimulationAttachmentPayload[];
};

function renderMessage(organisationName: string, input: CampaignSendInput): RenderedCampaignMessage {
  const rendered = renderCampaignEmail({
    organisationName,
    template: input.template,
    employee: input.employee,
    token: input.token,
  });
  const attachments = renderSimulationAttachments({
    kind: input.template.category,
    organisationName,
    subject: rendered.subject,
    employee: input.employee,
    token: input.token,
  });
  return { rendered, attachments };
}

function sendResult(
  transport: SendingTransportName,
  messageId: string | null,
  { rendered, attachments }: RenderedCampaignMessage,
): CampaignSendResult {
  return {
    transport,
    messageId,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    clickUrl: rendered.clickUrl,
    qrUrl: rendered.qrUrl,
    pixelUrl: rendered.pixelUrl,
    reportUrl: rendered.reportUrl,
    replyAddress: rendered.replyAddress,
    headers: rendered.headers,
    attachments: attachments.length ? attachmentMetadata(attachments) : undefined,
  };
}

class ResendTransport implements CampaignTransport {
  readonly name = "resend" as const;
  private readonly config: ResendTransportConfig;

  constructor(config: ResendTransportConfig) {
    this.config = config;
  }

  async send(input: CampaignSendInput): Promise<CampaignSendResult> {
    const message = renderMessage(this.config.organisationName, input);
    const { rendered, attachments } = message;
    const resend = new Resend(this.config.apiKey);

    try {
      const response = await resend.emails.send({
        from: this.config.from,
        to: input.employee.email,
        replyTo: rendered.replyAddress,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: rendered.headers,
        attachments: attachments.length ? attachmentMailParts(attachments) : undefined,
      });

      if (response.error) {
        throw new Error(response.error.message);
      }

      return sendResult(this.name, response.data?.id ?? null, message);
    } catch (error) {
      if (isResendRateLimitError(error)) {
        throw new TransientSendError({
          transport: this.name,
          message: error instanceof Error ? error.message : "Resend rate limit hit",
          code: extractStatusCode(error),
          cause: error,
        });
      }
      throw error;
    }
  }

  async verify(): Promise<void> {
    if (!this.config.apiKey?.startsWith("re_")) {
      throw new Error("Resend API keys begin with `re_`.");
    }
  }
}

type AwsSesTransportConfig = {
  region: string;
  /** Both unset means use the AWS SDK default credential chain. */
  accessKeyId: string | null;
  secretAccessKey: string | null;
  configurationSet: string | null;
  from: string;
  organisationName: string;
};

const SES_TRANSIENT_ERRORS = new Set(["TooManyRequestsException", "LimitExceededException", "ThrottlingException"]);

class AwsSesTransport implements CampaignTransport {
  readonly name = "aws_ses" as const;
  private readonly config: AwsSesTransportConfig;

  constructor(config: AwsSesTransportConfig) {
    this.config = config;
  }

  private client() {
    const { region, accessKeyId, secretAccessKey } = this.config;
    return new SESv2Client({
      region,
      credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
    });
  }

  async send(input: CampaignSendInput): Promise<CampaignSendResult> {
    const message = renderMessage(this.config.organisationName, input);
    const { rendered, attachments } = message;
    const client = this.client();

    try {
      const response = await client.send(
        new SendEmailCommand({
          FromEmailAddress: this.config.from,
          Destination: { ToAddresses: [input.employee.email] },
          ReplyToAddresses: [rendered.replyAddress],
          ConfigurationSetName: this.config.configurationSet ?? undefined,
          Content: {
            Simple: {
              Subject: { Data: rendered.subject, Charset: "UTF-8" },
              Body: {
                Html: { Data: rendered.html, Charset: "UTF-8" },
                Text: { Data: rendered.text, Charset: "UTF-8" },
              },
              Headers: Object.entries(rendered.headers).map(([Name, Value]) => ({ Name, Value })),
              Attachments: attachments.length
                ? attachments.map((attachment) => ({
                    FileName: attachment.filename,
                    ContentType: attachment.contentType,
                    RawContent: attachmentBytes(attachment),
                  }))
                : undefined,
            },
          },
        }),
      );
      return sendResult(this.name, response.MessageId ?? null, message);
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "";
      if (SES_TRANSIENT_ERRORS.has(errorName)) {
        throw new TransientSendError({
          transport: this.name,
          message: error instanceof Error ? error.message : "Amazon SES throttled the request",
          code: errorName,
          cause: error,
        });
      }
      throw error;
    } finally {
      client.destroy();
    }
  }

  async verify(): Promise<void> {
    if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(this.config.region)) {
      throw new Error("Enter a valid AWS region, for example ap-southeast-2.");
    }
    if (Boolean(this.config.accessKeyId) !== Boolean(this.config.secretAccessKey)) {
      throw new Error("Provide both the AWS access key ID and secret access key, or neither to use the IAM role.");
    }
  }
}

type AzureAcsTransportConfig = {
  connectionString: string;
  from: string;
  organisationName: string;
};

class AzureAcsTransport implements CampaignTransport {
  readonly name = "azure_acs" as const;
  private readonly config: AzureAcsTransportConfig;

  constructor(config: AzureAcsTransportConfig) {
    this.config = config;
  }

  async send(input: CampaignSendInput): Promise<CampaignSendResult> {
    const message = renderMessage(this.config.organisationName, input);
    const { rendered, attachments } = message;
    const client = new EmailClient(this.config.connectionString);

    try {
      const poller = await client.beginSend({
        senderAddress: this.config.from,
        recipients: { to: [{ address: input.employee.email }] },
        replyTo: [{ address: rendered.replyAddress }],
        content: { subject: rendered.subject, html: rendered.html, plainText: rendered.text },
        headers: rendered.headers,
        // Collie records opens and clicks itself; ACS tracking would rewrite
        // links and double count.
        disableUserEngagementTracking: true,
        attachments: attachments.length
          ? attachments.map((attachment) => ({
              name: attachment.filename,
              contentType: attachment.contentType,
              contentInBase64: attachmentBytes(attachment).toString("base64"),
            }))
          : undefined,
      });
      const result = await poller.pollUntilDone();
      if (result.status !== KnownEmailSendStatus.Succeeded) {
        throw new Error(result.error?.message ?? `Azure Communication Services send ${result.status}`);
      }
      return sendResult(this.name, result.id ?? null, message);
    } catch (error) {
      if (extractStatusCode(error) === 429) {
        throw new TransientSendError({
          transport: this.name,
          message: error instanceof Error ? error.message : "Azure Communication Services rate limit hit",
          code: 429,
          cause: error,
        });
      }
      throw error;
    }
  }

  async verify(): Promise<void> {
    if (!/endpoint=https:\/\/[^;]+;accesskey=.+/i.test(this.config.connectionString)) {
      throw new Error("Azure Communication Services connection strings look like endpoint=https://...;accesskey=...");
    }
  }
}

export type OrganisationTransportConfig = {
  name: string;
  sendingTransport: SendingTransportName;
  senderFromAddress: string | null;
  resendApiKeyEncrypted: string | null;
  awsSesRegion: string | null;
  awsSesAccessKeyIdEncrypted: string | null;
  awsSesSecretAccessKeyEncrypted: string | null;
  awsSesConfigurationSet: string | null;
  acsConnectionStringEncrypted: string | null;
};

/** True when the organisation has everything its selected transport needs. */
export function isTransportConfigured(org: OrganisationTransportConfig): boolean {
  if (!org.senderFromAddress?.trim()) return false;
  switch (org.sendingTransport) {
    case "aws_ses":
      return Boolean(org.awsSesRegion?.trim());
    case "azure_acs":
      return Boolean(org.acsConnectionStringEncrypted);
    default:
      return Boolean(org.resendApiKeyEncrypted);
  }
}

function decryptIfSet(sealed: string | null): string | null {
  if (!sealed) return null;
  // No plaintext fallback: if `openTotpSecret` throws, the AES-GCM auth tag
  // failed or the column is not sealed. Either way we fail closed rather than
  // hand the caller a credential we cannot vouch for. Plaintext rows are
  // sealed on boot by `backfillSealedResendKeys` (see instrumentation.ts).
  return openTotpSecret(sealed);
}

export function getTransportForOrganisation(org: OrganisationTransportConfig): CampaignTransport {
  const from = org.senderFromAddress?.trim();
  const label = SENDING_TRANSPORT_LABELS[org.sendingTransport] ?? "email";
  if (!from) {
    throw new Error(`Add a sender From address in Settings before sending with ${label}.`);
  }

  if (org.sendingTransport === "aws_ses") {
    const region = org.awsSesRegion?.trim();
    if (!region) {
      throw new Error("Configure the Amazon SES region in Settings before sending.");
    }
    return new AwsSesTransport({
      region,
      accessKeyId: decryptIfSet(org.awsSesAccessKeyIdEncrypted),
      secretAccessKey: decryptIfSet(org.awsSesSecretAccessKeyEncrypted),
      configurationSet: org.awsSesConfigurationSet?.trim() || null,
      from,
      organisationName: org.name,
    });
  }

  if (org.sendingTransport === "azure_acs") {
    const connectionString = decryptIfSet(org.acsConnectionStringEncrypted);
    if (!connectionString) {
      throw new Error("Add an Azure Communication Services connection string in Settings before sending.");
    }
    return new AzureAcsTransport({ connectionString, from, organisationName: org.name });
  }

  const apiKey = decryptIfSet(org.resendApiKeyEncrypted);
  if (!apiKey) {
    throw new Error("Add a Resend API key and sender From address in Settings before sending.");
  }
  return new ResendTransport({
    apiKey,
    from,
    organisationName: org.name,
  });
}

/**
 * Back-compat wrapper kept so cron / Inngest call sites stay readable. New
 * code should grab a transport via {@link getTransportForOrganisation} and
 * call `.send()` directly.
 */
export async function sendCampaignEmail(
  input: CampaignSendInput & { transport: CampaignTransport },
): Promise<CampaignSendResult> {
  return input.transport.send(input);
}

/**
 * Build a "Test send" payload from Settings. The body is intentionally short
 * and clearly identifies itself so deliverability tooling can fingerprint it
 * without bouncing on it.
 */
export function renderTestEmailFor(input: { organisationName: string; recipient: string }): CampaignSendInput {
  const stamp = new Date().toISOString();
  return {
    organisationName: input.organisationName,
    template: {
      subject: `Collie deliverability test — ${input.organisationName}`,
      htmlBody:
        '<p>This is a Collie deliverability test from {{organisationName}}.</p>' +
        '<p>If you received it, your transport is wired up correctly.</p>' +
        `<p style="color:#666;font-size:12px">Sent at ${stamp}</p>`,
      textBody:
        `This is a Collie deliverability test from {{organisationName}}.\n` +
        `If you received it, your transport is wired up correctly.\n\n` +
        `Sent at ${stamp}`,
    },
    employee: {
      email: input.recipient,
      firstName: "Test",
      lastName: "Recipient",
      department: null,
    },
    // Use a deterministic, clearly-fake token so the test message never gets
    // matched against a real campaign target in webhooks.
    token: `test-${stamp.replace(/[^0-9]/g, "")}`,
  };
}

function extractStatusCode(error: unknown): number | string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const maybe = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  if (typeof maybe.statusCode === "number") return maybe.statusCode;
  if (typeof maybe.status === "number") return maybe.status;
  if (typeof maybe.code === "number" || typeof maybe.code === "string") return maybe.code;
  return undefined;
}

function isResendRateLimitError(error: unknown): boolean {
  const status = extractStatusCode(error);
  if (status === 429) return true;
  if (status === "rate_limit_exceeded") return true;
  return false;
}
