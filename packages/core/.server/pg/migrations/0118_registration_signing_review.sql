ALTER TABLE "registrations" ADD COLUMN "fsa_review_requested_at" timestamptz;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "fsa_released_at" timestamptz;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "fsa_alerted_at" timestamptz;