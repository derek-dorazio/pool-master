/**
 * Every table as it stands: its row count and newest `updated_at`, or, for a table with no
 * `updated_at`, a hash of all its rows, so an update to a row there shows too. A refused call
 * leaves all of them as they were (#2817). Scaffolding only: no assertions here.
 */
import type { PrismaClient } from '@prisma/client';

/** Every table of the app, and whether it holds `updated_at`. */
export function appTables(prisma: PrismaClient): Promise<{ table_name: string; has_updated_at: boolean }[]> {
  return prisma.$queryRaw<{ table_name: string; has_updated_at: boolean }[]>`
    SELECT t.table_name, EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = t.table_name AND c.column_name = 'updated_at'
    ) AS has_updated_at
    FROM information_schema.tables t
    WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name <> '_prisma_migrations'
    ORDER BY t.table_name`;
}

/** The read of every table as it stands, by table name; ask it before and after the call under test. */
export async function tableSnapshots(prisma: PrismaClient): Promise<() => Promise<Record<string, string>>> {
  const sql = (await appTables(prisma)).map(({ table_name: table, has_updated_at: hasUpdatedAt }) =>
    `SELECT '${table}' AS name, count(*)::int AS rows, ${hasUpdatedAt ? 'max(updated_at)::text' : 'coalesce(sum(hashtext(row_data::text)::bigint), 0)::text'} AS updated FROM "${table}" row_data`).join(' UNION ALL ');
  return async () => {
    const rows = await prisma.$queryRawUnsafe<{ name: string; rows: number; updated: string | null }[]>(sql);
    return Object.fromEntries(rows.map(({ name, rows: count, updated }) => [name, `${String(count)} rows, ${updated ?? '-'}`]));
  };
}
