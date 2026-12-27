/**
 * The client an adapter holds has no raw statements (#3154, rules/service-rules.md §5 *Prisma and
 * Persistence*): each case below is a call an adapter could try, and the compiler refuses it. The
 * cases are checked when the tests are type-checked (`npm run typecheck:tests`); removing a
 * `@ts-expect-error` line makes that check fail.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type { OwnedClient, RepositoryClient, RepositoryTransactionClient } from '../../../packages/core-api/src/core/repository-client';
import type { AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';

describe('RepositoryClient', () => {
  it('refuses at compile time each raw statement name on an adapter\'s client', () => {
    // @ts-expect-error An adapter reads through the query API or asks the lock code: no $queryRaw.
    const queryRaw: keyof RepositoryClient = '$queryRaw';
    // @ts-expect-error No $executeRaw.
    const executeRaw: keyof RepositoryClient = '$executeRaw';
    // @ts-expect-error No $queryRawUnsafe.
    const queryRawUnsafe: keyof RepositoryClient = '$queryRawUnsafe';
    // @ts-expect-error No $executeRawUnsafe.
    const executeRawUnsafe: keyof RepositoryClient = '$executeRawUnsafe';
    expect([queryRaw, executeRaw, queryRawUnsafe, executeRawUnsafe]).toHaveLength(4);
  });

  it('refuses at compile time $extends on an adapter\'s client, whose extended client would have the raw statements again', () => {
    // @ts-expect-error No $extends: only the holders of the full client extend it.
    const extend: keyof RepositoryClient = '$extends';
    expect(extend).toBe('$extends');
  });

  it('refuses at compile time each raw statement name inside a $transaction callback, where a lock used to be written', () => {
    const attempts = (client: RepositoryClient) => client.$transaction(async (tx) => {
      // @ts-expect-error The callback's transaction client has no $queryRaw either.
      const queryRaw: keyof typeof tx = '$queryRaw';
      // @ts-expect-error Nor $executeRaw.
      const executeRaw: keyof typeof tx = '$executeRaw';
      // @ts-expect-error Nor $queryRawUnsafe.
      const queryRawUnsafe: keyof typeof tx = '$queryRawUnsafe';
      // @ts-expect-error Nor $executeRawUnsafe.
      const executeRawUnsafe: keyof typeof tx = '$executeRawUnsafe';
      await tx.league.count();
      return [queryRaw, executeRaw, queryRawUnsafe, executeRawUnsafe];
    });
    expect(attempts).toHaveLength(1);
  });

  it('refuses at compile time a raw statement name on a transaction client handed to an adapter\'s helper', () => {
    // @ts-expect-error A helper typed by the adapter's transaction client has no $queryRaw.
    const queryRaw: keyof RepositoryTransactionClient = '$queryRaw';
    expect(queryRaw).toBe('$queryRaw');
  });

  it('refuses at compile time a plain Prisma client, which would let a write through outside a unit of work', () => {
    // @ts-expect-error Only the client `unitOfWorkClient` makes is the app's client.
    const unguarded = (plain: PrismaClient): RepositoryClient => plain;
    expect(unguarded).toBeInstanceOf(Function);
  });

  it('refuses at compile time a plain Prisma client as an owner\'s narrowed client too, and takes the app\'s full client with no cast', () => {
    // @ts-expect-error The narrowed client keeps the mark only `unitOfWorkClient` gives.
    const unguarded = (plain: PrismaClient): OwnedClient<'SportEvent'> => plain;
    const whole = (client: AppDatabase): OwnedClient<'SportEvent'> => client;
    expect([unguarded, whole]).toHaveLength(2);
  });

  it('takes the app\'s full client and a full transaction client with no cast, and keeps each query\'s result type in both $transaction forms', () => {
    const narrowed = (full: AppDatabase): RepositoryClient => full;
    const narrowedTransaction = (full: Prisma.TransactionClient): RepositoryTransactionClient => full;
    const batch = async (client: RepositoryClient): Promise<[number, { id: string } | null]> =>
      client.$transaction([client.league.count(), client.league.findFirst({ select: { id: true } })]);
    const callback = (client: RepositoryClient): Promise<number> => client.$transaction((tx) => tx.league.count());
    expect([narrowed, narrowedTransaction, batch, callback].map((each) => each.length)).toEqual([1, 1, 1, 1]);
  });
});
