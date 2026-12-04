-- From Aetna's commission statement (Dec 2026). States not listed use the product's main rate.
UPDATE "products" SET "business_rate" = 107, "state_rates" = "state_rates" || '{"AL":112,"AR":112,"IA":112,"KS":112,"LA":112,"MO":112,"MS":112,"NC":112,"NE":112,"OK":112,"OR":112,"PA":112,"TN":112,"TX":112,"WI":112,"WV":112,"WY":102}'::jsonb WHERE "sort_order" IN (0, 1);--> statement-breakpoint
UPDATE "products" SET "business_rate" = 60, "state_rates" = "state_rates" || '{"DE":50,"FL":50}'::jsonb WHERE "sort_order" IN (2, 3, 4);
