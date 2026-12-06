-- SMTP transport removed: move any SMTP orgs back to Resend before the enum shrinks.
UPDATE "organisations" SET "sending_transport" = 'resend' WHERE "sending_transport" = 'smtp';--> statement-breakpoint
ALTER TABLE "organisations" ALTER COLUMN "sending_transport" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "organisations" ALTER COLUMN "sending_transport" SET DEFAULT 'resend'::text;--> statement-breakpoint
DROP TYPE "public"."sending_transport";--> statement-breakpoint
CREATE TYPE "public"."sending_transport" AS ENUM('resend', 'aws_ses', 'azure_acs');--> statement-breakpoint
ALTER TABLE "organisations" ALTER COLUMN "sending_transport" SET DEFAULT 'resend'::"public"."sending_transport";--> statement-breakpoint
ALTER TABLE "organisations" ALTER COLUMN "sending_transport" SET DATA TYPE "public"."sending_transport" USING "sending_transport"::"public"."sending_transport";--> statement-breakpoint
ALTER TABLE "organisations" DROP COLUMN "smtp_host";--> statement-breakpoint
ALTER TABLE "organisations" DROP COLUMN "smtp_port";--> statement-breakpoint
ALTER TABLE "organisations" DROP COLUMN "smtp_username_encrypted";--> statement-breakpoint
ALTER TABLE "organisations" DROP COLUMN "smtp_password_encrypted";--> statement-breakpoint
ALTER TABLE "organisations" DROP COLUMN "smtp_secure";--> statement-breakpoint
ALTER TABLE "organisations" DROP COLUMN "smtp_from_address";