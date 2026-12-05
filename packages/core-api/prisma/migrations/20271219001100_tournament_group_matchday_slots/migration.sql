-- #2241: a soccer tournament's group matchdays are Season slots. The World Cup, Women's World Cup,
-- Euro and Copa America each play one POSTSEASON competition whose definitions are the knockout
-- rounds and three group matchdays (WEEK_1 to WEEK_3, Part A). Their Seasons held only the
-- knockout Season slots, so no template or event could cover a matchday.
--
-- Each league is named by its url_segment: its unique code, stored and never edited (unique
-- across every sport, schema.prisma `SportLeague.urlSegment`), never by its name.

-- 1. A real Season slot for each group matchday of the current and every later Season of the four
--    leagues (current is the league's current_season_id, never whether the tournament is over).
--    A past Season gets none. Its format and pairing are its definition's, as every Season slot's.
INSERT INTO "sport_league_season_competition_slots" (
  "id", "sport_league_id", "sport_league_season_id", "sport_league_season_competition_id",
  "sport_league_competition_slot_id", "status", "series_format", "series_games", "pairing",
  "is_test_data", "created_at", "updated_at"
)
SELECT gen_random_uuid(), l."id", s."id", sc."id", d."id", 'SCHEDULED', d."series_format", d."series_games", d."pairing",
  false, now(), now()
FROM "sport_leagues" AS l
JOIN "sport_league_seasons" AS current_season ON current_season."id" = l."current_season_id"
JOIN "sport_league_seasons" AS s ON s."sport_league_id" = l."id" AND s."championship_year" >= current_season."championship_year"
JOIN "sport_league_season_competitions" AS sc ON sc."sport_league_season_id" = s."id"
JOIN "sport_league_competitions" AS c ON c."id" = sc."sport_league_competition_id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" AS d ON d."sport_league_competition_id" = c."id" AND d."slot_kind" = 'WEEK'
WHERE l."url_segment" IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND NOT EXISTS (
    SELECT 1 FROM "sport_league_season_competition_slots" AS existing
    WHERE existing."sport_league_season_id" = s."id"
      AND existing."sport_league_competition_slot_id" = d."id"
      AND existing."is_test_data" = false
  );

-- 2. The World Cup's matchdays are placed by date window under its BALLDONTLIE mapping: the feed
--    names no matchday for a group match (its stage is one code for all three), so a group match is
--    in the matchday whose window holds its kickoff. The other three leagues have no feed and stay
--    off (one global solution): no mapping and no window.
INSERT INTO "sport_league_competition_slot_provider_mappings" (
  "id", "sport_league_id", "sport_league_competition_slot_id", "sport_league_provider_mapping_id",
  "match_type", "provider_value", "created_at", "updated_at"
)
SELECT gen_random_uuid(), l."id", d."id", m."id", 'DATE_WINDOW', NULL, now(), now()
FROM "sport_leagues" AS l
JOIN "sport_league_provider_mappings" AS m ON m."sport_league_id" = l."id"
JOIN "provider_leagues" AS pl ON pl."id" = m."provider_league_id" AND pl."code" = 'worldcup'
JOIN "providers" AS p ON p."id" = pl."provider_id" AND p."code" = 'BALLDONTLIE'
JOIN "sport_league_competitions" AS c ON c."sport_league_id" = l."id" AND c."code" = 'POSTSEASON'
JOIN "sport_league_competition_slots" AS d ON d."sport_league_competition_id" = c."id" AND d."slot_kind" = 'WEEK'
WHERE l."url_segment" = 'world-cup'
ON CONFLICT DO NOTHING;

-- 3. The 2026 World Cup's matchday windows, CONFIRMED from FIFA's published schedule (matchday 1 is 11-17
--    June, matchday 2 is 18-23 June, matchday 3 is 24-27 June). The windows are contiguous, each
--    boundary at 06:00 America/New_York (10:00Z) on the day after a matchday's last day, in the
--    overnight gap between matchdays, so a late Pacific kickoff stays in its own matchday. The
--    2030 windows wait for FIFA's schedule and are set through the root admin window route.
UPDATE "sport_league_season_competition_slots" AS ss
SET "window_starts_at" = w."starts_at", "window_ends_at" = w."ends_at", "window_status" = 'CONFIRMED', "updated_at" = now()
FROM (VALUES
  (1, TIMESTAMPTZ '2026-06-11 10:00:00+00', TIMESTAMPTZ '2026-06-18 10:00:00+00'),
  (2, TIMESTAMPTZ '2026-06-18 10:00:00+00', TIMESTAMPTZ '2026-06-24 10:00:00+00'),
  (3, TIMESTAMPTZ '2026-06-24 10:00:00+00', TIMESTAMPTZ '2026-06-28 10:00:00+00')
) AS w ("week_number", "starts_at", "ends_at"),
  "sport_league_competition_slots" AS d,
  "sport_league_seasons" AS s,
  "sport_leagues" AS l
WHERE d."id" = ss."sport_league_competition_slot_id"
  AND d."slot_kind" = 'WEEK'
  AND d."week_number" = w."week_number"
  AND s."id" = ss."sport_league_season_id"
  AND s."championship_year" = 2026
  AND l."id" = s."sport_league_id"
  AND l."url_segment" = 'world-cup'
  AND ss."is_test_data" = false;

-- 4. There are no draw picks (#2016): every game pick names a team, and a pick on a drawn game
--    earns nothing. The soccer pick'em setups still offered "or a draw" in their descriptions,
--    which the How to Play and Contest types pages show; the words go.
UPDATE "contest_config_templates"
SET "description" = replace("description", ', or a draw', ''), "updated_at" = now()
WHERE "contest_type" = 'PICK_EM'
  AND "description" LIKE '%, or a draw%';
