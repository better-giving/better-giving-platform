ALTER TABLE "hosted_sites" ADD COLUMN IF NOT EXISTS "from_application" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN IF NOT EXISTS "opened_at" timestamptz;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN IF NOT EXISTS "welcomed_at" timestamptz;--> statement-breakpoint
-- a site that was ready before this column existed has already opened
UPDATE "hosted_sites" SET "opened_at" = "ready_at" WHERE "ready_at" IS NOT NULL AND "opened_at" IS NULL;
