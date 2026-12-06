CREATE TABLE "hosted_photo_links" (
	"id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"npo_id" integer NOT NULL,
	"site_token_sealed" text NOT NULL,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"expires_at" timestamptz NOT NULL,
	"used_at" timestamptz,
	"saved_at" timestamptz,
	"campaign_name" text,
	CONSTRAINT "hosted_photo_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "hosted_photo_links_token_hash_hex" CHECK ("hosted_photo_links"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "repair_key_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "connector_key_sealed" text;--> statement-breakpoint
ALTER TABLE "hosted_photo_links" ADD CONSTRAINT "hosted_photo_links_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hosted_photo_links_npo_id_idx" ON "hosted_photo_links" USING btree ("npo_id");