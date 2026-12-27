ALTER TABLE "donations" ADD COLUMN "stock_name" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "stock_ticker" text;--> statement-breakpoint
ALTER TABLE "donations" ADD COLUMN "stock_shares" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_stock_check" CHECK (num_nonnulls("donations"."stock_name", "donations"."stock_ticker", "donations"."stock_shares") IN (0, 3));