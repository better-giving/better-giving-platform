CREATE TABLE "partner_dashboard_idempotency" (
	"npo_id" integer NOT NULL,
	"idem_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "partner_dashboard_idempotency_npo_id_idem_key_pk" PRIMARY KEY("npo_id","idem_key"),
	CONSTRAINT "partner_dashboard_idempotency_status_check" CHECK ("partner_dashboard_idempotency"."status" in ('pending', 'stored')),
	CONSTRAINT "partner_dashboard_idempotency_response_check" CHECK ((
        "partner_dashboard_idempotency"."status" = 'pending'
        and "partner_dashboard_idempotency"."response_status" is null
        and "partner_dashboard_idempotency"."response_body" is null
      ) or (
        "partner_dashboard_idempotency"."status" = 'stored'
        and "partner_dashboard_idempotency"."response_status" is not null
        and "partner_dashboard_idempotency"."response_body" is not null
      ))
);
--> statement-breakpoint
ALTER TABLE "partner_dashboard_idempotency" ADD CONSTRAINT "partner_dashboard_idempotency_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE cascade ON UPDATE no action;