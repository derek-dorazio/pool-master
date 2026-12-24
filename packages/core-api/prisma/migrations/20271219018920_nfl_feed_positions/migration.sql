-- #3721 (in the #3602 pattern): every position code BALLDONTLIE's NFL players endpoint sends has a
-- row, so a roster sync warns only on an unknown code. #3602 recorded one page of players; the 14
-- 2025 playoff teams' 6,556 players, read 2026-12-23, send these codes as well. Each is a position
-- of the league that no field picks, coded as the feed abbreviates it and named by the feed's own
-- position name: Cornerback, Defensive Tackle, Defensive End, Offensive Tackle, Safety, Guard,
-- Center, Defensive Back, Offensive Guard, Long Snapper, Offensive Lineman, Strong Safety,
-- Defensive Lineman, Free Safety, Nose Tackle and Athlete. "PK" (Place Kicker) is the league's K.
-- "-" and "UNK" (both named Unknown) are the feed's spellings of no position.
INSERT INTO "sport_league_positions" ("sport_league_id", "code", "display_order", "is_field_eligible", "baseline_rating", "updated_at")
SELECT 'f91f2566-1978-4171-a706-ae417c4d601a'::uuid, v.code,
  (SELECT COALESCE(MAX(p."display_order"), 0) FROM "sport_league_positions" p WHERE p."sport_league_id" = 'f91f2566-1978-4171-a706-ae417c4d601a'::uuid) + v.ord,
  false, 0, CURRENT_TIMESTAMP
FROM (VALUES
  ('CB', 1), ('DT', 2), ('DE', 3), ('OT', 4), ('S', 5), ('G', 6), ('C', 7), ('DB', 8),
  ('OG', 9), ('LS', 10), ('OL', 11), ('SS', 12), ('DL', 13), ('FS', 14), ('NT', 15), ('ATH', 16)
) AS v(code, ord)
WHERE NOT EXISTS (SELECT 1 FROM "sport_league_positions" e WHERE e."sport_league_id" = 'f91f2566-1978-4171-a706-ae417c4d601a'::uuid AND e."code" = v.code);

-- Each code at the BALLDONTLIE provider league mapping of the NFL.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "meaning", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT lm."sport_league_id", v.meaning::"PrismaPositionProviderCodeMeaning", pos."id", lm."id", v.provider_code, CURRENT_TIMESTAMP
FROM (VALUES
  ('NAMES_POSITION', 'CB', 'CB'), ('NAMES_POSITION', 'DT', 'DT'), ('NAMES_POSITION', 'DE', 'DE'),
  ('NAMES_POSITION', 'OT', 'OT'), ('NAMES_POSITION', 'S', 'S'), ('NAMES_POSITION', 'G', 'G'),
  ('NAMES_POSITION', 'C', 'C'), ('NAMES_POSITION', 'DB', 'DB'), ('NAMES_POSITION', 'OG', 'OG'),
  ('NAMES_POSITION', 'LS', 'LS'), ('NAMES_POSITION', 'OL', 'OL'), ('NAMES_POSITION', 'SS', 'SS'),
  ('NAMES_POSITION', 'DL', 'DL'), ('NAMES_POSITION', 'FS', 'FS'), ('NAMES_POSITION', 'NT', 'NT'),
  ('NAMES_POSITION', 'ATH', 'ATH'), ('NAMES_POSITION', 'K', 'PK'),
  ('STATES_NO_POSITION', NULL, '-'), ('STATES_NO_POSITION', NULL, 'UNK')
) AS v(meaning, position_code, provider_code)
JOIN "sport_league_provider_mappings" lm ON lm."sport_league_id" = 'f91f2566-1978-4171-a706-ae417c4d601a'::uuid
JOIN "provider_leagues" pl ON pl."id" = lm."provider_league_id" AND pl."code" = 'nfl'
JOIN "providers" pr ON pr."id" = pl."provider_id" AND pr."code" = 'BALLDONTLIE'
LEFT JOIN "sport_league_positions" pos ON pos."sport_league_id" = lm."sport_league_id" AND pos."code" = v.position_code
WHERE (v.position_code IS NULL OR pos."id" IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM "sport_league_position_provider_mappings" e
    WHERE e."sport_league_provider_mapping_id" = lm."id" AND e."provider_code" = v.provider_code
  );
