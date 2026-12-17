-- #3440: when a contest's entries close (its lock, #3078) moves before it passes, its members are
-- told the new time by the event changed email (CONTEST_EVENT_CHANGED, kind LOCK_MOVED). Each such
-- email records the lock it told and the job that told it.

ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_LOCK_MOVED';

-- CreateTable
CREATE TABLE "email_subject_contest_lock_moves" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "background_job_id" UUID NOT NULL,
    "locks_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_subject_contest_lock_moves_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateIndex
CREATE INDEX "email_subject_contest_lock_moves_contest_id_idx" ON "email_subject_contest_lock_moves"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_lock_moves_sport_event_id_idx" ON "email_subject_contest_lock_moves"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_lock_moves_template_key_recipient_key_key" ON "email_subject_contest_lock_moves"("template_key", "recipient_key", "contest_id", "sport_event_id", "background_job_id");

-- AddForeignKey
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The table holds its one kind, compared as text: the value added above cannot be used as the
-- enum until this migration commits.
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT email_subject_contest_lock_moves_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_LOCK_MOVED');

-- Each template is about its kinds only: the event changed email may now be about a moved lock.
-- Rows already recorded hold, so the rule is checked from now on as before (NOT VALID).
ALTER TABLE "email_messages" DROP CONSTRAINT email_messages_subject_kind_check;
ALTER TABLE "email_messages" ADD CONSTRAINT email_messages_subject_kind_check CHECK (
  ("subject_kind"::text = 'NONE' AND ("template_key"::text IN ('PASSWORD_CHANGED', 'EMAIL_TEST') OR "admin_copy_of_email_message_id" IS NOT NULL))
  OR ("template_key"::text, "subject_kind"::text) IN (
  ('LEAGUE_MEMBER_INVITE', 'LEAGUE_INVITATION_CODE'),
  ('LEAGUE_JOIN_SUCCESS', 'LEAGUE_INVITATION'),
  ('SQUAD_OWNER_INVITE', 'OWNER_INVITATION_CODE'),
  ('SQUAD_OWNER_ADDED', 'OWNER_INVITATION'),
  ('PASSWORD_RESET', 'PASSWORD_RESET_TOKEN'),
  ('EMAIL_CHANGED', 'EMAIL_CHANGE_UNDO_TOKEN'),
  ('YEAR_IN_REVIEW', 'LEAGUE_YEAR'),
  ('CONTEST_ENTRY_COMPLETED', 'ENTRY'),
  ('CONTEST_ENTRY_COMPLETED', 'ENTRY_SUBMISSION'),
  ('CONTEST_OPENED', 'CONTEST'),
  ('CONTEST_RESULTS', 'CONTEST'),
  ('CONTEST_NOT_OPEN', 'CONTEST'),
  ('CONTEST_STARTED_SUMMARY', 'CONTEST_EVENT'),
  ('CONTEST_STANDINGS', 'CONTEST_EVENT'),
  ('CONTEST_STANDINGS', 'CONTEST_ROUND'),
  ('CONTEST_STANDINGS', 'CONTEST_SLOT'),
  ('CONTEST_EXPANDED', 'CONTEST_ENTRIES_LIMIT'),
  ('CONTEST_RESULTS_CORRECTED', 'CONTEST_RESETTLE'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_EVENT_RESCHEDULED'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_EVENT_START'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_TIEBREAKER_GAME'),
  ('CONTEST_REOPENED', 'CONTEST_EVENT_START'),
  ('CONTEST_ENTRY_REMINDER', 'CONTEST_SLOT_COUNTDOWN'),
  ('CONTEST_ENTRY_REMINDER', 'CONTEST_EVENT_COUNTDOWN'),
  ('CONTEST_ENTRY_REMINDER', 'CONTEST_SLOT'),
  ('EVENT_COMING_UP', 'LEAGUE_SLOT_SET'),
  ('EVENT_READY_FOR_CONTESTS', 'LEAGUE_SLOT_SET'),
  ('EVENT_WEEKLY_DIGEST', 'LEAGUE_DAY'),
  ('LEAGUE_MEMBER_JOINED', 'LEAGUE_MEMBERSHIP'),
  ('LEAGUE_MEMBER_JOINED', 'LEAGUE_DAY'),
  ('LEAGUE_PLAN_PREVIEW_ENDING', 'LEAGUE_PLAN_RENEWAL'),
  ('EVENT_STILL_DRAFT', 'EVENT_COUNTDOWN'),
  ('SLOT_RESETTLED_AUTOMATICALLY', 'SLOT_RESETTLE'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_LOCK_MOVED')
)) NOT VALID;
