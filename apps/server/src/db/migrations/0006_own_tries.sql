ALTER TABLE "users" ADD COLUMN "max_tries" integer;--> statement-breakpoint
-- Outcomes now follow a client into their other campaigns. This does it for the ones already saved, where nobody has set one since.
UPDATE "campaign_entries" e
SET "status" = s."status", "tries" = s."tries", "callback_at" = s."callback_at", "callback_by" = s."callback_by", "callback_note" = s."callback_note",
  "outcome_id" = s."outcome_id", "outcome_at" = s."outcome_at"
FROM (
  SELECT DISTINCT ON (x."client_id") x.* FROM "campaign_entries" x JOIN "outcomes" o ON o."id" = x."outcome_id"
  WHERE o."is_final" AND x."status" IN ('answered', 'callback', 'done', 'converted', 'dnc') ORDER BY x."client_id", x."outcome_at" DESC
) s, "campaigns" c
WHERE e."client_id" = s."client_id" AND e."id" <> s."id" AND e."status" IN ('new', 'in_progress') AND e."outcome_id" IS NULL
  AND c."id" = e."campaign_id" AND c."archived_at" IS NULL AND s."outcome_at" > c."created_at";
