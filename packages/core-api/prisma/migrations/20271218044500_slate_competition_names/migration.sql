-- 10h.4a (#2442): a Season's slate names none of our events. The BALLDONTLIE adapter named each
-- series playoffs', NCAA tournament's and NFL postseason's slate ("NBA Playoffs"); those names
-- now live on the competition the event is made for, which the events sync already prefers
-- (`syncedEventName`). Each is the string the adapter gave, so no event's name changes, except the
-- World Cup's knockout event, which took the edition's slate name with its year ("FIFA World Cup
-- 2026"): a competition's name holds every Season, so it takes "FIFA World Cup".
--
-- Each competition is found by the provider league its league's BALLDONTLIE mapping reads and its
-- own code, and only where it has no name yet.
UPDATE "sport_league_competitions" c
SET "name" = v."name", "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('nba', 'POSTSEASON', 'NBA Playoffs'),
  ('wnba', 'POSTSEASON', 'WNBA Playoffs'),
  ('nhl', 'POSTSEASON', 'NHL Playoffs'),
  ('mlb', 'POSTSEASON', 'MLB Postseason'),
  ('ncaab', 'POSTSEASON', 'NCAA Men''s Tournament'),
  ('ncaaw', 'POSTSEASON', 'NCAA Women''s Tournament'),
  ('nfl', 'POSTSEASON', 'NFL Playoffs'),
  ('worldcup', 'POSTSEASON', 'FIFA World Cup')
) AS v("provider_league_code", "competition_code", "name"),
  "sport_league_provider_mappings" m,
  "provider_leagues" pl
WHERE pl."id" = m."provider_league_id"
  AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
  AND pl."code" = v."provider_league_code"
  AND m."sport_league_id" = c."sport_league_id"
  AND c."code" = v."competition_code"
  AND c."event_grouping" = 'ONE_EVENT'
  AND c."name" IS NULL;

-- Every ONE_EVENT competition of a league a BALLDONTLIE mapping reads now has a name: a slate's
-- event is named by it, and a slate carries none. Refuse the migration if one is left (a league
-- mapped since, whose competition this list does not name).
DO $$
DECLARE
  unnamed TEXT;
BEGIN
  SELECT string_agg(DISTINCT c."sport_league_id"::TEXT || ':' || c."code", ', ')
  INTO unnamed
  FROM "sport_league_competitions" c
  JOIN "sport_league_provider_mappings" m ON m."sport_league_id" = c."sport_league_id"
  JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id"
  WHERE pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11'
    AND c."event_grouping" = 'ONE_EVENT'
    AND c."name" IS NULL;
  IF unnamed IS NOT NULL THEN
    RAISE EXCEPTION 'These ONE_EVENT competitions of a BALLDONTLIE league have no name (league id:code): %', unnamed;
  END IF;
END $$;

-- The finding the events sync raises, for root admins only, when a Season's slate places games on a
-- slot whose event the model cannot name: its competition has no name and the feed names none of
-- its games' places.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_NAME_MISSING';
