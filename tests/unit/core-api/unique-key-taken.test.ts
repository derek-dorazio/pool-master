/**
 * The one way a repository create names the unique index it lost to (#2869): a refusal by a
 * listed index becomes `UniqueKeyTakenError` with that index's key, and every other error goes on
 * as it was. Each repository's own indexes are proved against Postgres in
 * unique-key-taken-repositories.integration.ts.
 */
import { expect } from '@jest/globals';
import { Prisma } from '@prisma/client';
import {
  refusingTakenKeys,
  takenKeyOf,
  UniqueKey,
  type UniqueIndexKey,
} from '../../../packages/core-api/src/core/unique-key-taken';

const INDEXES: readonly UniqueIndexKey[] = [
  { columns: ['email'], key: UniqueKey.USER_EMAIL },
  { columns: ['league_id', 'user_id'], key: UniqueKey.LEAGUE_MEMBERSHIP },
];

const refusedBy = (target: unknown, code = 'P2002') =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code, clientVersion: 'test', meta: { target } });

const failing = (error: Error) => () => Promise.reject(error);

describe('refusingTakenKeys', () => {
  it('answers the write\'s own result when nothing refuses it', async () => {
    await expect(refusingTakenKeys(INDEXES, () => Promise.resolve('row'))).resolves.toBe('row');
  });

  it('throws UniqueKeyTakenError with the key of a one-column index that refused the write', async () => {
    const thrown = await refusingTakenKeys(INDEXES, failing(refusedBy(['email']))).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(takenKeyOf(thrown)).toBe(UniqueKey.USER_EMAIL);
  });

  it('matches a two-column index whatever order the refusal names its columns in', async () => {
    const thrown = await refusingTakenKeys(INDEXES, failing(refusedBy(['user_id', 'league_id']))).catch((error: unknown) => error);

    expect(takenKeyOf(thrown)).toBe(UniqueKey.LEAGUE_MEMBERSHIP);
  });

  it('lets a refusal by an index that is not listed go on as it was', async () => {
    const unlisted = refusedBy(['league_id']);

    await expect(refusingTakenKeys(INDEXES, failing(unlisted))).rejects.toBe(unlisted);
  });

  it('lets a refusal that names no columns go on as it was', async () => {
    const unnamed = refusedBy('users_email_key');

    await expect(refusingTakenKeys(INDEXES, failing(unnamed))).rejects.toBe(unnamed);
  });

  it('lets any other database error go on as it was', async () => {
    const missing = refusedBy(['email'], 'P2025');

    await expect(refusingTakenKeys(INDEXES, failing(missing))).rejects.toBe(missing);
  });
});

describe('takenKeyOf', () => {
  it('answers null for an error that is not a lost unique key', () => {
    expect(takenKeyOf(new Error('boom'))).toBeNull();
    expect(takenKeyOf(refusedBy(['email']))).toBeNull();
  });
});
