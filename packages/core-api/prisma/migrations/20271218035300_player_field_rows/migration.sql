-- Slice 21.C (#2025 part C): player field rows. A player row of an event's field points at his
-- team's field row in the same event; team rows and individual sports' rows leave it null.
-- CLUTCH_CARD joins the contest types, offered by no sport until #2030 builds the contest.
-- No data moves.

-- AlterEnum
ALTER TYPE "PrismaContestType" ADD VALUE 'CLUTCH_CARD';

-- AlterTable
ALTER TABLE "sport_event_participants" ADD COLUMN     "team_sport_event_participant_id" UUID;

-- CreateIndex
CREATE INDEX "sport_event_participants_team_row_idx" ON "sport_event_participants"("sport_event_id", "team_sport_event_participant_id");

-- AddForeignKey
ALTER TABLE "sport_event_participants" ADD CONSTRAINT "sport_event_participants_team_row_fkey" FOREIGN KEY ("sport_event_id", "team_sport_event_participant_id") REFERENCES "sport_event_participants"("sport_event_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
