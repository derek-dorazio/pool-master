-- Slice 17 part B2 (#2016): an entry's settled result in one event of its contest
-- (contest_entry_event_standings) moves to its result in one covered slot
-- (contest_entry_slot_standings). Until settlement works slot by slot (slice 18), an event's
-- standings are kept on the event's first covered slot in play order (slot start, then the Season
-- slot's id: the order the API reads them in). The rule's N frozen at settlement
-- (counting_pick_limit) goes from both standing tables: boards count picks under the contest's
-- counting rule as configured. The leaderboard snapshot keys by the covered slot it shows, null
-- for the default board, in place of the shown event's id or ''.

-- AlterTable
ALTER TABLE "contest_entry_standings" DROP COLUMN "counting_pick_limit";

-- CreateTable
CREATE TABLE "contest_entry_slot_standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_entry_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "position" INTEGER,
    "display_position" VARCHAR(20),
    "scored_pick_count" INTEGER NOT NULL,
    "total_score" INTEGER,
    "as_of" TIMESTAMPTZ,
    "settled_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "contest_entry_slot_standings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contest_entry_slot_standings_contest_id_contest_season_slot_idx" ON "contest_entry_slot_standings"("contest_id", "contest_season_slot_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "contest_entry_slot_standings_contest_entry_id_contest_seaso_key" ON "contest_entry_slot_standings"("contest_entry_id", "contest_season_slot_id");

-- AddForeignKey
ALTER TABLE "contest_entry_slot_standings" ADD CONSTRAINT "contest_entry_slot_standings_entry_fkey" FOREIGN KEY ("contest_entry_id", "contest_id") REFERENCES "contest_entries"("id", "contest_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_slot_standings" ADD CONSTRAINT "contest_entry_slot_standings_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each event standing goes on its event's first covered slot in its contest.
INSERT INTO "contest_entry_slot_standings" ("contest_id", "contest_entry_id", "contest_season_slot_id", "position", "display_position", "scored_pick_count", "total_score", "as_of", "settled_at", "created_at", "updated_at")
SELECT ces."contest_id", ces."contest_entry_id", first_slot."contest_season_slot_id",
       ces."position", ces."display_position", ces."scored_pick_count", ces."total_score", ces."as_of", ces."settled_at", ces."created_at", CURRENT_TIMESTAMP
FROM "contest_entry_event_standings" ces
JOIN LATERAL (
  SELECT css."id" AS "contest_season_slot_id"
  FROM "contest_season_slots" css
  JOIN "sport_league_season_competition_slots" slot ON slot."id" = css."sport_league_season_competition_slot_id"
  JOIN "sport_event_slots" ses ON ses."sport_league_season_competition_slot_id" = css."sport_league_season_competition_slot_id"
  WHERE css."contest_id" = ces."contest_id" AND ses."sport_event_id" = ces."sport_event_id"
  ORDER BY slot."starts_at" ASC NULLS LAST, css."sport_league_season_competition_slot_id" ASC
  LIMIT 1
) first_slot ON TRUE;

-- A standing of an event its contest no longer covers is shown on no board, so dropping it is
-- intended: counted and logged.
DO $$
DECLARE
  uncovered INTEGER;
BEGIN
  SELECT (SELECT COUNT(*) FROM "contest_entry_event_standings") - (SELECT COUNT(*) FROM "contest_entry_slot_standings") INTO uncovered;
  RAISE NOTICE 'contest_entry_slot_standings: % standings of events their contest no longer covers dropped', uncovered;
END $$;

-- DropTable
DROP TABLE "contest_entry_event_standings";

-- The stored boards are a cache, computed again on their next read: dropped rather than rekeyed.
DELETE FROM "contest_leaderboard_snapshots";

-- AlterTable
ALTER TABLE "contest_leaderboard_snapshots" DROP CONSTRAINT "contest_leaderboard_snapshots_pkey",
DROP COLUMN "shown_event",
ADD COLUMN     "contest_season_slot_id" UUID,
ADD COLUMN     "id" UUID NOT NULL DEFAULT gen_random_uuid(),
ADD CONSTRAINT "contest_leaderboard_snapshots_pkey" PRIMARY KEY ("id");

-- One board per contest and shown slot, and one default board (a null slot) per contest.
CREATE UNIQUE INDEX "contest_leaderboard_snapshots_contest_id_contest_season_slo_key" ON "contest_leaderboard_snapshots"("contest_id", "contest_season_slot_id") NULLS NOT DISTINCT;

-- AddForeignKey
ALTER TABLE "contest_leaderboard_snapshots" ADD CONSTRAINT "contest_leaderboard_snapshots_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
