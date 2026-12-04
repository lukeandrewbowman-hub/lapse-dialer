ALTER TABLE "outcome_log" ADD COLUMN "policies" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD COLUMN "later_on" date;
