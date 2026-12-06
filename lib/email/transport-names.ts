// Client-safe transport names and labels. Kept apart from campaign-sender.ts
// so client components do not bundle the AWS/Azure SDKs.
export type SendingTransportName = "resend" | "aws_ses" | "azure_acs";

export const SENDING_TRANSPORT_LABELS: Record<SendingTransportName, string> = {
  resend: "Resend",
  aws_ses: "Amazon SES",
  azure_acs: "Azure Communication Services",
};
