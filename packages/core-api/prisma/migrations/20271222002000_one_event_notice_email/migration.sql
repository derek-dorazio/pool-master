-- "Coming up soon" and "Ready for contests" are one email, EVENT_NOTICE, told at two stages (#4562,
-- epic #4543). Its send-once subject names the stage, so a league is told of each once.

-- Each subject row takes its stage from the email it was, before the two emails' keys become one.
CREATE TYPE "PrismaEventNoticeStage" AS ENUM ('COMING_UP', 'READY');

ALTER TABLE "email_subject_league_slot_sets" ADD COLUMN "stage" "PrismaEventNoticeStage";
UPDATE "email_subject_league_slot_sets"
SET "stage" = CASE "template_key"::text WHEN 'EVENT_COMING_UP' THEN 'COMING_UP' ELSE 'READY' END::"PrismaEventNoticeStage";
ALTER TABLE "email_subject_league_slot_sets" ALTER COLUMN "stage" SET NOT NULL;

-- The old key goes first: a league told of one slot set at both stages has two rows that only the
-- stage tells apart once their emails share a key.
DROP INDEX "email_subject_league_slot_sets_template_key_recipient_key_l_key";
ALTER TABLE email_messages DROP CONSTRAINT email_messages_subject_kind_check;

-- PostgreSQL drops an enum value only by building the type again. Every table holding an email's key
-- changes type at once, so the subject tables' foreign keys to the email come off and go back as
-- they were. The type's values, the columns and the foreign keys are read from the database, not
-- listed here, so another change to the emails applies in either order.
DO $$
DECLARE
  labels text;
  drops text[];
  foreign_keys text[];
  key_columns text[];
  statement text;
BEGIN
  SELECT string_agg(quote_literal(CASE WHEN enumlabel = 'EVENT_COMING_UP' THEN 'EVENT_NOTICE' ELSE enumlabel END), ', ' ORDER BY enumsortorder)
    INTO labels
    FROM pg_enum
   WHERE enumtypid = '"PrismaEmailTemplateKey"'::regtype AND enumlabel <> 'EVENT_READY_FOR_CONTESTS';

  SELECT array_agg(format('%s DROP CONSTRAINT %I', conrelid::regclass, conname)),
         array_agg(format('%s ADD CONSTRAINT %I %s', conrelid::regclass, conname, pg_get_constraintdef(oid)))
    INTO drops, foreign_keys
    FROM pg_constraint
   WHERE contype = 'f' AND confrelid = 'email_messages'::regclass
     AND EXISTS (
       SELECT 1 FROM pg_attribute
        WHERE attrelid = conrelid AND attnum = ANY (conkey) AND atttypid = '"PrismaEmailTemplateKey"'::regtype
     );
  FOREACH statement IN ARRAY drops LOOP
    EXECUTE 'ALTER TABLE ' || statement;
  END LOOP;

  ALTER TYPE "PrismaEmailTemplateKey" RENAME TO "PrismaEmailTemplateKey_old";
  EXECUTE format('CREATE TYPE "PrismaEmailTemplateKey" AS ENUM (%s)', labels);

  SELECT array_agg(format(
           '%1$s ALTER COLUMN %2$I TYPE "PrismaEmailTemplateKey" USING (CASE WHEN %2$I::text IN (''EVENT_COMING_UP'', ''EVENT_READY_FOR_CONTESTS'') THEN ''EVENT_NOTICE'' ELSE %2$I::text END)::"PrismaEmailTemplateKey"',
           attrelid::regclass, attname))
    INTO key_columns
    FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid
   WHERE atttypid = '"PrismaEmailTemplateKey_old"'::regtype AND relkind = 'r' AND NOT attisdropped;
  FOREACH statement IN ARRAY key_columns LOOP
    EXECUTE 'ALTER TABLE ' || statement;
  END LOOP;
  DROP TYPE "PrismaEmailTemplateKey_old";

  FOREACH statement IN ARRAY foreign_keys LOOP
    EXECUTE 'ALTER TABLE ' || statement;
  END LOOP;
END $$;

CREATE UNIQUE INDEX "email_subject_league_slot_sets_template_key_recipient_key_l_key" ON "email_subject_league_slot_sets"("template_key", "recipient_key", "league_id", "stage", "season_slot_ids");

-- Only EVENT_NOTICE has a slot set subject, so the stage is there exactly for it. The check compares
-- text and, as before, leaves rows already stored alone.
ALTER TABLE email_messages ADD CONSTRAINT email_messages_subject_kind_check CHECK (((((subject_kind)::text = 'NONE'::text) AND (((template_key)::text = ANY (ARRAY['PASSWORD_CHANGED'::text, 'EMAIL_TEST'::text])) OR (admin_copy_of_email_message_id IS NOT NULL))) OR ((((template_key)::text = 'LEAGUE_MEMBER_INVITE'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION_CODE'::text)) OR (((template_key)::text = 'LEAGUE_JOIN_SUCCESS'::text) AND ((subject_kind)::text = 'LEAGUE_INVITATION'::text)) OR (((template_key)::text = 'SQUAD_OWNER_INVITE'::text) AND ((subject_kind)::text = 'OWNER_INVITATION_CODE'::text)) OR (((template_key)::text = 'SQUAD_OWNER_ADDED'::text) AND ((subject_kind)::text = 'OWNER_INVITATION'::text)) OR (((template_key)::text = 'PASSWORD_RESET'::text) AND ((subject_kind)::text = 'PASSWORD_RESET_TOKEN'::text)) OR (((template_key)::text = 'EMAIL_CHANGED'::text) AND ((subject_kind)::text = 'EMAIL_CHANGE_UNDO_TOKEN'::text)) OR (((template_key)::text = 'YEAR_IN_REVIEW'::text) AND ((subject_kind)::text = 'LEAGUE_YEAR'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_COMPLETED'::text) AND ((subject_kind)::text = 'ENTRY_SUBMISSION'::text)) OR (((template_key)::text = 'CONTEST_OPENED'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_RESULTS'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_NOT_OPEN'::text) AND ((subject_kind)::text = 'CONTEST'::text)) OR (((template_key)::text = 'CONTEST_STARTED_SUMMARY'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_EVENT'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_ROUND'::text)) OR (((template_key)::text = 'CONTEST_STANDINGS'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_EXPANDED'::text) AND ((subject_kind)::text = 'CONTEST_ENTRIES_LIMIT'::text)) OR (((template_key)::text = 'CONTEST_RESULTS_CORRECTED'::text) AND ((subject_kind)::text = 'CONTEST_RESETTLE'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_RESCHEDULED'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_START'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_TIEBREAKER_GAME'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT_COUNTDOWN'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_EVENT_COUNTDOWN'::text)) OR ((((template_key)::text = 'CONTEST_ENTRY_REMINDER'::text) AND ((subject_kind)::text = 'CONTEST_SLOT'::text)) OR (((template_key)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text) AND ((subject_kind)::text = 'CONTEST_ENTRY_REMINDER_SEND'::text))) OR (((template_key)::text = 'EVENT_NOTICE'::text) AND ((subject_kind)::text = 'LEAGUE_SLOT_SET'::text)) OR (((template_key)::text = 'EVENT_WEEKLY_DIGEST'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text)) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_MEMBERSHIP'::text)) OR (((template_key)::text = 'LEAGUE_MEMBER_JOINED'::text) AND ((subject_kind)::text = 'LEAGUE_DAY'::text)) OR (((template_key)::text = 'LEAGUE_PLAN_PREVIEW_ENDING'::text) AND ((subject_kind)::text = 'LEAGUE_PLAN_RENEWAL'::text)) OR (((template_key)::text = 'EVENT_STILL_DRAFT'::text) AND ((subject_kind)::text = 'EVENT_COUNTDOWN'::text)) OR (((template_key)::text = 'SLOT_RESETTLED_AUTOMATICALLY'::text) AND ((subject_kind)::text = 'SLOT_RESETTLE'::text)) OR (((template_key)::text = 'CONTEST_EVENT_CHANGED'::text) AND ((subject_kind)::text = 'CONTEST_LOCK_MOVED'::text))))) NOT VALID;

-- The two plan features are one, EMAIL_EVENT_NOTICES (#4543). A stored row is laid over the defaults key
-- by key and keeps the retired keys, so the plans start again from the defaults. EMAIL_CONFIG stays: its
-- one row also holds whether email is on and who may get it, and the retired switches in it are unread.
DELETE FROM platform_runtime_configs WHERE config_key = 'PLAN_CONFIG';
