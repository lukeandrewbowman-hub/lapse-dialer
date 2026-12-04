CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"agent_rate" double precision,
	"business_rate" double precision,
	"months" integer DEFAULT 9 NOT NULL,
	"state_rates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "products_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "deals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client" text NOT NULL,
	"phone" text,
	"state" text,
	"product_id" uuid NOT NULL,
	"premium_cents" integer NOT NULL,
	"sold_on" date NOT NULL,
	"underwriting" boolean DEFAULT false NOT NULL,
	"postdate" date,
	"notes" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"pay_week" date,
	"business_cents" integer,
	"agent_cents" integer,
	"received_cents" integer,
	"chargeback_cents" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "base_pay" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"weekly_cents" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "base_pay" ADD CONSTRAINT "base_pay_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deals_sold_on_index" ON "deals" USING btree ("sold_on");--> statement-breakpoint
CREATE INDEX "deals_pay_week_index" ON "deals" USING btree ("pay_week");--> statement-breakpoint
CREATE UNIQUE INDEX "base_pay_user_id_starts_on_index" ON "base_pay" USING btree ("user_id","starts_on");--> statement-breakpoint
INSERT INTO "products" ("name", "agent_rate", "business_rate", "sort_order") VALUES
	('Heart attack & stroke', 100, 107, 0),
	('Cancer', 100, 107, 1),
	('Option 1: dental, vision, hearing', 50, 60, 2),
	('Option 2: dental, vision, hearing', 50, 55, 3),
	('Option 3: dental, vision, hearing', 50, 50, 4),
	('Marketplace plan', NULL, NULL, 5),
	('Private insurance', NULL, NULL, 6);
