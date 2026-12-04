ALTER TABLE "outcome_log" ADD COLUMN "more_payments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "outcomes" SET "needs_payment_date" = true WHERE "moves_to" = 'converted' OR "name" = 'Marketplace transfer';--> statement-breakpoint
UPDATE "outcome_log" l SET "outcome_id" = fixed.id FROM "outcomes" old, "outcomes" fixed WHERE l."outcome_id" = old.id AND old.name = 'Payment scheduled' AND fixed.name = 'Payment fixed';--> statement-breakpoint
UPDATE "calls" c SET "outcome_id" = fixed.id FROM "outcomes" old, "outcomes" fixed WHERE c."outcome_id" = old.id AND old.name = 'Payment scheduled' AND fixed.name = 'Payment fixed';--> statement-breakpoint
UPDATE "campaign_entries" e SET "outcome_id" = fixed.id FROM "outcomes" old, "outcomes" fixed WHERE e."outcome_id" = old.id AND old.name = 'Payment scheduled' AND fixed.name = 'Payment fixed';--> statement-breakpoint
UPDATE "outcomes" SET "active" = false, "tracked" = false WHERE "name" = 'Payment scheduled' AND EXISTS (SELECT 1 FROM "outcomes" WHERE "name" = 'Payment fixed');
