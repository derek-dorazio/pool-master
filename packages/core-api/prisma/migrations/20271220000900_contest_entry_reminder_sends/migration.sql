-- A commissioner's "Send reminder" (#4109): one row per press, and the email subject that keeps each
-- press from reaching a person twice.
-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'SEND_CONTEST_ENTRY_REMINDER';

-- AlterEnum
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_ENTRY_REMINDER_SEND';

-- CreateTable
CREATE TABLE "email_subject_contest_entry_reminder_sends" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_entry_reminder_send_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_entry_reminder_sends_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "contest_entry_reminder_sends" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "sent_at" TIMESTAMPTZ NOT NULL,
    "sent_by_user_id" UUID,

    CONSTRAINT "contest_entry_reminder_sends_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "email_subject_contest_entry_reminder_sends_send_idx" ON "email_subject_contest_entry_reminder_sends"("contest_entry_reminder_send_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_entry_reminder_sends_once_key" ON "email_subject_contest_entry_reminder_sends"("template_key", "recipient_key", "contest_entry_reminder_send_id");

-- CreateIndex
CREATE INDEX "contest_entry_reminder_sends_contest_id_contest_season_slot_idx" ON "contest_entry_reminder_sends"("contest_id", "contest_season_slot_id", "sent_at");

-- CreateIndex
CREATE INDEX "contest_entry_reminder_sends_sent_by_user_id_idx" ON "contest_entry_reminder_sends"("sent_by_user_id");

-- AddForeignKey
ALTER TABLE "email_subject_contest_entry_reminder_sends" ADD CONSTRAINT "email_subject_contest_entry_reminder_sends_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entry_reminder_sends" ADD CONSTRAINT "email_subject_contest_entry_reminder_sends_send_fkey" FOREIGN KEY ("contest_entry_reminder_send_id") REFERENCES "contest_entry_reminder_sends"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_reminder_sends" ADD CONSTRAINT "contest_entry_reminder_sends_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_reminder_sends" ADD CONSTRAINT "contest_entry_reminder_sends_season_slot_fkey" FOREIGN KEY ("contest_id", "contest_season_slot_id") REFERENCES "contest_season_slots"("contest_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contest_entry_reminder_sends" ADD CONSTRAINT "contest_entry_reminder_sends_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The subject kind each email template may record: an entry reminder may now be about a manual send.
ALTER TABLE email_messages DROP CONSTRAINT email_messages_subject_kind_check;
ALTER TABLE email_messages ADD CONSTRAINT email_messages_subject_kind_check CHECK (((((subject_kind)::text = 'NONE'::text) AND (((template_key)::text = ANY (ARRAY['PASSWORD_CHANGED'::text, 'EMAIL_TEST'::text])) OR (admin_copy_of_email_message_id IS NOT NULL))) OR (((((((((((((((((((((((((((((((((((template_key)::text = 'LEAGUE_MEMBER_INVITE'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION_CODE'::text)) OR (((template_key)::text = 'LEAGUE_JOIN_SUCCESS'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION'::text))) OR (((template_key)::text = 'SQUAD_OWNER_INVITE'::text) AND ((subject_kind)::text = 'OWNER_INVITATION_CODE'::text))) OR (((template_key)::text = 'SQUAD_OWNER_ADDED'::text) AND ((subject_kind)::text = 'OWNER_INVITATION'::text))) OR (((template_key)::text = 'PASSWORD_RESET'::text) AND ((subject_kind)::text = 'PASSWORD_RESET_TOKEN'::text))) OR (((template_key)::text = 'EMAIL_CHANGED'::text) AND ((subject_kind)::text = 'EMAIL_CHANGE_UNDO_TOKEN'::text))) OR (((template_key)::text = 'YEAR_IN_REVIEW'::text) AND ((subject_kind)::text = 'LEAGUE_YEAR'::text))) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY'::text))) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY_SUBMISSION'::text))) OR (((template_key)::text = 'CONTEST_OPENED'::text) AND ((subject_kind)::text = 'CONTEST'::text))) OR (((template_key)::text = 'CONTEST_RESULTS'::text) AND ((subject_kind)::text = 'CONTEST'::text))) OR (((template_key)::text = 'CONTEST_NOT_OPEN'::text) AND ((subject_kind)::text = 'CONTEST'::text))) OR (((template_key)::text = 'CONTEST_STARTED_SUMMARY'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text))) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text))) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_ROUND'::text))) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text))) OR (((template_key)::text = 'CONTEST_EXPANDED'::text) AND ((subject_kind)::text = 'CONTEST_ENTRIES_LIMIT'::text))) OR (((template_key)::text = 'CONTEST_RESULTS_CORRECTED'::text) AND ((subject_kind)::text = 'CONTEST_RESETTLE'::text))) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_RESCHEDULED'::text))) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_START'::text))) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_TIEBREAKER_GAME'::text))) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT_COUNTDOWN'::text))) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_COUNTDOWN'::text))) OR ((((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text)))) OR (((template_key)::text = 'EVENT_COMING_UP'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text))) OR (((template_key)::text = 'EVENT_READY_FOR_CONTESTS'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text))) OR (((template_key)::text = 'EVENT_WEEKLY_DIGEST'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text))) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_MEMBERSHIP'::text))) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text))) OR (((template_key)::text = 'LEAGUE_PLAN_PREVIEW_ENDING'::text) AND ((subject_kind)::text = 'LEAGUE_PLAN_RENEWAL'::text))) OR (((template_key)::text = 'EVENT_STILL_DRAFT'::text) AND ((subject_kind)::text = 'EVENT_COUNTDOWN'::text))) OR (((template_key)::text = 'SLOT_RESETTLED_AUTOMATICALLY'::text) AND ((subject_kind)::text = 'SLOT_RESETTLE'::text))) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_LOCK_MOVED'::text))))) NOT VALID;
ALTER TABLE email_subject_contest_entry_reminder_sends ADD CONSTRAINT email_subject_contest_entry_reminder_sends_subject_kind_check CHECK (((subject_kind)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text));
