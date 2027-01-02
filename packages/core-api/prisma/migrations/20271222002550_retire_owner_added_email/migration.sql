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
ALTER TYPE "PrismaEmailSubjectKind" RENAME TO "PrismaEmailSubjectKind_old";

-- Each new type is built from the values the old one holds, not from a list written here, so a
-- value another migration adds first is kept.
DO $$
DECLARE item record;
BEGIN
  FOR item IN
    SELECT replace(typ.typname, '_old', '') AS type_name, string_agg(quote_literal(val.enumlabel), ', ' ORDER BY val.enumsortorder) AS labels
    FROM pg_enum val
    JOIN pg_type typ ON typ.oid = val.enumtypid
    WHERE (typ.typname = 'PrismaEmailTemplateKey_old' AND val.enumlabel <> 'SQUAD_OWNER_ADDED')
       OR (typ.typname = 'PrismaEmailSubjectKind_old' AND val.enumlabel <> 'OWNER_INVITATION')
    GROUP BY typ.typname
  LOOP
    EXECUTE format('CREATE TYPE %I AS ENUM (%s)', item.type_name, item.labels);
  END LOOP;
END $$;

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

-- Every constraint as it was written, but the one that pairs a template with its subject kind: it
-- goes back without the retired pair, and with any pair another migration added first.
DO $$
DECLARE
  item record;
  retired_pair constant text := ' OR (((template_key)::text = ''SQUAD_OWNER_ADDED''::text) AND ((subject_kind)::text = ''OWNER_INVITATION''::text))';
  definition text;
BEGIN
  FOR item IN SELECT * FROM "email_key_constraints" ORDER BY contype, table_name, conname LOOP
    definition := item.definition;
    IF item.conname = 'email_messages_subject_kind_check' THEN
      definition := replace(definition, retired_pair, '');
    END IF;
    IF definition LIKE '%SQUAD_OWNER_ADDED%' OR definition LIKE '%''OWNER_INVITATION''%' THEN
      RAISE EXCEPTION 'Constraint % on % still names the retired email', item.conname, item.table_name;
    END IF;
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', item.table_name, item.conname, definition);
  END LOOP;
END $$;
