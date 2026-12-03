ALTER TABLE "outcomes" ADD COLUMN "auto_save" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "outcomes" SET "auto_save" = true WHERE "name" = 'No answer';
