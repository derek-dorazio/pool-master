-- #1735: a CONTEST_EVENT_CHANGED email records the event it is about and what happened to it, as
-- typed columns, so the events sync can read whether members were told of an event's move
-- recently without parsing notice_about. The sync records a feed that keeps moving an event's
-- start as an EVENT_START_FLAPPING finding.

-- CreateEnum
CREATE TYPE "PrismaContestEventChangeKind" AS ENUM ('RESCHEDULED', 'CANCELLED', 'TIEBREAKER_GAME_CHANGED');

-- AlterEnum
ALTER TYPE "PrismaProviderSyncFindingKind" ADD VALUE 'EVENT_START_FLAPPING';

-- AlterTable
ALTER TABLE "email_messages" ADD COLUMN     "event_change_kind" "PrismaContestEventChangeKind",
ADD COLUMN     "sport_event_id" UUID;

-- CreateIndex
CREATE INDEX "email_messages_sport_event_id_event_change_kind_created_at_idx" ON "email_messages"("sport_event_id", "event_change_kind", "created_at");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Only an event-changed email says what happened to its event.
ALTER TABLE "email_messages" ADD CONSTRAINT email_messages_event_change_kind_check CHECK (event_change_kind IS NULL OR template_key = 'CONTEST_EVENT_CHANGED');
