/**
 * The Customers page reader (#1882) against real Postgres: every league with its active
 * commissioners, active member count and open-or-live contest count, and every user with the
 * leagues they are an active member of. Each read is asserted on the rows this file seeds,
 * with a row the query must return and one it must leave out. No mocks.
 *
 * Both reads load a whole table on purpose and only the Customers grids call them, which declare it
 * on their routes (`readsWhole`, #2825). So each read runs on the app client inside
 * `indexCheck.readingWholeAs`, with its route's own declaration: the index check plans it, excuses
 * that table only, and fails the test if the read stops reading it whole.
 */
import { randomUUID } from 'node:crypto';
import { ContestStatus, LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { PrismaCustomerReader } from '../../../packages/core-api/src/adapters/prisma-customer-reader';
import { cleanupTestData, createTestUser, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { indexCheck } from '../index-check';
import { CUSTOMER_LEAGUES_READ_WHOLE, CUSTOMER_USERS_READ_WHOLE } from '../../../packages/core-api/src/modules/customers/customer-reads-whole';
import { anySeasonId } from '../../support/contest-rows';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league whose name sorts by `name`, with an active and a removed commissioner, a member and a removed member. */
async function seedLeague(name: string) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 6).toUpperCase();
  const commissioner = await createTestUser({ firstName: 'Ana', lastName: `Zed${suffix}` });
  const coCommissioner = await createTestUser({ firstName: 'Bo', lastName: `Abe${suffix}` });
  const formerCommissioner = await createTestUser({ firstName: 'Cy', lastName: `Former${suffix}` });
  const member = await createTestUser({ firstName: 'Di', lastName: `Member${suffix}` });
  const formerMember = await createTestUser({ firstName: 'Ed', lastName: `Gone${suffix}` });
  const league = await prisma.league.create({ data: { cupName: `${name} Cup`, leagueCode: `CR${suffix}`, name: `${name} ${suffix}` } });
  await prisma.leagueMembership.createMany({
    data: [
      { leagueId: league.id, userId: commissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
      { leagueId: league.id, userId: coCommissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
      { leagueId: league.id, userId: formerCommissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE },
      { leagueId: league.id, userId: member.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE },
      { leagueId: league.id, userId: formerMember.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.INACTIVE },
    ],
  });
  const sportLeagueSeasonId = await anySeasonId(prisma, 2026);
  await prisma.contest.createMany({
    data: [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE, ContestStatus.COMPLETED].map((status) => ({
      leagueId: league.id, sportLeagueSeasonId, championshipYear: 2026, name: `Contest ${status}`, status, contestType: 'TIERED' as const,
    })),
  });
  return { league, commissioner, coCommissioner, formerCommissioner, member, formerMember };
}

describe('PrismaCustomerReader.readLeagueFacts', () => {
  it('returns each league in name order with only its active commissioners by last name, its active member count and its open and live contests', async () => {
    const later = await seedLeague('Zulu Customers');
    const earlier = await seedLeague('Alpha Customers');

    const facts = await indexCheck.readingWholeAs(CUSTOMER_LEAGUES_READ_WHOLE, () => new PrismaCustomerReader(getAppPrisma()).readLeagueFacts());

    const ids = [earlier.league.id, later.league.id];
    expect(facts.leagues.filter((league) => ids.includes(league.id)).map((league) => league.id)).toEqual(ids);
    expect(facts.commissioners.filter((row) => row.leagueId === earlier.league.id).map((row) => row.userId)).toEqual([
      earlier.coCommissioner.user.id, earlier.commissioner.user.id,
    ]);
    expect(facts.commissioners.some((row) => row.userId === earlier.formerCommissioner.user.id)).toBe(false);
    // Two commissioners and a member are active; the removed commissioner and member are not counted.
    expect(facts.memberCounts.get(earlier.league.id)).toBe(3);
    // OPEN and ACTIVE count; DRAFT and COMPLETED do not.
    expect(facts.activeContestCounts.get(earlier.league.id)).toBe(2);
  });
});

describe('PrismaCustomerReader.readUsers', () => {
  it('returns each user with the leagues they are an active member of, in league name order, and leaves out a league they left', async () => {
    const zulu = await seedLeague('Zulu Users');
    const alpha = await seedLeague('Alpha Users');
    // The Zulu commissioner also joins Alpha, so they are an active member of both.
    await getPrisma().leagueMembership.create({
      data: { leagueId: alpha.league.id, userId: zulu.commissioner.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE },
    });

    const users = await indexCheck.readingWholeAs(CUSTOMER_USERS_READ_WHOLE, () => new PrismaCustomerReader(getAppPrisma()).readUsers());

    const both = users.find((user) => user.id === zulu.commissioner.user.id);
    expect(both).toMatchObject({ email: zulu.commissioner.user.email, firstName: 'Ana', isRootAdmin: false });
    expect(both?.joinedAt).toBeInstanceOf(Date);
    expect(both?.leagues.map((league) => league.id)).toEqual([alpha.league.id, zulu.league.id]);
    expect(users.find((user) => user.id === zulu.formerMember.user.id)?.leagues).toEqual([]);
    const ordered = users.filter((user) => [zulu.coCommissioner.user.id, zulu.commissioner.user.id].includes(user.id)).map((user) => user.id);
    // Last name order: Abe… before Zed….
    expect(ordered).toEqual([zulu.coCommissioner.user.id, zulu.commissioner.user.id]);
  });
});
