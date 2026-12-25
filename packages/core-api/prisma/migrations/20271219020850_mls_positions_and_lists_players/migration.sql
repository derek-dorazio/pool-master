-- #3878: MLS's roster is read from BALLDONTLIE (the soccer roster read), so each position code its
-- rosters endpoint sends has a row at MLS's BALLDONTLIE provider league mapping, as the World
-- Cup's have. The codes are the endpoint's `position_abbreviation`, recorded 2026-12-24 (San Diego
-- FC's 2025 roster, tests/fixtures/balldontlie/mls/recorded-rosters-2025.json): D, M and F name
-- the league's positions of the same code, and G its goalkeeper, GK. Without these rows the
-- roster sync reads no roster for MLS, so its Clutch Cards had no players to pick.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "meaning", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT lm."sport_league_id", 'NAMES_POSITION'::"PrismaPositionProviderCodeMeaning", pos."id", lm."id", v.provider_code, CURRENT_TIMESTAMP
FROM (VALUES
  ('D', 'D'),
  ('M', 'M'),
  ('F', 'F'),
  ('GK', 'G')
) AS v(position_code, provider_code)
JOIN "sport_leagues" league ON league."url_segment" = 'mls'
JOIN "sport_league_provider_mappings" lm ON lm."sport_league_id" = league."id"
JOIN "provider_leagues" pl ON pl."id" = lm."provider_league_id" AND pl."code" = 'mls'
JOIN "providers" pr ON pr."id" = pl."provider_id" AND pr."code" = 'BALLDONTLIE'
JOIN "sport_league_positions" pos ON pos."sport_league_id" = league."id" AND pos."code" = v.position_code
WHERE NOT EXISTS (
  SELECT 1 FROM "sport_league_position_provider_mappings" e
  WHERE e."sport_league_provider_mapping_id" = lm."id" AND e."provider_code" = v.provider_code
);

-- #3878: whether a provider league lists its players (a roster read). A Clutch Card is offered
-- only where the league's roster sync reads one that does, since a card with no players cannot be
-- made. BALLDONTLIE's leagues whose adapter reads a roster: every league but the PGA TOUR and
-- Formula 1, whose feeds list no team rosters (a test over the adapter's league table holds the two equal).
-- A league of a provider whose documents are loaded lists them: it takes ROSTER documents.
ALTER TABLE "provider_leagues" ADD COLUMN "lists_players" BOOLEAN NOT NULL DEFAULT false;

UPDATE "provider_leagues" pl
SET "lists_players" = true
FROM "providers" pr
WHERE pr."id" = pl."provider_id"
  AND (
    (pr."code" = 'BALLDONTLIE' AND pl."code" IN ('nfl', 'ncaaf', 'ncaab', 'ncaaw', 'nba', 'wnba', 'nhl', 'mlb', 'epl', 'mls', 'worldcup'))
    OR pr."base_url" IS NULL
  );
