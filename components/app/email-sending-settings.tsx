"use client";

import { useActionState, useState } from "react";

import { saveSendingSettings, sendTransportTestEmail, type TransportTestResult } from "@/app/actions/settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { SENDING_TRANSPORT_LABELS, type SendingTransportName } from "@/lib/email/transport-names";

const TRANSPORT_OPTIONS: Array<{ value: SendingTransportName; description: string }> = [
  { value: "resend", description: "Fastest path to deliverability. Signed DKIM, bounce and complaint webhooks." },
  { value: "aws_ses", description: "Send from your own AWS account with SES v2. Use an IAM role or access keys." },
  {
    value: "azure_acs",
    description: "Send from an Azure Communication Services Email resource in your tenant.",
  },
];

type Props = {
  orgSlug: string;
  initialTransport: SendingTransportName;
  senderFromAddress: string | null;
  hasResendKey: boolean;
  awsSesRegion: string | null;
  awsSesConfigurationSet: string | null;
  hasAwsSesAccessKeys: boolean;
  hasAcsConnectionString: boolean;
  /** Existing default reply-to recipient for the test-send field. */
  testRecipientDefault: string | null;
};

export function EmailSendingSettings(props: Props) {
  const [transport, setTransport] = useState<SendingTransportName>(props.initialTransport);
  const credentialsConfigured =
    transport === "aws_ses"
      ? Boolean(props.awsSesRegion)
      : transport === "azure_acs"
        ? props.hasAcsConnectionString
        : props.hasResendKey;
  const isConfigured = credentialsConfigured && Boolean(props.senderFromAddress);

  const [testState, runTestAction, isTestPending] = useActionState<TransportTestResult | null, FormData>(
    sendTransportTestEmail,
    null,
  );

  return (
    <div className="rounded-lg border border-border bg-card p-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="font-medium">Email sending</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick a transport for outbound simulation emails. Switch transports without losing your existing From address.
          </p>
        </div>
        <Badge variant={isConfigured ? "default" : "outline"}>
          {isConfigured ? "Configured" : "Not configured"}
        </Badge>
      </div>

      <form action={saveSendingSettings} className="mt-5 space-y-5">
        <input type="hidden" name="orgSlug" value={props.orgSlug} />

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Transport</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {TRANSPORT_OPTIONS.map((option) => (
              <label
                key={option.value}
                className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm ${
                  transport === option.value ? "border-primary bg-primary/5" : "border-border"
                }`}
              >
                <input
                  type="radio"
                  name="transport"
                  value={option.value}
                  checked={transport === option.value}
                  onChange={() => setTransport(option.value)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-medium">{SENDING_TRANSPORT_LABELS[option.value]}</div>
                  <div className="text-muted-foreground">{option.description}</div>
                </div>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="space-y-2">
          <Label htmlFor="sender-from-address">Sender From address</Label>
          <Input
            id="sender-from-address"
            name="senderFromAddress"
            type="email"
            defaultValue={props.senderFromAddress ?? ""}
            placeholder="security@your-domain.com"
          />
          <p className="text-xs text-muted-foreground">
            Must be a verified sender for the selected provider (a verified domain or identity).
          </p>
        </div>

        {transport === "resend" ? (
          <div className="space-y-2">
            <Label htmlFor="resend-api-key">Resend API key</Label>
            <Input
              id="resend-api-key"
              name="resendApiKey"
              type="password"
              autoComplete="off"
              placeholder={props.hasResendKey ? "Leave blank to keep existing key" : "re_..."}
            />
            <p className="text-xs text-muted-foreground">Stored encrypted. Leave blank to keep the existing key.</p>
          </div>
        ) : null}

        {transport === "aws_ses" ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="aws-ses-region">Region</Label>
              <Input
                id="aws-ses-region"
                name="awsSesRegion"
                defaultValue={props.awsSesRegion ?? ""}
                placeholder="ap-southeast-2"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="aws-ses-configuration-set">Configuration set (optional)</Label>
              <Input
                id="aws-ses-configuration-set"
                name="awsSesConfigurationSet"
                defaultValue={props.awsSesConfigurationSet ?? ""}
                placeholder="collie-simulations"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="aws-ses-access-key-id">Access key ID</Label>
              <Input
                id="aws-ses-access-key-id"
                name="awsSesAccessKeyId"
                autoComplete="off"
                placeholder={props.hasAwsSesAccessKeys ? "Leave blank to keep existing key" : "AKIA..."}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="aws-ses-secret-access-key">Secret access key</Label>
              <Input
                id="aws-ses-secret-access-key"
                name="awsSesSecretAccessKey"
                type="password"
                autoComplete="new-password"
                placeholder={props.hasAwsSesAccessKeys ? "Leave blank to keep existing secret" : "Secret access key"}
              />
            </div>
            <div className="flex items-center gap-3 md:col-span-2">
              <input
                id="aws-ses-use-iam-role"
                name="awsSesUseIamRole"
                type="checkbox"
                defaultChecked={!props.hasAwsSesAccessKeys && Boolean(props.awsSesRegion)}
                className="size-4 rounded border-input"
              />
              <Label htmlFor="aws-ses-use-iam-role" className="text-sm">
                Use the server&apos;s IAM role instead of access keys (clears any stored keys)
              </Label>
            </div>
            <p className="text-xs text-muted-foreground md:col-span-2">
              The credentials need <code>ses:SendEmail</code> on the From identity. Keys are stored encrypted.
            </p>
          </div>
        ) : null}

        {transport === "azure_acs" ? (
          <div className="space-y-2">
            <Label htmlFor="acs-connection-string">Connection string</Label>
            <Input
              id="acs-connection-string"
              name="acsConnectionString"
              type="password"
              autoComplete="off"
              placeholder={
                props.hasAcsConnectionString
                  ? "Leave blank to keep existing connection string"
                  : "endpoint=https://<resource>.communication.azure.com/;accesskey=..."
              }
            />
            <p className="text-xs text-muted-foreground">
              From the Communication Services resource&apos;s Keys page. Stored encrypted. ACS engagement tracking is
              turned off so Collie&apos;s own open and click tracking stays accurate.
            </p>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Button type="submit">Save email settings</Button>
        </div>
      </form>

      <div className="mt-6 rounded-lg border border-border bg-[var(--collie-cloud)] p-4">
        <h3 className="text-sm font-medium">Test send</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Sends a short deliverability check using the currently saved {SENDING_TRANSPORT_LABELS[props.initialTransport]}{" "}
          settings.
          Save first if you just changed credentials.
        </p>
        <form action={runTestAction} className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
          <input type="hidden" name="orgSlug" value={props.orgSlug} />
          <div className="flex-1 space-y-2">
            <Label htmlFor="test-recipient">Send to</Label>
            <Input
              id="test-recipient"
              name="recipient"
              type="email"
              required
              defaultValue={props.testRecipientDefault ?? ""}
            />
          </div>
          <Button type="submit" variant="outline" disabled={isTestPending}>
            {isTestPending ? "Sending…" : "Send test"}
          </Button>
        </form>
        {testState ? (
          <div
            className={`mt-3 rounded-lg border p-3 text-sm ${
              testState.ok
                ? "border-[rgb(34_197_94_/_0.4)] bg-[rgb(34_197_94_/_0.08)]"
                : "border-[rgb(239_68_68_/_0.4)] bg-[rgb(239_68_68_/_0.08)]"
            }`}
          >
            {testState.ok ? (
              <>
                <span className="font-medium">Test sent via {SENDING_TRANSPORT_LABELS[testState.transport]}.</span>{" "}
                {testState.messageId ? <span className="font-mono text-xs">id: {testState.messageId}</span> : null}
              </>
            ) : (
              <>
                <span className="font-medium">Test failed.</span> {testState.error}
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
