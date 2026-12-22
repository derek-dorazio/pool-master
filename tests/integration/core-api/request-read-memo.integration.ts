import { randomUUID } from 'node:crypto';
import { LeagueMembershipStatus, LeaguePlan, LeagueRole, SquadStatus } from '@poolmaster/shared/domain';
import {
  PrismaChampionshipProfileRepository,
  PrismaLeagueCupSettingsTransaction,
  PrismaLeagueJoinTransaction,
  PrismaLeagueMembershipRepository,
  PrismaLeagueRepository,
  PrismaMembershipTransaction,
  PrismaPointsProfileRepository,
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
import { recordStatements, statementCounts } from '../statement-log';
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
  if (!isActive) await new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).inactivate(league.id);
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
      await leagues.replaceDetails(league.id, { name: 'Renamed League', description: league.description, iconKey: league.iconKey });
      await asWriteRoute(() => memberships.inactivate(membership));
      return {
        league: await leagues.findById(league.id),
        membership: await memberships.findByLeagueAndUser(league.id, user.id),
      };
    });

    expect(after.league?.name).toBe('Renamed League');
    expect(after.membership?.status).toBe(LeagueMembershipStatus.INACTIVE);
  });

  it('never answers a transaction\'s read from the request\'s memo', async () => {
    const { league, user } = await seedLeague();
    const prisma = getAppPrisma();
    const memberships = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    const inside = await runWithReadMemo(async () => {
      const before = await memberships.findByLeagueAndUser(league.id, user.id);
      return prisma.$transaction(async (tx) => {
        await tx.leagueMembership.update({ where: { leagueId_userId: { leagueId: league.id, userId: user.id } }, data: { role: LeagueRole.MEMBER } });
        const read = await new PrismaLeagueMembershipRepository(tx, leagueMembershipCache, rowLocksOver(tx)).findByLeagueAndUser(league.id, user.id);
        return { before, read };
      });
    });

    expect(inside.before?.role).toBe(LeagueRole.COMMISSIONER);
    expect(inside.read?.role).toBe(LeagueRole.MEMBER);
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
    const service = new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache, leagues, memberships, joins: new PrismaLeagueJoinTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())), users: new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())), pointsProfiles: new PrismaPointsProfileRepository(getAppPrisma()), championshipProfiles: new PrismaChampionshipProfileRepository(getAppPrisma()), cupSettings: new PrismaLeagueCupSettingsTransaction(getAppPrisma()), contests: integrationAdapters().contests });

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

  it('forgets a membership read during a membership transaction once the transaction commits', async () => {
    const { league, user, membership } = await seedLeague();
    const memberships = new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma()));

    const after = await runWithReadMemo(async () => {
      await new PrismaMembershipTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).run(async (repos) => {
        await repos.leagueMemberships.inactivate(membership);
        // Outside the transaction, so it sees the row as it was before the write.
        await memberships.findByLeagueAndUser(league.id, user.id);
      });
      return memberships.findByLeagueAndUser(league.id, user.id);
    });

    expect(after?.status).toBe(LeagueMembershipStatus.INACTIVE);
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
    expect(statementCounts(statements)).toEqual([['SELECT users', 2]]);
  });

  it('sees a user and a team renamed earlier in the same request through their repositories (#1355)', async () => {
    const { league, user } = await seedLeague();
    const squad = await seedSquad(league.id, user.id);
    const users = new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
    const squads = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const after = await runWithReadMemo(async () => {
      await users.findById(user.id);
      await squads.findById(squad.id);
      await users.editProfile(user.id, { email: user.email, firstName: 'Renamed', lastName: user.lastName });
      await squads.editDetails(squad.id, { name: 'Renamed Team' });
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

  it('forgets a team read during a membership transaction once the transaction commits (#1355)', async () => {
    const { league, user } = await seedLeague();
    const squad = await seedSquad(league.id, user.id);
    const squads = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const after = await runWithReadMemo(async () => {
      await new PrismaMembershipTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).run(async (repos) => {
        await repos.squads.inactivateIfOwnerless(squad.id);
        // Outside the transaction, so it sees the row as it was before the write.
        await squads.findById(squad.id);
      });
      return squads.findById(squad.id);
    });

    expect(after?.status).toBe(SquadStatus.INACTIVE);
  });
});
