import { randomUUID } from 'node:crypto';
import { LeagueMembershipStatus, LeaguePlan, LeagueRole } from '@poolmaster/shared/domain';
import {
  PrismaChampionshipProfileRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaPointsProfileRepository,
  PrismaSquadMembershipRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
} from '../../../packages/core-api/src/adapters';
import { LeagueService } from '../../../packages/core-api/src/modules/leagues/service';
import { type UserService } from '../../../packages/core-api/src/modules/users/user-service';
import { emailServiceInto } from '../../support/email-service';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  integrationAccountServices,
  leagueMembershipCache,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationAdapters,
  asWriteRoute,
} from '../helpers';
import { expectCountsWithin, recordStatements, statementCounts } from '../statement-log';
import { rowLocksOver } from '../../support/lock-code';

// The request read memo against Postgres (#1176, #1355): within one request the league, a member's
// membership, a user and a team are read once and shared, a write through the repository is seen
// by the next read, and a transaction's own client always reads the database.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

async function seedLeague(isActive = true) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const { user } = await createTestUser({ displayName: `Memo ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Memo Cup', leagueCode: `MEMO${suffix}`, name: `Memo ${suffix}` } });
  // Inactivated through its owner's move, as a league is (testing-rules §1B).
  if (!isActive) await asWriteRoute(() => new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).inactivate(league.id));
  const membership = await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
  });
  return { league, user, membership };
}

async function seedSquad(leagueId: string, createdBy: string) {
  return getPrisma().squad.create({ data: { leagueId, createdBy, name: `Memo Team ${randomUUID().slice(0, 8)}`, iconKey: 'CAPTAIN_SMILE_FIELD' } });
}

function userService(users: PrismaUserRepository): UserService {
  return integrationAccountServices(getAppPrisma(), { users, email: emailServiceInto(), appBaseUrl: 'https://app.example.test' }).userService;
}

describe('request read memo with the Prisma repositories (#1176)', () => {
  it('reads the league and the membership once per request, and afresh in the next request', async () => {
    const { league, user } = await seedLeague();
    const leagues = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const memberships = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    const first = await runWithReadMemo(async () => ({
      league: [await leagues.findById(league.id), await leagues.findById(league.id)],
      membership: [await memberships.findByLeagueAndUser(league.id, user.id), await memberships.findByLeagueAndUser(league.id, user.id)],
    }));
    const next = await runWithReadMemo(() => leagues.findById(league.id));

    expect(first.league[1]).toBe(first.league[0]);
    expect(first.membership[1]).toBe(first.membership[0]);
    expect(next).not.toBe(first.league[0]);
    expect(next).toEqual(first.league[0]);
  });

  it('sees a write made earlier in the same request through the repository', async () => {
    const { league, user, membership } = await seedLeague();
    const leagues = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const memberships = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    const after = await runWithReadMemo(async () => {
      await leagues.findById(league.id);
      await memberships.findByLeagueAndUser(league.id, user.id);
      await asWriteRoute(() => leagues.replaceDetails(league.id, { name: 'Renamed League', description: league.description, iconKey: league.iconKey }));
      await asWriteRoute(() => memberships.inactivate(membership));
      return {
        league: await leagues.findById(league.id),
        membership: await memberships.findByLeagueAndUser(league.id, user.id),
      };
    });

    expect(after.league?.name).toBe('Renamed League');
    expect(after.membership?.status).toBe(LeagueMembershipStatus.INACTIVE);
  });

  it('sees a plan change made earlier in the same request', async () => {
    const { league, user } = await seedLeague();
    const leagues = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const after = await runWithReadMemo(async () => {
      const before = await leagues.findById(league.id);
      await leagues.changePlan(league.id, { fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.PRO, changedById: user.id });
      return { before, after: await leagues.findById(league.id) };
    });

    expect(after.before?.plan).toBe(LeaguePlan.PREMIUM);
    expect(after.after?.plan).toBe(LeaguePlan.PRO);
  });

  it('reads no league and no membership after the request deletes the league', async () => {
    const { league, user } = await seedLeague(false);
    const leagues = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const memberships = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));
    const service = new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache, leagues, memberships, squads: new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), squadMemberships: new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), users: new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), pointsProfiles: new PrismaPointsProfileRepository(getAppPrisma()), championshipProfiles: new PrismaChampionshipProfileRepository(getAppPrisma()), contests: integrationAdapters().contests });

    const after = await runWithReadMemo(async () => {
      await leagues.findById(league.id);
      await memberships.findByLeagueAndUser(league.id, user.id);
      await asWriteRoute(() => service.deleteInactiveLeague(league.id, league.leagueCode));
      return {
        league: await leagues.findById(league.id),
        membership: await memberships.findByLeagueAndUser(league.id, user.id),
      };
    });

    expect(after).toEqual({ league: null, membership: null });
  });

  it('reads a team afresh after taking the league\'s membership lock, seeing a change another request committed while this one waited', async () => {
    const { league, user } = await seedLeague();
    const squad = await seedSquad(league.id, user.id);
    const squads = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const memberships = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    const names = await runWithReadMemo(() => asWriteRoute(async () => {
      const before = await squads.findById(squad.id);
      // Another request, on its own connection, renames the team before this one holds the lock.
      await getPrisma().squad.update({ where: { id: squad.id }, data: { name: 'Renamed Meanwhile' } });
      const remembered = await squads.findById(squad.id);
      await memberships.lockLeague(league.id);
      return [before?.name, remembered?.name, (await squads.findById(squad.id))?.name];
    }));

    expect(names).toEqual([squad.name, squad.name, 'Renamed Meanwhile']);
  });

  it('reads a user and a team once per request (#1355)', async () => {
    const { league, user } = await seedLeague();
    const squad = await seedSquad(league.id, user.id);
    const users = new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const squads = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const first = await runWithReadMemo(async () => ({
      user: [await users.findById(user.id), await users.findById(user.id)],
      squad: [await squads.findById(squad.id), await squads.findById(squad.id)],
    }));

    expect(first.user[0]?.id).toBe(user.id);
    expect(first.user[1]).toBe(first.user[0]);
    expect(first.squad[0]?.id).toBe(squad.id);
    expect(first.squad[1]).toBe(first.squad[0]);
  });

  it('answers a batch of users from the request\'s memo where it can, reading only the users not yet read', async () => {
    const { user: caller } = await createTestUser({ displayName: 'Memo Caller' });
    const { user: other } = await createTestUser({ displayName: 'Memo Other' });
    const users = new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const { result, statements } = await recordStatements(() => runWithReadMemo(async () => {
      const first = await users.findById(caller.id);
      const callerOnly = await users.findByIds([caller.id]);
      const both = await users.findByIds([other.id, caller.id]);
      return { first, callerOnly, both };
    }));

    expect(result.callerOnly).toEqual([result.first]);
    expect(result.both.map((row) => row.id)).toEqual([other.id, caller.id]);
    expectCountsWithin(statementCounts(statements), [['SELECT users', 2]]);
  });

  it('sees a user and a team renamed earlier in the same request through their repositories (#1355)', async () => {
    const { league, user } = await seedLeague();
    const squad = await seedSquad(league.id, user.id);
    const users = new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const squads = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const after = await runWithReadMemo(async () => {
      await users.findById(user.id);
      await squads.findById(squad.id);
      await asWriteRoute(() => users.editProfile(user.id, { email: user.email, firstName: 'Renamed', lastName: user.lastName }));
      await asWriteRoute(() => squads.editDetails(squad.id, { name: 'Renamed Team' }));
      return { user: await users.findById(user.id), squad: await squads.findById(squad.id) };
    });

    expect(after.user?.firstName).toBe('Renamed');
    expect(after.squad?.name).toBe('Renamed Team');
  });

  it('answers an account set inactive as inactive when the same request read it before the change (#1355)', async () => {
    const { user } = await seedLeague();
    const { user: admin } = await createTestUser({ isRootAdmin: true });
    const users = new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const disabled = await runWithReadMemo(async () => {
      await users.findById(user.id);
      return asWriteRoute(() => userService(users).setStatus({ userId: admin.id, isRootAdmin: true }, user.id, 'INACTIVE'));
    });

    expect(disabled.status).toBe('INACTIVE');
  });
});
