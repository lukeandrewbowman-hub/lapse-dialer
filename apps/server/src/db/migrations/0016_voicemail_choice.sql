ALTER TABLE "users" ADD COLUMN "voicemail" text DEFAULT 'last' NOT NULL;--> statement-breakpoint
ALTER TABLE "outcomes" ADD COLUMN "logs_deal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "reinstated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- New databases get it from DEFAULT_OUTCOMES.
INSERT INTO "outcomes" ("name", "is_final", "counts_as_answered", "moves_to", "logs_deal", "color", "sort_order")
SELECT 'Reinstated', true, true, 'converted', true, 'green', max("sort_order") + 1 FROM "outcomes" HAVING count(*) > 0 AND count(*) FILTER (WHERE lower("name") = 'reinstated') = 0;
