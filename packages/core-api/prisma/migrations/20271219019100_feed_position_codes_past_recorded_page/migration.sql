-- #3740 (in the #3602 pattern): every position code BALLDONTLIE's players endpoints send has a row,
-- so a roster sync warns only on an unknown code. #3602 recorded one page of players per league;
-- each league's first 800 players, read 2026-12-23, send these codes as well.
--
-- College football: four positions of the league that no field picks, coded as the feed
-- abbreviates them and named by the feed's own position name: Linebacker, Defensive Back, Safety
-- and Defensive Lineman.
INSERT INTO "sport_league_positions" ("sport_league_id", "code", "display_order", "is_field_eligible", "baseline_rating", "updated_at")
SELECT '37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, v.code,
  (SELECT COALESCE(MAX(p."display_order"), 0) FROM "sport_league_positions" p WHERE p."sport_league_id" = '37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid) + v.ord,
  false, 0, CURRENT_TIMESTAMP
FROM (VALUES ('LB', 1), ('DB', 2), ('S', 3), ('DL', 4)) AS v(code, ord)
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_positions" e WHERE e."sport_league_id" = '37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid AND e."code" = v.code);

-- Each code at the BALLDONTLIE provider league mapping of its league: college football's four,
-- and MLB's spelled-out positions, each the position its abbreviation names (a center or right
-- fielder is an OF, as CF and RF are). The women's college "PG" (one player) is left out: the feed
-- names it only by its code.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "meaning", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT lm."sport_league_id", 'NAMES_POSITION'::"PrismaPositionProviderCodeMeaning", pos."id", lm."id", v.provider_code, CURRENT_TIMESTAMP
FROM (VALUES
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'ncaaf', 'LB', 'LB'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'ncaaf', 'DB', 'DB'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'ncaaf', 'S', 'S'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'ncaaf', 'DL', 'DL'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', '1B', 'First Baseman'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', '3B', 'Third Baseman'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'OF', 'Center Fielder'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'OF', 'Right Fielder'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296'::uuid, 'mlb', 'OF', 'Outfielder')
) AS v(sport_league_id, provider_league_code, position_code, provider_code)
JOIN "sport_league_provider_mappings" lm ON lm."sport_league_id" = v.sport_league_id
JOIN "provider_leagues" pl ON pl."id" = lm."provider_league_id" AND pl."code" = v.provider_league_code
JOIN "providers" pr ON pr."id" = pl."provider_id" AND pr."code" = 'BALLDONTLIE'
JOIN "sport_league_positions" pos ON pos."sport_league_id" = v.sport_league_id AND pos."code" = v.position_code
WHERE NOT EXISTS (
  SELECT 1 FROM "sport_league_position_provider_mappings" e
  WHERE e."sport_league_provider_mapping_id" = lm."id" AND e."provider_code" = v.provider_code
);
