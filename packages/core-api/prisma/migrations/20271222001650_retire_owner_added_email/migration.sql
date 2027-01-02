-- The "you were added as a co-owner" email goes (#4627): a co-owner invitation is always accepted
-- through the emailed link, so nobody is added without accepting, and the email has no sender.
-- Its template key goes, and with it the OWNER_INVITATION subject kind and its table, which only
-- this email used.

-- The emails already sent under the retired template. Their subject rows and delivery events go with
-- them (ON DELETE CASCADE); the invitations themselves stay.
DELETE FROM "email_messages" WHERE "template_key"::text = 'SQUAD_OWNER_ADDED';

DROP TABLE "email_subject_owner_invitations";

-- Postgres cannot drop an enum value, so both types are made again without theirs. Each email
-- subject table holds both columns in a key to "email_messages" and checks its own kind, so those
-- constraints are taken down, as they are written now, and put back once the columns have moved.
CREATE TEMPORARY TABLE "email_key_constraints" ON COMMIT DROP AS
SELECT DISTINCT con.oid, con.conrelid::regclass::text AS table_name, con.conname, con.contype, pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
WHERE con.contype IN ('c', 'f')
  AND att.atttypid IN ('"PrismaEmailTemplateKey"'::regtype, '"PrismaEmailSubjectKind"'::regtype);

DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM "email_key_constraints" LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.table_name, item.conname);
  END LOOP;
END $$;

ALTER TYPE "PrismaEmailTemplateKey" RENAME TO "PrismaEmailTemplateKey_old";
CREATE TYPE "PrismaEmailTemplateKey" AS ENUM ('LEAGUE_MEMBER_INVITE', 'LEAGUE_JOIN_SUCCESS', 'CONTEST_ENTRY_COMPLETED', 'CONTEST_STARTED_SUMMARY', 'PASSWORD_RESET', 'PASSWORD_CHANGED', 'CONTEST_ENTRY_REMINDER', 'CONTEST_ENTRY_REMINDER_SEND', 'CONTEST_OPENED', 'CONTEST_STANDINGS', 'CONTEST_RESULTS', 'CONTEST_EVENT_CHANGED', 'EVENT_COMING_UP', 'EVENT_READY_FOR_CONTESTS', 'CONTEST_NOT_OPEN', 'EVENT_STILL_DRAFT', 'SQUAD_OWNER_INVITE', 'EMAIL_TEST', 'YEAR_IN_REVIEW', 'EVENT_WEEKLY_DIGEST', 'LEAGUE_MEMBER_JOINED', 'CONTEST_EXPANDED', 'EMAIL_CHANGED', 'LEAGUE_PLAN_PREVIEW_ENDING', 'CONTEST_RESULTS_CORRECTED', 'SLOT_RESETTLED_AUTOMATICALLY');
ALTER TYPE "PrismaEmailSubjectKind" RENAME TO "PrismaEmailSubjectKind_old";
CREATE TYPE "PrismaEmailSubjectKind" AS ENUM ('NONE', 'LEAGUE_INVITATION_CODE', 'LEAGUE_INVITATION', 'OWNER_INVITATION_CODE', 'PASSWORD_RESET_TOKEN', 'EMAIL_CHANGE_UNDO_TOKEN', 'LEAGUE_YEAR', 'CONTEST', 'CONTEST_EVENT', 'CONTEST_ENTRIES_LIMIT', 'CONTEST_RESETTLE', 'ENTRY', 'ENTRY_SUBMISSION', 'CONTEST_ROUND', 'CONTEST_EVENT_RESCHEDULED', 'CONTEST_EVENT_START', 'CONTEST_TIEBREAKER_GAME', 'CONTEST_SLOT_COUNTDOWN', 'CONTEST_EVENT_COUNTDOWN', 'CONTEST_SLOT', 'LEAGUE_SLOT_SET', 'LEAGUE_DAY', 'LEAGUE_MEMBERSHIP', 'LEAGUE_PLAN_RENEWAL', 'EVENT_COUNTDOWN', 'SLOT_RESETTLE', 'CONTEST_LOCK_MOVED', 'CONTEST_ENTRY_REMINDER_SEND');

DO $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT att.attrelid::regclass::text AS table_name, att.attname AS column_name, replace(typ.typname, '_old', '') AS type_name
    FROM pg_attribute att
    JOIN pg_type typ ON typ.oid = att.atttypid
    JOIN pg_class rel ON rel.oid = att.attrelid AND rel.relkind = 'r'
    WHERE typ.typname IN ('PrismaEmailTemplateKey_old', 'PrismaEmailSubjectKind_old') AND NOT att.attisdropped
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE %I USING (%I::text::%I)', item.table_name, item.column_name, item.type_name, item.column_name, item.type_name);
  END LOOP;
END $$;

DROP TYPE "PrismaEmailTemplateKey_old";
DROP TYPE "PrismaEmailSubjectKind_old";

-- Every constraint as it was, but the one that pairs a template with its subject kind, written out
-- below without the retired pair.
DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM "email_key_constraints" WHERE conname <> 'email_messages_subject_kind_check' ORDER BY contype, table_name, conname LOOP
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', item.table_name, item.conname, item.definition);
  END LOOP;
END $$;

ALTER TABLE email_messages ADD CONSTRAINT email_messages_subject_kind_check CHECK (((((subject_kind)::text = 'NONE'::text) AND (((template_key)::text = ANY (ARRAY['PASSWORD_CHANGED'::text, 'EMAIL_TEST'::text])) OR (admin_copy_of_email_message_id IS NOT NULL))) OR ((((template_key)::text = 'LEAGUE_MEMBER_INVITE'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION_CODE'::text)) OR (((template_key)::text = 'LEAGUE_JOIN_SUCCESS'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION'::text)) OR (((template_key)::text = 'SQUAD_OWNER_INVITE'::text) AND ((subject_kind)::text = 'OWNER_INVITATION_CODE'::text)) OR (((template_key)::text = 'PASSWORD_RESET'::text) AND ((subject_kind)::text = 'PASSWORD_RESET_TOKEN'::text)) OR (((template_key)::text = 'EMAIL_CHANGED'::text) AND ((subject_kind)::text = 'EMAIL_CHANGE_UNDO_TOKEN'::text)) OR (((template_key)::text = 'YEAR_IN_REVIEW'::text) AND ((subject_kind)::text = 'LEAGUE_YEAR'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY_SUBMISSION'::text)) OR (((template_key)::text = 'CONTEST_OPENED'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_RESULTS'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_NOT_OPEN'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_STARTED_SUMMARY'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_ROUND'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_EXPANDED'::text) AND ((subject_kind)::text = 'CONTEST_ENTRIES_LIMIT'::text)) OR (((template_key)::text = 'CONTEST_RESULTS_CORRECTED'::text) AND ((subject_kind)::text = 'CONTEST_RESETTLE'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_RESCHEDULED'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_START'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_TIEBREAKER_GAME'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT_COUNTDOWN'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_COUNTDOWN'::text)) OR ((((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text) AND ((subject_kind)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text))) OR (((template_key)::text = 'EVENT_COMING_UP'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text)) OR (((template_key)::text = 'EVENT_READY_FOR_CONTESTS'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text)) OR (((template_key)::text = 'EVENT_WEEKLY_DIGEST'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text)) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_MEMBERSHIP'::text)) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text)) OR (((template_key)::text = 'LEAGUE_PLAN_PREVIEW_ENDING'::text) AND ((subject_kind)::text = 'LEAGUE_PLAN_RENEWAL'::text)) OR (((template_key)::text = 'EVENT_STILL_DRAFT'::text) AND ((subject_kind)::text = 'EVENT_COUNTDOWN'::text)) OR (((template_key)::text = 'SLOT_RESETTLED_AUTOMATICALLY'::text) AND ((subject_kind)::text = 'SLOT_RESETTLE'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_LOCK_MOVED'::text))))) NOT VALID;
