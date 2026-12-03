-- 18c (#2019): a squares winner is a frozen box and entry for one scoring moment, named by its
-- period number and whether it is the final score. The score is the Game's, read from its period
-- scores, never copied onto the winner.

ALTER TABLE "contest_squares_winners" ADD COLUMN "is_final" BOOLEAN;

-- The final moment is numbered with its slot's period count: the winner's contest's Game, its
-- event slot, its Season slot and that slot's definition, each by its foreign key.
UPDATE "contest_squares_winners" AS w
SET "is_final" = (w."period_number" = d."period_count")
FROM "contest_squares_games" AS sg
JOIN "sport_event_round_match_games" AS g ON g."id" = sg."sport_event_round_match_game_id"
JOIN "sport_event_slots" AS es ON es."id" = g."sport_event_slot_id"
JOIN "sport_league_season_competition_slots" AS ss ON ss."id" = es."sport_league_season_competition_slot_id"
JOIN "sport_league_competition_slots" AS d ON d."id" = ss."sport_league_competition_slot_id"
WHERE sg."contest_id" = w."contest_id";

ALTER TABLE "contest_squares_winners" ALTER COLUMN "is_final" SET NOT NULL;
ALTER TABLE "contest_squares_winners" DROP COLUMN "home_score";
ALTER TABLE "contest_squares_winners" DROP COLUMN "away_score";

-- Squares are played on single postseason games only (docs/CONTEST-TEMPLATE-GUIDELINES.md
-- §Squares): never on a best-of series or a two-legged tie, and never on a regular-season week.
-- Every WEEK slot was seeded squares-eligible against that record, and the NFL squares template
-- offered its weeks: the weeks come off the template, then off eligibility.
DELETE FROM "contest_config_template_slots" AS ts
USING "contest_config_templates" AS t, "sport_league_competition_slots" AS d
WHERE t."id" = ts."template_id"
  AND d."id" = ts."sport_league_competition_slot_id"
  AND t."contest_type" = 'SQUARES'
  AND d."slot_kind" = 'WEEK';

UPDATE "sport_league_competition_slots" SET "squares_eligible" = false, "updated_at" = now()
WHERE "squares_eligible" AND "slot_kind" = 'WEEK';

-- The model holds the rule, so no later migration can make a series or a week squares-eligible.
ALTER TABLE "sport_league_competition_slots"
  ADD CONSTRAINT "sport_league_competition_slots_squares_single_game_check"
  CHECK (NOT "squares_eligible" OR ("series_format" = 'SINGLE_GAME' AND "slot_kind" <> 'WEEK'));
