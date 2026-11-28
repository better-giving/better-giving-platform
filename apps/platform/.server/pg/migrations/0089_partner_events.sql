SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE TABLE "partner_events" (
	"id" text PRIMARY KEY NOT NULL,
	"npo_id" integer NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"ref" text,
	"data" jsonb NOT NULL,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"delivered_at" timestamptz,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamptz,
	"last_status" integer,
	"abandoned_at" timestamptz
);
--> statement-breakpoint
ALTER TABLE "partner_tenants" ADD COLUMN "event_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "partner_tenants" ADD COLUMN "event_host" text;--> statement-breakpoint
ALTER TABLE "partner_events" ADD CONSTRAINT "partner_events_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_events_npo_seq_idx" ON "partner_events" USING btree ("npo_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "partner_events_npo_dedupe_idx" ON "partner_events" USING btree ("npo_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "partner_events_ref_idx" ON "partner_events" USING btree ("npo_id","ref","seq") WHERE "partner_events"."ref" is not null;--> statement-breakpoint
CREATE INDEX "partner_events_due_idx" ON "partner_events" USING btree ("next_attempt_at") WHERE "partner_events"."delivered_at" is null and "partner_events"."abandoned_at" is null and "partner_events"."next_attempt_at" is not null;--> statement-breakpoint
CREATE INDEX "partner_events_created_at_idx" ON "partner_events" USING btree ("created_at");