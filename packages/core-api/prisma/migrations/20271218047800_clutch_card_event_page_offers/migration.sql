-- League model 26b2 (#2507): Clutch Card offers on the existing event pages, by page URL segment
-- and template key. Only pages that exist get one; no page is created here. Championship Weekend
-- shows the NFL semifinal slot, which the Final Four card covers (with the final). The page's
-- primary offer (its squares) still dates the page.
INSERT INTO "event_page_offers" ("event_page_id", "template_id", "sort_order", "is_primary", "updated_at")
SELECT p."id", t."id", v."sort_order", FALSE, CURRENT_TIMESTAMP
FROM (VALUES
  ('championship-weekend', 'nfl-clutch-card-final-four', 4)
) AS v("url_segment", "template_key", "sort_order")
JOIN "event_pages" p ON p."url_segment" = v."url_segment"
JOIN "contest_config_templates" t ON t."sport_league_id" = p."sport_league_id" AND t."template_key" = v."template_key"
ON CONFLICT ("event_page_id", "sort_order") DO NOTHING;
