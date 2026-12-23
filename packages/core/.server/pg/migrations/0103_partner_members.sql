CREATE TABLE "partner_members" (
	"npo_id" integer PRIMARY KEY NOT NULL,
	"version" integer NOT NULL,
	"emails" text[] NOT NULL,
	"updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "partner_members" ADD CONSTRAINT "partner_members_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;