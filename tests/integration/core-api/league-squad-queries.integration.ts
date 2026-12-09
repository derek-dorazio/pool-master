import { randomUUID } from 'node:crypto';
import type { MembershipRepositories } from '@poolmaster/shared/db';
import {
  ContestStatus,
  InvitationStatus,
  InviteType,
  LeagueMembershipStatus,
  LeaguePaymentKind,
  LeagueRole,
  SquadMembershipStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
  UserStatus,
} from '@poolmaster/shared/domain';
import {
  PrismaLeagueInvitationRepository,
  PrismaLeagueMembershipRepository,
  PrismaLeaguePaymentRepository,
  PrismaLeagueRepository,
  PrismaSquadMembershipRepository,
  PrismaMembershipTransaction,
  PrismaSquadOwnerInvitationRepository,
  PrismaSquadRepository,
  PrismaUserRepository,
  PrismaLeagueJoinTransaction,
  PrismaChampionshipProfileRepository,
  PrismaLeagueCupSettingsTransaction,
  PrismaPointsProfileRepository,
} from '../../../packages/core-api/src/adapters';
import { LeagueService } from '../../../packages/core-api/src/modules/leagues/service';
import {
  SquadOwnerInvitationService,
} from '../../../packages/core-api/src/modules/squads/owner-invitation-service';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { emailServiceInto } from '../../support/email-service';
import { anySeasonId } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';

// League and squad reads that only the HTTP contract tests reached before (#508): what each
// query returns from Postgres, and which rows its filters leave out.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

/** A league whose commissioner is a test user, so cleanupTestData sweeps it. */
async function createLeague(label: string) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const commissioner = await createTestUser({ displayName: `${label} ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `LSQ${suffix}`, name: `${label} ${suffix}` } });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: commissioner.user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
  });
  return { league, commissioner: commissioner.user };
}

function leagueService() {
  return new LeagueService({
    leagues: new PrismaLeagueRepository(getAppPrisma()),
    memberships: new PrismaLeagueMembershipRepository(getAppPrisma()),
    joins: new PrismaLeagueJoinTransaction(getAppPrisma()),
    users: new PrismaUserRepository(getAppPrisma()),
    pointsProfiles: new PrismaPointsProfileRepository(getAppPrisma()),
    championshipProfiles: new PrismaChampionshipProfileRepository(getAppPrisma()),
      cupSettings: new PrismaLeagueCupSettingsTransaction(getAppPrisma()),
    prisma: getAppPrisma(),
  });
}

function ownerInvitationService() {
  return new SquadOwnerInvitationService({
    squadOwnerInvitations: new PrismaSquadOwnerInvitationRepository(getAppPrisma()),
    leagueMemberships: new PrismaLeagueMembershipRepository(getAppPrisma()),
    squads: new PrismaSquadRepository(getAppPrisma()),
    squadMemberships: new PrismaSquadMembershipRepository(getAppPrisma()),
    users: new PrismaUserRepository(getAppPrisma()),
    leagues: new PrismaLeagueRepository(getAppPrisma()),
    memberJoined: { tellJoined: async () => undefined },
    membershipTransaction: new PrismaMembershipTransaction(getAppPrisma()),
    email: emailServiceInto(),
    appBaseUrl: 'https://app.example.test',
  });
}

describe('LeagueService.countLeagueActivity', () => {
  it('counts active members and only OPEN and ACTIVE contests per league', async () => {
    const prisma = getPrisma();
    const busy = await createLeague('Busy');
    const quiet = await createLeague('Quiet');
    const member = await createTestUser();
    const removed = await createTestUser();
    await prisma.leagueMembership.createMany({
      data: [
        { leagueId: busy.league.id, userId: member.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE },
        { leagueId: busy.league.id, userId: removed.user.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.INACTIVE },
      ],
    });
    const statuses = [
      ContestStatus.DRAFT,
      ContestStatus.OPEN,
      ContestStatus.ACTIVE,
      ContestStatus.COMPLETED,
    ];
    const sportLeagueSeasonId = await anySeasonId(prisma, 2026);
    await prisma.contest.createMany({
      data: statuses.map((status) => ({
        leagueId: busy.league.id,
        sportLeagueSeasonId,
        championshipYear: 2026,
        name: `Contest ${status}`,
        status,
        contestType: 'TIERED' as const,
      })),
    });

    const { memberCounts, activeContestCounts } = await leagueService()
      .countLeagueActivity([busy.league.id, quiet.league.id]);

    expect(memberCounts).toEqual(new Map([[busy.league.id, 2], [quiet.league.id, 1]]));
    // A league with no active contest is absent, not zero; the caller defaults it.
    expect(activeContestCounts).toEqual(new Map([[busy.league.id, 2]]));
  });

  it('answers empty maps for no leagues without querying', async () => {
    await expect(leagueService().countLeagueActivity([])).resolves.toEqual({
      memberCounts: new Map(),
      activeContestCounts: new Map(),
    });
  });
});

describe('Team-owner invitations', () => {
  async function createInvitation() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Invites');
    const squad = await prisma.squad.create({
      data: { leagueId: league.id, createdBy: commissioner.id, name: 'Invited Team', iconKey: 'CAPTAIN_SMILE_OCEAN' },
    });
    const invitation = await prisma.squadOwnerInvitation.create({
      data: {
        leagueId: league.id,
        squadId: squad.id,
        email: `owner-${randomUUID().slice(0, 8)}@integration.test`,
        inviteCode: `LSQ-${randomUUID()}`,
        invitedBy: commissioner.id,
      },
    });
    return { league, squad, invitation };
  }

  it('reads an invitation by id, and null for an unknown id', async () => {
    const { invitation, squad } = await createInvitation();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());

    await expect(repo.findById(invitation.id)).resolves.toEqual(expect.objectContaining({
      id: invitation.id,
      squadId: squad.id,
      status: 'PENDING',
    }));
    await expect(repo.findById(randomUUID())).resolves.toBeNull();
  });

  it('revokes only the team\'s pending invitations in one write and answers how many, leaving accepted ones and other teams\' alone (#1182)', async () => {
    const prisma = getPrisma();
    const { league, squad, invitation: pending } = await createInvitation();
    const otherSquad = await prisma.squad.create({
      data: { leagueId: league.id, createdBy: expectDefined(pending.invitedBy), name: 'Other Invited Team' },
    });
    const invite = (squadId: string, status: SquadOwnerInvitationStatus) => prisma.squadOwnerInvitation.create({
      data: {
        leagueId: league.id,
        squadId,
        email: `owner-${randomUUID().slice(0, 8)}@integration.test`,
        inviteCode: `LSQ-${randomUUID()}`,
        invitedBy: pending.invitedBy,
        status,
      },
    });
    const secondPending = await invite(squad.id, SquadOwnerInvitationStatus.PENDING);
    const accepted = await invite(squad.id, SquadOwnerInvitationStatus.ACCEPTED);
    const otherTeams = await invite(otherSquad.id, SquadOwnerInvitationStatus.PENDING);

    await expect(new PrismaSquadOwnerInvitationRepository(getAppPrisma()).revokePendingBySquad(squad.id)).resolves.toBe(2);

    const statuses = new Map((await prisma.squadOwnerInvitation.findMany({ where: { leagueId: league.id } }))
      .map((row) => [row.id, row.status]));
    expect(statuses).toEqual(new Map([
      [pending.id, SquadOwnerInvitationStatus.REVOKED],
      [secondPending.id, SquadOwnerInvitationStatus.REVOKED],
      [accepted.id, SquadOwnerInvitationStatus.ACCEPTED],
      [otherTeams.id, SquadOwnerInvitationStatus.PENDING],
    ]));
  });

  it('previews an invitation by code with its league and team, and refuses an unknown code', async () => {
    const { league, squad, invitation } = await createInvitation();

    const preview = await ownerInvitationService().getInvitationPreview(invitation.inviteCode);

    expect(preview).toEqual(expect.objectContaining({
      inviteCode: invitation.inviteCode,
      status: 'PENDING',
      league: { id: league.id, leagueCode: league.leagueCode, name: league.name },
      team: { id: squad.id, name: 'Invited Team', iconKey: 'CAPTAIN_SMILE_OCEAN' },
    }));
    await expect(ownerInvitationService().getInvitationPreview('no-such-code'))
      .rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_NOT_FOUND', statusCode: 404 });
  });
});

describe('PrismaMembershipTransaction', () => {
  /** A member who owns a team alone, with one pending co-owner invitation on it. */
  async function memberWithTeamAndInvitation() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Membership Tx');
    const member = (await createTestUser({ displayName: `Member ${randomUUID().slice(0, 8)}` })).user;
    const membership = await prisma.leagueMembership.create({
      data: { leagueId: league.id, userId: member.id, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE },
    });
    const squad = await prisma.squad.create({
      data: { leagueId: league.id, name: `Tx Team ${randomUUID().slice(0, 8)}`, createdBy: member.id },
    });
    const squadMembership = await prisma.squadMembership.create({
      data: { leagueId: league.id, squadId: squad.id, userId: member.id, status: SquadMembershipStatus.ACTIVE },
    });
    const invitation = await prisma.squadOwnerInvitation.create({
      data: {
        leagueId: league.id,
        squadId: squad.id,
        email: `owner-${randomUUID().slice(0, 8)}@integration.test`,
        inviteCode: `LSQ-${randomUUID()}`,
        invitedBy: commissioner.id,
      },
    });
    return { membership, squad, squadMembership, invitation };
  }

  /** Ends the membership, the team ownership, the team and its invitation, all through `repos`. */
  async function endEverything(repos: MembershipRepositories, seeded: Awaited<ReturnType<typeof memberWithTeamAndInvitation>>) {
    await repos.leagueMemberships.update(seeded.membership.id, { status: LeagueMembershipStatus.INACTIVE });
    await repos.squadMemberships.update(seeded.squadMembership.id, { status: SquadMembershipStatus.INACTIVE });
    await repos.squads.update(seeded.squad.id, { isActive: false });
    await repos.squadOwnerInvitations.update(seeded.invitation.id, { status: SquadOwnerInvitationStatus.REVOKED });
  }

  async function stored(seeded: Awaited<ReturnType<typeof memberWithTeamAndInvitation>>) {
    const prisma = getPrisma();
    return {
      membership: (await prisma.leagueMembership.findUniqueOrThrow({ where: { id: seeded.membership.id } })).status,
      squadMembership: (await prisma.squadMembership.findUniqueOrThrow({ where: { id: seeded.squadMembership.id } })).status,
      squadActive: (await prisma.squad.findUniqueOrThrow({ where: { id: seeded.squad.id } })).isActive,
      invitation: (await prisma.squadOwnerInvitation.findUniqueOrThrow({ where: { id: seeded.invitation.id } })).status,
    };
  }

  it('commits writes to all four membership tables when the work resolves', async () => {
    const seeded = await memberWithTeamAndInvitation();

    await new PrismaMembershipTransaction(getAppPrisma()).run((repos) => endEverything(repos, seeded));

    expect(await stored(seeded)).toEqual({
      membership: LeagueMembershipStatus.INACTIVE,
      squadMembership: SquadMembershipStatus.INACTIVE,
      squadActive: false,
      invitation: SquadOwnerInvitationStatus.REVOKED,
    });
  });

  it('rolls back every write in all four tables when the work throws after making them', async () => {
    const seeded = await memberWithTeamAndInvitation();

    await expect(new PrismaMembershipTransaction(getAppPrisma()).run(async (repos) => {
      await endEverything(repos, seeded);
      throw new Error('fails after the last write');
    })).rejects.toThrow('fails after the last write');

    expect(await stored(seeded)).toEqual({
      membership: LeagueMembershipStatus.ACTIVE,
      squadMembership: SquadMembershipStatus.ACTIVE,
      squadActive: true,
      invitation: SquadOwnerInvitationStatus.PENDING,
    });
  });
});

// #1165 — a squad read with its owners, which the team list and a team page use instead of
// reading the squad, its memberships and every user in the league per team.
describe('PrismaSquadRepository squad details', () => {
  async function createSquad(leagueId: string, name: string, createdBy: string, isActive = true) {
    return getPrisma().squad.create({ data: { leagueId, name, createdBy, isActive } });
  }

  async function addOwner(squadId: string, leagueId: string, userId: string, joinedAt: Date, status: SquadMembershipStatus = SquadMembershipStatus.ACTIVE) {
    await getPrisma().leagueMembership.upsert({
      where: { leagueId_userId: { leagueId, userId } },
      create: { leagueId, userId, role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE },
      update: {},
    });
    return getPrisma().squadMembership.create({ data: { squadId, leagueId, userId, status, joinedAt } });
  }

  it('reads every team in the league, active and inactive, oldest first, each with its owners in join order and their users', async () => {
    const { league, commissioner } = await createLeague('Details');
    const other = await createLeague('Other');
    const coOwner = await createTestUser();
    const leftOwner = await createTestUser();
    const first = await createSquad(league.id, 'First Team', commissioner.id);
    const second = await createSquad(league.id, 'Retired Team', commissioner.id, false);
    await createSquad(other.league.id, 'Other League Team', other.commissioner.id);
    await addOwner(first.id, league.id, coOwner.user.id, new Date('2026-04-02T00:00:00Z'));
    await addOwner(first.id, league.id, commissioner.id, new Date('2026-04-01T00:00:00Z'));
    await addOwner(second.id, league.id, leftOwner.user.id, new Date('2026-04-03T00:00:00Z'), SquadMembershipStatus.INACTIVE);

    const details = await new PrismaSquadRepository(getAppPrisma()).findDetailsByLeague(league.id);

    expect(details.map((squad) => [squad.name, squad.isActive])).toEqual([['First Team', true], ['Retired Team', false]]);
    expect(details[0]?.members.map(({ membership, user }) => [membership.userId, user.id])).toEqual([
      [commissioner.id, commissioner.id],
      [coOwner.user.id, coOwner.user.id],
    ]);
    expect(details[1]?.members.map(({ membership }) => membership.status)).toEqual([SquadMembershipStatus.INACTIVE]);
    // The embedded user is the domain User, which never carries the password hash.
    expect(details[0]?.members[0]?.user).not.toHaveProperty('passwordHash');
    expect(details[0]?.members[0]?.user.email).toBe(commissioner.email);
  });

  it('gives each owner their role in the squad\'s own league, not in another league they belong to, by league and by id (#1202)', async () => {
    const home = await createLeague('Role Home');
    const away = await createLeague('Role Away');
    const homeTeam = await createSquad(home.league.id, 'Home Team', home.commissioner.id);
    const awayTeam = await createSquad(away.league.id, 'Away Team', away.commissioner.id);
    await addOwner(homeTeam.id, home.league.id, home.commissioner.id, new Date('2026-04-01T00:00:00Z'));
    // The home commissioner also owns a team in the away league, as a plain member there.
    await addOwner(awayTeam.id, away.league.id, home.commissioner.id, new Date('2026-04-02T00:00:00Z'));
    await addOwner(awayTeam.id, away.league.id, away.commissioner.id, new Date('2026-04-01T00:00:00Z'));
    const repo = new PrismaSquadRepository(getAppPrisma());

    const [homeDetails] = await repo.findDetailsByLeague(home.league.id);
    const awayDetails = await repo.findDetailsById(awayTeam.id);

    expect(homeDetails.members.map(({ user, leagueRole }) => [user.id, leagueRole])).toEqual([
      [home.commissioner.id, LeagueRole.COMMISSIONER],
    ]);
    expect(awayDetails?.members.map(({ user, leagueRole }) => [user.id, leagueRole])).toEqual([
      [away.commissioner.id, LeagueRole.COMMISSIONER],
      [home.commissioner.id, LeagueRole.MEMBER],
    ]);
  });

  it('reads one team with its owners by id, and null for an unknown id', async () => {
    const { league, commissioner } = await createLeague('One');
    const squad = await createSquad(league.id, 'Only Team', commissioner.id);
    await addOwner(squad.id, league.id, commissioner.id, new Date('2026-04-01T00:00:00Z'));
    const repo = new PrismaSquadRepository(getAppPrisma());

    const details = await repo.findDetailsById(squad.id);

    expect(details?.name).toBe('Only Team');
    expect(details?.members.map(({ user }) => user.id)).toEqual([commissioner.id]);
    expect(await repo.findDetailsById(randomUUID())).toBeNull();
  });

  it('reads a user\'s squad membership in a league with its squad\'s name, and null for a member who owns none', async () => {
    const { league, commissioner } = await createLeague('Mine');
    const noTeam = await createTestUser();
    const squad = await createSquad(league.id, 'Commissioner Team', commissioner.id);
    await addOwner(squad.id, league.id, commissioner.id, new Date('2026-04-01T00:00:00Z'));
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    const edge = await repo.findByLeagueAndUserWithSquadName(league.id, commissioner.id);

    expect(edge?.squadId).toBe(squad.id);
    expect(edge?.squadName).toBe('Commissioner Team');
    expect(await repo.findByLeagueAndUserWithSquadName(league.id, noTeam.user.id)).toBeNull();
  });

  it('reads a team by id and null for an unknown id, and lists a league\'s active teams by default and every team when asked', async () => {
    const { league, commissioner } = await createLeague('Lists');
    const active = await createSquad(league.id, 'Active Team', commissioner.id);
    const retired = await createSquad(league.id, 'Retired Team', commissioner.id, false);
    const repo = new PrismaSquadRepository(getAppPrisma());

    await expect(repo.findById(active.id)).resolves.toMatchObject({ id: active.id, name: 'Active Team' });
    await expect(repo.findById(randomUUID())).resolves.toBeNull();
    expect((await repo.findByLeague(league.id)).map((squad) => squad.id)).toEqual([active.id]);
    expect((await repo.findByLeague(league.id, true)).map((squad) => squad.id)).toEqual([active.id, retired.id]);
  });

  it('finds a team by its name in the league, an inactive one too, and null for a name no team has', async () => {
    const { league, commissioner } = await createLeague('Names');
    const retired = await createSquad(league.id, 'Retired Name', commissioner.id, false);
    const repo = new PrismaSquadRepository(getAppPrisma());

    await expect(repo.findByLeagueAndName(league.id, 'Retired Name')).resolves.toMatchObject({ id: retired.id, isActive: false });
    await expect(repo.findByLeagueAndName(league.id, 'No Such Team')).resolves.toBeNull();
  });

  it('changes only the fields an update names, keeping the icon when only the name changes', async () => {
    const { league, commissioner } = await createLeague('Edits');
    const squad = await createSquad(league.id, 'Before', commissioner.id);
    const repo = new PrismaSquadRepository(getAppPrisma());

    const withIcon = await repo.update(squad.id, { iconKey: TeamIconKey.CAPTAIN_SMILE_OCEAN });
    const renamed = await repo.update(squad.id, { name: 'After' });

    expect(withIcon).toMatchObject({ name: 'Before', iconKey: TeamIconKey.CAPTAIN_SMILE_OCEAN, isActive: true });
    expect(renamed).toMatchObject({ name: 'After', iconKey: TeamIconKey.CAPTAIN_SMILE_OCEAN, isActive: true });
  });

  it('counts only the league\'s active teams', async () => {
    const { league, commissioner } = await createLeague('Count');
    const other = await createLeague('Elsewhere');
    await createSquad(league.id, 'Active One', commissioner.id);
    await createSquad(league.id, 'Active Two', commissioner.id);
    await createSquad(league.id, 'Inactive', commissioner.id, false);
    await createSquad(other.league.id, 'Other League', other.commissioner.id);

    expect(await new PrismaSquadRepository(getAppPrisma()).countActiveByLeague(league.id)).toBe(2);
  });
});

describe('PrismaUserRepository.findByIds', () => {
  it('reads every user named in one call, leaving out an id with no user, and reads nothing for no ids', async () => {
    const users = new PrismaUserRepository(getAppPrisma());
    const [first, second] = await Promise.all([
      createTestUser({ displayName: `Receipt Owner ${randomUUID().slice(0, 8)}` }),
      createTestUser({ displayName: `Receipt Co-owner ${randomUUID().slice(0, 8)}` }),
    ]);

    const found = await users.findByIds([first.user.id, second.user.id, randomUUID()]);

    expect(found.map((user) => user.id).sort()).toEqual([first.user.id, second.user.id].sort());
    await expect(users.findByIds([])).resolves.toEqual([]);
  });
});

// #2816: the league, squad, invitation, payment and user queries no test reached directly, each
// with a row it must return and a row it must leave out.

async function addMember(leagueId: string, userId: string, role: LeagueRole, status: LeagueMembershipStatus = LeagueMembershipStatus.ACTIVE) {
  return getPrisma().leagueMembership.create({ data: { leagueId, userId, role, status } });
}

describe('PrismaLeagueMembershipRepository.findByLeagues', () => {
  it('[every-role] reads the leagues\' active memberships whatever their role, leaving out a removed member and another league', async () => {
    const { league, commissioner } = await createLeague('Roles');
    const other = await createLeague('Other Roles');
    const member = await createTestUser();
    const removed = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);
    await addMember(league.id, removed.user.id, LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE);

    const rows = await new PrismaLeagueMembershipRepository(getAppPrisma()).findByLeagues([league.id]);

    expect(rows.map((row) => row.userId).sort()).toEqual([commissioner.id, member.user.id].sort());
    expect(rows.some((row) => row.userId === other.commissioner.id)).toBe(false);
  });

  it('[named-roles] reads only the active memberships holding a named role, leaving out a plain member', async () => {
    const { league, commissioner } = await createLeague('Named Roles');
    const member = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);

    const rows = await new PrismaLeagueMembershipRepository(getAppPrisma()).findByLeagues([league.id], [LeagueRole.COMMISSIONER]);

    expect(rows.map((row) => row.userId)).toEqual([commissioner.id]);
  });
});

describe('PrismaUserRepository.findActiveByLeagues', () => {
  it('[every-role] reads the leagues\' active members whatever their role, leaving out a removed member and another league\'s member', async () => {
    const { league, commissioner } = await createLeague('Users');
    const other = await createLeague('Other Users');
    const member = await createTestUser();
    const removed = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);
    await addMember(league.id, removed.user.id, LeagueRole.MEMBER, LeagueMembershipStatus.INACTIVE);

    const users = await new PrismaUserRepository(getAppPrisma()).findActiveByLeagues([league.id]);

    expect(users.map((user) => user.id).sort()).toEqual([commissioner.id, member.user.id].sort());
    expect(users.some((user) => user.id === other.commissioner.id)).toBe(false);
  });

  it('[named-roles] reads only the members holding a named role, leaving out a plain member', async () => {
    const { league, commissioner } = await createLeague('Named Users');
    const member = await createTestUser();
    await addMember(league.id, member.user.id, LeagueRole.MEMBER);

    const users = await new PrismaUserRepository(getAppPrisma()).findActiveByLeagues([league.id], [LeagueRole.COMMISSIONER]);

    expect(users.map((user) => user.id)).toEqual([commissioner.id]);
  });
});

describe('PrismaSquadRepository.findByLeague', () => {
  async function seedSquads() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Squad List');
    const other = await createLeague('Other Squad List');
    const active = await prisma.squad.create({ data: { leagueId: league.id, name: 'Active Team', createdBy: commissioner.id } });
    const retired = await prisma.squad.create({ data: { leagueId: league.id, name: 'Retired Team', createdBy: commissioner.id, isActive: false } });
    await prisma.squad.create({ data: { leagueId: other.league.id, name: 'Other Team', createdBy: other.commissioner.id } });
    return { league, active, retired };
  }

  it('[active-only] reads the league\'s active squads by default, leaving out an inactive one and another league\'s', async () => {
    const { league, active } = await seedSquads();

    const squads = await new PrismaSquadRepository(getAppPrisma()).findByLeague(league.id);

    expect(squads.map((squad) => squad.id)).toEqual([active.id]);
  });

  it('[with-inactive] reads every squad of the league, oldest first, when inactive ones are asked for, still leaving out another league\'s', async () => {
    const { league, active, retired } = await seedSquads();

    const squads = await new PrismaSquadRepository(getAppPrisma()).findByLeague(league.id, true);

    expect(squads.map((squad) => squad.id)).toEqual([active.id, retired.id]);
  });
});

describe('PrismaSquadMembershipRepository', () => {
  /** Two squads in one league: the first with an active and an inactive owner, the second with one owner. */
  async function seedOwners() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Owners');
    const coOwner = await createTestUser();
    const leftOwner = await createTestUser();
    const otherOwner = await createTestUser();
    for (const user of [coOwner, leftOwner, otherOwner]) await addMember(league.id, user.user.id, LeagueRole.MEMBER);
    const first = await prisma.squad.create({ data: { leagueId: league.id, name: 'First Owners', createdBy: commissioner.id } });
    const second = await prisma.squad.create({ data: { leagueId: league.id, name: 'Second Owners', createdBy: commissioner.id } });
    const third = await prisma.squad.create({ data: { leagueId: league.id, name: 'Third Owners', createdBy: commissioner.id } });
    const joined = (day: number) => new Date(`2026-04-0${String(day)}T00:00:00Z`);
    const owner = await prisma.squadMembership.create({ data: { squadId: first.id, leagueId: league.id, userId: commissioner.id, status: SquadMembershipStatus.ACTIVE, joinedAt: joined(1) } });
    const co = await prisma.squadMembership.create({ data: { squadId: first.id, leagueId: league.id, userId: coOwner.user.id, status: SquadMembershipStatus.ACTIVE, joinedAt: joined(3) } });
    const left = await prisma.squadMembership.create({ data: { squadId: first.id, leagueId: league.id, userId: leftOwner.user.id, status: SquadMembershipStatus.INACTIVE, joinedAt: joined(2) } });
    const secondOwner = await prisma.squadMembership.create({ data: { squadId: second.id, leagueId: league.id, userId: otherOwner.user.id, status: SquadMembershipStatus.ACTIVE, joinedAt: joined(4) } });
    return { first, second, third, owner, co, left, secondOwner, commissioner, otherOwner };
  }

  it('[active-only] findBySquad reads the squad\'s active memberships in join order by default, leaving out an inactive one and another squad\'s', async () => {
    const { first, owner, co } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquad(first.id);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id]);
  });

  it('[with-inactive] findBySquad reads every membership of the squad in join order when inactive ones are asked for, leaving out another squad\'s', async () => {
    const { first, owner, co, left } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquad(first.id, true);

    expect(rows.map((row) => row.id)).toEqual([owner.id, left.id, co.id]);
  });

  it('[active-only] findBySquads reads the named squads\' active memberships by default, leaving out an inactive one and a squad not named', async () => {
    const { first, second, owner, co, secondOwner } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquads([first.id, second.id]);

    expect(rows.map((row) => row.id)).toEqual([owner.id, co.id, secondOwner.id]);
  });

  it('[with-inactive] findBySquads reads every membership of the named squads when inactive ones are asked for, leaving out a squad not named', async () => {
    const { first, owner, co, left } = await seedOwners();

    const rows = await new PrismaSquadMembershipRepository(getAppPrisma()).findBySquads([first.id], true);

    expect(rows.map((row) => row.id)).toEqual([owner.id, left.id, co.id]);
  });

  it('findBySquadAndUser reads one owner\'s membership of the squad, and null for an owner of another squad', async () => {
    const { first, co, otherOwner } = await seedOwners();
    const repo = new PrismaSquadMembershipRepository(getAppPrisma());

    await expect(repo.findBySquadAndUser(first.id, co.userId)).resolves.toMatchObject({ id: co.id, squadId: first.id });
    await expect(repo.findBySquadAndUser(first.id, otherOwner.user.id)).resolves.toBeNull();
  });
});

describe('PrismaSquadOwnerInvitationRepository', () => {
  async function seedSquad() {
    const { league, commissioner } = await createLeague('Owner Invites');
    const other = await createLeague('Other Owner Invites');
    const squad = await getPrisma().squad.create({ data: { leagueId: league.id, name: 'Invite Team', createdBy: commissioner.id } });
    const otherSquad = await getPrisma().squad.create({ data: { leagueId: other.league.id, name: 'Other Invite Team', createdBy: other.commissioner.id } });
    return { league, commissioner, squad, other, otherSquad };
  }

  function invitationTo(leagueId: string, squadId: string, invitedBy: string, email: string, status: SquadOwnerInvitationStatus = SquadOwnerInvitationStatus.PENDING) {
    return { leagueId, squadId, email, inviteCode: `SOI-${randomUUID()}`, status, invitedBy };
  }

  it('creates an invitation with the fields given, its optional dates unset, and reads it back by id', async () => {
    const { league, commissioner, squad } = await seedSquad();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const expiresAt = new Date('2031-01-01T00:00:00Z');

    const created = await repo.create({ ...invitationTo(league.id, squad.id, commissioner.id, 'new-owner@integration.test'), expiresAt });

    expect(created).toMatchObject({ leagueId: league.id, squadId: squad.id, email: 'new-owner@integration.test', status: SquadOwnerInvitationStatus.PENDING, invitedBy: commissioner.id, expiresAt });
    expect(created.acceptedAt).toBeUndefined();
    await expect(repo.findById(created.id)).resolves.toEqual(created);
  });

  it('lists a league\'s invitations newest first, leaving out another league\'s', async () => {
    const { league, commissioner, squad, other, otherSquad } = await seedSquad();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const older = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'older@integration.test'));
    await getPrisma().squadOwnerInvitation.update({ where: { id: older.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
    const newer = await repo.create(invitationTo(league.id, squad.id, commissioner.id, 'newer@integration.test', SquadOwnerInvitationStatus.REVOKED));
    await repo.create(invitationTo(other.league.id, otherSquad.id, other.commissioner.id, 'elsewhere@integration.test'));

    const listed = await repo.findByLeague(league.id);

    expect(listed.map((invitation) => invitation.id)).toEqual([newer.id, older.id]);
  });

  it('finds the newest pending invitation for an email in the league, leaving out a revoked one, another email and another league\'s', async () => {
    const { league, commissioner, squad, other, otherSquad } = await seedSquad();
    const repo = new PrismaSquadOwnerInvitationRepository(getAppPrisma());
    const email = 'pending-owner@integration.test';
    const older = await repo.create(invitationTo(league.id, squad.id, commissioner.id, email));
    await getPrisma().squadOwnerInvitation.update({ where: { id: older.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
    const newest = await repo.create(invitationTo(league.id, squad.id, commissioner.id, email));
    await repo.create(invitationTo(league.id, squad.id, commissioner.id, email, SquadOwnerInvitationStatus.REVOKED));
    await repo.create(invitationTo(other.league.id, otherSquad.id, other.commissioner.id, 'only-elsewhere@integration.test'));

    await expect(repo.findPendingByLeagueAndEmail(league.id, email)).resolves.toMatchObject({ id: newest.id });
    await expect(repo.findPendingByLeagueAndEmail(league.id, 'only-elsewhere@integration.test')).resolves.toBeNull();
    await expect(repo.findPendingByLeagueAndEmail(other.league.id, email)).resolves.toBeNull();
  });
});

describe('PrismaLeagueInvitationRepository', () => {
  function linkInvitation(leagueId: string, invitedBy: string, maxUses: number) {
    return {
      leagueId,
      inviteCode: `LI-${randomUUID()}`,
      inviteType: InviteType.LINK,
      status: InvitationStatus.PENDING,
      maxUses,
      currentUses: 0,
      invitedBy,
    };
  }

  it('creates an invitation with the fields given and reads it back by code', async () => {
    const { league, commissioner } = await createLeague('League Invites');
    const repo = new PrismaLeagueInvitationRepository(getAppPrisma());

    const created = await repo.create({ ...linkInvitation(league.id, commissioner.id, 5), email: 'invited@integration.test' });

    expect(created).toMatchObject({ leagueId: league.id, email: 'invited@integration.test', inviteType: InviteType.LINK, status: InvitationStatus.PENDING, maxUses: 5, currentUses: 0, invitedBy: commissioner.id });
    await expect(repo.findByCode(created.inviteCode)).resolves.toEqual(created);
  });

  it('changes only the fields an update names on the one invitation, leaving another alone', async () => {
    const { league, commissioner } = await createLeague('Invite Edits');
    const repo = new PrismaLeagueInvitationRepository(getAppPrisma());
    const edited = await repo.create(linkInvitation(league.id, commissioner.id, 5));
    const untouched = await repo.create(linkInvitation(league.id, commissioner.id, 5));

    const revoked = await repo.update(edited.id, { status: InvitationStatus.REVOKED });

    expect(revoked).toMatchObject({ id: edited.id, status: InvitationStatus.REVOKED, inviteCode: edited.inviteCode, maxUses: 5, currentUses: 0 });
    await expect(repo.findById(untouched.id)).resolves.toMatchObject({ status: InvitationStatus.PENDING });
  });

  it('counts a use given a stale copy of the invitation by reading the row again, and refuses one once the reread shows it used up', async () => {
    const { league, commissioner } = await createLeague('Invite Uses');
    const repo = new PrismaLeagueInvitationRepository(getAppPrisma());
    const open = await repo.create(linkInvitation(league.id, commissioner.id, 3));
    const nearlyUsed = await repo.create(linkInvitation(league.id, commissioner.id, 1));
    // Another taker's use, committed after these copies were read.
    await getPrisma().leagueInvitation.update({ where: { id: open.id }, data: { currentUses: 1 } });
    await getPrisma().leagueInvitation.update({ where: { id: nearlyUsed.id }, data: { currentUses: 1, status: InvitationStatus.ACCEPTED } });

    const counted = await repo.recordUse(open, null);
    const refused = await repo.recordUse(nearlyUsed, null);

    expect(counted).toMatchObject({ id: open.id, currentUses: 2, status: InvitationStatus.PENDING });
    expect(refused).toBeNull();
    await expect(repo.findById(nearlyUsed.id)).resolves.toMatchObject({ currentUses: 1 });
  });
});

describe('PrismaLeaguePaymentRepository', () => {
  async function seedPayments() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Payments');
    const other = await createLeague('Other Payments');
    const line = (leagueId: string, payerId: string, kind: LeaguePaymentKind, paidAt: string, description: string) =>
      prisma.leaguePayment.create({ data: { leagueId, payerId, kind, amountCents: 0, description, paidAt: new Date(paidAt) } });
    const older = await line(league.id, commissioner.id, LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, '2026-03-01T00:00:00Z', 'Older line');
    const newer = await line(league.id, other.commissioner.id, LeaguePaymentKind.CONTEST_EXPANSION_GRANT, '2026-04-01T00:00:00Z', 'Newer line');
    const elsewhere = await line(other.league.id, commissioner.id, LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, '2026-05-01T00:00:00Z', 'Elsewhere line');
    return { league, commissioner, other, older, newer, elsewhere };
  }

  it('lists a league\'s payments newest first with each payer, leaving out another league\'s', async () => {
    const { league, commissioner, older, newer } = await seedPayments();

    const lines = await new PrismaLeaguePaymentRepository(getAppPrisma()).listForLeague(league.id);

    expect(lines.map((line) => line.id)).toEqual([newer.id, older.id]);
    expect(lines[1]).toMatchObject({ payer: { id: commissioner.id }, grantReason: null });
  });

  it('lists a payer\'s payments of the named kinds across leagues, newest first, leaving out another kind and another payer\'s', async () => {
    const { commissioner, league, other, older, elsewhere } = await seedPayments();

    const lines = await new PrismaLeaguePaymentRepository(getAppPrisma()).listForPayer(commissioner.id, [LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF]);

    expect(lines.map((line) => [line.id, line.league.id])).toEqual([[elsewhere.id, other.league.id], [older.id, league.id]]);
  });
});

describe('PrismaLeagueRepository.findByCode', () => {
  it('reads the league with the code, and null for a code no league has', async () => {
    const { league } = await createLeague('Coded');
    await createLeague('Other Coded');
    const repo = new PrismaLeagueRepository(getAppPrisma());

    await expect(repo.findByCode(league.leagueCode)).resolves.toMatchObject({ id: league.id });
    await expect(repo.findByCode(`NOPE${randomUUID().slice(0, 6)}`)).resolves.toBeNull();
  });
});

describe('PrismaUserRepository create and findByEmail', () => {
  it('creates a user with the fields and password hash given, and finds them by email, null for an email no one has', async () => {
    const users = new PrismaUserRepository(getAppPrisma());
    const email = `created-${randomUUID()}@integration.test`;

    const created = await users.create(
      { email, username: email, firstName: 'Cleo', lastName: 'Created', status: UserStatus.ACTIVE, timezone: 'America/Chicago' },
      { passwordHash: 'stored-hash' },
    );

    expect(created).toMatchObject({ email, firstName: 'Cleo', lastName: 'Created', status: UserStatus.ACTIVE, isRootAdmin: false, timezone: 'America/Chicago' });
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: created.id } })).passwordHash).toBe('stored-hash');
    await expect(users.findByEmail(email)).resolves.toMatchObject({ id: created.id });
    await expect(users.findByEmail(`nobody-${randomUUID()}@integration.test`)).resolves.toBeNull();
  });
});
