-- #3060: a correction to a settled slot re-settles it by itself, and the root admins are told
-- (or told it could not) by a new email, about the slot and its Re-settle (when it was asked for).

ALTER TYPE "PrismaEmailTemplateKey" ADD VALUE 'SLOT_RESETTLED_AUTOMATICALLY';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'SLOT_RESETTLE';

-- CreateTable
CREATE TABLE "email_subject_slot_resettles" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_slot_resettles_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateIndex
CREATE INDEX "email_subject_slot_resettles_season_slot_id_idx" ON "email_subject_slot_resettles"("season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_slot_resettles_template_key_recipient_key_sea_key" ON "email_subject_slot_resettles"("template_key", "recipient_key", "season_slot_id", "requested_at");

-- AddForeignKey
ALTER TABLE "email_subject_slot_resettles" ADD CONSTRAINT "email_subject_slot_resettles_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_slot_resettles" ADD CONSTRAINT "email_subject_slot_resettles_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The table holds its one kind, compared as text: the value added above cannot be used as the
-- enum until this migration commits.
ALTER TABLE "email_subject_slot_resettles" ADD CONSTRAINT email_subject_slot_resettles_subject_kind_check CHECK ("subject_kind"::text = 'SLOT_RESETTLE');

-- Each template is about its kinds only: the new email is about a slot's Re-settle. Rows already
-- recorded hold, so the rule is checked from now on as before (NOT VALID).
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
  ('SLOT_RESETTLED_AUTOMATICALLY', 'SLOT_RESETTLE')
)) NOT VALID;

-- RESETTLE_SLOT_CONTESTS, CLOSE_RESETTLED_SLOT_FINDINGS: a Re-settle names who started it (`of`) and
-- when it was first asked for (`askedAt`). Every Re-settle queued before this was a root admin's
-- press, first asked for when it was asked for. A row already in the new shape is skipped, so
-- running it again changes nothing.
UPDATE "background_jobs"
SET "payload" = "payload" || jsonb_build_object(
  'of', COALESCE("payload"->'of', '"ROOT_ADMIN"'::jsonb),
  'askedAt', COALESCE("payload"->'askedAt', "payload"->'requestedAt')
)
WHERE "type" IN ('RESETTLE_SLOT_CONTESTS', 'CLOSE_RESETTLED_SLOT_FINDINGS')
  AND NOT ("payload" ? 'of' AND "payload" ? 'askedAt');
