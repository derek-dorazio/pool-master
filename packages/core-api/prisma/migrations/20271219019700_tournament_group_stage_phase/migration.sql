-- #2971 slice B: a soccer tournament's group stage is its own phase. The World Cup, Women's World
-- Cup, Euro and Copa America each held their three group matchdays (WEEK_1 to WEEK_3, #2241) in
-- their one POSTSEASON competition beside the knockout rounds, so one event held the whole
-- tournament. The matchdays move to the league's REGULAR competition, named "Group stage", whose
-- grouping is one event per slot: each matchday is an event of its own, played and scored as a
-- regular season week is, and the knockout stays the seated postseason event.
--
-- Each league is named by its url_segment: its unique code, stored and never edited (unique
-- across every sport, schema.prisma `SportLeague.urlSegment`), never by its name. There is no
-- production and QA is rebuilt (the owner, 12-15), so no row is counted or kept for a contest.

-- 1. The matchday definitions move to the REGULAR competition. Their keys, kinds, week numbers,
--    provider mappings and template slots stay: they name the definition, not its competition.
UPDATE "sport_league_competition_slots" AS d
SET "sport_league_competition_id" = regular."id", "updated_at" = now()
FROM "sport_league_competitions" AS postseason,
  "sport_league_competitions" AS regular,
  "sport_leagues" AS l
WHERE postseason."id" = d."sport_league_competition_id"
  AND postseason."code" = 'POSTSEASON'
  AND regular."sport_league_id" = postseason."sport_league_id"
  AND regular."code" = 'REGULAR'
  AND l."id" = d."sport_league_id"
  AND l."url_segment" IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND d."slot_kind" = 'WEEK';

-- 2. Each Season slot of a matchday moves to its own Season's REGULAR Season competition, the
--    Season competition of the definition's new competition (every Season of the four holds one).
UPDATE "sport_league_season_competition_slots" AS ss
SET "sport_league_season_competition_id" = sc."id", "updated_at" = now()
FROM "sport_league_competition_slots" AS d,
  "sport_league_season_competitions" AS sc,
  "sport_leagues" AS l
WHERE d."id" = ss."sport_league_competition_slot_id"
  AND d."slot_kind" = 'WEEK'
  AND sc."sport_league_season_id" = ss."sport_league_season_id"
  AND sc."sport_league_competition_id" = d."sport_league_competition_id"
  AND l."id" = ss."sport_league_id"
  AND l."url_segment" IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND ss."sport_league_season_competition_id" <> sc."id";

-- 3. The REGULAR competition is the group stage: named so, and its phase is synced, as the
--    knockout's is (the feed or a document set makes its events).
UPDATE "sport_league_competitions" AS c
SET "name" = 'Group stage', "updated_at" = now()
FROM "sport_leagues" AS l
WHERE l."id" = c."sport_league_id"
  AND l."url_segment" IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND c."code" = 'REGULAR';

UPDATE "sport_league_phases" AS p
SET "is_synced" = true, "updated_at" = now()
FROM "sport_leagues" AS l
WHERE l."id" = p."sport_league_id"
  AND l."url_segment" IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND p."phase" = 'REGULAR';

-- 4. A random draw over the whole tournament covered the matchdays and the knockout in the one
--    event; with the group stage its own competition and its matchdays their own events, those
--    templates would cross competitions and events, which no coverage mode yet allows. They go,
--    with their slots and their own scoring and rules configurations (each template's own, one to
--    one), until whole-Season coverage brings the full-tournament draws (#2971 slice D). No
--    contest or event page offer is made from them (there is no production).
CREATE TEMPORARY TABLE "retired_tournament_draws" ON COMMIT DROP AS
SELECT t."id", t."scoring_configuration_id", t."rules_configuration_id"
FROM "contest_config_templates" AS t
JOIN "sport_leagues" AS l ON l."id" = t."sport_league_id"
WHERE l."url_segment" IN ('world-cup', 'womens-world-cup', 'euro', 'copa-america')
  AND t."contest_type" = 'RANDOM_DRAW'
  AND EXISTS (
    SELECT 1 FROM "contest_config_template_slots" AS ts
    JOIN "sport_league_competition_slots" AS d ON d."id" = ts."sport_league_competition_slot_id"
    WHERE ts."template_id" = t."id" AND d."slot_kind" = 'WEEK'
  );

DELETE FROM "contest_config_templates" WHERE "id" IN (SELECT "id" FROM "retired_tournament_draws");
DELETE FROM "contest_scoring_configurations" WHERE "id" IN (SELECT "scoring_configuration_id" FROM "retired_tournament_draws");
DELETE FROM "contest_rules_configurations" WHERE "id" IN (SELECT "rules_configuration_id" FROM "retired_tournament_draws");
