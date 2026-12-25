SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE TABLE "npo_slug_history" (
	"slug" text PRIMARY KEY NOT NULL,
	"npo_id" integer
);
--> statement-breakpoint
ALTER TABLE "npo_slug_history" ADD CONSTRAINT "npo_slug_history_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE set null ON UPDATE no action;
