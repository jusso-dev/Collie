ALTER TYPE "public"."sending_transport" ADD VALUE 'aws_ses';--> statement-breakpoint
ALTER TYPE "public"."sending_transport" ADD VALUE 'azure_acs';--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "aws_ses_region" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "aws_ses_access_key_id_encrypted" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "aws_ses_secret_access_key_encrypted" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "aws_ses_configuration_set" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "acs_connection_string_encrypted" text;