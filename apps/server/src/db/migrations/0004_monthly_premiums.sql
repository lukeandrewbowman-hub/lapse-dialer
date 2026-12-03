ALTER TABLE "entry_policies" ADD COLUMN "paid_to" date;--> statement-breakpoint
UPDATE "entry_policies" SET "paid_to" = "lapse_date" - 31
WHERE "raw" ->> 'TERMDATE' IS NULL AND coalesce("raw" ->> 'PAIDTODATE', "raw" ->> 'PREMIUMDUEDATE', "raw" ->> 'Premium Due Date') IS NOT NULL;--> statement-breakpoint
UPDATE "entry_policies" SET "premium_cents" = round(("raw" ->> 'CURRENTANNUALPREMIUM')::numeric * 100 / 12)
WHERE "raw" ->> 'CURRENTANNUALPREMIUM' ~ '^[0-9]+([.][0-9]+)?$';