import { expect } from '@jest/globals';
import {
  ContestStatus,
  LeagueIconKey,
  LeagueMembershipStatus,
  LeagueRole,
  PlanFeature,
  SquadMembershipStatus,
} from '@poolmaster/shared/domain';
import {
  LeagueCodeConflictError,
  LeagueNotFoundError,
  LeagueOperationError,
  LeagueService,
  type UpdateLeagueCupSettingsInput,
} from '../../../packages/core-api/src/modules/leagues/service';
import { ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE, InMemoryChampionshipProfiles, InMemoryPointsProfiles, passThroughCupSettings, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { inMemoryLeagueWorld, type InMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { asPrismaClient } from '../../support/prisma-double';
import { expectDefined } from '../../support/expect-defined';

/** Every plan feature: a league on Platinum. */
const ALL_FEATURES: ReadonlySet<PlanFeature> = new Set(Object.values(PlanFeature));

/**
 * LeagueService use cases against the in-memory league world: what each operation leaves
 * stored, and which typed error each refusal raises.
 */

/** The profile repositories, and a pass-through cup settings transaction over the world's leagues. */
function profileDeps(world: InMemoryLeagueWorld, pointsProfiles: InMemoryPointsProfiles) {
  return { pointsProfiles, championshipProfiles: new InMemoryChampionshipProfiles(), cupSettings: passThroughCupSettings(world.leagues, pointsProfiles) };
}

function serviceFor(world: InMemoryLeagueWorld, extra: { prisma?: ReturnType<typeof asPrismaClient> } = {}) {
  return new LeagueService({
    leagues: world.leagues,
    memberships: world.memberships,
    joins: world.joins,
    users: world.users,
    ...profileDeps(world, new InMemoryPointsProfiles(() => world.tables.leagues.rows.values())),
    ...(extra.prisma ? { prisma: extra.prisma } : {}),
  });
}

/** Championship settings on the Standard profile counting all contests, with these changes. */
function settings(overrides: Partial<UpdateLeagueCupSettingsInput> = {}): UpdateLeagueCupSettingsInput {
  return {
    cupName: 'Cup',
    platformPointsProfileId: STANDARD_PROFILE.id,
    customPoints: null,
    platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
    hallOfLameVisible: true,
    ...overrides,
  };
}

describe('LeagueService — creating a league', () => {
  it('makes the creator the only ACTIVE COMMISSIONER and gives them a team they own', async () => {
    const world = inMemoryLeagueWorld();
    const creator = world.addUser({ firstName: 'Casey', lastName: 'Commish' });

    const { league, membership } = await serviceFor(world).createLeague({
      createdBy: creator.id,
      name: 'Office Pool',
      leagueCode: 'OFFICE',
    });

    expect(league).toMatchObject({ leagueCode: 'OFFICE', isActive: true, iconKey: LeagueIconKey.TROPHY });
    expect(membership).toMatchObject({ role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE });
    const squadMembership = world.squadMembershipOf(league.id, creator.id);
    expect(squadMembership?.status).toBe(SquadMembershipStatus.ACTIVE);
    expect(world.tables.squads.get(expectDefined(squadMembership).squadId)?.isActive).toBe(true);
  });

  it('refuses a league code already in use with LeagueCodeConflictError (409) and creates nothing', async () => {
    const world = inMemoryLeagueWorld();
    world.addLeague({ leagueCode: 'TAKEN' });
    const creator = world.addUser();

    const attempt = serviceFor(world).createLeague({ createdBy: creator.id, name: 'Dup', leagueCode: 'TAKEN' });

    await expect(attempt).rejects.toBeInstanceOf(LeagueCodeConflictError);
    await expect(attempt).rejects.toMatchObject({ statusCode: 409, code: 'LEAGUE_CODE_CONFLICT' });
    expect(world.tables.leagues.where(() => true)).toHaveLength(1);
    expect(world.tables.memberships.where(() => true)).toHaveLength(0);
  });

  it('refuses every email role address as a league code, since league email comes from <code>@, and creates nothing', async () => {
    const world = inMemoryLeagueWorld();
    const creator = world.addUser();
    const service = serviceFor(world);

    for (const leagueCode of ['NOREPLY', 'POSTMASTER', 'ABUSE', 'ADMIN', 'SUPPORT', 'SECURITY', 'BOUNCE', 'HOSTMASTER', 'WEBMASTER']) {
      await expect(service.createLeague({ createdBy: creator.id, name: 'Role', leagueCode }))
        .rejects.toMatchObject({ statusCode: 400, code: 'LEAGUE_CODE_RESERVED' });
    }
    expect(world.tables.leagues.where(() => true)).toHaveLength(0);
    expect(world.tables.memberships.where(() => true)).toHaveLength(0);
  });

  it('stores a whitespace-only description as no description rather than as blank text', async () => {
    const world = inMemoryLeagueWorld();
    const creator = world.addUser();

    const { league } = await serviceFor(world).createLeague({
      createdBy: creator.id,
      name: 'Blank',
      leagueCode: 'BLANK',
      description: '   ',
    });

    expect(world.tables.leagues.get(league.id)?.description ?? null).toBeNull();
  });
});

describe('LeagueService — finding leagues', () => {
  it('finds a league by code case-insensitively, because codes are stored upper-case', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ leagueCode: 'MIXED' });

    await expect(serviceFor(world).findByCode('mixed')).resolves.toMatchObject({ id: league.id });
  });

  it('finds a league by code with the viewer\'s own membership of any status, null for a non-member, and null for an unknown code or id', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ leagueCode: 'ROSTER' });
    const active = world.addUser();
    const removed = world.addUser();
    const outsider = world.addUser();
    world.addMember({ league, user: active, role: LeagueRole.COMMISSIONER });
    const { membership } = world.addMember({ league, user: removed });
    world.tables.memberships.patch(membership.id, { status: LeagueMembershipStatus.INACTIVE });
    const service = serviceFor(world);

    const asActive = await service.getLeagueByCodeForViewer('roster', active.id);
    expect(asActive?.league.id).toBe(league.id);
    expect(asActive?.membership).toMatchObject({ userId: active.id, status: LeagueMembershipStatus.ACTIVE });
    const asRemoved = await service.getLeagueByCodeForViewer('ROSTER', removed.id);
    expect(asRemoved?.membership).toMatchObject({ userId: removed.id, status: LeagueMembershipStatus.INACTIVE });
    const asOutsider = await service.getLeagueForViewer(league.id, outsider.id);
    expect(asOutsider).toEqual({ league: expect.objectContaining({ id: league.id }), membership: null });
    await expect(service.getLeagueByCodeForViewer('MISSING', active.id)).resolves.toBeNull();
    await expect(service.getLeagueForViewer('missing', active.id)).resolves.toBeNull();
  });
});

describe('LeagueService — the caller\'s league list', () => {
  it('omits a league the viewer was removed from, so the list never returns a league without the viewer\'s membership', async () => {
    const world = inMemoryLeagueWorld();
    const viewer = world.addUser();
    const kept = world.addLeague({ name: 'Kept' });
    const left = world.addLeague({ name: 'Left' });
    world.addMember({ league: kept, user: viewer });
    const { membership } = world.addMember({ league: left, user: viewer });
    world.tables.memberships.patch(membership.id, { status: LeagueMembershipStatus.INACTIVE });

    const rows = await serviceFor(world).listLeagues({ userId: viewer.id });

    expect(rows.map((row) => row.league.name)).toEqual(['Kept']);
    expect(rows.every((row) => row.membership !== null)).toBe(true);
  });

  it('narrows the caller\'s leagues by a case-insensitive name search and by isActive', async () => {
    const world = inMemoryLeagueWorld();
    const viewer = world.addUser();
    for (const [name, isActive] of [['Golf Masters', true], ['Golf Archive', false], ['Hoops', true]] as const) {
      world.addMember({ league: world.addLeague({ name, isActive }), user: viewer });
    }
    const service = serviceFor(world);

    const golf = await service.listLeagues({ userId: viewer.id, filters: { search: '  GOLF ' } });
    const activeGolf = await service.listLeagues({
      userId: viewer.id,
      filters: { search: 'golf', isActive: true },
    });

    expect(golf.map((row) => row.league.name).sort()).toEqual(['Golf Archive', 'Golf Masters']);
    expect(activeGolf.map((row) => row.league.name)).toEqual(['Golf Masters']);
  });

  it('reports real member and active-contest counts, counting OPEN through ACTIVE contests but not DRAFT', async () => {
    const world = inMemoryLeagueWorld();
    const viewer = world.addUser();
    const league = world.addLeague();
    world.addMember({ league, user: viewer, role: LeagueRole.COMMISSIONER });
    world.addMember({ league, user: world.addUser() });
    const groupBy = jest.fn().mockResolvedValue([{ leagueId: league.id, _count: { _all: 3 } }]);

    const [row] = await serviceFor(world, { prisma: asPrismaClient({ contest: { groupBy } }) })
      .listLeagues({ userId: viewer.id });

    expect(row).toMatchObject({ memberCount: 2, activeContestCount: 3 });
    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: [ContestStatus.OPEN, ContestStatus.ACTIVE] },
      }),
    }));
  });

  it('returns no rows and no counts for a viewer with no leagues', async () => {
    const world = inMemoryLeagueWorld();
    await expect(serviceFor(world).listLeagues({ userId: world.addUser().id })).resolves.toEqual([]);
  });
});

describe('LeagueService — lifecycle', () => {
  it('inactivates an active league and refuses a second inactivation with LEAGUE_ALREADY_INACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const service = serviceFor(world);

    await expect(service.inactivateLeague(league.id)).resolves.toMatchObject({ isActive: false });
    await expect(service.inactivateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_INACTIVE' });
  });

  it('reactivates an inactive league and refuses activating an active one with LEAGUE_ALREADY_ACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ isActive: false });
    const service = serviceFor(world);

    await expect(service.activateLeague(league.id)).resolves.toMatchObject({ isActive: true });
    await expect(service.activateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_ACTIVE' });
  });

  it.each([
    ['inactivateLeague', (service: LeagueService) => service.inactivateLeague('missing')],
    ['activateLeague', (service: LeagueService) => service.activateLeague('missing')],
    ['updateLeagueDetails', (service: LeagueService) => service.updateLeagueDetails('missing', { name: 'x', iconKey: LeagueIconKey.TROPHY })],
    ['deleteInactiveLeague', (service: LeagueService) => service.deleteInactiveLeague('missing', 'X')],
    ['updateCupSettings', (service: LeagueService) => service.updateCupSettings('missing', settings(), ALL_FEATURES)],
  ])('%s on an unknown league throws LeagueNotFoundError naming the league', async (_name, act) => {
    const attempt = act(serviceFor(inMemoryLeagueWorld()));
    await expect(attempt).rejects.toBeInstanceOf(LeagueNotFoundError);
    await expect(attempt).rejects.toThrow('League not found: missing');
  });
});

describe('LeagueService — editing details and icon', () => {
  it('replaces the name and trims the description of an active league', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ name: 'Old', description: 'Old text' });

    await serviceFor(world).updateLeagueDetails(league.id, { name: 'New', description: '  New text  ', iconKey: LeagueIconKey.TROPHY });

    expect(world.tables.leagues.get(league.id)).toMatchObject({ name: 'New', description: 'New text' });
  });

  it('clears the description when the commissioner saves it empty, instead of keeping the old text', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ description: 'Stale rules link' });

    await serviceFor(world).updateLeagueDetails(league.id, { name: league.name, description: '   ', iconKey: league.iconKey });

    expect(world.tables.leagues.get(league.id)?.description ?? null).toBeNull();
  });

  it('clears the description when the update omits it, as the PUT details contract documents', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ description: 'Old text' });

    await serviceFor(world).updateLeagueDetails(league.id, { name: 'Renamed', iconKey: league.iconKey });

    expect(world.tables.leagues.get(league.id)).toMatchObject({ name: 'Renamed', iconKey: league.iconKey });
    expect(world.tables.leagues.get(league.id)?.description ?? null).toBeNull();
  });

  it('refuses edits on an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, leaving name and icon unchanged', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ name: 'Frozen', isActive: false, iconKey: LeagueIconKey.TROPHY });
    const service = serviceFor(world);

    await expect(service.updateLeagueDetails(league.id, { name: 'Thawed', iconKey: LeagueIconKey.SOCCER_BALL }))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', statusCode: 400 });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ name: 'Frozen', iconKey: LeagueIconKey.TROPHY });
  });

  it('stores a new icon together with the name and description in the same save', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ name: 'Old', iconKey: LeagueIconKey.TROPHY });

    await serviceFor(world).updateLeagueDetails(league.id, {
      name: 'New',
      description: 'New text',
      iconKey: LeagueIconKey.SOCCER_BALL,
    });

    expect(world.tables.leagues.get(league.id)).toMatchObject({
      name: 'New',
      description: 'New text',
      iconKey: LeagueIconKey.SOCCER_BALL,
    });
  });
});

describe('LeagueService — championship settings', () => {
  it('stores a trimmed championship name, a picked points profile, Cup contests and a hidden Hall of Lame on an active league', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();

    await serviceFor(world).updateCupSettings(league.id, settings({
      cupName: '  Big Dawgs Cup  ',
      platformPointsProfileId: TOP_TEN_PROFILE.id,
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
      hallOfLameVisible: false,
    }), ALL_FEATURES);

    expect(world.tables.leagues.get(league.id)).toMatchObject({
      cupName: 'Big Dawgs Cup',
      platformPointsProfileId: TOP_TEN_PROFILE.id,
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
      hallOfLameVisible: false,
    });
  });

  it('makes custom points the league\'s own profile, reuses it for the same points, and makes a new one when they change', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const service = serviceFor(world);
    const custom = (points: number[]) => settings({ platformPointsProfileId: null, customPoints: points.map((value, index) => ({ place: index + 1, points: value })) });

    await service.updateCupSettings(league.id, custom([10, 6, 3]), ALL_FEATURES);
    const first = world.tables.leagues.get(league.id)?.platformPointsProfileId;
    await service.updateCupSettings(league.id, custom([10, 6, 3]), ALL_FEATURES);
    const same = world.tables.leagues.get(league.id)?.platformPointsProfileId;
    await service.updateCupSettings(league.id, custom([12, 6]), ALL_FEATURES);
    const changed = world.tables.leagues.get(league.id)?.platformPointsProfileId;

    expect(first).not.toBe(STANDARD_PROFILE.id);
    expect(same).toBe(first);
    expect(changed).not.toBe(first);
  });

  it('removes the league\'s own custom points once it picks a platform profile and nothing froze them', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const pointsProfiles = new InMemoryPointsProfiles(() => world.tables.leagues.rows.values());
    const service = new LeagueService({ leagues: world.leagues, memberships: world.memberships, joins: world.joins, users: world.users, ...profileDeps(world, pointsProfiles) });

    await service.updateCupSettings(league.id, settings({ platformPointsProfileId: null, customPoints: [{ place: 1, points: 5 }] }), ALL_FEATURES);
    const own = world.tables.leagues.get(league.id)?.platformPointsProfileId;
    await service.updateCupSettings(league.id, settings(), ALL_FEATURES);

    expect(pointsProfiles.profiles.some((profile) => profile.id === own)).toBe(false);
    expect(world.tables.leagues.get(league.id)).toMatchObject({ platformPointsProfileId: STANDARD_PROFILE.id });
  });

  it.each([
    ['both a profile and custom points', settings({ customPoints: [{ place: 1, points: 5 }] })],
    ['neither a profile nor custom points', settings({ platformPointsProfileId: null })],
    ['custom points with a place missing', settings({ platformPointsProfileId: null, customPoints: [{ place: 1, points: 5 }, { place: 3, points: 1 }] })],
    ['custom points earning more lower down', settings({ platformPointsProfileId: null, customPoints: [{ place: 1, points: 1 }, { place: 2, points: 5 }] })],
  ])('refuses %s with CUP_CUSTOM_POINTS_INVALID and leaves the settings unchanged', async (_case, update) => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup' });

    await expect(serviceFor(world).updateCupSettings(league.id, { ...update, cupName: 'New Cup' }, ALL_FEATURES))
      .rejects.toMatchObject({ code: 'CUP_CUSTOM_POINTS_INVALID', statusCode: 400 });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', platformPointsProfileId: STANDARD_PROFILE.id });
  });

  it('refuses another league\'s own custom points with 422 POINTS_PROFILE_NOT_ALLOWED, and an unknown championship profile with 422 CHAMPIONSHIP_PROFILE_NOT_FOUND', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup' });
    const other = world.addLeague();
    const service = serviceFor(world);
    await service.updateCupSettings(other.id, settings({ platformPointsProfileId: null, customPoints: [{ place: 1, points: 5 }] }), ALL_FEATURES);
    const othersOwn = world.tables.leagues.get(other.id)?.platformPointsProfileId ?? '';

    await expect(service.updateCupSettings(league.id, settings({ cupName: 'New Cup', platformPointsProfileId: othersOwn }), ALL_FEATURES))
      .rejects.toMatchObject({ code: 'POINTS_PROFILE_NOT_ALLOWED', statusCode: 422 });
    await expect(service.updateCupSettings(league.id, settings({ cupName: 'New Cup', platformChampionshipProfileId: 'b0000000-0000-4000-8000-0000000000ff' }), ALL_FEATURES))
      .rejects.toMatchObject({ code: 'CHAMPIONSHIP_PROFILE_NOT_FOUND', statusCode: 422 });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', platformPointsProfileId: STANDARD_PROFILE.id });
  });

  it('refuses a Hall of Lame switch with PLAN_FEATURE_NOT_INCLUDED naming RECORD_BOOK when the plan lacks the record book, leaving the settings unchanged', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup', hallOfLameVisible: true });
    const withoutRecordBook = new Set([PlanFeature.CUP_SETTINGS]);

    await expect(serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'New Cup', hallOfLameVisible: false }), withoutRecordBook))
      .rejects.toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', feature: PlanFeature.RECORD_BOOK });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', hallOfLameVisible: true });
  });

  it('saves the other championship settings without the record book while the Hall of Lame stays as it is', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ hallOfLameVisible: true });

    await serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'New Cup', platformPointsProfileId: TOP_TEN_PROFILE.id }), new Set([PlanFeature.CUP_SETTINGS]));

    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'New Cup', platformPointsProfileId: TOP_TEN_PROFILE.id });
  });

  it('refuses championship settings on an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ isActive: false, cupName: 'Frozen Cup' });

    await expect(serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'Thawed Cup' }), ALL_FEATURES))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', statusCode: 400 });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Frozen Cup' });
  });
});

describe('LeagueService — permanent delete', () => {
  it('refuses to delete an active league with LEAGUE_DELETE_REQUIRES_INACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ leagueCode: 'LIVE' });

    await expect(serviceFor(world).deleteInactiveLeague(league.id, 'LIVE'))
      .rejects.toMatchObject({ code: 'LEAGUE_DELETE_REQUIRES_INACTIVE' });
  });

  it('refuses a confirmation that differs from the league code, even only by case', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ leagueCode: 'GONE', isActive: false });

    await expect(serviceFor(world).deleteInactiveLeague(league.id, 'gone'))
      .rejects.toMatchObject({ code: 'LEAGUE_DELETE_CONFIRMATION_MISMATCH' });
  });

  it('reports LEAGUE_DELETE_UNAVAILABLE as a 500 when the service has no database handle to delete with', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ leagueCode: 'GONE', isActive: false });

    const attempt = serviceFor(world).deleteInactiveLeague(league.id, 'GONE');

    await expect(attempt).rejects.toBeInstanceOf(LeagueOperationError);
    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_DELETE_UNAVAILABLE', statusCode: 500 });
  });
});
