-- #2418: what a system email is about becomes a typed subject in its kind's own table, whose
-- unique key records the same email once, instead of an idempotency key built from strings. This
-- step adds the kinds the account, invitation, entry receipt, year review and contest notices
-- use; the sweeps' kinds follow, and then idempotency_key and notice_about go (PR 2).

-- CreateEnum
CREATE TYPE "PrismaEmailSubjectKind" AS ENUM ('NONE', 'LEAGUE_INVITATION_CODE', 'LEAGUE_INVITATION', 'OWNER_INVITATION_CODE', 'OWNER_INVITATION', 'PASSWORD_RESET_TOKEN', 'EMAIL_CHANGE_UNDO_TOKEN', 'LEAGUE_YEAR', 'CONTEST', 'CONTEST_EVENT', 'CONTEST_ENTRIES_LIMIT', 'CONTEST_RESETTLE', 'ENTRY', 'ENTRY_SUBMISSION');

-- AlterTable
ALTER TABLE "email_messages" ADD COLUMN     "admin_copy_of_email_message_id" UUID,
ADD COLUMN     "recipient_key" VARCHAR(255),
ADD COLUMN     "subject_kind" "PrismaEmailSubjectKind",
ALTER COLUMN "idempotency_key" DROP NOT NULL;

-- Every email recorded before has no typed subject: QA is reset at its rebuild and there is no
-- production, so nothing is backfilled from the old keys, which are never parsed. A sweep may
-- send one test notice again on QA, and a root admin's earlier copies there count as sends on
-- the Notifications page until the 30-day purge clears them.
UPDATE "email_messages" SET "subject_kind" = 'NONE', "recipient_key" = COALESCE("recipient_user_id"::text, lower(trim("recipient_email")));

ALTER TABLE "email_messages" ALTER COLUMN "recipient_key" SET NOT NULL,
ALTER COLUMN "subject_kind" SET NOT NULL;

-- CreateTable
CREATE TABLE "email_subject_league_invitation_codes" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_invitation_id" UUID NOT NULL,
    "invite_code" VARCHAR(100) NOT NULL,

    CONSTRAINT "email_subject_league_invitation_codes_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_invitations" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_invitation_id" UUID NOT NULL,

    CONSTRAINT "email_subject_league_invitations_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_owner_invitation_codes" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "squad_owner_invitation_id" UUID NOT NULL,
    "invite_code" VARCHAR(100) NOT NULL,

    CONSTRAINT "email_subject_owner_invitation_codes_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_owner_invitations" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "squad_owner_invitation_id" UUID NOT NULL,

    CONSTRAINT "email_subject_owner_invitations_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_password_reset_tokens" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "password_reset_token_id" UUID NOT NULL,

    CONSTRAINT "email_subject_password_reset_tokens_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_email_change_undo_tokens" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "email_change_undo_token_id" UUID NOT NULL,

    CONSTRAINT "email_subject_email_change_undo_tokens_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_years" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "championship_year" INTEGER NOT NULL,

    CONSTRAINT "email_subject_league_years_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contests" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contests_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_events" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_events_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_entries_limits" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "entries_per_contest" INTEGER NOT NULL,

    CONSTRAINT "email_subject_contest_entries_limits_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_resettles" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "background_job_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_resettles_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_entries" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "entry_id" UUID NOT NULL,

    CONSTRAINT "email_subject_entries_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_entry_submissions" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "entry_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_entry_submissions_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateIndex
CREATE INDEX "email_subject_league_invitation_codes_league_invitation_id_idx" ON "email_subject_league_invitation_codes"("league_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_invitation_codes_template_key_recipien_key" ON "email_subject_league_invitation_codes"("template_key", "recipient_key", "league_invitation_id", "invite_code");

-- CreateIndex
CREATE INDEX "email_subject_league_invitations_league_invitation_id_idx" ON "email_subject_league_invitations"("league_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_invitations_template_key_recipient_key_key" ON "email_subject_league_invitations"("template_key", "recipient_key", "league_invitation_id");

-- CreateIndex
CREATE INDEX "email_subject_owner_invitation_codes_squad_owner_invitation_idx" ON "email_subject_owner_invitation_codes"("squad_owner_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_owner_invitation_codes_template_key_recipient_key" ON "email_subject_owner_invitation_codes"("template_key", "recipient_key", "squad_owner_invitation_id", "invite_code");

-- CreateIndex
CREATE INDEX "email_subject_owner_invitations_squad_owner_invitation_id_idx" ON "email_subject_owner_invitations"("squad_owner_invitation_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_owner_invitations_template_key_recipient_key__key" ON "email_subject_owner_invitations"("template_key", "recipient_key", "squad_owner_invitation_id");

-- CreateIndex
CREATE INDEX "email_subject_password_reset_tokens_password_reset_token_id_idx" ON "email_subject_password_reset_tokens"("password_reset_token_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_password_reset_tokens_template_key_recipient__key" ON "email_subject_password_reset_tokens"("template_key", "recipient_key", "password_reset_token_id");

-- CreateIndex
CREATE INDEX "email_subject_email_change_undo_tokens_email_change_undo_to_idx" ON "email_subject_email_change_undo_tokens"("email_change_undo_token_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_email_change_undo_tokens_template_key_recipie_key" ON "email_subject_email_change_undo_tokens"("template_key", "recipient_key", "email_change_undo_token_id");

-- CreateIndex
CREATE INDEX "email_subject_league_years_league_id_idx" ON "email_subject_league_years"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_years_template_key_recipient_key_leagu_key" ON "email_subject_league_years"("template_key", "recipient_key", "league_id", "championship_year");

-- CreateIndex
CREATE INDEX "email_subject_contests_contest_id_idx" ON "email_subject_contests"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contests_template_key_recipient_key_contest_i_key" ON "email_subject_contests"("template_key", "recipient_key", "contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_events_contest_id_idx" ON "email_subject_contest_events"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_events_sport_event_id_idx" ON "email_subject_contest_events"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_events_template_key_recipient_key_con_key" ON "email_subject_contest_events"("template_key", "recipient_key", "contest_id", "sport_event_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_entries_limits_contest_id_idx" ON "email_subject_contest_entries_limits"("contest_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_entries_limits_template_key_recipient_key" ON "email_subject_contest_entries_limits"("template_key", "recipient_key", "contest_id", "entries_per_contest");

-- CreateIndex
CREATE INDEX "email_subject_contest_resettles_contest_id_idx" ON "email_subject_contest_resettles"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_resettles_background_job_id_idx" ON "email_subject_contest_resettles"("background_job_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_resettles_template_key_recipient_key__key" ON "email_subject_contest_resettles"("template_key", "recipient_key", "contest_id", "background_job_id");

-- CreateIndex
CREATE INDEX "email_subject_entries_entry_id_idx" ON "email_subject_entries"("entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_entries_template_key_recipient_key_entry_id_key" ON "email_subject_entries"("template_key", "recipient_key", "entry_id");

-- CreateIndex
CREATE INDEX "email_subject_entry_submissions_entry_id_idx" ON "email_subject_entry_submissions"("entry_id");

-- CreateIndex
CREATE INDEX "email_subject_entry_submissions_sport_event_id_idx" ON "email_subject_entry_submissions"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_entry_submissions_template_key_recipient_key__key" ON "email_subject_entry_submissions"("template_key", "recipient_key", "entry_id", "sport_event_id", "submitted_at");

-- CreateIndex
CREATE INDEX "email_messages_admin_copy_of_email_message_id_idx" ON "email_messages"("admin_copy_of_email_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_id_subject_kind_template_key_recipient_key_key" ON "email_messages"("id", "subject_kind", "template_key", "recipient_key");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_admin_copy_of_email_message_id_fkey" FOREIGN KEY ("admin_copy_of_email_message_id") REFERENCES "email_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitation_codes" ADD CONSTRAINT "email_subject_league_invitation_codes_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitation_codes" ADD CONSTRAINT "email_subject_league_invitation_codes_league_invitation_id_fkey" FOREIGN KEY ("league_invitation_id") REFERENCES "league_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitations" ADD CONSTRAINT "email_subject_league_invitations_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_invitations" ADD CONSTRAINT "email_subject_league_invitations_league_invitation_id_fkey" FOREIGN KEY ("league_invitation_id") REFERENCES "league_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitation_codes" ADD CONSTRAINT "email_subject_owner_invitation_codes_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitation_codes" ADD CONSTRAINT "email_subject_owner_invitation_codes_squad_owner_invitatio_fkey" FOREIGN KEY ("squad_owner_invitation_id") REFERENCES "squad_owner_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitations" ADD CONSTRAINT "email_subject_owner_invitations_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_owner_invitations" ADD CONSTRAINT "email_subject_owner_invitations_squad_owner_invitation_id_fkey" FOREIGN KEY ("squad_owner_invitation_id") REFERENCES "squad_owner_invitations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_password_reset_tokens" ADD CONSTRAINT "email_subject_password_reset_tokens_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_password_reset_tokens" ADD CONSTRAINT "email_subject_password_reset_tokens_password_reset_token_i_fkey" FOREIGN KEY ("password_reset_token_id") REFERENCES "password_reset_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_email_change_undo_tokens" ADD CONSTRAINT "email_subject_email_change_undo_tokens_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_email_change_undo_tokens" ADD CONSTRAINT "email_subject_email_change_undo_tokens_email_change_undo_t_fkey" FOREIGN KEY ("email_change_undo_token_id") REFERENCES "email_change_undo_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contests" ADD CONSTRAINT "email_subject_contests_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contests" ADD CONSTRAINT "email_subject_contests_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entries_limits" ADD CONSTRAINT "email_subject_contest_entries_limits_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_entries_limits" ADD CONSTRAINT "email_subject_contest_entries_limits_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_background_job_id_fkey" FOREIGN KEY ("background_job_id") REFERENCES "background_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entries" ADD CONSTRAINT "email_subject_entries_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entries" ADD CONSTRAINT "email_subject_entries_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "contest_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Each template is about its kinds only; NONE (no subject) is any email's, and a copy is always NONE.
ALTER TABLE "email_messages" ADD CONSTRAINT email_messages_subject_kind_check CHECK ("subject_kind" = 'NONE' OR ("template_key"::text, "subject_kind"::text) IN (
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
  ('CONTEST_STARTED_SUMMARY', 'CONTEST_EVENT'),
  ('CONTEST_EXPANDED', 'CONTEST_ENTRIES_LIMIT'),
  ('CONTEST_RESULTS_CORRECTED', 'CONTEST_RESETTLE')
));
ALTER TABLE "email_messages" ADD CONSTRAINT email_messages_admin_copy_subject_check CHECK ("admin_copy_of_email_message_id" IS NULL OR "subject_kind" = 'NONE');

-- Each subject table holds its one kind.
ALTER TABLE "email_subject_league_invitation_codes" ADD CONSTRAINT email_subject_league_invitation_codes_subject_kind_check CHECK ("subject_kind" = 'LEAGUE_INVITATION_CODE');
ALTER TABLE "email_subject_league_invitations" ADD CONSTRAINT email_subject_league_invitations_subject_kind_check CHECK ("subject_kind" = 'LEAGUE_INVITATION');
ALTER TABLE "email_subject_owner_invitation_codes" ADD CONSTRAINT email_subject_owner_invitation_codes_subject_kind_check CHECK ("subject_kind" = 'OWNER_INVITATION_CODE');
ALTER TABLE "email_subject_owner_invitations" ADD CONSTRAINT email_subject_owner_invitations_subject_kind_check CHECK ("subject_kind" = 'OWNER_INVITATION');
ALTER TABLE "email_subject_password_reset_tokens" ADD CONSTRAINT email_subject_password_reset_tokens_subject_kind_check CHECK ("subject_kind" = 'PASSWORD_RESET_TOKEN');
ALTER TABLE "email_subject_email_change_undo_tokens" ADD CONSTRAINT email_subject_email_change_undo_tokens_subject_kind_check CHECK ("subject_kind" = 'EMAIL_CHANGE_UNDO_TOKEN');
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT email_subject_league_years_subject_kind_check CHECK ("subject_kind" = 'LEAGUE_YEAR');
ALTER TABLE "email_subject_contests" ADD CONSTRAINT email_subject_contests_subject_kind_check CHECK ("subject_kind" = 'CONTEST');
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT email_subject_contest_events_subject_kind_check CHECK ("subject_kind" = 'CONTEST_EVENT');
ALTER TABLE "email_subject_contest_entries_limits" ADD CONSTRAINT email_subject_contest_entries_limits_subject_kind_check CHECK ("subject_kind" = 'CONTEST_ENTRIES_LIMIT');
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT email_subject_contest_resettles_subject_kind_check CHECK ("subject_kind" = 'CONTEST_RESETTLE');
ALTER TABLE "email_subject_entries" ADD CONSTRAINT email_subject_entries_subject_kind_check CHECK ("subject_kind" = 'ENTRY');
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT email_subject_entry_submissions_subject_kind_check CHECK ("subject_kind" = 'ENTRY_SUBMISSION');
