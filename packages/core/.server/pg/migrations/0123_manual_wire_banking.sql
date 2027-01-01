SET LOCAL lock_timeout = '2s';--> statement-breakpoint
LOCK TABLE "registrations" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
LOCK TABLE "npos", "user" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
CREATE TABLE "npo_wire_details" (
	"npo_id" integer PRIMARY KEY NOT NULL,
	"account_holder" text NOT NULL,
	"holder_address" text,
	"account_number" text NOT NULL,
	"currency" text NOT NULL,
	"bank_name" text NOT NULL,
	"bank_address" text,
	"swift_bic" text,
	"routing_number" text,
	"intermediary_bank" text,
	"note" text,
	"updated_by" text,
	"updated_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "npo_wire_details_required_check" CHECK (btrim("npo_wire_details"."account_holder") <> '' AND btrim("npo_wire_details"."account_number") <> '' AND btrim("npo_wire_details"."bank_name") <> ''),
	CONSTRAINT "npo_wire_details_currency_check" CHECK ("npo_wire_details"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "npo_wire_details_bank_code_check" CHECK (coalesce(btrim("npo_wire_details"."swift_bic"), '') <> '' OR coalesce(btrim("npo_wire_details"."routing_number"), '') <> '')
);
--> statement-breakpoint
CREATE TABLE "registration_wire_details" (
	"registration_id" text PRIMARY KEY NOT NULL,
	"statement_url" text NOT NULL,
	"read" jsonb,
	"read_at" timestamptz,
	"name_sent" text,
	"name_matches" boolean,
	"confirmed" jsonb,
	"updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "payout_method" text DEFAULT 'wise' NOT NULL;--> statement-breakpoint
ALTER TABLE "registrations" ADD COLUMN "wire_confirmed_at" timestamptz;--> statement-breakpoint
ALTER TABLE "npo_wire_details" ADD CONSTRAINT "npo_wire_details_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "npo_wire_details" ADD CONSTRAINT "npo_wire_details_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_wire_details" ADD CONSTRAINT "registration_wire_details_registration_id_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registrations" ADD CONSTRAINT "registrations_payout_method_check" CHECK ("registrations"."payout_method" IN ('wise', 'manual_wire')) NOT VALID;--> statement-breakpoint
ALTER TABLE "registrations" VALIDATE CONSTRAINT "registrations_payout_method_check";