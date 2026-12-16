ALTER TABLE "hosted_sites" ADD COLUMN "from_application" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "opened_at" timestamptz;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "welcomed_at" timestamptz;--> statement-breakpoint
-- a site that was ready before this column existed has already opened
UPDATE "hosted_sites" SET "opened_at" = "ready_at" WHERE "ready_at" IS NOT NULL;
