import { testDomainEvents } from '../../support/domain-events';
import { randomUUID } from 'node:crypto';
import type { MembershipRepositories } from '@poolmaster/shared/db';
import {
  ContestStatus,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  SquadStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
} from '@poolmaster/shared/domain';
import {
  PrismaLeagueMembershipRepository,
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
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests, leagueMembershipCache,
  integrationAdapters,
} from '../helpers';
import { emailServiceInto } from '../../support/email-service';
import { anySeasonId } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { rowLocksOver } from '../../support/lock-code';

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
  return new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache,
    leagues: new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    memberships: new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
    joins: new PrismaLeagueJoinTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
    users: new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    pointsProfiles: new PrismaPointsProfileRepository(getAppPrisma()),
    championshipProfiles: new PrismaChampionshipProfileRepository(getAppPrisma()),
      cupSettings: new PrismaLeagueCupSettingsTransaction(getAppPrisma()),
    contests: integrationAdapters().contests,
  });
}

function ownerInvitationService() {
  return new SquadOwnerInvitationService({ now: () => new Date(),
    squadOwnerInvitations: new PrismaSquadOwnerInvitationRepository(getAppPrisma()),
    leagueMemberships: new PrismaLeagueMembershipRepository(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
    squads: new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    squadMemberships: new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    users: new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    leagues: new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    domainEvents: testDomainEvents(),
    membershipTransaction: new PrismaMembershipTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())),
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
    await repos.leagueMemberships.inactivate(seeded.membership.id);
    await repos.squadMemberships.inactivate(seeded.squadMembership);
    await repos.squads.inactivateIfOwnerless(seeded.squad.id);
    await repos.squadOwnerInvitations.revokePending(seeded.invitation.id);
  }

  async function stored(seeded: Awaited<ReturnType<typeof memberWithTeamAndInvitation>>) {
    const prisma = getPrisma();
    return {
      membership: (await prisma.leagueMembership.findUniqueOrThrow({ where: { id: seeded.membership.id } })).status,
      squadMembership: (await prisma.squadMembership.findUniqueOrThrow({ where: { id: seeded.squadMembership.id } })).status,
      squadStatus: (await prisma.squad.findUniqueOrThrow({ where: { id: seeded.squad.id } })).status,
      invitation: (await prisma.squadOwnerInvitation.findUniqueOrThrow({ where: { id: seeded.invitation.id } })).status,
    };
  }

  it('commits writes to all four membership tables when the work resolves', async () => {
    const seeded = await memberWithTeamAndInvitation();

    await new PrismaMembershipTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).run((repos) => endEverything(repos, seeded));

    expect(await stored(seeded)).toEqual({
      membership: LeagueMembershipStatus.INACTIVE,
      squadMembership: SquadMembershipStatus.INACTIVE,
      squadStatus: SquadStatus.INACTIVE,
      invitation: SquadOwnerInvitationStatus.REVOKED,
    });
  });

  it('rolls back every write in all four tables when the work throws after making them', async () => {
    const seeded = await memberWithTeamAndInvitation();

    await expect(new PrismaMembershipTransaction(getAppPrisma(), leagueMembershipCache, rowLocksOver(getAppPrisma())).run(async (repos) => {
      await endEverything(repos, seeded);
      throw new Error('fails after the last write');
    })).rejects.toThrow('fails after the last write');

    expect(await stored(seeded)).toEqual({
      membership: LeagueMembershipStatus.ACTIVE,
      squadMembership: SquadMembershipStatus.ACTIVE,
      squadStatus: SquadStatus.ACTIVE,
      invitation: SquadOwnerInvitationStatus.PENDING,
    });
  });
});

// #1165 — a squad read with its owners, which the team list and a team page use instead of
// reading the squad, its memberships and every user in the league per team.
describe('PrismaSquadRepository squad details', () => {
  /** A squad, created ACTIVE; `status: INACTIVE` then ends it, ownerless, through its owner (#3024). */
  async function createSquad(leagueId: string, name: string, createdBy: string, status: SquadStatus = SquadStatus.ACTIVE) {
    const squad = await getPrisma().squad.create({ data: { leagueId, name, createdBy } });
    if (status === SquadStatus.INACTIVE) {
      await asWriteRoute(() => new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).inactivateIfOwnerless(squad.id));
    }
    return getPrisma().squad.findUniqueOrThrow({ where: { id: squad.id } });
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
    const second = await createSquad(league.id, 'Retired Team', commissioner.id, SquadStatus.INACTIVE);
    await createSquad(other.league.id, 'Other League Team', other.commissioner.id);
    await addOwner(first.id, league.id, coOwner.user.id, new Date('2026-04-02T00:00:00Z'));
    await addOwner(first.id, league.id, commissioner.id, new Date('2026-04-01T00:00:00Z'));
    await addOwner(second.id, league.id, leftOwner.user.id, new Date('2026-04-03T00:00:00Z'), SquadMembershipStatus.INACTIVE);

    const details = await new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findDetailsByLeague(league.id);

    expect(details.map((squad) => [squad.name, squad.status])).toEqual([['First Team', SquadStatus.ACTIVE], ['Retired Team', SquadStatus.INACTIVE]]);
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
    const repo = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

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
    const repo = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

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
    const repo = new PrismaSquadMembershipRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const edge = await repo.findByLeagueAndUserWithSquadName(league.id, commissioner.id);

    expect(edge?.squadId).toBe(squad.id);
    expect(edge?.squadName).toBe('Commissioner Team');
    expect(await repo.findByLeagueAndUserWithSquadName(league.id, noTeam.user.id)).toBeNull();
  });

  it('reads a team by id and null for an unknown id, and lists a league\'s active teams by default and every team when asked', async () => {
    const { league, commissioner } = await createLeague('Lists');
    const active = await createSquad(league.id, 'Active Team', commissioner.id);
    const retired = await createSquad(league.id, 'Retired Team', commissioner.id, SquadStatus.INACTIVE);
    const repo = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await expect(repo.findById(active.id)).resolves.toMatchObject({ id: active.id, name: 'Active Team' });
    await expect(repo.findById(randomUUID())).resolves.toBeNull();
    expect((await repo.findByLeague(league.id)).map((squad) => squad.id)).toEqual([active.id]);
    expect((await repo.findByLeague(league.id, true)).map((squad) => squad.id)).toEqual([active.id, retired.id]);
  });

  it('changes only the details an edit names, keeping the icon when only the name changes', async () => {
    const { league, commissioner } = await createLeague('Edits');
    const squad = await createSquad(league.id, 'Before', commissioner.id);
    const repo = new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const withIcon = await repo.editDetails(squad.id, { iconKey: TeamIconKey.CAPTAIN_SMILE_OCEAN });
    const renamed = await repo.editDetails(squad.id, { name: 'After' });

    expect(withIcon).toMatchObject({ name: 'Before', iconKey: TeamIconKey.CAPTAIN_SMILE_OCEAN, status: SquadStatus.ACTIVE });
    expect(renamed).toMatchObject({ name: 'After', iconKey: TeamIconKey.CAPTAIN_SMILE_OCEAN, status: SquadStatus.ACTIVE });
  });

  it('counts only the league\'s active teams', async () => {
    const { league, commissioner } = await createLeague('Count');
    const other = await createLeague('Elsewhere');
    await createSquad(league.id, 'Active One', commissioner.id);
    await createSquad(league.id, 'Active Two', commissioner.id);
    await createSquad(league.id, 'Inactive', commissioner.id, SquadStatus.INACTIVE);
    await createSquad(other.league.id, 'Other League', other.commissioner.id);

    expect(await new PrismaSquadRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).countActiveByLeague(league.id)).toBe(2);
  });
});
