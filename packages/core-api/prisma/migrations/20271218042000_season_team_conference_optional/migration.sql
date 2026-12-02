-- 21d (#2336): one Season team row per team per Season, in every league of teams; the conference
-- and division are optional, because not every real league has them (Premier League, World Cup).

ALTER TABLE "sport_league_season_teams" ALTER COLUMN "conference_id" DROP NOT NULL;

-- The division's foreign key runs through the conference and is not checked while the conference
-- is null, so a row with no conference is held to no division here.
ALTER TABLE "sport_league_season_teams"
  ADD CONSTRAINT "sport_league_season_teams_division_needs_conference_check"
  CHECK ("division_id" IS NULL OR "conference_id" IS NOT NULL);

-- Existing Seasons of synced leagues of teams with no conferences get a row, with no conference,
-- for each team the feed already listed in that Season: a team on one of the Season's event fields
-- or on one of its player roster rows, that has a feed id at a provider of the league. Nothing is
-- inferred, and leagues with conferences are left to their syncs, which place teams by the feed's
-- conference codes.
INSERT INTO "sport_league_season_teams" ("id", "sport_league_id", "sport_league_season_id", "participant_id", "updated_at")
SELECT gen_random_uuid(), listed."sport_league_id", listed."sport_league_season_id", listed."participant_id", NOW()
FROM (
  SELECT event."sport_league_id", event."sport_league_season_id", field."participant_id"
  FROM "sport_event_participants" AS field
  JOIN "sport_events" AS event ON event."id" = field."sport_event_id"
  UNION
  SELECT roster."sport_league_id", roster."sport_league_season_id", roster."team_participant_id"
  FROM "sport_league_season_participant_teams" AS roster
) AS listed
JOIN "sport_leagues" AS league ON league."id" = listed."sport_league_id" AND league."participant_type" = 'TEAM'
JOIN "participants" AS team ON team."id" = listed."participant_id" AND team."participant_type" = 'TEAM'
WHERE EXISTS (SELECT 1 FROM "sport_league_provider_mappings" AS mapping WHERE mapping."sport_league_id" = league."id")
  AND NOT EXISTS (SELECT 1 FROM "sport_league_conferences" AS conference WHERE conference."sport_league_id" = league."id")
  AND EXISTS (
    SELECT 1 FROM "participant_provider_mappings" AS feed
    WHERE feed."participant_id" = listed."participant_id" AND feed."sport_league_id" = listed."sport_league_id" AND feed."participant_type" = 'TEAM'
  )
ON CONFLICT ("sport_league_season_id", "participant_id") DO NOTHING;
