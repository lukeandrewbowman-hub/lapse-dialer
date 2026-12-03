ALTER TABLE "campaign_entries" ADD COLUMN "callback_by" uuid;--> statement-breakpoint
ALTER TABLE "campaign_entries" ADD COLUMN "callback_note" text;--> statement-breakpoint
ALTER TABLE "outcomes" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "campaign_entries" ADD CONSTRAINT "campaign_entries_callback_by_users_id_fk" FOREIGN KEY ("callback_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- An empty table gets every default outcome afterwards, so only add to one already in use.
INSERT INTO "outcomes" ("name", "is_final", "counts_as_answered")
SELECT v.name, true, v.answered
FROM (VALUES ('Already paid', true), ('Payment scheduled', true), ('Cancelled policy', true), ('Switched carriers', true), ('Not in service', false), ('Deceased', true)) AS v(name, answered)
WHERE EXISTS (SELECT 1 FROM "outcomes") AND NOT EXISTS (SELECT 1 FROM "outcomes" o WHERE lower(o."name") = lower(v.name));--> statement-breakpoint
UPDATE "outcomes" SET "sort_order" = "sort_order" + 100,
  "color" = CASE WHEN "moves_to" = 'converted' THEN 'green' WHEN "moves_to" = 'dnc' THEN 'red' WHEN "needs_callback_time" THEN 'yellow' END;--> statement-breakpoint
UPDATE "outcomes" o SET "sort_order" = v.place, "color" = v.color
FROM (VALUES
  ('Payment fixed', 0, 'green'), ('Already paid', 1, 'green'), ('Payment scheduled', 2, 'light'), ('Will pay', 3, 'light'), ('Callback scheduled', 4, 'yellow'),
  ('Not interested', 5, 'red'), ('Cancelled policy', 6, 'red'), ('Switched carriers', 7, 'red'), ('Do not call', 8, 'red'),
  ('Not in service', 9, 'gray'), ('Wrong number', 10, 'gray'), ('Deceased', 11, 'gray'), ('Left voicemail', 12, NULL), ('No answer', 13, NULL), ('Other', 14, NULL)
) AS v(name, place, color)
WHERE lower(o."name") = lower(v.name);
