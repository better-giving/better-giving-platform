SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE TABLE "npo_slug_history" (
	"slug" text PRIMARY KEY NOT NULL,
	"npo_id" integer
);
--> statement-breakpoint
ALTER TABLE "npo_slug_history" ADD CONSTRAINT "npo_slug_history_npo_id_npos_id_fk" FOREIGN KEY ("npo_id") REFERENCES "public"."npos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION remember_npo_slug() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_slug text := lower(nullif(OLD.slug, ''));
  next_slug text := lower(nullif(NEW.slug, ''));
BEGIN
  IF previous_slug IS NOT DISTINCT FROM next_slug THEN
    RETURN NULL;
  END IF;

  IF previous_slug IS NOT NULL THEN
    INSERT INTO npo_slug_history (slug, npo_id) VALUES (previous_slug, NEW.id)
    ON CONFLICT DO NOTHING;
  END IF;

  IF next_slug IS NOT NULL THEN
    -- a concurrent switch can retire this slug while this writer waits on the
    -- npos index, so even a first assignment claims the key that switch writes,
    -- then releases it below: only a later change reserves the slug.
    INSERT INTO npo_slug_history (slug, npo_id) VALUES (next_slug, NEW.id)
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      IF previous_slug IS NULL THEN
        DELETE FROM npo_slug_history WHERE slug = next_slug;
      END IF;
    ELSE
      -- reclaiming even the same owner's former slug can loop cached redirects.
      RAISE unique_violation USING CONSTRAINT = 'npos_slug_lower_idx',
        MESSAGE = 'Nonprofit slug is already taken';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER remember_npo_slug AFTER INSERT OR UPDATE OF slug ON npos
FOR EACH ROW EXECUTE FUNCTION remember_npo_slug();
