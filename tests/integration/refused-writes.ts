import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

export type RefusedWrite = 'INSERT' | 'UPDATE' | 'DELETE';

/**
 * Runs `work` while the database refuses every `write` to `table`: the second write of a
 * multi-step change fails, so a test can show the first one did not stick (#3005,
 * `rules/testing-rules.md` §3, the failing-second-write pattern). The refusal is a trigger the
 * test adds and drops, never anything in the app.
 */
export async function whileTableRefuses<T>(
  prisma: PrismaClient,
  table: string,
  write: RefusedWrite,
  work: () => Promise<T>,
  /** A trigger WHEN condition on OLD and NEW, to refuse only some writes (a column's change). */
  when?: string,
): Promise<T> {
  const name = `refuse_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'test refuses ${write} on ${table}';
    END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} BEFORE ${write} ON "${table}" FOR EACH ROW ${when === undefined ? '' : `WHEN (${when}) `}EXECUTE FUNCTION ${name}()`);
  try {
    return await work();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "${table}"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
  }
}
