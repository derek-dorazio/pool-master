-- #882, #885: a pick'em or survivor week's standings email is about the contest slot that settled,
-- as an entry reminder for a slot opening already is. One subject shape (a contest and one of its
-- slots), so the kind and its table are named for the shape and shared by both templates.

ALTER TYPE "PrismaEmailSubjectKind" RENAME VALUE 'CONTEST_SLOT_OPENED' TO 'CONTEST_SLOT';

ALTER TABLE "email_subject_contest_slot_openings" RENAME TO "email_subject_contest_slots";
ALTER TABLE "email_subject_contest_slots" RENAME CONSTRAINT "email_subject_contest_slot_openings_pkey" TO "email_subject_contest_slots_pkey";
ALTER TABLE "email_subject_contest_slots" RENAME CONSTRAINT "email_subject_contest_slot_openings_email_message_fkey" TO "email_subject_contest_slots_email_message_fkey";
ALTER TABLE "email_subject_contest_slots" RENAME CONSTRAINT "email_subject_contest_slot_openings_contest_id_fkey" TO "email_subject_contest_slots_contest_id_fkey";
ALTER TABLE "email_subject_contest_slots" RENAME CONSTRAINT "email_subject_contest_slot_openings_contest_season_slot_id_fkey" TO "email_subject_contest_slots_contest_season_slot_id_fkey";
ALTER INDEX "email_subject_contest_slot_openings_contest_id_idx" RENAME TO "email_subject_contest_slots_contest_id_idx";
ALTER INDEX "email_subject_contest_slot_openings_contest_season_slot_id_idx" RENAME TO "email_subject_contest_slots_contest_season_slot_id_idx";
ALTER INDEX "email_subject_contest_slot_openings_template_key_recipient__key" RENAME TO "email_subject_contest_slots_template_key_recipient_key_cont_key";

-- The table holds its one kind, by its new name.
ALTER TABLE "email_subject_contest_slots" DROP CONSTRAINT email_subject_contest_slot_openings_subject_kind_check;
ALTER TABLE "email_subject_contest_slots" ADD CONSTRAINT email_subject_contest_slots_subject_kind_check CHECK ("subject_kind"::text = 'CONTEST_SLOT');

-- Each template is about its kinds only: the standings email may now be about a contest slot.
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
  ('EVENT_STILL_DRAFT', 'EVENT_COUNTDOWN')
)) NOT VALID;
