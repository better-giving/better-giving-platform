CREATE TABLE "bank_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"npo_id" integer NOT NULL,
	"wise_recipient_id" text NOT NULL,
	"bank_summary" text NOT NULL,
	"bank_statement_url" text NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"expires_at" timestamptz NOT NULL,
	"confirmed_at" timestamptz,
	"token_hash" text,
	"token_sent_at" timestamptz
);
--> statement-breakpoint
ALTER TABLE "bank_change_requests" ADD CONSTRAINT "bank_change_requests_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_change_requests_npo_id_created_at_idx" ON "bank_change_requests" USING btree ("npo_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_change_requests_token_hash_idx" ON "bank_change_requests" USING btree ("token_hash") WHERE "bank_change_requests"."token_hash" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_change_requests_npo_recipient_unconfirmed_idx" ON "bank_change_requests" USING btree ("npo_id","wise_recipient_id") WHERE "bank_change_requests"."confirmed_at" is null;