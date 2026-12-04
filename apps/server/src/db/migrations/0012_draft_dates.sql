ALTER TABLE "outcome_log" ADD COLUMN "next_draft" date;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD COLUMN "next_paid" boolean;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "starts_on" date;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "paid_to" date;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "charged_back_on" date;
