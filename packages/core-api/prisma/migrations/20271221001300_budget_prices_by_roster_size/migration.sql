-- Budget prices depend on a contest's number of picks (#4428): one row per field row and number of
-- picks, in place of the valuation's one price. Nothing is carried over: a draft event is priced by
-- its next field sync, and QA is reset.

CREATE TABLE sport_event_slot_participant_prices (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    sport_event_slot_id uuid NOT NULL,
    sport_event_participant_id uuid NOT NULL,
    roster_size integer NOT NULL,
    price integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL,
    CONSTRAINT sport_event_slot_participant_prices_pkey PRIMARY KEY (id),
    CONSTRAINT sport_event_slot_participant_prices_price_check CHECK (price > 0),
    CONSTRAINT sport_event_slot_participant_prices_valuation_fkey
      FOREIGN KEY (sport_event_slot_id, sport_event_participant_id)
      REFERENCES sport_event_slot_participant_valuations (sport_event_slot_id, sport_event_participant_id)
      ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX sport_event_slot_participant_prices_row_size_key
  ON sport_event_slot_participant_prices (sport_event_slot_id, sport_event_participant_id, roster_size);
CREATE INDEX sport_event_slot_participant_prices_slot_size_idx
  ON sport_event_slot_participant_prices (sport_event_slot_id, roster_size, price);

ALTER TABLE sport_event_slot_participant_valuations DROP COLUMN price;
-- The old prices' basis and the budget they were made against go with them, so no slot reads as priced.
UPDATE sport_event_slot_participant_valuations SET price_assigned_source = NULL WHERE price_assigned_source IS NOT NULL;
UPDATE sport_event_slots SET salary_cap = NULL WHERE salary_cap IS NOT NULL;

-- A price is never typed by hand: its override fact goes, with the overrides that held one.
DELETE FROM admin_overrides WHERE fact = 'SLOT_VALUATION_PRICE';
ALTER TABLE admin_overrides DROP CONSTRAINT admin_overrides_valuation_subject;
ALTER TYPE "PrismaAdminOverrideFact" RENAME TO "PrismaAdminOverrideFact_old";
CREATE TYPE "PrismaAdminOverrideFact" AS ENUM ('GAME_KICKOFF', 'GAME_PERIOD_SCORES', 'GAME_SIDE_SCORE', 'FIELD_ROW_RANKING', 'FIELD_ROW_SEED', 'FIELD_ROW_ODDS_TO_WIN', 'FIELD_ROW_STATUS', 'SEASON_SCHEDULE_STATE', 'PARTICIPANT_NAME', 'PARTICIPANT_NATIONALITY', 'PARTICIPANT_STATUS', 'STROKE_PLAY_ROUND', 'SLOT_VALUATION_TIER', 'EVENT_NAME', 'EVENT_VENUE', 'SEASON_SLOT_START', 'GAME_STATUS', 'RACE_RESULT', 'FIELD_ROW_PLACE', 'GAME_PLAYER_STAT', 'EVENT_LOCATION', 'WEEK_POLL');
ALTER TABLE admin_overrides ALTER COLUMN fact TYPE "PrismaAdminOverrideFact" USING fact::text::"PrismaAdminOverrideFact";
DROP TYPE "PrismaAdminOverrideFact_old";
ALTER TABLE admin_overrides ADD CONSTRAINT admin_overrides_valuation_subject
  CHECK (((fact)::text = 'SLOT_VALUATION_TIER') = (sport_event_slot_participant_valuation_id IS NOT NULL));

-- A budget contest has at least 3 picks: with fewer, the best of the field fits in no entry.
ALTER TABLE contest_rules_budget_picks DROP CONSTRAINT contest_rules_budget_picks_range_check;
ALTER TABLE contest_rules_budget_picks ADD CONSTRAINT contest_rules_budget_picks_range_check
  CHECK (roster_size >= 3 AND roster_size <= 12 AND counted_scores >= 1);
