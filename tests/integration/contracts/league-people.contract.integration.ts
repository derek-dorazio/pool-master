/**
 * The league people's contract: users, leagues, league and squad memberships, squads and both
 * invitation kinds, the same cases against their Prisma adapters and the in-memory league world
 * the membership and invitation service tests use (rules/testing-rules.md §2 *In-memory fakes*).
 * Rows are written through the ports' own creates, so both targets are seeded by the same code.
 * Reads that span every league (plan sweeps, recent joiners) are asserted on this case's rows only.
 */
import { randomUUID } from 'node:crypto';
import type {
  LeagueInvitationRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import { LeagueStatus,
  InvitationStatus,
  InviteType,
  LeagueIconKey,
  LeagueMembershipStatus,
  LeaguePlan,
  LeagueRole,
  SquadMembershipStatus,
  SquadStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
  UserStatus,
  type League,
  type LeagueMembership,
  type Squad,
  type User,
} from '@poolmaster/shared/domain';
import { inMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { takenKeyOf, UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { asWriteRouteCalls, cleanupTestData, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { describeRepositoryContract } from '../repository-contract';
import { expectDefined } from '../../support/expect-defined';

export interface LeaguePeople {
  users: UserRepository;
  leagues: LeagueRepository;
  memberships: LeagueMembershipRepository;
  squads: SquadRepository;
  squadMemberships: SquadMembershipRepository;
  leagueInvitations: LeagueInvitationRepository;
  ownerInvitations: SquadOwnerInvitationRepository;
  /** Sets a league's plan and renewal as billing and the plan moves leave them; `update` writes neither. */
  setPlan(leagueId: string, plan: LeaguePlan, planRenewsAt: Date): Promise<void>;
  /** Closes a person's account, as the account's own status move leaves it. */
  closeAccount(userId: string): Promise<void>;
}

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const JOINED = new Date('2026-09-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const day = (n: number) => new Date(JOINED.getTime() + n * DAY);
/** A pause long enough that the next row's createdAt is later on both targets. */
const tick = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const tag = () => randomUUID().slice(0, 8);

function user(w: LeaguePeople, name: Partial<Pick<User, 'firstName' | 'lastName' | 'email' | 'username'>> = {}): Promise<User> {
  const suffix = tag();
  return w.users.create({
    email: `contract-${suffix}@integration.test`,
    username: `contract-${suffix}`,
    firstName: 'Contract',
    lastName: `Person ${suffix}`,
    ...name,
  });
}

/** Creates the league ACTIVE, as every league is created; `status: INACTIVE` then inactivates it through the repository's own move. */
async function league(w: LeaguePeople, { status, ...overrides }: Partial<Pick<League, 'name' | 'status'>> = {}): Promise<League> {
  const suffix = tag();
  const created = await w.leagues.create({
    leagueCode: `CT${suffix.toUpperCase()}`,
    name: `Contract League ${suffix}`,
    iconKey: LeagueIconKey.GOLF_FLAG,
    cupName: `Contract Cup ${suffix}`,
    ...overrides,
  });
  return status === LeagueStatus.INACTIVE ? expectDefined(await w.leagues.inactivate(created.id)) : created;
}

/** Joins the member ACTIVE, as every membership is created; `status: INACTIVE` then removes them through the repository's own move. */
async function join(w: LeaguePeople, inLeague: League, who: User, { status, ...overrides }: Partial<Pick<LeagueMembership, 'role' | 'status' | 'joinedAt'>> = {}): Promise<LeagueMembership> {
  const created = await w.memberships.create({ leagueId: inLeague.id, userId: who.id, role: LeagueRole.MEMBER, joinedAt: JOINED, ...overrides });
  return status === LeagueMembershipStatus.INACTIVE ? expectDefined(await w.memberships.inactivate(created), 'removed membership') : created;
}

/** A league with a commissioner, a member, and the people an email to them must leave out: one removed from it, one whose account is closed, a closed commissioner, and one of another league. */
async function toldLeague(w: LeaguePeople) {
  const home = await league(w);
  const named = await user(w, { lastName: 'Able' });
  const boss = await user(w, { lastName: 'Boss' });
  const unnamed = await user(w, { lastName: 'Unnamed' });
  const [removed, closed, closedBoss, elsewhere] = [await user(w), await user(w), await user(w), await user(w)];
  await join(w, home, boss, { role: LeagueRole.COMMISSIONER });
  for (const member of [named, unnamed, closed]) await join(w, home, member);
  await join(w, home, removed, { status: LeagueMembershipStatus.INACTIVE });
  await join(w, home, closedBoss, { role: LeagueRole.COMMISSIONER });
  await join(w, await league(w), elsewhere, { role: LeagueRole.COMMISSIONER });
  await w.closeAccount(closed.id);
  await w.closeAccount(closedBoss.id);
  return { home, named, boss, unnamed, gone: [removed, closed, closedBoss, elsewhere] };
}

/** Creates the squad ACTIVE, as every squad is created; `status: INACTIVE` then ends it, ownerless, through the repository's own move. */
async function squad(w: LeaguePeople, inLeague: League, owner: User, { status, ...overrides }: Partial<Pick<Squad, 'name' | 'status'>> = {}): Promise<Squad> {
  const created = await w.squads.create({ leagueId: inLeague.id, createdBy: owner.id, name: `Squad ${tag()}`, iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD, ...overrides });
  if (status !== SquadStatus.INACTIVE) return created;
  expect(await w.squads.inactivateIfOwnerless(created.id)).toBe(true);
  return expectDefined(await w.squads.findById(created.id), 'inactive squad');
}

/** Seats the owner ACTIVE, as every seat is created; `status: INACTIVE` then ends it through the repository's own move. */
async function seat(w: LeaguePeople, onSquad: Squad, who: User, { status, ...overrides }: { status?: SquadMembershipStatus; joinedAt?: Date } = {}) {
  const { seat: created } = await w.squadMemberships.create({ squadId: onSquad.id, leagueId: onSquad.leagueId, userId: who.id, joinedAt: JOINED, ...overrides });
  return status === SquadMembershipStatus.INACTIVE ? expectDefined((await w.squadMemberships.inactivate(created)).seat, 'ended seat') : created;
}

/** Creates the invitation PENDING; `status: ACCEPTED` then takes its one use through the repository, and REVOKED revokes it. */
async function leagueInvite(w: LeaguePeople, inLeague: League, { status, ...overrides }: { email?: string; status?: InvitationStatus; maxUses?: number; currentUses?: number } = {}) {
  const created = await w.leagueInvitations.create({
    leagueId: inLeague.id,
    inviteCode: `CTI${tag().toUpperCase()}`,
    inviteType: overrides.email === undefined ? InviteType.LINK : InviteType.EMAIL,
    maxUses: 1,
    currentUses: 0,
    invitedBy: null,
    ...overrides,
  });
  if (status === InvitationStatus.ACCEPTED) return expectDefined(await w.leagueInvitations.recordUse(created, null), 'accepted invitation');
  if (status === InvitationStatus.REVOKED) return expectDefined(await w.leagueInvitations.revokePending(created.id), 'revoked invitation');
  return created;
}

async function ownerInvite(w: LeaguePeople, onSquad: Squad, email: string, status: SquadOwnerInvitationStatus = SquadOwnerInvitationStatus.PENDING) {
  // An invitation is created PENDING; a revoked or an accepted one is made by moving a pending one.
  const created = await w.ownerInvitations.create({ leagueId: onSquad.leagueId, squadId: onSquad.id, email, inviteCode: `CTO${tag().toUpperCase()}`, invitedBy: null });
  if (status === SquadOwnerInvitationStatus.REVOKED) return expectDefined(await w.ownerInvitations.revokePending(created.id), 'revoked owner invitation');
  if (status === SquadOwnerInvitationStatus.ACCEPTED) return expectDefined(await w.ownerInvitations.acceptPending(created.id, { acceptedBy: (await user(w)).id, acceptedAt: JOINED }), 'accepted owner invitation');
  return created;
}

const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);

export function postgresLeaguePeople(): LeaguePeople {
  const prisma = getAppPrisma();
  return {
    users: asWriteRouteCalls(integrationAdapters(prisma).users),
    leagues: asWriteRouteCalls(integrationAdapters(prisma).leagues),
    // Their writes take the league's membership lock, which holds only inside a unit of work (#3503).
    memberships: asWriteRouteCalls(integrationAdapters(prisma).leagueMemberships),
    // Their writes take the team's row lock, which holds only inside a unit of work (#3024).
    squads: asWriteRouteCalls(integrationAdapters(prisma).squads),
    squadMemberships: asWriteRouteCalls(integrationAdapters(prisma).squadMemberships),
    leagueInvitations: asWriteRouteCalls(integrationAdapters(prisma).leagueInvitations),
    ownerInvitations: asWriteRouteCalls(integrationAdapters(prisma).squadOwnerInvitations),
    setPlan: async (leagueId, plan, planRenewsAt) => {
      await getPrisma().league.update({ where: { id: leagueId }, data: { plan, planRenewsAt } });
    },
    closeAccount: async (userId) => {
      await getPrisma().user.update({ where: { id: userId }, data: { status: UserStatus.INACTIVE } });
    },
  };
}

describeRepositoryContract<LeaguePeople>(
  'League people',
  {
    postgres: postgresLeaguePeople,
    inMemory: () => {
      const world = inMemoryLeagueWorld();
      return {
        users: world.users,
        leagues: world.leagues,
        memberships: world.memberships,
        squads: world.squads,
        squadMemberships: world.squadMemberships,
        leagueInvitations: world.leagueInvitations,
        ownerInvitations: world.ownerInvitations,
        setPlan: async (leagueId, plan, planRenewsAt) => {
          world.tables.leagues.patch(leagueId, { plan, planRenewsAt });
        },
        closeAccount: async (userId) => {
          world.tables.users.patch(userId, { status: UserStatus.INACTIVE });
        },
      };
    },
  },
  (world) => {
    describe('UserRepository.findByEmail', () => {
      it('answers the user with that email, and null for an email nobody holds', async () => {
        const w = world();
        const ann = await user(w);
        await user(w);
        expect((await w.users.findByEmail(ann.email))?.id).toBe(ann.id);
        expect(await w.users.findByEmail(`nobody-${tag()}@integration.test`)).toBeNull();
      });
    });

    describe('UserRepository.findByIds', () => {
      it('answers the users asked for only, and none for an id nobody has', async () => {
        const w = world();
        const [ann, ben] = [await user(w), await user(w)];
        await user(w);
        expect(ids(await w.users.findByIds([ann.id, ben.id, randomUUID()])).sort()).toEqual(ids([ann, ben]).sort());
        expect(await w.users.findByIds([])).toEqual([]);
      });
    });

    describe('UserRepository.findActiveByLeague', () => {
      it('answers the league\'s active members by last then first name, not a removed member or another league\'s', async () => {
        const w = world();
        const home = await league(w);
        const away = await league(w);
        const zed = await user(w, { firstName: 'Ann', lastName: 'Zed' });
        const bea = await user(w, { firstName: 'Bea', lastName: 'Able' });
        const amy = await user(w, { firstName: 'Amy', lastName: 'Able' });
        const removed = await user(w);
        const elsewhere = await user(w);
        for (const member of [zed, bea, amy]) await join(w, home, member);
        await join(w, home, removed, { status: LeagueMembershipStatus.INACTIVE });
        await join(w, away, elsewhere);
        expect(ids(await w.users.findActiveByLeague(home.id))).toEqual([amy.id, bea.id, zed.id]);
      });
    });

    describe('UserRepository.findActiveCommissioners', () => {
      it('answers the league\'s active commissioners with an open account by name, not a member, a removed or closed commissioner, or another league\'s', async () => {
        const w = world();
        const { home, boss } = await toldLeague(w);
        const first = await user(w, { lastName: 'Able' });
        await join(w, home, first, { role: LeagueRole.COMMISSIONER });
        await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE });
        expect(ids(await w.users.findActiveCommissioners(home.id))).toEqual([first.id, boss.id]);
      });
    });

    describe('UserRepository.findActiveCommissionersAnd', () => {
      it('answers the league\'s active commissioners and the named active members once each by name, not another member, a removed one, a closed account or a person of another league', async () => {
        const w = world();
        const { home, boss, named, gone } = await toldLeague(w);
        expect(ids(await w.users.findActiveCommissionersAnd(home.id, ids([boss, named, ...gone])))).toEqual([named.id, boss.id]);
        expect(ids(await w.users.findActiveCommissionersAnd(home.id, []))).toEqual([boss.id]);
      });
    });

    describe('UserRepository.findActiveMembersAmong', () => {
      it('answers only the named people who are active members with an open account, by name, and no commissioner who is not named', async () => {
        const w = world();
        const { home, boss, named, unnamed, gone } = await toldLeague(w);
        expect(ids(await w.users.findActiveMembersAmong(home.id, ids([named, ...gone])))).toEqual([named.id]);
        expect(ids(await w.users.findActiveMembersAmong(home.id, ids([unnamed, boss, named])))).toEqual(ids([named, boss, unnamed]));
        expect(await w.users.findActiveMembersAmong(home.id, [])).toEqual([]);
      });
    });

    describe('LeagueRepository.findByCode', () => {
      it('answers the league with that code, and null for a code no league has', async () => {
        const w = world();
        const mine = await league(w);
        await league(w);
        expect((await w.leagues.findByCode(mine.leagueCode))?.id).toBe(mine.id);
        expect(await w.leagues.findByCode(`NONE${tag().toUpperCase()}`)).toBeNull();
      });
    });

    describe('LeagueRepository.findByUser', () => {
      it('answers the leagues the user is an active member of, newest first, not one they left', async () => {
        const w = world();
        const who = await user(w);
        const older = await league(w);
        await tick();
        const newer = await league(w);
        const left = await league(w);
        const notMine = await league(w);
        await join(w, older, who);
        await join(w, newer, who);
        await join(w, left, who, { status: LeagueMembershipStatus.INACTIVE });
        await join(w, notMine, await user(w));
        expect(ids(await w.leagues.findByUser(who.id))).toEqual([newer.id, older.id]);
      });
    });

    describe('LeagueRepository.replaceDetails', () => {
      it('replaces that league\'s name, description and icon only, keeping its cup name and plan', async () => {
        const w = world();
        const mine = await league(w);
        const other = await league(w);
        const updated = await w.leagues.replaceDetails(mine.id, { name: 'Renamed', description: null, iconKey: mine.iconKey });
        expect([updated.name, updated.cupName, updated.plan]).toEqual(['Renamed', mine.cupName, mine.plan]);
        expect((await w.leagues.findById(other.id))?.name).toBe(other.name);
      });
    });

    describe('LeagueRepository.replaceCupSettings', () => {
      it('replaces that league\'s cup name and Hall of Lame switch only, keeping its name and its profiles as given', async () => {
        const w = world();
        const mine = await league(w);
        const other = await league(w);
        const updated = await w.leagues.replaceCupSettings(mine.id, {
          cupName: 'Renamed Cup',
          platformPointsProfileId: mine.platformPointsProfileId,
          platformChampionshipProfileId: mine.platformChampionshipProfileId,
          hallOfLameVisible: !mine.hallOfLameVisible,
        });
        expect([updated.cupName, updated.hallOfLameVisible, updated.name, updated.platformPointsProfileId])
          .toEqual(['Renamed Cup', !mine.hallOfLameVisible, mine.name, mine.platformPointsProfileId]);
        const untouched = await w.leagues.findById(other.id);
        expect([untouched?.cupName, untouched?.hallOfLameVisible]).toEqual([other.cupName, other.hallOfLameVisible]);
      });
    });

    describe('LeagueRepository.inactivate', () => {
      it('makes that league inactive only', async () => {
        const w = world();
        const mine = await league(w);
        const other = await league(w);
        expect((await w.leagues.inactivate(mine.id))?.status).toBe(LeagueStatus.INACTIVE);
        expect((await w.leagues.findById(other.id))?.status).toBe(LeagueStatus.ACTIVE);
      });

      it('answers null and writes nothing for a league that is already inactive', async () => {
        const w = world();
        const mine = await league(w, { status: LeagueStatus.INACTIVE });
        await expect(w.leagues.inactivate(mine.id)).resolves.toBeNull();
        expect((await w.leagues.findById(mine.id))?.status).toBe(LeagueStatus.INACTIVE);
      });
    });

    describe('LeagueRepository.activate', () => {
      it('makes that inactive league active again only', async () => {
        const w = world();
        const mine = await league(w, { status: LeagueStatus.INACTIVE });
        const other = await league(w, { status: LeagueStatus.INACTIVE });
        expect((await w.leagues.activate(mine.id))?.status).toBe(LeagueStatus.ACTIVE);
        expect((await w.leagues.findById(other.id))?.status).toBe(LeagueStatus.INACTIVE);
      });

      it('answers null and writes nothing for a league that is already active', async () => {
        const w = world();
        const mine = await league(w);
        await expect(w.leagues.activate(mine.id)).resolves.toBeNull();
        expect((await w.leagues.findById(mine.id))?.status).toBe(LeagueStatus.ACTIVE);
      });
    });

    describe('LeagueRepository.changePlan', () => {
      it('[leaves-others] moves the plan only while it is still the plan the change was made from, leaving another league\'s', async () => {
        const w = world();
        const by = await user(w);
        const mine = await league(w);
        const other = await league(w);
        const changed = await w.leagues.changePlan(mine.id, { fromPlan: mine.plan, toPlan: LeaguePlan.FREE, changedById: by.id });
        expect(changed?.plan).toBe(LeaguePlan.FREE);
        expect(await w.leagues.changePlan(mine.id, { fromPlan: mine.plan, toPlan: LeaguePlan.PRO, changedById: by.id })).toBeNull();
        expect((await w.leagues.findById(other.id))?.plan).toBe(other.plan);
      });
    });

    describe('LeagueRepository.extendPlanRenewal', () => {
      it('moves the renewal to a later date, keeps a later stored one, and restores a lower plan to the gift plan', async () => {
        const w = world();
        const by = await user(w);
        const mine = await league(w);
        await w.setPlan(mine.id, LeaguePlan.FREE, day(10));
        const moved = await w.leagues.extendPlanRenewal(mine.id, { renewsAt: day(20), changedById: by.id, giftPlan: LeaguePlan.PREMIUM });
        expect([moved?.plan, moved?.planRenewsAt]).toEqual([LeaguePlan.PREMIUM, day(20)]);
        const kept = await w.leagues.extendPlanRenewal(mine.id, { renewsAt: day(15), changedById: by.id, giftPlan: LeaguePlan.PREMIUM });
        expect([kept?.plan, kept?.planRenewsAt]).toEqual([LeaguePlan.PREMIUM, day(20)]);
        expect(await w.leagues.extendPlanRenewal(randomUUID(), { renewsAt: day(30), changedById: by.id, giftPlan: LeaguePlan.PREMIUM })).toBeNull();
      });
    });

    describe('LeagueRepository.extendRunningPlanRenewals', () => {
      it('[leaves-others] moves only the gift plan\'s leagues still running and renewing before the new date', async () => {
        const w = world();
        const by = await user(w);
        const running = await league(w);
        const ended = await league(w);
        const already = await league(w);
        const otherPlan = await league(w);
        await w.setPlan(running.id, LeaguePlan.PLATINUM, day(10));
        await w.setPlan(ended.id, LeaguePlan.PLATINUM, day(1));
        await w.setPlan(already.id, LeaguePlan.PLATINUM, day(40));
        await w.setPlan(otherPlan.id, LeaguePlan.PRO, day(10));
        await w.leagues.extendRunningPlanRenewals({ renewsAt: day(30), now: day(5), changedById: by.id, giftPlan: LeaguePlan.PLATINUM });
        const renews = async (id: string) => (await w.leagues.findById(id))?.planRenewsAt;
        expect([await renews(running.id), await renews(ended.id), await renews(already.id), await renews(otherPlan.id)])
          .toEqual([day(30), day(1), day(40), day(10)]);
      });
    });

    describe('LeagueRepository.findPlansEndingBetween', () => {
      it('answers the active paid leagues renewing in the window, soonest first; findWithPlanEndingBetween answers the one league asked about when it is one of them', async () => {
        const w = world();
        const late = await league(w);
        const soon = await league(w);
        const free = await league(w);
        const closed = await league(w, { status: LeagueStatus.INACTIVE });
        const outside = await league(w);
        await w.setPlan(late.id, LeaguePlan.PRO, day(8));
        await w.setPlan(soon.id, LeaguePlan.PREMIUM, day(6));
        await w.setPlan(free.id, LeaguePlan.FREE, day(7));
        await w.setPlan(closed.id, LeaguePlan.PRO, day(7));
        await w.setPlan(outside.id, LeaguePlan.PRO, day(5));
        const mine = new Set([late.id, soon.id, free.id, closed.id, outside.id]);
        expect(ids(await w.leagues.findPlansEndingBetween(day(5), day(8))).filter((id) => mine.has(id))).toEqual([soon.id, late.id]);
        const asked = await Promise.all([late, soon, free, closed, outside].map(({ id }) => w.leagues.findWithPlanEndingBetween(id, day(5), day(8))));
        expect(asked.map((row) => row?.id ?? null)).toEqual([late.id, soon.id, null, null, null]);
      });
    });

    describe('LeagueRepository.hasEndedPlans', () => {
      // Long before any other test's renewal date, so only these tests' leagues can answer.
      const at = new Date('1971-01-01T00:00:00.000Z');

      it('[one-ended] answers true once a paid league\'s renewal has passed, active or not', async () => {
        const w = world();
        const ended = await league(w, { status: LeagueStatus.INACTIVE });
        await w.setPlan(ended.id, LeaguePlan.PRO, new Date('1970-06-01T00:00:00.000Z'));
        await expect(w.leagues.hasEndedPlans(at)).resolves.toBe(true);
        await w.setPlan(ended.id, LeaguePlan.FREE, new Date('1970-06-01T00:00:00.000Z'));
      });

      it('[none-ended] answers false while every league whose renewal has passed is on Free, and while a paid league\'s is still ahead', async () => {
        const w = world();
        const moved = await league(w);
        const ahead = await league(w);
        await w.setPlan(moved.id, LeaguePlan.FREE, new Date('1970-06-01T00:00:00.000Z'));
        await w.setPlan(ahead.id, LeaguePlan.PRO, new Date('1970-06-01T00:00:00.000Z'));
        await expect(w.leagues.hasEndedPlans(new Date('1970-05-01T00:00:00.000Z'))).resolves.toBe(false);
        await w.setPlan(ahead.id, LeaguePlan.FREE, new Date('1970-06-01T00:00:00.000Z'));
        await expect(w.leagues.hasEndedPlans(at)).resolves.toBe(false);
      });
    });

    describe('LeagueRepository.moveEndedPlansToFree', () => {
      it('[leaves-others] moves every paid league whose renewal has passed to Free, saying the plan it left, and leaves the rest', async () => {
        const w = world();
        const ended = await league(w);
        const running = await league(w);
        await w.setPlan(ended.id, LeaguePlan.PRO, new Date('2000-01-01T00:00:00.000Z'));
        await w.setPlan(running.id, LeaguePlan.PRO, new Date('2099-01-01T00:00:00.000Z'));
        const moved = await w.leagues.moveEndedPlansToFree(new Date());
        expect(moved).toContainEqual({ leagueId: ended.id, fromPlan: LeaguePlan.PRO });
        expect(moved.map((row) => row.leagueId)).not.toContain(running.id);
        expect([(await w.leagues.findById(ended.id))?.plan, (await w.leagues.findById(running.id))?.plan]).toEqual([LeaguePlan.FREE, LeaguePlan.PRO]);
      });
    });

    describe('LeagueMembershipRepository.findByLeague', () => {
      it('answers the league\'s active memberships, earliest joiner first, not a removed one or another league\'s', async () => {
        const w = world();
        const home = await league(w);
        const later = await join(w, home, await user(w), { joinedAt: day(2) });
        const first = await join(w, home, await user(w), { joinedAt: day(1) });
        await join(w, home, await user(w), { status: LeagueMembershipStatus.INACTIVE });
        await join(w, await league(w), await user(w));
        expect(ids(await w.memberships.findByLeague(home.id))).toEqual([first.id, later.id]);
      });
    });

    describe('LeagueMembershipRepository.findByUser', () => {
      it('answers the user\'s active memberships, latest joined first', async () => {
        const w = world();
        const who = await user(w);
        const first = await join(w, await league(w), who, { joinedAt: day(1) });
        const latest = await join(w, await league(w), who, { joinedAt: day(3) });
        await join(w, await league(w), who, { status: LeagueMembershipStatus.INACTIVE, joinedAt: day(4) });
        await join(w, await league(w), await user(w));
        expect(ids(await w.memberships.findByUser(who.id))).toEqual([latest.id, first.id]);
      });
    });

    describe('LeagueMembershipRepository.countActiveByLeagues', () => {
      it('counts each named league\'s active members, leaving a league with none out', async () => {
        const w = world();
        const busy = await league(w);
        const empty = await league(w);
        await join(w, busy, await user(w));
        await join(w, busy, await user(w));
        await join(w, busy, await user(w), { status: LeagueMembershipStatus.INACTIVE });
        await join(w, empty, await user(w), { status: LeagueMembershipStatus.INACTIVE });
        const counts = await w.memberships.countActiveByLeagues([busy.id, empty.id]);
        expect([counts.get(busy.id), counts.get(empty.id) ?? 0]).toEqual([2, 0]);
      });
    });

    describe('LeagueMembershipRepository.findByLeagueAndUser', () => {
      it('answers the user\'s membership of that league whatever its status, and null in another league', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        const removed = await join(w, home, who, { status: LeagueMembershipStatus.INACTIVE });
        await join(w, await league(w), await user(w));
        expect((await w.memberships.findByLeagueAndUser(home.id, who.id))?.id).toBe(removed.id);
        expect(await w.memberships.findByLeagueAndUser((await league(w)).id, who.id)).toBeNull();
      });
    });

    /** A league's joins around the window from day 100 up to day 102, and another league's inside it. */
    async function joinsAroundWindow(w: LeaguePeople) {
      const home = await league(w);
      const away = await league(w);
      const atStart = await join(w, home, await user(w), { joinedAt: day(100) });
      const later = await join(w, home, await user(w), { joinedAt: day(101) });
      const elsewhere = await join(w, away, await user(w), { joinedAt: day(100.5) });
      const left = [
        await join(w, home, await user(w), { joinedAt: day(99) }),
        await join(w, home, await user(w), { joinedAt: day(102) }),
        await join(w, home, await user(w), { joinedAt: day(100.2), status: LeagueMembershipStatus.INACTIVE }),
        await join(w, home, await user(w), { joinedAt: day(100.3), role: LeagueRole.COMMISSIONER }),
      ];
      return { home, away, atStart, later, elsewhere, mine: new Set(ids([atStart, later, elsewhere, ...left])) };
    }
    const WINDOW = { from: day(100), to: day(102) };

    describe('LeagueMembershipRepository.findByLeagueAndUsers', () => {
      it('answers the memberships the people named hold in that league, of any status, none for a person with none there and nobody else\'s', async () => {
        const w = world();
        const [home, away] = [await league(w), await league(w)];
        const [boss, left, elsewhere, unasked] = [await user(w), await user(w), await user(w), await user(w)];
        await join(w, home, boss, { role: LeagueRole.COMMISSIONER });
        await join(w, away, boss);
        await join(w, home, left, { status: LeagueMembershipStatus.INACTIVE });
        await join(w, away, elsewhere);
        await join(w, home, unasked);
        const found = await w.memberships.findByLeagueAndUsers(home.id, [boss.id, left.id, elsewhere.id]);
        expect(new Set(found.map((row) => [row.leagueId, row.userId, row.role, row.status].join(' ')))).toEqual(new Set([
          [home.id, boss.id, LeagueRole.COMMISSIONER, LeagueMembershipStatus.ACTIVE].join(' '),
          [home.id, left.id, LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE].join(' '),
        ]));
        expect(await w.memberships.findByLeagueAndUsers(home.id, [])).toEqual([]);
      });
    });

    describe('LeagueMembershipRepository.findMembersJoinedBetween', () => {
      it('answers every league\'s active members joined from the start up to but not at the end, earliest first, leaving out one who left and a commissioner', async () => {
        const w = world();
        const { atStart, elsewhere, later, mine } = await joinsAroundWindow(w);
        expect(ids(await w.memberships.findMembersJoinedBetween(WINDOW)).filter((id) => mine.has(id))).toEqual([atStart.id, elsewhere.id, later.id]);
      });
    });

    describe('LeagueMembershipRepository.findLeagueMembersJoinedBetween', () => {
      it('answers that league\'s active members joined in the window only, not another league\'s, one outside it, one who left or a commissioner', async () => {
        const w = world();
        const { home, away, atStart, elsewhere, later } = await joinsAroundWindow(w);
        expect(ids(await w.memberships.findLeagueMembersJoinedBetween(home.id, WINDOW))).toEqual([atStart.id, later.id]);
        expect(ids(await w.memberships.findLeagueMembersJoinedBetween(away.id, WINDOW))).toEqual([elsewhere.id]);
      });
    });

    describe('LeagueMembershipRepository.countMemberJoinsBefore', () => {
      it('counts the league\'s active members who joined since the time and before the join, by id when at the same moment, not another league\'s, an earlier one, one who left or a commissioner', async () => {
        const w = world();
        const { home, atStart, later } = await joinsAroundWindow(w);
        const twin = await join(w, home, await user(w), { joinedAt: later.joinedAt });
        const [first, second] = [later, twin].sort((left, right) => left.id.localeCompare(right.id));
        const before = (joined: LeagueMembership | undefined) => w.memberships.countMemberJoinsBefore(expectDefined(joined), WINDOW.from);
        expect([await before(atStart), await before(first), await before(second)]).toEqual([0, 1, 2]);
      });
    });

    describe('LeagueMembershipRepository.findCommissioners', () => {
      it('answers that league\'s active commissioners, earliest joiner first, not a member, a removed commissioner or another league\'s', async () => {
        const w = world();
        const home = await league(w);
        const later = await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER, joinedAt: day(2) });
        const first = await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER, joinedAt: day(1) });
        await join(w, home, await user(w));
        await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE });
        await join(w, await league(w), await user(w), { role: LeagueRole.COMMISSIONER });
        expect(ids(await w.memberships.findCommissioners(home.id))).toEqual([first.id, later.id]);
      });
    });

    describe('LeagueMembershipRepository.findCommissionerNames', () => {
      it('answers what that league\'s active commissioners are called, earliest joiner first, not a member, a removed commissioner or another league\'s', async () => {
        const w = world();
        const home = await league(w);
        const [late, early] = [await user(w), await user(w)];
        await join(w, home, late, { role: LeagueRole.COMMISSIONER, joinedAt: day(2) });
        await join(w, home, early, { role: LeagueRole.COMMISSIONER, joinedAt: day(1) });
        await join(w, home, await user(w));
        await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE });
        await join(w, await league(w), await user(w), { role: LeagueRole.COMMISSIONER });

        expect(await w.memberships.findCommissionerNames(home.id)).toEqual([early, late].map(({ id, firstName, lastName, username, email }) => ({ id, firstName, lastName, username, email })));
      });
    });

    describe('LeagueMembershipRepository.create', () => {
      it('refuses a second membership for the same user in the same league', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        await join(w, home, who);
        await expect(join(w, home, who)).rejects.toThrow();
        await expect(join(w, await league(w), who)).resolves.toBeDefined();
      });
    });

    describe('LeagueMembershipRepository.changeRole', () => {
      it('gives that membership the new role only, keeping it active', async () => {
        const w = world();
        const home = await league(w);
        const mine = await join(w, home, await user(w));
        const other = await join(w, home, await user(w));
        const updated = expectDefined(await w.memberships.changeRole(mine, LeagueRole.COMMISSIONER), 'promoted membership');
        expect([updated.role, updated.status]).toEqual([LeagueRole.COMMISSIONER, LeagueMembershipStatus.ACTIVE]);
        expect((await w.memberships.findByLeagueAndUser(home.id, other.userId))?.role).toBe(LeagueRole.MEMBER);
      });
    });

    describe('LeagueMembershipRepository.rejoinAsMember', () => {
      it('brings that inactive membership back as an active member joined then, and answers null for one already active', async () => {
        const w = world();
        const home = await league(w);
        const mine = await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.INACTIVE });
        const other = await join(w, home, await user(w), { status: LeagueMembershipStatus.INACTIVE });
        const back = await w.memberships.rejoinAsMember(mine, day(3));
        expect([back?.role, back?.status, back?.joinedAt]).toEqual([LeagueRole.MEMBER, LeagueMembershipStatus.ACTIVE, day(3)]);
        expect(await w.memberships.rejoinAsMember(mine, day(4))).toBeNull();
        expect((await w.memberships.findByLeagueAndUser(home.id, other.userId))?.status).toBe(LeagueMembershipStatus.INACTIVE);
      });
    });

    describe('LeagueMembershipRepository.inactivate', () => {
      it('[leaves-others] ends that active membership only (PrismaLeagueMembershipRepository.moveStatus), and answers null for one already inactive', async () => {
        const w = world();
        const home = await league(w);
        const mine = await join(w, home, await user(w));
        const other = await join(w, home, await user(w));
        expect((await w.memberships.inactivate(mine))?.status).toBe(LeagueMembershipStatus.INACTIVE);
        expect(await w.memberships.inactivate(mine)).toBeNull();
        expect((await w.memberships.findByLeagueAndUser(home.id, other.userId))?.status).toBe(LeagueMembershipStatus.ACTIVE);
      });
    });

    describe('SquadRepository.findByIds', () => {
      it('answers the named squads, an inactive one too, and leaves out the league\'s others and an unknown id', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        const retired = await squad(w, home, owner, { status: SquadStatus.INACTIVE });
        await squad(w, home, owner);
        expect(ids(await w.squads.findByIds([mine.id, retired.id, mine.id, randomUUID()])).sort()).toEqual([mine.id, retired.id].sort());
        expect(await w.squads.findByIds([])).toEqual([]);
      });
    });

    describe('SquadRepository.findNames', () => {
      it('answers the named squads\' names by id, an inactive one too, and leaves out the league\'s others and an unknown id', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        const retired = await squad(w, home, owner, { status: SquadStatus.INACTIVE });
        await squad(w, home, owner);
        expect(await w.squads.findNames([mine.id, retired.id, randomUUID()])).toEqual(new Map([[mine.id, mine.name], [retired.id, retired.name]]));
      });
    });

    describe('SquadRepository.findNameWithOwners', () => {
      it('answers the squad\'s name with its active seats, earliest joiner first, without a left seat or another squad\'s, and null for an unknown squad', async () => {
        const w = world();
        const home = await league(w);
        const [boss, partner] = [await user(w), await user(w)];
        const mine = await squad(w, home, boss);
        await seat(w, mine, partner, { joinedAt: day(2) });
        await seat(w, mine, boss, { joinedAt: day(1) });
        await seat(w, mine, await user(w), { joinedAt: day(3), status: SquadMembershipStatus.INACTIVE });
        await seat(w, await squad(w, home, boss), await user(w));
        const found = expectDefined(await w.squads.findNameWithOwners(mine.id));
        expect([found.name, found.owners.map((row) => row.userId)]).toEqual([mine.name, [boss.id, partner.id]]);
        expect(await w.squads.findNameWithOwners(randomUUID())).toBeNull();
      });
    });

    describe('SquadRepository.findAllOfLeague', () => {
      it('answers the league\'s every squad oldest first, its inactive ones too, none of another league', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const first = await squad(w, home, owner);
        await tick();
        const retired = await squad(w, home, owner, { status: SquadStatus.INACTIVE });
        await tick();
        const second = await squad(w, home, owner);
        await squad(w, await league(w), owner);
        expect(ids(await w.squads.findAllOfLeague(home.id))).toEqual([first.id, retired.id, second.id]);
      });
    });

    describe('SquadRepository.findWithSeatsById', () => {
      it('answers the squad with its active seats, earliest joiner first, not one that ended, and null for an unknown squad', async () => {
        const w = world();
        const home = await league(w);
        const boss = await user(w);
        const co = await user(w);
        const mine = await squad(w, home, boss);
        await seat(w, mine, await user(w), { joinedAt: day(0), status: SquadMembershipStatus.INACTIVE });
        await seat(w, mine, co, { joinedAt: day(2) });
        await seat(w, mine, boss, { joinedAt: day(1) });
        await seat(w, await squad(w, home, boss), await user(w));
        const found = expectDefined(await w.squads.findWithSeatsById(mine.id));
        expect([found.id, found.name]).toEqual([mine.id, mine.name]);
        expect(found.seats.map((row) => [row.userId, row.status])).toEqual([[boss.id, SquadMembershipStatus.ACTIVE], [co.id, SquadMembershipStatus.ACTIVE]]);
        expect(await w.squads.findWithSeatsById(randomUUID())).toBeNull();
      });
    });

    describe('SquadRepository.findAllWithSeatsOfLeague', () => {
      it('answers every squad of the league, active or not, oldest first, each with its active seats', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        await join(w, home, owner);
        const first = await squad(w, home, owner);
        await tick();
        const retired = await squad(w, home, owner, { status: SquadStatus.INACTIVE });
        await seat(w, first, owner);
        await seat(w, first, await user(w), { status: SquadMembershipStatus.INACTIVE });
        await squad(w, await league(w), owner);
        const found = await w.squads.findAllWithSeatsOfLeague(home.id);
        expect(found.map((row) => [row.id, row.seats.map((held) => held.userId)])).toEqual([[first.id, [owner.id]], [retired.id, []]]);
      });
    });

    describe('SquadRepository.inactivateIfOwnerless', () => {
      it('[leaves-others] makes that ownerless active squad inactive only, keeping its name (PrismaSquadRepository.moveStatus)', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        const other = await squad(w, home, owner);
        expect(await w.squads.inactivateIfOwnerless(mine.id)).toBe(true);
        expect(await w.squads.findById(mine.id)).toMatchObject({ status: SquadStatus.INACTIVE, name: mine.name });
        expect((await w.squads.findById(other.id))?.status).toBe(SquadStatus.ACTIVE);
      });

      it('keeps a squad with an active seat active, and answers false', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        await seat(w, mine, owner);
        expect(await w.squads.inactivateIfOwnerless(mine.id)).toBe(false);
        expect((await w.squads.findById(mine.id))?.status).toBe(SquadStatus.ACTIVE);
      });

      it('inactivates a squad whose only seats are inactive', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        await seat(w, mine, owner, { status: SquadMembershipStatus.INACTIVE });
        expect(await w.squads.inactivateIfOwnerless(mine.id)).toBe(true);
      });

      it('answers false for a squad already inactive', async () => {
        const w = world();
        const mine = await squad(w, await league(w), await user(w), { status: SquadStatus.INACTIVE });
        expect(await w.squads.inactivateIfOwnerless(mine.id)).toBe(false);
      });
    });

    describe('SquadRepository.create', () => {
      it('refuses a name another squad of the same league holds, an inactive one too, as a taken SQUAD_NAME key; another league may use it', async () => {
        const w = world();
        const home = await league(w);
        const away = await league(w);
        const owner = await user(w);
        const retired = await squad(w, home, owner, { status: SquadStatus.INACTIVE });

        const refused: unknown = await squad(w, home, owner, { name: retired.name }).catch((error: unknown) => error);

        expect(takenKeyOf(refused)).toBe(UniqueKey.SQUAD_NAME);
        await expect(squad(w, away, owner, { name: retired.name })).resolves.toMatchObject({ name: retired.name, leagueId: away.id });
      });

      it('refuses a name another squad of the league holds in another case, as a taken SQUAD_NAME key', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const held = await squad(w, home, owner, { name: `Eagles ${tag()}` });

        const refused: unknown = await squad(w, home, owner, { name: held.name.toUpperCase() }).catch((error: unknown) => error);

        expect(takenKeyOf(refused)).toBe(UniqueKey.SQUAD_NAME);
      });
    });

    describe('SquadRepository.editDetails', () => {
      it('changes the name given on that squad only, keeping the icon left out', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        const other = await squad(w, home, owner);
        const edited = await w.squads.editDetails(mine.id, { name: `Renamed ${tag()}` });
        expect([edited.name.startsWith('Renamed '), edited.iconKey]).toEqual([true, mine.iconKey]);
        expect((await w.squads.findById(other.id))?.name).toBe(other.name);
      });

      it('refuses a name another squad of the league holds, an inactive one too, as a taken SQUAD_NAME key; a squad keeps its own name', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        const retired = await squad(w, home, owner, { status: SquadStatus.INACTIVE });

        const refused: unknown = await w.squads.editDetails(mine.id, { name: retired.name }).catch((error: unknown) => error);

        expect(takenKeyOf(refused)).toBe(UniqueKey.SQUAD_NAME);
        await expect(w.squads.editDetails(mine.id, { name: mine.name })).resolves.toMatchObject({ name: mine.name });
      });

      it('refuses a rename to another squad\'s name in another case as a taken SQUAD_NAME key, and lets a squad change only the case of its own name', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner, { name: `Birdies ${tag()}` });
        const other = await squad(w, home, owner, { name: `Eagles ${tag()}` });

        const refused: unknown = await w.squads.editDetails(mine.id, { name: other.name.toLowerCase() }).catch((error: unknown) => error);

        expect(takenKeyOf(refused)).toBe(UniqueKey.SQUAD_NAME);
        await expect(w.squads.editDetails(mine.id, { name: mine.name.toUpperCase() })).resolves.toMatchObject({ name: mine.name.toUpperCase() });
      });
    });

    describe('SquadRepository.activate', () => {
      it('makes that inactive squad active again only', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner, { status: SquadStatus.INACTIVE });
        const other = await squad(w, home, owner, { status: SquadStatus.INACTIVE });
        expect(await w.squads.activate(mine.id)).toBe(true);
        expect((await w.squads.findById(mine.id))?.status).toBe(SquadStatus.ACTIVE);
        expect((await w.squads.findById(other.id))?.status).toBe(SquadStatus.INACTIVE);
      });

      it('answers false for a squad already active, writing nothing', async () => {
        const w = world();
        const mine = await squad(w, await league(w), await user(w));
        expect(await w.squads.activate(mine.id)).toBe(false);
        expect((await w.squads.findById(mine.id))?.status).toBe(SquadStatus.ACTIVE);
      });
    });

    describe('SquadRepository.create', () => {
      it('creates the squad active', async () => {
        const w = world();
        await expect(squad(w, await league(w), await user(w))).resolves.toMatchObject({ status: SquadStatus.ACTIVE });
      });
    });

    describe('SquadMembershipRepository.findBySquad', () => {
      it('answers the squad\'s active members, earliest joiner first', async () => {
        const w = world();
        const home = await league(w);
        const mine = await squad(w, home, await user(w));
        const later = await seat(w, mine, await user(w), { joinedAt: day(2) });
        const first = await seat(w, mine, await user(w), { joinedAt: day(1) });
        await seat(w, mine, await user(w), { status: SquadMembershipStatus.INACTIVE });
        await seat(w, await squad(w, home, await user(w)), await user(w));
        expect(ids(await w.squadMemberships.findBySquad(mine.id))).toEqual([first.id, later.id]);
      });
    });

    describe('SquadMembershipRepository.findBySquadAndUser', () => {
      it('answers the user\'s seat on that squad whatever its status, and null on another squad', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        const mine = await squad(w, home, who);
        const row = await seat(w, mine, who, { status: SquadMembershipStatus.INACTIVE });
        expect((await w.squadMemberships.findBySquadAndUser(mine.id, who.id))?.id).toBe(row.id);
        expect(await w.squadMemberships.findBySquadAndUser((await squad(w, home, who)).id, who.id)).toBeNull();
      });
    });

    describe('SquadMembershipRepository.findByLeagueAndUser', () => {
      it('answers the user\'s seat in that league, and null in another league', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        const row = await seat(w, await squad(w, home, who), who);
        expect((await w.squadMemberships.findByLeagueAndUser(home.id, who.id))?.id).toBe(row.id);
        expect(await w.squadMemberships.findByLeagueAndUser((await league(w)).id, who.id)).toBeNull();
      });
    });

    describe('SquadMembershipRepository.findByLeagueAndUserWithSquadName', () => {
      it('answers the user\'s seat in that league with its squad\'s name, and null in another league', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        const mine = await squad(w, home, who, { name: 'Albatrosses' });
        await seat(w, mine, who);
        expect(await w.squadMemberships.findByLeagueAndUserWithSquadName(home.id, who.id)).toMatchObject({ squadId: mine.id, squadName: 'Albatrosses' });
        expect(await w.squadMemberships.findByLeagueAndUserWithSquadName((await league(w)).id, who.id)).toBeNull();
      });
    });

    describe('SquadMembershipRepository.findByLeagueUsersWithSquadName', () => {
      it('answers each named league and user pair\'s seat, not the cross product of the leagues and users', async () => {
        const w = world();
        const one = await league(w);
        const two = await league(w);
        const ann = await user(w);
        const bob = await user(w);
        const annInOne = await seat(w, await squad(w, one, ann, { name: 'Ann One' }), ann);
        const bobInTwo = await seat(w, await squad(w, two, bob, { name: 'Bob Two' }), bob);
        await seat(w, await squad(w, two, ann), ann);
        await seat(w, await squad(w, one, bob), bob);
        const rows = await w.squadMemberships.findByLeagueUsersWithSquadName([{ leagueId: one.id, userId: ann.id }, { leagueId: two.id, userId: bob.id }]);
        const byText = (left: string, right: string) => left.localeCompare(right);
        expect(rows.map((row) => row.squadName).sort(byText)).toEqual(['Ann One', 'Bob Two']);
        expect(rows.map((row) => row.id).sort(byText)).toEqual([annInOne.id, bobInTwo.id].sort(byText));
        expect(await w.squadMemberships.findByLeagueUsersWithSquadName([])).toEqual([]);
      });
    });

    describe('SquadMembershipRepository.create', () => {
      it('refuses a second seat for the same user in the same league, even on another squad', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        await seat(w, await squad(w, home, who), who);
        await expect(seat(w, await squad(w, home, who), who)).rejects.toThrow();
      });
    });

    describe('SquadMembershipRepository.inactivate', () => {
      it('[leaves-others] ends that active seat only (PrismaSquadMembershipRepository.moveStatus), and answers null for a seat already inactive', async () => {
        const w = world();
        const home = await league(w);
        const mine = await squad(w, home, await user(w));
        const row = await seat(w, mine, await user(w));
        const other = await seat(w, mine, await user(w));
        const updated = await w.squadMemberships.inactivate(row);
        expect([updated.seat?.status, updated.seat?.squadId, updated.squadStatus]).toEqual([SquadMembershipStatus.INACTIVE, mine.id, SquadStatus.ACTIVE]);
        expect((await w.squadMemberships.inactivate(row)).seat).toBeNull();
        expect((await w.squadMemberships.findBySquadAndUser(mine.id, other.userId))?.status).toBe(SquadMembershipStatus.ACTIVE);
      });
    });

    describe('SquadMembershipRepository.reactivate', () => {
      it('brings that inactive seat back joined then, and answers null for a seat already active', async () => {
        const w = world();
        const home = await league(w);
        const mine = await squad(w, home, await user(w));
        const row = await seat(w, mine, await user(w), { status: SquadMembershipStatus.INACTIVE });
        const other = await seat(w, mine, await user(w), { status: SquadMembershipStatus.INACTIVE });
        const back = await w.squadMemberships.reactivate(row, day(3));
        expect([back.seat?.status, back.seat?.joinedAt, back.seat?.squadId, back.squadStatus]).toEqual([SquadMembershipStatus.ACTIVE, day(3), mine.id, SquadStatus.ACTIVE]);
        expect((await w.squadMemberships.reactivate(row, day(4))).seat).toBeNull();
        expect((await w.squadMemberships.findBySquadAndUser(mine.id, other.userId))?.status).toBe(SquadMembershipStatus.INACTIVE);
      });
    });

    describe('a seat move names the seat with its team', () => {
      it('writes nothing for a seat paired with another squad\'s id, on reactivate and on inactivate', async () => {
        const w = world();
        const home = await league(w);
        const mine = await squad(w, home, await user(w));
        const elsewhere = await squad(w, home, await user(w));
        const ended = await seat(w, mine, await user(w), { status: SquadMembershipStatus.INACTIVE });
        const active = await seat(w, mine, await user(w));
        expect((await w.squadMemberships.reactivate({ id: ended.id, squadId: elsewhere.id }, day(3))).seat).toBeNull();
        expect((await w.squadMemberships.inactivate({ id: active.id, squadId: elsewhere.id })).seat).toBeNull();
        expect((await w.squadMemberships.findBySquadAndUser(mine.id, ended.userId))?.status).toBe(SquadMembershipStatus.INACTIVE);
        expect((await w.squadMemberships.findBySquadAndUser(mine.id, active.userId))?.status).toBe(SquadMembershipStatus.ACTIVE);
      });

      it('answers the status of an inactive squad the seat is written onto, as its lock read it', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        const retired = await squad(w, home, who, { status: SquadStatus.INACTIVE });
        await expect(w.squadMemberships.create({ squadId: retired.id, leagueId: home.id, userId: who.id, joinedAt: JOINED }))
          .resolves.toMatchObject({ squadStatus: SquadStatus.INACTIVE });
      });
    });

    describe('SquadMembershipRepository.reseat', () => {
      it('moves that inactive seat to the other squad, active and joined then, and answers null for a seat already active', async () => {
        const w = world();
        const home = await league(w);
        const from = await squad(w, home, await user(w));
        const to = await squad(w, home, await user(w));
        const row = await seat(w, from, await user(w), { status: SquadMembershipStatus.INACTIVE });
        const other = await seat(w, from, await user(w), { status: SquadMembershipStatus.INACTIVE });
        const moved = await w.squadMemberships.reseat(row, to.id, day(3));
        expect([moved.seat?.squadId, moved.seat?.status, moved.seat?.joinedAt, moved.squadStatus]).toEqual([to.id, SquadMembershipStatus.ACTIVE, day(3), SquadStatus.ACTIVE]);
        expect((await w.squadMemberships.reseat(row, from.id, day(4))).seat).toBeNull();
        expect((await w.squadMemberships.findBySquadAndUser(from.id, other.userId))?.status).toBe(SquadMembershipStatus.INACTIVE);
      });
    });

    describe('LeagueInvitationRepository.findByCode', () => {
      it('answers the invitation with that code, and null for a code none has', async () => {
        const w = world();
        const home = await league(w);
        const mine = await leagueInvite(w, home);
        await leagueInvite(w, home);
        expect((await w.leagueInvitations.findByCode(mine.inviteCode))?.id).toBe(mine.id);
        expect(await w.leagueInvitations.findByCode(`NONE${tag()}`)).toBeNull();
      });
    });

    describe('LeagueInvitationRepository.findPendingByEmails', () => {
      it('answers the league\'s pending invitations to the emails named, not a used one, another email\'s or another league\'s', async () => {
        const w = world();
        const home = await league(w);
        const asked = `asked-${tag()}@integration.test`;
        // The used one first: one address holds one pending invitation at a time.
        await leagueInvite(w, home, { email: asked, status: InvitationStatus.ACCEPTED });
        const pending = await leagueInvite(w, home, { email: asked });
        await leagueInvite(w, home, { email: `other-${tag()}@integration.test` });
        await leagueInvite(w, await league(w), { email: asked });
        await leagueInvite(w, home);
        expect(ids(await w.leagueInvitations.findPendingByEmails(home.id, [asked]))).toEqual([pending.id]);
      });
    });

    describe('LeagueInvitationRepository.revokePending', () => {
      it('[leaves-others] revokes a pending invitation (PrismaLeagueInvitationRepository.moveStatus), answers null for one no longer pending, and leaves the others', async () => {
        const w = world();
        const home = await league(w);
        const mine = await leagueInvite(w, home);
        const other = await leagueInvite(w, home);
        expect((await w.leagueInvitations.revokePending(mine.id))?.status).toBe(InvitationStatus.REVOKED);
        expect(await w.leagueInvitations.revokePending(mine.id)).toBeNull();
        expect((await w.leagueInvitations.findById(other.id))?.status).toBe(InvitationStatus.PENDING);
      });
    });

    describe('LeagueInvitationRepository.recordUse', () => {
      it('[leaves-others] counts a use, marks a limited invitation accepted on its last use and refuses one used up, leaving another invitation\'s count', async () => {
        const w = world();
        const home = await league(w);
        const who = await user(w);
        const twoUses = await leagueInvite(w, home, { maxUses: 2 });
        const neighbour = await leagueInvite(w, home, { maxUses: 2 });
        const once = await w.leagueInvitations.recordUse(twoUses, null);
        expect([once?.currentUses, once?.status]).toEqual([1, InvitationStatus.PENDING]);
        // Read as the caller saw it before the first use: the count is checked against the row as it stands.
        const last = await w.leagueInvitations.recordUse(twoUses, { acceptedBy: who.id, acceptedAt: JOINED });
        expect([last?.currentUses, last?.status, last?.acceptedBy]).toEqual([2, InvitationStatus.ACCEPTED, who.id]);
        expect(await w.leagueInvitations.recordUse(twoUses, null)).toBeNull();
        const untouched = await w.leagueInvitations.findById(neighbour.id);
        expect([untouched?.currentUses, untouched?.status]).toEqual([0, InvitationStatus.PENDING]);
      });

      it('counts every use of an unlimited link and keeps it pending', async () => {
        const w = world();
        const link = await leagueInvite(w, await league(w), { maxUses: 0, currentUses: 5 });
        const used = await w.leagueInvitations.recordUse(link, null);
        expect([used?.currentUses, used?.status]).toEqual([6, InvitationStatus.PENDING]);
      });
    });

    describe('SquadOwnerInvitationRepository.findByLeague', () => {
      it('answers every owner invitation of the league, newest first, whatever its status', async () => {
        const w = world();
        const home = await league(w);
        const mine = await squad(w, home, await user(w));
        const older = await ownerInvite(w, mine, `a-${tag()}@integration.test`, SquadOwnerInvitationStatus.REVOKED);
        await tick();
        const newer = await ownerInvite(w, mine, `b-${tag()}@integration.test`);
        await ownerInvite(w, await squad(w, await league(w), await user(w)), `c-${tag()}@integration.test`);
        expect(ids(await w.ownerInvitations.findByLeague(home.id))).toEqual([newer.id, older.id]);
      });
    });

    describe('SquadOwnerInvitationRepository.findBySquad', () => {
      it('answers every owner invitation of the team, newest first, whatever its status, not another team\'s of the league', async () => {
        const w = world();
        const home = await league(w);
        const mine = await squad(w, home, await user(w));
        const older = await ownerInvite(w, mine, `a-${tag()}@integration.test`, SquadOwnerInvitationStatus.REVOKED);
        await tick();
        const newer = await ownerInvite(w, mine, `b-${tag()}@integration.test`);
        await ownerInvite(w, await squad(w, home, await user(w)), `c-${tag()}@integration.test`);
        expect(ids(await w.ownerInvitations.findBySquad(mine.id))).toEqual([newer.id, older.id]);
      });
    });

    describe('SquadOwnerInvitationRepository.findByCode', () => {
      it('answers the owner invitation with that code, and null for a code none has', async () => {
        const w = world();
        const mine = await squad(w, await league(w), await user(w));
        const row = await ownerInvite(w, mine, `a-${tag()}@integration.test`);
        await ownerInvite(w, mine, `b-${tag()}@integration.test`);
        expect((await w.ownerInvitations.findByCode(row.inviteCode))?.id).toBe(row.id);
        expect(await w.ownerInvitations.findByCode(`NONE${tag()}`)).toBeNull();
      });
    });

    describe('SquadOwnerInvitationRepository.findPendingByLeagueAndEmail', () => {
      it('answers the league\'s pending owner invitation to the email, not an accepted one or another league\'s', async () => {
        const w = world();
        const home = await league(w);
        const email = `owner-${tag()}@integration.test`;
        const mine = await squad(w, home, await user(w));
        await ownerInvite(w, mine, email, SquadOwnerInvitationStatus.ACCEPTED);
        const pending = await ownerInvite(w, mine, email);
        await ownerInvite(w, await squad(w, await league(w), await user(w)), email);
        expect((await w.ownerInvitations.findPendingByLeagueAndEmail(home.id, email))?.id).toBe(pending.id);
        expect(await w.ownerInvitations.findPendingByLeagueAndEmail(home.id, `nobody-${tag()}@integration.test`)).toBeNull();
      });
    });

    describe('SquadOwnerInvitationRepository.revokePendingBySquad', () => {
      it('[leaves-others] revokes the squad\'s pending owner invitations, counting them, and leaves another squad\'s and a settled one', async () => {
        const w = world();
        const home = await league(w);
        const owner = await user(w);
        const mine = await squad(w, home, owner);
        const other = await squad(w, home, owner);
        const one = await ownerInvite(w, mine, `a-${tag()}@integration.test`);
        const two = await ownerInvite(w, mine, `b-${tag()}@integration.test`);
        const accepted = await ownerInvite(w, mine, `c-${tag()}@integration.test`, SquadOwnerInvitationStatus.ACCEPTED);
        const neighbour = await ownerInvite(w, other, `d-${tag()}@integration.test`);
        expect(await w.ownerInvitations.revokePendingBySquad(mine.id)).toBe(2);
        const statuses = await Promise.all([one, two, accepted, neighbour].map(async (row) => (await w.ownerInvitations.findById(row.id))?.status));
        expect(statuses).toEqual([SquadOwnerInvitationStatus.REVOKED, SquadOwnerInvitationStatus.REVOKED, SquadOwnerInvitationStatus.ACCEPTED, SquadOwnerInvitationStatus.PENDING]);
      });
    });

    describe('SquadOwnerInvitationRepository.revokePending', () => {
      it('revokes a pending owner invitation, answers null once it is not pending, and leaves the others', async () => {
        const w = world();
        const mine = await squad(w, await league(w), await user(w));
        const row = await ownerInvite(w, mine, `a-${tag()}@integration.test`);
        const other = await ownerInvite(w, mine, `b-${tag()}@integration.test`);
        expect((await w.ownerInvitations.revokePending(row.id))?.status).toBe(SquadOwnerInvitationStatus.REVOKED);
        expect(await w.ownerInvitations.revokePending(row.id)).toBeNull();
        expect((await w.ownerInvitations.findById(other.id))?.status).toBe(SquadOwnerInvitationStatus.PENDING);
      });
    });

    describe('SquadOwnerInvitationRepository.acceptPending', () => {
      it('accepts a pending owner invitation with its acceptor, and answers null for a revoked one', async () => {
        const w = world();
        const who = await user(w);
        const mine = await squad(w, await league(w), await user(w));
        const row = await ownerInvite(w, mine, who.email);
        const revoked = await ownerInvite(w, mine, `b-${tag()}@integration.test`, SquadOwnerInvitationStatus.REVOKED);
        const accepted = await w.ownerInvitations.acceptPending(row.id, { acceptedBy: who.id, acceptedAt: JOINED });
        expect([accepted?.status, accepted?.acceptedBy, accepted?.acceptedAt]).toEqual([SquadOwnerInvitationStatus.ACCEPTED, who.id, JOINED]);
        expect(await w.ownerInvitations.acceptPending(revoked.id, { acceptedBy: who.id, acceptedAt: JOINED })).toBeNull();
      });
    });
  },
);

describe('League people list reads, however many rows they answer', () => {
  const joinedLeague = async (rows: number) => {
    const w = postgresLeaguePeople();
    const home = await league(w);
    const mine = await squad(w, home, await user(w));
    const named: string[] = [];
    for (let row = 0; row < rows; row += 1) {
      await join(w, home, await user(w), { joinedAt: day(200) });
      await join(w, home, await user(w), { role: LeagueRole.COMMISSIONER });
      await ownerInvite(w, mine, `${String(row)}-${tag()}@integration.test`);
      named.push((await squad(w, home, await user(w))).id);
    }
    const members = (await w.memberships.findByLeague(home.id)).map(({ userId }) => userId);
    return { w, home, mine, named, members };
  };

  it('LeagueMembershipRepository.findCommissioners, findMembersJoinedBetween and findLeagueMembersJoinedBetween, SquadOwnerInvitationRepository.findBySquad, UserRepository.findActiveCommissioners, findActiveCommissionersAnd and findActiveMembersAmong, and SquadRepository.findByIds, send the same statements for 2 rows as for 20', async () => {
    const window = { from: day(200), to: day(201) };
    await expectSameStatementCount({
      seed: joinedLeague,
      call: async ({ w, home, mine, named, members }) => [
        ...await w.memberships.findCommissioners(home.id),
        ...(await w.memberships.findMembersJoinedBetween(window)).filter(({ leagueId }) => leagueId === home.id),
        ...await w.memberships.findLeagueMembersJoinedBetween(home.id, window),
        ...await w.ownerInvitations.findBySquad(mine.id),
        ...await w.users.findActiveCommissioners(home.id),
        ...await w.users.findActiveCommissionersAnd(home.id, members),
        ...await w.users.findActiveMembersAmong(home.id, members),
        ...await w.squads.findByIds(named),
      ],
      rowsShown: (found) => found.length,
    });
  });
});
