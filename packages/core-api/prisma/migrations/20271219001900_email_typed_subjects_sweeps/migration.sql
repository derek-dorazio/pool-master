-- #2418 part 2: the sweeps' emails record typed subjects too (standings, entry reminders, event
-- changes and reopens, slot sets, the digest and joins, plan renewals, draft events), so every
-- template is typed. The built idempotency key, the sweeps' notice subject and the #1735 columns
-- go: the reschedule reads move onto the subject tables. Emails recorded before keep no subject
-- (QA is reset at its rebuild and there is no production), so a sweep may send one test notice
-- again on QA.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_ROUND';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_EVENT_RESCHEDULED';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_EVENT_START';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_TIEBREAKER_GAME';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_SLOT_COUNTDOWN';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_EVENT_COUNTDOWN';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'CONTEST_SLOT_OPENED';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'LEAGUE_SLOT_SET';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'LEAGUE_DAY';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'LEAGUE_MEMBERSHIP';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'LEAGUE_PLAN_RENEWAL';
ALTER TYPE "PrismaEmailSubjectKind" ADD VALUE 'EVENT_COUNTDOWN';

-- DropForeignKey
ALTER TABLE "email_messages" DROP CONSTRAINT "email_messages_admin_copy_of_email_message_id_fkey";

-- DropForeignKey
ALTER TABLE "email_messages" DROP CONSTRAINT "email_messages_sport_event_id_fkey";

-- DropIndex
DROP INDEX "email_messages_idempotency_key_key";

-- DropIndex
DROP INDEX "email_messages_sport_event_id_event_change_kind_created_at_idx";

-- DropIndex
DROP INDEX "email_messages_template_key_notice_about_league_id_idx";

-- AlterTable
ALTER TABLE "email_messages" DROP COLUMN "event_change_kind",
DROP COLUMN "event_starts_at",
DROP COLUMN "idempotency_key",
DROP COLUMN "notice_about",
DROP COLUMN "sport_event_id";

-- DropEnum
DROP TYPE "PrismaContestEventChangeKind";

-- CreateTable
CREATE TABLE "email_subject_contest_rounds" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_round_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_rounds_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_event_reschedules" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "previous_start" TIMESTAMPTZ NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_subject_contest_event_reschedules_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_event_starts" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_contest_event_starts_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_tiebreaker_games" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "season_slot_id" UUID NOT NULL,
    "sport_event_round_match_game_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_tiebreaker_games_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_slot_countdowns" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,
    "hours_before" INTEGER NOT NULL,

    CONSTRAINT "email_subject_contest_slot_countdowns_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_event_countdowns" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "hours_before" INTEGER NOT NULL,

    CONSTRAINT "email_subject_contest_event_countdowns_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_contest_slot_openings" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "contest_id" UUID NOT NULL,
    "contest_season_slot_id" UUID NOT NULL,

    CONSTRAINT "email_subject_contest_slot_openings_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_slot_sets" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "season_slot_ids" UUID[],

    CONSTRAINT "email_subject_league_slot_sets_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_days" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "email_subject_league_days_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_memberships" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_membership_id" UUID NOT NULL,
    "joined_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "email_subject_league_memberships_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_league_plan_renewals" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "league_id" UUID NOT NULL,
    "renews_at" TIMESTAMPTZ NOT NULL,
    "reminder_days" INTEGER NOT NULL,

    CONSTRAINT "email_subject_league_plan_renewals_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateTable
CREATE TABLE "email_subject_event_countdowns" (
    "email_message_id" UUID NOT NULL,
    "subject_kind" "PrismaEmailSubjectKind" NOT NULL,
    "template_key" "PrismaEmailTemplateKey" NOT NULL,
    "recipient_key" VARCHAR(255) NOT NULL,
    "sport_event_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "days_left" INTEGER NOT NULL,

    CONSTRAINT "email_subject_event_countdowns_pkey" PRIMARY KEY ("email_message_id")
);

-- CreateIndex
CREATE INDEX "email_subject_contest_rounds_contest_id_idx" ON "email_subject_contest_rounds"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_rounds_sport_event_round_id_idx" ON "email_subject_contest_rounds"("sport_event_round_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_rounds_template_key_recipient_key_con_key" ON "email_subject_contest_rounds"("template_key", "recipient_key", "contest_id", "sport_event_round_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_reschedules_contest_id_idx" ON "email_subject_contest_event_reschedules"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_reschedules_sport_event_id_crea_idx" ON "email_subject_contest_event_reschedules"("sport_event_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_event_reschedules_template_key_recipi_key" ON "email_subject_contest_event_reschedules"("template_key", "recipient_key", "contest_id", "sport_event_id", "previous_start", "starts_at");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_starts_contest_id_idx" ON "email_subject_contest_event_starts"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_starts_sport_event_id_idx" ON "email_subject_contest_event_starts"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_event_starts_template_key_recipient_k_key" ON "email_subject_contest_event_starts"("template_key", "recipient_key", "contest_id", "sport_event_id", "starts_at");

-- CreateIndex
CREATE INDEX "email_subject_contest_tiebreaker_games_contest_id_idx" ON "email_subject_contest_tiebreaker_games"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_tiebreaker_games_season_slot_id_idx" ON "email_subject_contest_tiebreaker_games"("season_slot_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_tiebreaker_games_sport_event_round_ma_idx" ON "email_subject_contest_tiebreaker_games"("sport_event_round_match_game_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_tiebreaker_games_template_key_recipie_key" ON "email_subject_contest_tiebreaker_games"("template_key", "recipient_key", "contest_id", "season_slot_id", "sport_event_round_match_game_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_slot_countdowns_contest_id_idx" ON "email_subject_contest_slot_countdowns"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_slot_countdowns_contest_season_slot_i_idx" ON "email_subject_contest_slot_countdowns"("contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_slot_countdowns_template_key_recipien_key" ON "email_subject_contest_slot_countdowns"("template_key", "recipient_key", "contest_id", "contest_season_slot_id", "hours_before");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_countdowns_contest_id_idx" ON "email_subject_contest_event_countdowns"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_event_countdowns_sport_event_id_idx" ON "email_subject_contest_event_countdowns"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_event_countdowns_template_key_recipie_key" ON "email_subject_contest_event_countdowns"("template_key", "recipient_key", "contest_id", "sport_event_id", "hours_before");

-- CreateIndex
CREATE INDEX "email_subject_contest_slot_openings_contest_id_idx" ON "email_subject_contest_slot_openings"("contest_id");

-- CreateIndex
CREATE INDEX "email_subject_contest_slot_openings_contest_season_slot_id_idx" ON "email_subject_contest_slot_openings"("contest_season_slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_contest_slot_openings_template_key_recipient__key" ON "email_subject_contest_slot_openings"("template_key", "recipient_key", "contest_id", "contest_season_slot_id");

-- CreateIndex
CREATE INDEX "email_subject_league_slot_sets_league_id_idx" ON "email_subject_league_slot_sets"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_slot_sets_template_key_recipient_key_l_key" ON "email_subject_league_slot_sets"("template_key", "recipient_key", "league_id", "season_slot_ids");

-- CreateIndex
CREATE INDEX "email_subject_league_days_league_id_idx" ON "email_subject_league_days"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_days_template_key_recipient_key_league_key" ON "email_subject_league_days"("template_key", "recipient_key", "league_id", "day");

-- CreateIndex
CREATE INDEX "email_subject_league_memberships_league_membership_id_idx" ON "email_subject_league_memberships"("league_membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_memberships_template_key_recipient_key_key" ON "email_subject_league_memberships"("template_key", "recipient_key", "league_membership_id", "joined_at");

-- CreateIndex
CREATE INDEX "email_subject_league_plan_renewals_league_id_idx" ON "email_subject_league_plan_renewals"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_league_plan_renewals_template_key_recipient_k_key" ON "email_subject_league_plan_renewals"("template_key", "recipient_key", "league_id", "renews_at", "reminder_days");

-- CreateIndex
CREATE INDEX "email_subject_event_countdowns_sport_event_id_idx" ON "email_subject_event_countdowns"("sport_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_subject_event_countdowns_template_key_recipient_key_s_key" ON "email_subject_event_countdowns"("template_key", "recipient_key", "sport_event_id", "starts_at", "days_left");

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_admin_copy_of_email_message_id_fkey" FOREIGN KEY ("admin_copy_of_email_message_id") REFERENCES "email_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_sport_event_round_id_fkey" FOREIGN KEY ("sport_event_round_id") REFERENCES "sport_event_rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_season_slot_id_fkey" FOREIGN KEY ("season_slot_id") REFERENCES "sport_league_season_competition_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_sport_event_round_m_fkey" FOREIGN KEY ("sport_event_round_match_game_id") REFERENCES "sport_event_round_match_games"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_contest_season_slot__fkey" FOREIGN KEY ("contest_season_slot_id") REFERENCES "contest_season_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_openings" ADD CONSTRAINT "email_subject_contest_slot_openings_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_openings" ADD CONSTRAINT "email_subject_contest_slot_openings_contest_id_fkey" FOREIGN KEY ("contest_id") REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_contest_slot_openings" ADD CONSTRAINT "email_subject_contest_slot_openings_contest_season_slot_id_fkey" FOREIGN KEY ("contest_season_slot_id") REFERENCES "contest_season_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT "email_subject_league_slot_sets_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT "email_subject_league_slot_sets_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_days" ADD CONSTRAINT "email_subject_league_days_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_days" ADD CONSTRAINT "email_subject_league_days_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_memberships" ADD CONSTRAINT "email_subject_league_memberships_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_memberships" ADD CONSTRAINT "email_subject_league_memberships_league_membership_id_fkey" FOREIGN KEY ("league_membership_id") REFERENCES "league_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_plan_renewals" ADD CONSTRAINT "email_subject_league_plan_renewals_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_league_plan_renewals" ADD CONSTRAINT "email_subject_league_plan_renewals_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_event_countdowns" ADD CONSTRAINT "email_subject_event_countdowns_email_message_fkey" FOREIGN KEY ("email_message_id", "subject_kind", "template_key", "recipient_key") REFERENCES "email_messages"("id", "subject_kind", "template_key", "recipient_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_subject_event_countdowns" ADD CONSTRAINT "email_subject_event_countdowns_sport_event_id_fkey" FOREIGN KEY ("sport_event_id") REFERENCES "sport_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Each template is about its kinds only. NONE (no subject) is only an email nothing repeats: a
-- password changed notice, a test email, or a root admin's copy. Emails recorded before the
-- subjects were typed are all NONE, so the rule holds from now on (NOT VALID) and the 30-day
-- purge clears the rest. The kinds are compared as text: the values added above cannot be used
-- as the enum until this migration commits.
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
  ('CONTEST_EXPANDED', 'CONTEST_ENTRIES_LIMIT'),
  ('CONTEST_RESULTS_CORRECTED', 'CONTEST_RESETTLE'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_EVENT_RESCHEDULED'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_EVENT_START'),
  ('CONTEST_EVENT_CHANGED', 'CONTEST_TIEBREAKER_GAME'),
  ('CONTEST_REOPENED', 'CONTEST_EVENT_START'),
  ('CONTEST_ENTRY_REMINDER', 'CONTEST_SLOT_COUNTDOWN'),
  ('CONTEST_ENTRY_REMINDER', 'CONTEST_EVENT_COUNTDOWN'),
  ('CONTEST_ENTRY_REMINDER', 'CONTEST_SLOT_OPENED'),
  ('EVENT_COMING_UP', 'LEAGUE_SLOT_SET'),
  ('EVENT_READY_FOR_CONTESTS', 'LEAGUE_SLOT_SET'),
  ('EVENT_WEEKLY_DIGEST', 'LEAGUE_DAY'),
  ('LEAGUE_MEMBER_JOINED', 'LEAGUE_MEMBERSHIP'),
  ('LEAGUE_MEMBER_JOINED', 'LEAGUE_DAY'),
  ('LEAGUE_PLAN_PREVIEW_ENDING', 'LEAGUE_PLAN_RENEWAL'),
  ('EVENT_STILL_DRAFT', 'EVENT_COUNTDOWN')
)) NOT VALID;

-- Each subject table holds its one kind.
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT email_subject_contest_rounds_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_ROUND');
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT email_subject_contest_event_reschedules_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_EVENT_RESCHEDULED');
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT email_subject_contest_event_starts_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_EVENT_START');
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT email_subject_contest_tiebreaker_games_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_TIEBREAKER_GAME');
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT email_subject_contest_slot_countdowns_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_SLOT_COUNTDOWN');
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT email_subject_contest_event_countdowns_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_EVENT_COUNTDOWN');
ALTER TABLE "email_subject_contest_slot_openings" ADD CONSTRAINT email_subject_contest_slot_openings_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_SLOT_OPENED');
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT email_subject_league_slot_sets_subject_kind_check CHECK ("subject_kind"::text = 'LEAGUE_SLOT_SET');
ALTER TABLE "email_subject_league_days" ADD CONSTRAINT email_subject_league_days_subject_kind_check CHECK ("subject_kind"::text = 'LEAGUE_DAY');
ALTER TABLE "email_subject_league_memberships" ADD CONSTRAINT email_subject_league_memberships_subject_kind_check CHECK ("subject_kind"::text = 'LEAGUE_MEMBERSHIP');
ALTER TABLE "email_subject_league_plan_renewals" ADD CONSTRAINT email_subject_league_plan_renewals_subject_kind_check CHECK ("subject_kind"::text = 'LEAGUE_PLAN_RENEWAL');
ALTER TABLE "email_subject_event_countdowns" ADD CONSTRAINT email_subject_event_countdowns_subject_kind_check CHECK ("subject_kind"::text = 'EVENT_COUNTDOWN');

-- A slot set is never empty: `emailSlotSet` builds it sorted and without repeats.
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT email_subject_league_slot_sets_season_slot_ids_check CHECK ("season_slot_ids" IS NOT NULL AND cardinality("season_slot_ids") > 0 AND array_position("season_slot_ids", NULL) IS NULL);
