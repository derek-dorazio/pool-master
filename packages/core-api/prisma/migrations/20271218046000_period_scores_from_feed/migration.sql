-- #2476: a final game whose periods from the feed do not fit it (their count is not its slot's, or
-- they do not add up to its score) is its own finding, subject the provider's game id.
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'PERIOD_SCORES_DISAGREE';

-- #2476: squares run only where the owner's decision puts them (docs/CONTEST-TEMPLATE-GUIDELINES.md,
-- Squares): single postseason football games (the NFL's playoffs and Super Bowl; college football's
-- playoff, bowls and conference championships) and the March Madness final, men's and women's.
-- Never a series league, soccer, hockey or a regular-season game. Every other slot's flag goes
-- false, so the flag and the decision agree. Each league is the one its BALLDONTLIE provider league
-- code maps; each slot is picked by its phase and its key.
-- This statement only clears flags and never sets one: a slot made eligible later is a data row
-- written with its flag, not a change to this statement.
UPDATE "sport_league_competition_slots" s
SET "squares_eligible" = false, "updated_at" = CURRENT_TIMESTAMP
FROM "sport_league_competitions" c
WHERE s."squares_eligible"
  AND c."id" = s."sport_league_competition_id"
  AND NOT (
    (
      s."sport_league_id" IN (
        SELECT m."sport_league_id"
        FROM "sport_league_provider_mappings" m
        JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id"
        JOIN "providers" p ON p."id" = pl."provider_id"
        WHERE p."code" = 'BALLDONTLIE' AND pl."code" IN ('nfl', 'ncaaf')
      )
      AND c."league_phase" IN ('POSTSEASON', 'POSTSEASON_CONFERENCE')
    )
    OR (
      s."sport_league_id" IN (
        SELECT m."sport_league_id"
        FROM "sport_league_provider_mappings" m
        JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id"
        JOIN "providers" p ON p."id" = pl."provider_id"
        WHERE p."code" = 'BALLDONTLIE' AND pl."code" IN ('ncaab', 'ncaaw')
      )
      AND c."league_phase" = 'POSTSEASON'
      AND s."key" = 'FINAL'
    )
  );
