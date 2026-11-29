CREATE TABLE "partner_recurring" (
	"id" text PRIMARY KEY NOT NULL,
	"npo_id" integer NOT NULL,
	"gift_id" text NOT NULL,
	"order_id" text NOT NULL,
	"interval" text NOT NULL,
	"donor_page_url" text NOT NULL,
	"customer_id" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"started_at" timestamptz DEFAULT now() NOT NULL,
	"latest_payment_id" text,
	"next_charge_at" timestamptz,
	"failed_attempt" jsonb,
	"ended_at" timestamptz,
	"end_reason" text,
	CONSTRAINT "partner_recurring_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "partner_recurring_state" CHECK ("partner_recurring"."state" in ('pending', 'active', 'lapsed', 'ended'))
);
--> statement-breakpoint
ALTER TABLE "partner_payments" ADD COLUMN "recurring_id" text;--> statement-breakpoint
ALTER TABLE "partner_recurring" ADD CONSTRAINT "partner_recurring_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partner_recurring_npo_gift_idx" ON "partner_recurring" USING btree ("npo_id","gift_id");