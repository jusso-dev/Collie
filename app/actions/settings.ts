"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { z } from "zod";

import { recordAudit } from "@/lib/audit/record";
import { requireOrganisationRoleForSlug } from "@/lib/auth/organisation";
import { sealTotpSecret } from "@/lib/auth/totp";
import { db } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import {
  DEFAULT_EVENT_METADATA_RETENTION_DAYS,
  DEFAULT_EVENT_PII_SCRUB_DAYS,
} from "@/lib/compliance/event-retention";
import {
  getTransportForOrganisation,
  renderTestEmailFor,
  SENDING_TRANSPORT_LABELS,
  TransientSendError,
  type SendingTransportName,
} from "@/lib/email/campaign-sender";
import { pathWithToast } from "@/lib/navigation/toast";

const PASSWORD_PLACEHOLDER = "__keep_existing__";

const transportEnum = z.enum(["resend", "aws_ses", "azure_acs"]);

const complianceRetentionSettingsSchema = z.object({
  orgSlug: z.string().min(1),
  auditRetentionDays: z
    .string()
    .trim()
    .optional()
    .default(String(DEFAULT_EVENT_METADATA_RETENTION_DAYS))
    .transform((value) => Number(value || DEFAULT_EVENT_METADATA_RETENTION_DAYS))
    .pipe(z.number().int().min(30).max(2555)),
  eventPiiScrubDays: z
    .string()
    .trim()
    .optional()
    .default(String(DEFAULT_EVENT_PII_SCRUB_DAYS))
    .transform((value) => Number(value || DEFAULT_EVENT_PII_SCRUB_DAYS))
    .pipe(z.number().int().min(1).max(365)),
});

const sendingSettingsSchema = z
  .object({
    orgSlug: z.string().min(1),
    transport: transportEnum,
    senderFromAddress: z
      .string()
      .trim()
      .email("Enter a sender From address")
      .optional()
      .or(z.literal(""))
      .transform((value) => (value ? value : null)),
    resendApiKey: z.string().trim().optional().default(""),
    awsSesRegion: z
      .string()
      .trim()
      .toLowerCase()
      .optional()
      .default("")
      .refine((value) => !value || /^[a-z]{2}(-[a-z]+)+-\d$/.test(value), "Enter a valid AWS region, e.g. ap-southeast-2."),
    awsSesAccessKeyId: z.string().trim().optional().default(""),
    awsSesSecretAccessKey: z.string().optional().default(""),
    awsSesConfigurationSet: z.string().trim().optional().default(""),
    acsConnectionString: z.string().trim().optional().default(""),
  })
  .superRefine((value, ctx) => {
    if (!value.senderFromAddress) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["senderFromAddress"],
        message: "Enter a sender From address.",
      });
    }
    if (value.transport === "resend" && value.resendApiKey && value.resendApiKey.length < 8) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["resendApiKey"], message: "Enter a valid Resend API key." });
    }
    if (value.transport === "aws_ses" && !value.awsSesRegion) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["awsSesRegion"], message: "Enter the Amazon SES region." });
    }
  });

const lrsSettingsSchema = z
  .object({
    orgSlug: z.string().min(1),
    lrsEnabled: z
      .string()
      .optional()
      .transform((value) => value === "on" || value === "true"),
    lrsEndpointUrl: z
      .string()
      .trim()
      .optional()
      .default("")
      .transform((value) => (value ? value.replace(/\/$/, "") : null)),
    lrsUsername: z.string().trim().optional().default(""),
    lrsPassword: z.string().optional().default(""),
    hasExistingUsername: z
      .string()
      .optional()
      .transform((value) => value === "true"),
    hasExistingPassword: z
      .string()
      .optional()
      .transform((value) => value === "true"),
  })
  .superRefine((value, ctx) => {
    if (!value.lrsEnabled) return;

    if (!value.lrsEndpointUrl) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lrsEndpointUrl"], message: "Enter an LRS endpoint URL." });
    } else {
      try {
        new URL(value.lrsEndpointUrl);
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lrsEndpointUrl"], message: "Enter a valid LRS endpoint URL." });
      }
    }

    if (!value.lrsUsername && !value.hasExistingUsername) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lrsUsername"], message: "Enter an LRS username." });
    }

    if (!value.lrsPassword && !value.hasExistingPassword) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["lrsPassword"], message: "Enter an LRS password." });
    }
  });

function stringFromForm(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function rawFromForm(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

export async function saveSendingSettings(formData: FormData) {
  const data = sendingSettingsSchema.parse({
    orgSlug: stringFromForm(formData, "orgSlug"),
    transport: stringFromForm(formData, "transport") || "resend",
    senderFromAddress: stringFromForm(formData, "senderFromAddress"),
    resendApiKey: stringFromForm(formData, "resendApiKey"),
    awsSesRegion: stringFromForm(formData, "awsSesRegion"),
    awsSesAccessKeyId: stringFromForm(formData, "awsSesAccessKeyId"),
    awsSesSecretAccessKey: rawFromForm(formData, "awsSesSecretAccessKey"),
    awsSesConfigurationSet: stringFromForm(formData, "awsSesConfigurationSet"),
    acsConnectionString: stringFromForm(formData, "acsConnectionString"),
  });
  const organisation = await requireOrganisationRoleForSlug(data.orgSlug, ["owner", "admin"]);

  const updates: Partial<typeof organisations.$inferInsert> = {
    sendingTransport: data.transport,
    updatedAt: new Date(),
  };

  if (data.senderFromAddress) {
    updates.senderFromAddress = data.senderFromAddress;
  }

  if (data.transport === "resend") {
    if (data.resendApiKey) {
      updates.resendApiKeyEncrypted = sealTotpSecret(data.resendApiKey);
    } else if (!organisation.resendApiKeyEncrypted) {
      throw new Error("Enter a Resend API key.");
    } else if (/^re_[A-Za-z0-9_-]+$/.test(organisation.resendApiKeyEncrypted)) {
      updates.resendApiKeyEncrypted = sealTotpSecret(organisation.resendApiKeyEncrypted);
    }
  } else if (data.transport === "aws_ses") {
    updates.awsSesRegion = data.awsSesRegion;
    updates.awsSesConfigurationSet = data.awsSesConfigurationSet || null;

    // Blank key fields keep the stored keys. Clearing both switches to the
    // AWS default credential chain (IAM role).
    if (formData.get("awsSesUseIamRole") === "on") {
      updates.awsSesAccessKeyIdEncrypted = null;
      updates.awsSesSecretAccessKeyEncrypted = null;
    } else {
      const hasKeyId = Boolean(data.awsSesAccessKeyId || organisation.awsSesAccessKeyIdEncrypted);
      const hasSecret = Boolean(data.awsSesSecretAccessKey || organisation.awsSesSecretAccessKeyEncrypted);
      if (hasKeyId !== hasSecret) {
        throw new Error("Enter both the AWS access key ID and secret access key, or tick 'Use IAM role'.");
      }
      if (data.awsSesAccessKeyId) {
        updates.awsSesAccessKeyIdEncrypted = sealTotpSecret(data.awsSesAccessKeyId);
      }
      if (data.awsSesSecretAccessKey && data.awsSesSecretAccessKey !== PASSWORD_PLACEHOLDER) {
        updates.awsSesSecretAccessKeyEncrypted = sealTotpSecret(data.awsSesSecretAccessKey);
      }
    }
  } else {
    if (data.acsConnectionString) {
      updates.acsConnectionStringEncrypted = sealTotpSecret(data.acsConnectionString);
    } else if (!organisation.acsConnectionStringEncrypted) {
      throw new Error("Enter an Azure Communication Services connection string.");
    }
  }

  await db.update(organisations).set(updates).where(eq(organisations.id, organisation.id));

  await recordAudit({
    organisationId: organisation.id,
    actorUserId: organisation.userId,
    action: "settings.save_sending",
    resourceType: "organisation",
    resourceId: organisation.id,
    metadata: { senderFromAddress: data.senderFromAddress },
  });

  revalidatePath(`/${data.orgSlug}/settings`);
  revalidatePath(`/${data.orgSlug}/campaigns`);
  redirect(pathWithToast(`/${data.orgSlug}/settings?tab=sending`, "settings-sending"), RedirectType.replace);
}

export async function saveComplianceRetentionSettings(formData: FormData) {
  const data = complianceRetentionSettingsSchema.parse({
    orgSlug: stringFromForm(formData, "orgSlug"),
    auditRetentionDays: stringFromForm(formData, "auditRetentionDays"),
    eventPiiScrubDays: stringFromForm(formData, "eventPiiScrubDays"),
  });
  const organisation = await requireOrganisationRoleForSlug(data.orgSlug, ["owner", "admin"]);

  await db
    .update(organisations)
    .set({
      auditRetentionDays: data.auditRetentionDays,
      eventPiiScrubDays: data.eventPiiScrubDays,
      updatedAt: new Date(),
    })
    .where(eq(organisations.id, organisation.id));

  await recordAudit({
    organisationId: organisation.id,
    actorUserId: organisation.userId,
    action: "settings.save_compliance_retention",
    resourceType: "organisation",
    resourceId: organisation.id,
    metadata: {
      eventMetadataRetentionDays: data.auditRetentionDays,
      eventPiiScrubDays: data.eventPiiScrubDays,
    },
  });

  revalidatePath(`/${data.orgSlug}/settings`);
  redirect(pathWithToast(`/${data.orgSlug}/settings?tab=compliance`, "settings-retention"), RedirectType.replace);
}

export async function saveLrsSettings(formData: FormData) {
  const data = lrsSettingsSchema.parse({
    orgSlug: stringFromForm(formData, "orgSlug"),
    lrsEnabled: stringFromForm(formData, "lrsEnabled"),
    lrsEndpointUrl: stringFromForm(formData, "lrsEndpointUrl"),
    lrsUsername: stringFromForm(formData, "lrsUsername"),
    lrsPassword: rawFromForm(formData, "lrsPassword"),
    hasExistingUsername: stringFromForm(formData, "hasExistingUsername"),
    hasExistingPassword: stringFromForm(formData, "hasExistingPassword"),
  });
  const organisation = await requireOrganisationRoleForSlug(data.orgSlug, ["owner", "admin"]);

  const updates: Partial<typeof organisations.$inferInsert> = {
    lrsEnabled: data.lrsEnabled,
    lrsEndpointUrl: data.lrsEndpointUrl,
    updatedAt: new Date(),
  };

  if (data.lrsUsername) {
    updates.lrsUsernameEncrypted = sealTotpSecret(data.lrsUsername);
  }

  if (data.lrsPassword && data.lrsPassword !== PASSWORD_PLACEHOLDER) {
    updates.lrsPasswordEncrypted = sealTotpSecret(data.lrsPassword);
  }

  await db.update(organisations).set(updates).where(eq(organisations.id, organisation.id));

  await recordAudit({
    organisationId: organisation.id,
    actorUserId: organisation.userId,
    action: "settings.save_lrs",
    resourceType: "organisation",
    resourceId: organisation.id,
    metadata: { lrsEnabled: data.lrsEnabled, lrsEndpointUrl: data.lrsEndpointUrl },
  });

  revalidatePath(`/${data.orgSlug}/settings`);
  redirect(pathWithToast(`/${data.orgSlug}/settings?tab=training`, "settings-lrs"), RedirectType.replace);
}

const testSendSchema = z.object({
  orgSlug: z.string().min(1),
  recipient: z.string().trim().email("Enter a recipient email address"),
});

export type TransportTestResult =
  | { ok: true; transport: SendingTransportName; messageId: string | null; recipient: string }
  | { ok: false; transport: SendingTransportName | "unknown"; error: string };

export async function sendTransportTestEmail(_prevState: TransportTestResult | null, formData: FormData): Promise<TransportTestResult> {
  let parsed;
  try {
    parsed = testSendSchema.parse({
      orgSlug: stringFromForm(formData, "orgSlug"),
      recipient: stringFromForm(formData, "recipient"),
    });
  } catch (error) {
    return {
      ok: false,
      transport: "unknown",
      error: error instanceof z.ZodError ? (error.issues[0]?.message ?? "Invalid input") : "Invalid input",
    };
  }

  let organisation;
  try {
    organisation = await requireOrganisationRoleForSlug(parsed.orgSlug, ["owner", "admin"]);
  } catch (error) {
    return {
      ok: false,
      transport: "unknown",
      error: error instanceof Error ? error.message : "Access denied",
    };
  }

  try {
    const transport = getTransportForOrganisation(organisation);
    const result = await transport.send(renderTestEmailFor({ organisationName: organisation.name, recipient: parsed.recipient }));

    return {
      ok: true,
      transport: result.transport,
      messageId: result.messageId,
      recipient: parsed.recipient,
    };
  } catch (error) {
    if (error instanceof TransientSendError) {
      return {
        ok: false,
        transport: error.transport,
        error: `Transient ${SENDING_TRANSPORT_LABELS[error.transport]} ${error.code ?? ""} — ${error.message}`.trim(),
      };
    }

    return {
      ok: false,
      transport: organisation.sendingTransport,
      error: error instanceof Error ? error.message : "Send failed",
    };
  }
}
