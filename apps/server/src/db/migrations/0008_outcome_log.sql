CREATE TABLE "outcome_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"outcome_id" uuid NOT NULL,
	"call_id" uuid,
	"campaign_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"payment_date" date,
	"paid" boolean,
	"paid_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "outcomes" ADD COLUMN "tracked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "outcomes" ADD COLUMN "needs_payment_date" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD CONSTRAINT "outcome_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD CONSTRAINT "outcome_log_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD CONSTRAINT "outcome_log_outcome_id_outcomes_id_fk" FOREIGN KEY ("outcome_id") REFERENCES "public"."outcomes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD CONSTRAINT "outcome_log_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outcome_log" ADD CONSTRAINT "outcome_log_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outcome_log_at_index" ON "outcome_log" USING btree ("at");--> statement-breakpoint
-- An empty table gets every default outcome afterwards, so only add to one already in use.
INSERT INTO "outcomes" ("name", "is_final", "counts_as_answered", "moves_to", "sort_order")
SELECT v.name, true, true, v.moves::"moves_to", (SELECT max("sort_order") FROM "outcomes") + v.place
FROM (VALUES ('Renewal', 'converted', 1), ('Marketplace transfer', NULL, 2)) AS v(name, moves, place)
WHERE EXISTS (SELECT 1 FROM "outcomes") AND NOT EXISTS (SELECT 1 FROM "outcomes" o WHERE lower(o."name") = lower(v.name));--> statement-breakpoint
UPDATE "outcomes" SET "tracked" = true, "color" = coalesce("color", 'green')
WHERE lower("name") IN ('payment fixed', 'payment scheduled', 'renewal', 'marketplace transfer');--> statement-breakpoint
UPDATE "outcomes" SET "needs_payment_date" = true WHERE lower("name") = 'payment scheduled';--> statement-breakpoint
-- What agents have already done counts too.
INSERT INTO "outcome_log" ("user_id", "client_id", "outcome_id", "call_id", "campaign_id", "at")
SELECT c."user_id", c."client_id", c."outcome_id", c."id", e."campaign_id", coalesce(c."ended_at", c."started_at")
FROM "calls" c JOIN "outcomes" o ON o."id" = c."outcome_id" LEFT JOIN "campaign_entries" e ON e."id" = c."entry_id"
WHERE o."is_final" AND c."user_id" IS NOT NULL AND c."client_id" IS NOT NULL;
