ALTER TABLE "products" ADD COLUMN "carrier" text DEFAULT 'Other' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "monthly" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "ended_on" date;--> statement-breakpoint
-- The seven products we started with, whatever they are called by now.
UPDATE "products" SET "carrier" = CASE WHEN "sort_order" < 5 THEN 'Aetna' WHEN "sort_order" = 5 THEN 'Marketplace' ELSE 'Private' END WHERE "sort_order" < 7;--> statement-breakpoint
UPDATE "products" SET "monthly" = true, "agent_rate" = 20, "business_rate" = 25 WHERE "sort_order" = 5;--> statement-breakpoint
UPDATE "products" SET "name" = replace("name", 'dental, vision, hearing', 'Dental, Vision & Hearing');--> statement-breakpoint
UPDATE "products" SET "name" = initcap("name") WHERE "name" IN ('Heart attack & stroke', 'Marketplace plan', 'Private insurance');
