import type { Prisma } from '@prisma/client';
import { UserStatus } from '@poolmaster/shared/domain';

/**
 * Locks the active root admins' rows for the rest of the transaction and answers their ids
 * (#2474). Every write that can take a root admin out of ACTIVE or out of the role takes it first,
 * in id order, so two such writes never deadlock and the second waits for the first to commit.
 * Postgres then re-checks the WHERE against the committed rows, so the second writer sees the
 * root admins as they stand after the first.
 *
 * `FOR NO KEY UPDATE`, the strength `lockMemberRow` takes: a row that references the member (a
 * new refresh token) takes a key-share lock on it, which this does not block.
 */
export async function lockActiveRootAdmins(tx: Prisma.TransactionClient): Promise<string[]> {
  // poolmaster-allow-raw-sql: row locks (SELECT … FOR NO KEY UPDATE): Prisma has no row locks
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "users"
    WHERE is_root_admin = true AND status = ${UserStatus.ACTIVE}::"UserStatus"
    ORDER BY id
    FOR NO KEY UPDATE`;
  return rows.map((row) => row.id);
}
