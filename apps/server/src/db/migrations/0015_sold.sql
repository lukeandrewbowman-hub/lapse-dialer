-- New databases get it from DEFAULT_OUTCOMES.
INSERT INTO "outcomes" ("name", "is_final", "counts_as_answered", "color", "sort_order")
SELECT 'Sold', true, true, 'green', max("sort_order") + 1 FROM "outcomes" HAVING count(*) > 0 AND count(*) FILTER (WHERE lower("name") = 'sold') = 0;
