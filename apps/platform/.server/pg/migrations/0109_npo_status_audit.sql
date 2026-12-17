CREATE TABLE "npo_status_audit" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "npo_status_audit_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"npo_id" integer NOT NULL,
	"field" text NOT NULL,
	"old_value" boolean,
	"new_value" boolean NOT NULL,
	"db_user" text NOT NULL,
	"actor" text,
	"source" text NOT NULL,
	"changed_at" timestamptz DEFAULT now() NOT NULL,
	CONSTRAINT "npo_status_audit_field_check" CHECK ("npo_status_audit"."field" IN ('active', 'published'))
);
--> statement-breakpoint
CREATE INDEX "npo_status_audit_npo_id_changed_at_idx" ON "npo_status_audit" USING btree ("npo_id","changed_at" DESC NULLS LAST);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."audit_npo_status_change"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
	v_actor text := NULLIF(current_setting('app.actor', true), '');
	v_source text := COALESCE(
		NULLIF(current_setting('app.source', true), ''),
		NULLIF(current_setting('application_name', true), ''),
		'unknown'
	);
BEGIN
	IF TG_OP = 'INSERT' THEN
		INSERT INTO "public"."npo_status_audit"
			("npo_id", "field", "old_value", "new_value", "db_user", "actor", "source")
		VALUES
			(NEW."id", 'active', NULL, NEW."active", session_user, v_actor, v_source),
			(NEW."id", 'published', NULL, NEW."published", session_user, v_actor, v_source);
		RETURN NEW;
	END IF;

	IF OLD."active" IS DISTINCT FROM NEW."active" THEN
		INSERT INTO "public"."npo_status_audit"
			("npo_id", "field", "old_value", "new_value", "db_user", "actor", "source")
		VALUES
			(NEW."id", 'active', OLD."active", NEW."active", session_user, v_actor, v_source);
	END IF;

	IF OLD."published" IS DISTINCT FROM NEW."published" THEN
		INSERT INTO "public"."npo_status_audit"
			("npo_id", "field", "old_value", "new_value", "db_user", "actor", "source")
		VALUES
			(NEW."id", 'published', OLD."published", NEW."published", session_user, v_actor, v_source);
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "npos_status_audit_trg"
AFTER INSERT OR UPDATE OF "active", "published" ON "public"."npos"
FOR EACH ROW
EXECUTE FUNCTION "public"."audit_npo_status_change"();
