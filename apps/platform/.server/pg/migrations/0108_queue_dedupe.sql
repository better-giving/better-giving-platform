CREATE TABLE "queue_dedupe" (
	"key" text PRIMARY KEY NOT NULL,
	"claimed_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "queue_dedupe_claimed_at_idx" ON "queue_dedupe" USING btree ("claimed_at");