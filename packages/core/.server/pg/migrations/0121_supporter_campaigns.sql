CREATE TABLE "campaign_approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"campaign_id" text NOT NULL,
	"npo_id" integer NOT NULL,
	"kind" text NOT NULL,
	"approved_by" text NOT NULL,
	"approver_name" text NOT NULL,
	"approved_at" timestamptz DEFAULT now() NOT NULL,
	"request_id" text NOT NULL,
	"page" jsonb NOT NULL,
	"statement" text NOT NULL,
	CONSTRAINT "campaign_approvals_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "campaign_approvals_kind_check" CHECK ("campaign_approvals"."kind" IN ('campaign','changes'))
);
--> statement-breakpoint
CREATE TABLE "supporter_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"npo_id" integer NOT NULL,
	"supporter_id" text NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"page" jsonb,
	"request_id" text,
	"sent_at" timestamptz,
	"last_answer" jsonb,
	"declined_requests" text[] DEFAULT '{}'::text[] NOT NULL,
	"ended_at" timestamptz,
	"ended_by" text,
	"ended_message" text,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	"updated_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "supporter_campaigns_state_check" CHECK ("supporter_campaigns"."state" IN ('draft','waiting','declined','approved')),
	CONSTRAINT "supporter_campaigns_request_check" CHECK (("supporter_campaigns"."request_id" IS NULL) = ("supporter_campaigns"."sent_at" IS NULL) AND CASE "supporter_campaigns"."state" WHEN 'waiting' THEN "supporter_campaigns"."request_id" IS NOT NULL WHEN 'approved' THEN true ELSE "supporter_campaigns"."request_id" IS NULL END),
	CONSTRAINT "supporter_campaigns_page_check" CHECK (("supporter_campaigns"."page" IS NULL) = ("supporter_campaigns"."state" = 'approved' AND "supporter_campaigns"."request_id" IS NULL)),
	CONSTRAINT "supporter_campaigns_ended_check" CHECK (CASE WHEN "supporter_campaigns"."ended_at" IS NULL THEN num_nonnulls("supporter_campaigns"."ended_by", "supporter_campaigns"."ended_message") = 0 ELSE "supporter_campaigns"."state" = 'approved' AND "supporter_campaigns"."request_id" IS NULL AND "supporter_campaigns"."ended_by" IS NOT NULL AND "supporter_campaigns"."ended_by" IN ('npo','supporter') END)
);
--> statement-breakpoint
ALTER TABLE "npos" ADD COLUMN "featured_campaign_id" text;--> statement-breakpoint
ALTER TABLE "campaign_approvals" ADD CONSTRAINT "campaign_approvals_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_approvals" ADD CONSTRAINT "campaign_approvals_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_approvals" ADD CONSTRAINT "campaign_approvals_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supporter_campaigns" ADD CONSTRAINT "supporter_campaigns_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supporter_campaigns" ADD CONSTRAINT "supporter_campaigns_supporter_id_user_id_fk" FOREIGN KEY ("supporter_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaign_approvals_campaign_id_idx" ON "campaign_approvals" USING btree ("campaign_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supporter_campaigns_waiting_slug_idx" ON "supporter_campaigns" USING btree ("npo_id",LOWER("page"->>'slug')) WHERE "supporter_campaigns"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "supporter_campaigns_npo_id_idx" ON "supporter_campaigns" USING btree ("npo_id");--> statement-breakpoint
CREATE INDEX "supporter_campaigns_supporter_id_idx" ON "supporter_campaigns" USING btree ("supporter_id");--> statement-breakpoint
ALTER TABLE "npos" ADD CONSTRAINT "npos_featured_campaign_id_campaigns_id_fk" FOREIGN KEY ("featured_campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;