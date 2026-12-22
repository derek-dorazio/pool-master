-- #3105 + #3189 (epics #3074, #3159): a passed lock is frozen since #3078, so no live contest
-- reopens and the "Event postponed, picks are open again" email (CONTEST_REOPENED) and its job
-- (CONTEST_REOPENED_EMAILS) have nothing left to tell. Their rows go before their enum values do:
-- there is no production, and QA keeps no email history worth holding (Derek, 12-15).
DELETE FROM "background_jobs" WHERE "type" = 'CONTEST_REOPENED_EMAILS';
DELETE FROM "email_messages" WHERE "template_key" = 'CONTEST_REOPENED';

-- AlterEnum: the values keep the order the database already holds them in (an ORDER BY on the
-- type reads it), less the retired one.
BEGIN;
CREATE TYPE "PrismaBackgroundJobType_new" AS ENUM ('SYNC_EVENT_FIELD', 'SYNC_EVENT_SCORES', 'CONTEST_STARTED_EMAILS', 'CONTEST_SETTLED_EMAILS', 'CONTEST_EVENT_CHANGED_EMAILS', 'SETTLE_GAME_CONTESTS', 'REBUILD_LEADERBOARDS', 'SYNC_LEAGUE_EVENTS', 'RELEASE_SPORT_EVENT', 'VALUE_SYNCED_FIELD', 'ACTIVATE_EVENT_CONTESTS', 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS', 'REFRESH_SLOT_TIEBREAKERS', 'SYNC_LEAGUE_ROSTER', 'CLOSE_LEAGUE_CHAMPIONSHIP_YEAR', 'YEAR_IN_REVIEW_EMAILS', 'SCORE_GAME_PLAYERS', 'SYNC_EVENT_BOX_SCORES', 'RATE_LEAGUE_PLAYERS', 'VOID_UNPLAYED_GAME_PICKS', 'BACKFILL_RATING_BOX_SCORES', 'SETTLE_SLOT_CONTESTS', 'SETTLE_CONTEST', 'RECHECK_EVENT_REMINDERS', 'RESETTLE_SLOT_CONTESTS', 'RESETTLE_CONTEST', 'CLOSE_RESETTLED_SLOT_FINDINGS', 'CONTEST_RESULTS_CORRECTED_EMAILS', 'BUILD_PLAYER_TIER_SETS', 'CROWN_DUE_CUPS', 'FLAG_CROWNED_CUP_CORRECTION', 'REMAP_PROVIDER', 'DRAW_SQUARES_BOARD', 'RECHECK_ALL_REMINDERS', 'REFRESH_SEASON_SLOT_DATES', 'SETTLE_GAME_CONTEST', 'DRAW_SWEEPSTAKES', 'CONTEST_ENTRY_REMINDERS', 'CHECK_CHAMPIONSHIP_YEAR', 'REOPEN_VOIDED_ENTRY_WEEKS', 'SWEEPSTAKES_DRAW_RECEIPTS', 'CHECK_PROVIDER_FINDINGS', 'LEAGUE_PLAN_PREVIEW_ENDING_EMAILS', 'LEAGUE_MEMBER_JOINED_EMAILS', 'LEAGUE_MEMBER_JOINED_EMAIL', 'LEAGUE_COMMISSIONER_NOTICES', 'SPORT_EVENT_LIVE_STANDINGS', 'CONTEST_LIVE_STANDINGS', 'SPORT_EVENT_STILL_DRAFT_EMAILS', 'REFRESH_EVENT_LOCKS', 'TELL_SETTLED_EVENT_START', 'MOVE_ENDED_PLANS_TO_FREE', 'CONTEST_STANDINGS_MOMENT', 'LEAGUE_COMMISSIONER_NOTICE');
ALTER TABLE "background_jobs" ALTER COLUMN "type" TYPE "PrismaBackgroundJobType_new" USING ("type"::text::"PrismaBackgroundJobType_new");
ALTER TYPE "PrismaBackgroundJobType" RENAME TO "PrismaBackgroundJobType_old";
ALTER TYPE "PrismaBackgroundJobType_new" RENAME TO "PrismaBackgroundJobType";
DROP TYPE "public"."PrismaBackgroundJobType_old";
COMMIT;

-- AlterEnum: the template key is in each email subject table's key to its email, so those foreign
-- keys and the email's subject check go while every column changes type, and come back as they were.
BEGIN;
ALTER TABLE "email_subject_contest_entries_limits" DROP CONSTRAINT "email_subject_contest_entries_limits_email_message_fkey";
ALTER TABLE "email_subject_contest_event_countdowns" DROP CONSTRAINT "email_subject_contest_event_countdowns_email_message_fkey";
ALTER TABLE "email_subject_contest_event_reschedules" DROP CONSTRAINT "email_subject_contest_event_reschedules_email_message_fkey";
ALTER TABLE "email_subject_contest_event_starts" DROP CONSTRAINT "email_subject_contest_event_starts_email_message_fkey";
ALTER TABLE "email_subject_contest_events" DROP CONSTRAINT "email_subject_contest_events_email_message_fkey";
ALTER TABLE "email_subject_contest_lock_moves" DROP CONSTRAINT "email_subject_contest_lock_moves_email_message_fkey";
ALTER TABLE "email_subject_contest_resettles" DROP CONSTRAINT "email_subject_contest_resettles_email_message_fkey";
ALTER TABLE "email_subject_contest_rounds" DROP CONSTRAINT "email_subject_contest_rounds_email_message_fkey";
ALTER TABLE "email_subject_contest_slot_countdowns" DROP CONSTRAINT "email_subject_contest_slot_countdowns_email_message_fkey";
ALTER TABLE "email_subject_contest_slots" DROP CONSTRAINT "email_subject_contest_slots_email_message_fkey";
ALTER TABLE "email_subject_contest_tiebreaker_games" DROP CONSTRAINT "email_subject_contest_tiebreaker_games_email_message_fkey";
ALTER TABLE "email_subject_contests" DROP CONSTRAINT "email_subject_contests_email_message_fkey";
ALTER TABLE "email_subject_email_change_undo_tokens" DROP CONSTRAINT "email_subject_email_change_undo_tokens_email_message_fkey";
ALTER TABLE "email_subject_entries" DROP CONSTRAINT "email_subject_entries_email_message_fkey";
ALTER TABLE "email_subject_entry_submissions" DROP CONSTRAINT "email_subject_entry_submissions_email_message_fkey";
ALTER TABLE "email_subject_event_countdowns" DROP CONSTRAINT "email_subject_event_countdowns_email_message_fkey";
ALTER TABLE "email_subject_league_days" DROP CONSTRAINT "email_subject_league_days_email_message_fkey";
ALTER TABLE "email_subject_league_invitation_codes" DROP CONSTRAINT "email_subject_league_invitation_codes_email_message_fkey";
ALTER TABLE "email_subject_league_invitations" DROP CONSTRAINT "email_subject_league_invitations_email_message_fkey";
ALTER TABLE "email_subject_league_memberships" DROP CONSTRAINT "email_subject_league_memberships_email_message_fkey";
ALTER TABLE "email_subject_league_plan_renewals" DROP CONSTRAINT "email_subject_league_plan_renewals_email_message_fkey";
ALTER TABLE "email_subject_league_slot_sets" DROP CONSTRAINT "email_subject_league_slot_sets_email_message_fkey";
ALTER TABLE "email_subject_league_years" DROP CONSTRAINT "email_subject_league_years_email_message_fkey";
ALTER TABLE "email_subject_owner_invitation_codes" DROP CONSTRAINT "email_subject_owner_invitation_codes_email_message_fkey";
ALTER TABLE "email_subject_owner_invitations" DROP CONSTRAINT "email_subject_owner_invitations_email_message_fkey";
ALTER TABLE "email_subject_password_reset_tokens" DROP CONSTRAINT "email_subject_password_reset_tokens_email_message_fkey";
ALTER TABLE "email_subject_slot_resettles" DROP CONSTRAINT "email_subject_slot_resettles_email_message_fkey";
ALTER TABLE "email_messages" DROP CONSTRAINT email_messages_subject_kind_check;
CREATE TYPE "PrismaEmailTemplateKey_new" AS ENUM ('LEAGUE_MEMBER_INVITE', 'LEAGUE_JOIN_SUCCESS', 'CONTEST_ENTRY_COMPLETED', 'CONTEST_STARTED_SUMMARY', 'PASSWORD_RESET', 'PASSWORD_CHANGED', 'CONTEST_ENTRY_REMINDER', 'CONTEST_OPENED', 'CONTEST_STANDINGS', 'CONTEST_RESULTS', 'CONTEST_EVENT_CHANGED', 'EVENT_COMING_UP', 'EVENT_READY_FOR_CONTESTS', 'CONTEST_NOT_OPEN', 'EVENT_STILL_DRAFT', 'SQUAD_OWNER_INVITE', 'SQUAD_OWNER_ADDED', 'EMAIL_TEST', 'YEAR_IN_REVIEW', 'EVENT_WEEKLY_DIGEST', 'LEAGUE_MEMBER_JOINED', 'CONTEST_EXPANDED', 'EMAIL_CHANGED', 'LEAGUE_PLAN_PREVIEW_ENDING', 'CONTEST_RESULTS_CORRECTED', 'SLOT_RESETTLED_AUTOMATICALLY');
ALTER TABLE "email_messages" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_entries_limits" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_event_countdowns" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_event_reschedules" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_event_starts" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_events" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_lock_moves" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_resettles" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_rounds" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_slot_countdowns" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_slots" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contest_tiebreaker_games" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_contests" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_email_change_undo_tokens" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_entries" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_entry_submissions" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_event_countdowns" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_days" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_invitation_codes" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_invitations" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_memberships" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_plan_renewals" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_slot_sets" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_league_years" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_owner_invitation_codes" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_owner_invitations" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_password_reset_tokens" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TABLE "email_subject_slot_resettles" ALTER COLUMN "template_key" TYPE "PrismaEmailTemplateKey_new" USING ("template_key"::text::"PrismaEmailTemplateKey_new");
ALTER TYPE "PrismaEmailTemplateKey" RENAME TO "PrismaEmailTemplateKey_old";
ALTER TYPE "PrismaEmailTemplateKey_new" RENAME TO "PrismaEmailTemplateKey";
DROP TYPE "public"."PrismaEmailTemplateKey_old";
ALTER TABLE "email_subject_contest_entries_limits" ADD CONSTRAINT "email_subject_contest_entries_limits_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_event_countdowns" ADD CONSTRAINT "email_subject_contest_event_countdowns_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_event_reschedules" ADD CONSTRAINT "email_subject_contest_event_reschedules_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_event_starts" ADD CONSTRAINT "email_subject_contest_event_starts_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_events" ADD CONSTRAINT "email_subject_contest_events_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_lock_moves" ADD CONSTRAINT "email_subject_contest_lock_moves_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_resettles" ADD CONSTRAINT "email_subject_contest_resettles_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_rounds" ADD CONSTRAINT "email_subject_contest_rounds_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_slot_countdowns" ADD CONSTRAINT "email_subject_contest_slot_countdowns_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_slots" ADD CONSTRAINT "email_subject_contest_slots_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contest_tiebreaker_games" ADD CONSTRAINT "email_subject_contest_tiebreaker_games_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_contests" ADD CONSTRAINT "email_subject_contests_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_email_change_undo_tokens" ADD CONSTRAINT "email_subject_email_change_undo_tokens_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_entries" ADD CONSTRAINT "email_subject_entries_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_entry_submissions" ADD CONSTRAINT "email_subject_entry_submissions_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_event_countdowns" ADD CONSTRAINT "email_subject_event_countdowns_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_days" ADD CONSTRAINT "email_subject_league_days_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_invitation_codes" ADD CONSTRAINT "email_subject_league_invitation_codes_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_invitations" ADD CONSTRAINT "email_subject_league_invitations_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_memberships" ADD CONSTRAINT "email_subject_league_memberships_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_plan_renewals" ADD CONSTRAINT "email_subject_league_plan_renewals_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_slot_sets" ADD CONSTRAINT "email_subject_league_slot_sets_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_league_years" ADD CONSTRAINT "email_subject_league_years_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_owner_invitation_codes" ADD CONSTRAINT "email_subject_owner_invitation_codes_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_owner_invitations" ADD CONSTRAINT "email_subject_owner_invitations_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_password_reset_tokens" ADD CONSTRAINT "email_subject_password_reset_tokens_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "email_subject_slot_resettles" ADD CONSTRAINT "email_subject_slot_resettles_email_message_fkey" FOREIGN KEY (email_message_id, subject_kind, template_key, recipient_key) REFERENCES email_messages(id, subject_kind, template_key, recipient_key) ON UPDATE CASCADE ON DELETE CASCADE;
-- Each template is about its kinds only, as before, less the retired email's (NOT VALID, as before).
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
COMMIT;
