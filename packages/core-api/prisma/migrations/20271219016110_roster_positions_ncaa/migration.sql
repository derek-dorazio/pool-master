-- #2930: the NCAA rosters as BALLDONTLIE sends them.
--
-- A roster player whose feed sends no position is left off and named in a warning.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'ROSTER_PLAYER_POSITION_UNSTATED';

-- NCAA men's basketball players/active spells most positions out ("Guard", "Forward", "Center",
-- "Guard/Forward", "Forward/Center"; a few send "G" or "F"), checked on the live feed 12-22. Each
-- maps to the league's position as its letter does; a two-position code maps to the position it
-- names first, as the NBA's and WNBA's G-F, F-C and C-F do. College football's
-- position_abbreviation names a place kicker PK, the league's K. Each new code joins the BALLDONTLIE
-- provider league mapping that already maps the letter.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT m."sport_league_id", m."sport_league_position_id", m."sport_league_provider_mapping_id", v.provider_code, CURRENT_TIMESTAMP
FROM (VALUES
  ('4d18eb42-0049-425e-a8f2-2122324123fc'::uuid, 'G', 'Guard'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc'::uuid, 'F', 'Forward'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc'::uuid, 'C', 'Center'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc'::uuid, 'G', 'Guard/Forward'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc'::uuid, 'F', 'Forward/Center'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10'::uuid, 'K', 'PK')
) AS v(sport_league_id, mapped_code, provider_code)
JOIN "sport_league_position_provider_mappings" m
  ON m."sport_league_id" = v.sport_league_id AND m."provider_code" = v.mapped_code
WHERE NOT EXISTS (
  SELECT 1 FROM "sport_league_position_provider_mappings" e
  WHERE e."sport_league_provider_mapping_id" = m."sport_league_provider_mapping_id" AND e."provider_code" = v.provider_code
);
