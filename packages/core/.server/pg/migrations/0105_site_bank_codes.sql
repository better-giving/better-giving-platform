CREATE TABLE "site_bank_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"sent_at" timestamptz DEFAULT now() NOT NULL,
	"expires_at" timestamptz NOT NULL,
	"wrong_tries" integer DEFAULT 0 NOT NULL,
	"verified_at" timestamptz,
	"spent_at" timestamptz
);
--> statement-breakpoint
ALTER TABLE "site_bank_codes" ADD CONSTRAINT "site_bank_codes_session_id_site_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."site_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_bank_codes_session_id_idx" ON "site_bank_codes" USING btree ("session_id");