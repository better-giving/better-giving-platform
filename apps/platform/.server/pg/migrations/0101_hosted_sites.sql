CREATE TABLE "hosted_sites" (
	"npo_id" integer PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"state" text DEFAULT 'requested' NOT NULL,
	"version" text,
	"migration" text,
	"release_id" text,
	"partner_key_id" text,
	"last_error" text,
	"requested_at" timestamptz DEFAULT now() NOT NULL,
	"ready_at" timestamptz,
	"refreshed_at" timestamptz,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"updated_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "hosted_sites_label_shape" CHECK ("hosted_sites"."label" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("hosted_sites"."label") between 3 and 30 and "hosted_sites"."label" !~ '^[0-9]+$' and "hosted_sites"."label" !~ '^xn--'),
	CONSTRAINT "hosted_sites_state" CHECK ("hosted_sites"."state" in ('requested', 'creating', 'live', 'paused', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD CONSTRAINT "hosted_sites_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hosted_sites_label_key" ON "hosted_sites" USING btree ("label");