CREATE TABLE "partner_wallet_host_npos" (
	"host" text NOT NULL,
	"npo_id" integer NOT NULL,
	"review" text NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamptz,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "partner_wallet_host_npos_host_npo_id_pk" PRIMARY KEY("host","npo_id"),
	CONSTRAINT "partner_wallet_host_npos_review" CHECK ("partner_wallet_host_npos"."review" in ('auto', 'approved', 'waiting', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "partner_wallet_hosts" (
	"host" text PRIMARY KEY NOT NULL,
	"stripe_domain_id" text,
	"created_by_registry" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"wallets" jsonb,
	"checked_at" timestamptz,
	"next_attempt_at" timestamptz,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_until" timestamptz,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "partner_wallet_hosts_stripe_domain_id_unique" UNIQUE("stripe_domain_id")
);
--> statement-breakpoint
ALTER TABLE "partner_wallet_host_npos" ADD CONSTRAINT "partner_wallet_host_npos_host_partner_wallet_hosts_host_fk" FOREIGN KEY ("host") REFERENCES "public"."partner_wallet_hosts"("host") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_wallet_host_npos" ADD CONSTRAINT "partner_wallet_host_npos_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_wallet_host_npos" ADD CONSTRAINT "partner_wallet_host_npos_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "partner_wallet_host_npos_npo_idx" ON "partner_wallet_host_npos" USING btree ("npo_id");--> statement-breakpoint
CREATE INDEX "partner_wallet_hosts_due_idx" ON "partner_wallet_hosts" USING btree ("next_attempt_at") WHERE "partner_wallet_hosts"."next_attempt_at" is not null;