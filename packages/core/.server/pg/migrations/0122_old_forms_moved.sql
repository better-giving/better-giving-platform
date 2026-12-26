ALTER TABLE "forms" ADD COLUMN "site_form_id" text;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "forms_moved_at" timestamptz;