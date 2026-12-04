/**
 * #202, #2474 — the last-root-admin rule.
 *
 * Unit-tested here for each arithmetic case because the condition is "exactly one root admin
 * exists in the whole database". The race it guards against is proven against Postgres in
 * `tests/integration/core-api/last-root-admin-race.integration.ts`.
 */
import { expect } from '@jest/globals';
import type { Prisma } from '@prisma/client';
import { requireRootAdminLeft } from '../../../packages/core-api/src/modules/users/user-lifecycle';

/** A transaction whose root-admin lock answers these ids, as the Prisma lock query does. */
function txLocking(activeRootAdminIds: string[]) {
  const queryRaw = jest.fn(() => Promise.resolve(activeRootAdminIds.map((id) => ({ id }))));
  return { tx: { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient, queryRaw };
}

const REFUSAL = 'Promote another root admin first.';

describe('requireRootAdminLeft', () => {
  it('refuses with 409 ACCOUNT_LAST_ROOT_ADMIN an active root admin who is the only active one', async () => {
    const { tx } = txLocking(['admin-1']);

    await expect(requireRootAdminLeft(tx, { id: 'admin-1', isRootAdmin: true }, REFUSAL))
      .rejects.toMatchObject({ code: 'ACCOUNT_LAST_ROOT_ADMIN', statusCode: 409, message: REFUSAL });
  });

  it('lets an active root admin go while another active one remains', async () => {
    const { tx } = txLocking(['admin-1', 'admin-2']);

    await expect(requireRootAdminLeft(tx, { id: 'admin-1', isRootAdmin: true }, REFUSAL)).resolves.toBeUndefined();
  });

  it('lets an inactive root admin go while one active root admin remains', async () => {
    const { tx } = txLocking(['admin-2']);

    await expect(requireRootAdminLeft(tx, { id: 'admin-1', isRootAdmin: true }, REFUSAL)).resolves.toBeUndefined();
  });

  it('refuses an inactive root admin when no active root admin remains', async () => {
    const { tx } = txLocking([]);

    await expect(requireRootAdminLeft(tx, { id: 'admin-1', isRootAdmin: true }, REFUSAL))
      .rejects.toMatchObject({ code: 'ACCOUNT_LAST_ROOT_ADMIN' });
  });

  it('lets a non-root-admin go without taking the root admins\' lock', async () => {
    const { tx, queryRaw } = txLocking([]);

    // `isRootAdmin` is optional on the canonical User, so absent must read as "not one".
    await expect(requireRootAdminLeft(tx, { id: 'member-1' }, REFUSAL)).resolves.toBeUndefined();
    await expect(requireRootAdminLeft(tx, { id: 'member-1', isRootAdmin: false }, REFUSAL)).resolves.toBeUndefined();
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
