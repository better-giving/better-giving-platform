CREATE TABLE "site_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"npo_id" integer NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"expires_at" timestamptz NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "platform_client_id" text;--> statement-breakpoint
ALTER TABLE "hosted_sites" ADD COLUMN "platform_client_secret_sealed" text;--> statement-breakpoint
ALTER TABLE "partner_members" ADD COLUMN "members" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "partner_members" SET "members" = (SELECT COALESCE(jsonb_agg(jsonb_build_object('email', e, 'permissions', '["money"]'::jsonb)), '[]'::jsonb) FROM unnest("emails") AS e);--> statement-breakpoint
ALTER TABLE "site_sessions" ADD CONSTRAINT "site_sessions_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_sessions_npo_id_idx" ON "site_sessions" USING btree ("npo_id");