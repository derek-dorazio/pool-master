/**
 * Each repository create that a service checks before it writes names the unique index it lost
 * to (#2869), so the service can answer a create sent twice at once with its typed refusal. Here
 * the second create meets the first one's row directly, against real Postgres; the routes' answers
 * are in double-submit-creates.integration.ts.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  LeagueIconKey,
  LeagueRole,
  TeamIconKey,
  UserStatus,
} from '@poolmaster/shared/domain';
import {
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaSquadMembershipRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { takenKeyOf, UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import {
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getAppPrisma, getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests, leagueMembershipCache, asWriteRoute, eachCallAsWriteRoute } from '../helpers';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The key the write lost to; fails the test when it succeeds. */
async function keyLostBy(write: () => Promise<unknown>) {
  const thrown = await write().then(() => { throw new Error('Expected the write to be refused'); }, (error: unknown) => error);
  return takenKeyOf(thrown);
}

const newUser = (email: string, username: string) => ({
  email, username, firstName: 'Taken', lastName: 'Key', status: UserStatus.ACTIVE, isRootAdmin: false,
});

/** A league with a commissioner of its own, made straight through the repositories. */
async function league() {
  // A league is made by the create-league write route (#3697).
  const leagues = eachCallAsWriteRoute(new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), ['create']);
  const { leagueCode } = buildCreateLeaguePayload('Taken Key League');
  const created = await leagues.create({ leagueCode, name: 'Taken Key League', iconKey: LeagueIconKey.TROPHY, cupName: 'Taken Key Cup' });
  const commissioner = await createTestUser({ displayName: 'Taken Commissioner' });
  // A membership write takes the league's lock, which holds only inside a unit of work (#3503).
  await asWriteRoute(() => new PrismaLeagueMembershipRepository(getPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).create({ leagueId: created.id, userId: commissioner.user.id, role: LeagueRole.COMMISSIONER, joinedAt: new Date() }));
  return { leagues, league: created, commissioner };
}

describe('a repository create that meets a held unique key', () => {
  it('PrismaUserRepository names USER_EMAIL for an address an account holds', async () => {
    const users = new PrismaUserRepository(getPrisma(), rowLocksOver(getAppPrisma()));
    const email = `taken-${randomUUID()}@integration.test`;
    await users.create(newUser(email, email));

    await expect(keyLostBy(() => users.create(newUser(email, `other-${randomUUID()}`)))).resolves.toBe(UniqueKey.USER_EMAIL);
  });

  it('PrismaUserRepository names USER_USERNAME for a username an account holds', async () => {
    const users = new PrismaUserRepository(getPrisma(), rowLocksOver(getAppPrisma()));
    const email = `taken-${randomUUID()}@integration.test`;
    await users.create(newUser(email, email));

    await expect(keyLostBy(() => users.create(newUser(`other-${randomUUID()}@integration.test`, email)))).resolves.toBe(UniqueKey.USER_USERNAME);
  });

  it('PrismaLeagueRepository names LEAGUE_CODE for a code a league holds', async () => {
    const { leagues, league: held } = await league();

    await expect(keyLostBy(() => leagues.create({ leagueCode: held.leagueCode, name: 'Second', iconKey: LeagueIconKey.TROPHY, cupName: 'Second Cup' })))
      .resolves.toBe(UniqueKey.LEAGUE_CODE);
  });

  it('PrismaLeagueMembershipRepository names LEAGUE_MEMBERSHIP for a person already in the league', async () => {
    const { league: held, commissioner } = await league();
    const memberships = new PrismaLeagueMembershipRepository(getPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    await expect(keyLostBy(() => asWriteRoute(() => memberships.create({ leagueId: held.id, userId: commissioner.user.id, role: LeagueRole.MEMBER, joinedAt: new Date() }))))
      .resolves.toBe(UniqueKey.LEAGUE_MEMBERSHIP);
  });

  it('PrismaSquadRepository names SQUAD_NAME for a name a team in the league holds', async () => {
    const { league: held, commissioner } = await league();
    const squads = new PrismaSquadRepository(getPrisma(), rowLocksOver(getAppPrisma()));
    const team = { leagueId: held.id, createdBy: commissioner.user.id, name: 'Held Name', iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD };
    await squads.create(team);

    await expect(keyLostBy(() => squads.create(team))).resolves.toBe(UniqueKey.SQUAD_NAME);
  });

  it('PrismaSquadMembershipRepository names SQUAD_MEMBERSHIP for a person with a team in the league, on another team or the same one', async () => {
    const { league: held, commissioner } = await league();
    const squads = new PrismaSquadRepository(getPrisma(), rowLocksOver(getAppPrisma()));
    const [first, second] = await Promise.all(['First Team', 'Second Team'].map((name) =>
      squads.create({ leagueId: held.id, createdBy: commissioner.user.id, name, iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD })));
    const seats = new PrismaSquadMembershipRepository(getPrisma(), rowLocksOver(getAppPrisma()));
    // In a unit of work, where the team's row lock the seat takes holds (#3024).
    const seat = (squadId: string) => asWriteRoute(() => seats.create({ squadId, leagueId: held.id, userId: commissioner.user.id, joinedAt: new Date() }));
    await seat(first.id);

    await expect(keyLostBy(() => seat(second.id))).resolves.toBe(UniqueKey.SQUAD_MEMBERSHIP);
    await expect(keyLostBy(() => seat(first.id))).resolves.toBe(UniqueKey.SQUAD_MEMBERSHIP);
  });
});
