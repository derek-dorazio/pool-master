import type { PrismaClient } from '@prisma/client';
import { PrismaLeagueJoinTransaction } from '../../../packages/core-api/src/adapters/prisma-league-join-transaction';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { memoizedRead, ReadMemoKey, runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { asPrismaClient } from '../../support/prisma-double';
import { rowLocksOver } from '../../support/lock-code';

// What a league join forgets of the request's remembered reads (#2405): memberships and teams
// always, the league only when the join created it, so accepting an invitation keeps the league
// the request already read. The statements themselves are pinned in request-read-once.integration.

function fakePrisma() {
  const leagueCreate = jest.fn(() => Promise.resolve({ id: 'league-new' }));
  const tx = { league: { create: leagueCreate } };
  const prisma = asPrismaClient({
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  });
  return { prisma, leagueCreate };
}

/** How many times `load` ran for `key` across a read before and a read after `between`. */
async function loadsAround(prisma: PrismaClient, key: string, between: () => Promise<unknown>): Promise<number> {
  const load = jest.fn(() => Promise.resolve({ id: key }));
  await runWithReadMemo(async () => {
    await memoizedRead(prisma, key, load);
    await between();
    await memoizedRead(prisma, key, load);
  });
  return load.mock.calls.length;
}

describe('PrismaLeagueJoinTransaction — the remembered reads a join forgets', () => {
  it('keeps the request\'s remembered league, and forgets its remembered membership, when the join creates no league', async () => {
    const { prisma } = fakePrisma();
    const joins = new PrismaLeagueJoinTransaction(prisma, new LeagueMembershipCache(0, () => new Date()), rowLocksOver(prisma));
    const join = () => joins.run(() => Promise.resolve());

    await expect(loadsAround(prisma, `${ReadMemoKey.league}league-1`, join)).resolves.toBe(1);
    await expect(loadsAround(prisma, `${ReadMemoKey.leagueMembership}league-1:user-1`, join)).resolves.toBe(2);
  });

  it('forgets the request\'s remembered leagues when the join creates one', async () => {
    const { prisma, leagueCreate } = fakePrisma();
    const joins = new PrismaLeagueJoinTransaction(prisma, new LeagueMembershipCache(0, () => new Date()), rowLocksOver(prisma));
    const createAndJoin = () => joins.run(async (repos) => {
      await repos.leagues.create({} as Parameters<typeof repos.leagues.create>[0]);
    }).catch(() => undefined);

    await expect(loadsAround(prisma, `${ReadMemoKey.league}league-1`, createAndJoin)).resolves.toBe(2);
    expect(leagueCreate).toHaveBeenCalled();
  });

  it('forgets the request\'s remembered leagues when a join that created one then fails', async () => {
    const { prisma } = fakePrisma();
    const joins = new PrismaLeagueJoinTransaction(prisma, new LeagueMembershipCache(0, () => new Date()), rowLocksOver(prisma));
    const failedCreate = () => joins.run(async (repos) => {
      await repos.leagues.create({} as Parameters<typeof repos.leagues.create>[0]).catch(() => undefined);
      throw new Error('team step failed');
    }).catch(() => undefined);

    await expect(loadsAround(prisma, `${ReadMemoKey.league}league-1`, failedCreate)).resolves.toBe(2);
  });
});
