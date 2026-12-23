ALTER TABLE "partner_wallet_host_npos" ALTER COLUMN "review" SET DEFAULT 'auto';--> statement-breakpoint
-- every listed host is allowed now: a waiting one is due for the writer to register
UPDATE "partner_wallet_hosts" SET "next_attempt_at" = now() WHERE "next_attempt_at" IS NULL AND "host" IN (SELECT "host" FROM "partner_wallet_host_npos" WHERE "review" = 'waiting');--> statement-breakpoint
UPDATE "partner_wallet_host_npos" SET "review" = 'auto' WHERE "review" = 'waiting';--> statement-breakpoint
-- a refusal no longer exists: the row goes, and the nonprofit's next list
-- that still names the host adds it back as allowed, within the cap
DELETE FROM "partner_wallet_host_npos" WHERE "review" = 'refused';
