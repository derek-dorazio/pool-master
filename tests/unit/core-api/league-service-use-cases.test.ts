import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { expect } from '@jest/globals';
import { LeagueStatus,
  LeagueIconKey,
  LeagueMembershipStatus,
  type LeaguePointsChoice,
  LeagueRole,
  PlanFeature,
  PointsSource,
  SquadMembershipStatus,
  SquadStatus,
} from '@poolmaster/shared/domain';
import {
  LeagueService,
  type UpdateLeagueCupSettingsInput,
  type LeagueServiceDeps,
} from '../../../packages/core-api/src/modules/leagues/service';
import { unexercised } from '../../support/unexercised';
import { ALL_CONTESTS_PROFILE, CUP_CONTESTS_PROFILE, InMemoryChampionshipProfiles, InMemoryPointsProfiles, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';
import { inMemoryLeagueWorld, type InMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { expectDefined } from '../../support/expect-defined';

/** A membership cache of the test's own, as the app's composition root builds one (#3004). */
const leagueMembershipCache = new LeagueMembershipCache(30_000, () => new Date());

/** Every plan feature: a league on Platinum. */
const ALL_FEATURES: ReadonlySet<PlanFeature> = new Set(Object.values(PlanFeature));

/**
 * LeagueService use cases against the in-memory league world: what each operation leaves
 * stored, and which typed error each refusal raises.
 */

/** The profile repositories. */
function profileDeps(pointsProfiles: InMemoryPointsProfiles) {
  return { pointsProfiles, championshipProfiles: new InMemoryChampionshipProfiles() };
}

/** No test here deletes a league: `league-delete.test.ts` does. */
const NO_LEAGUE_DELETE: LeagueServiceDeps['leagueDelete'] = { deleteInactive: unexercised('LeagueDelete.deleteInactive') };

function serviceFor(world: InMemoryLeagueWorld) {
  return new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache,
    leagues: world.leagues,
    memberships: world.memberships,
    squads: world.squads, squadMemberships: world.squadMemberships,
    users: world.users,
    ...profileDeps(new InMemoryPointsProfiles(() => world.tables.leagues.rows.values())),
    leagueDelete: NO_LEAGUE_DELETE,
  });
}

/** Championship settings on the Standard profile counting all contests, with these changes and these points. */
function settings(
  overrides: Partial<Pick<UpdateLeagueCupSettingsInput, 'cupName' | 'platformChampionshipProfileId' | 'hallOfLameVisible'>> = {},
  points: LeaguePointsChoice = picked(STANDARD_PROFILE.id),
): UpdateLeagueCupSettingsInput {
  return {
    cupName: 'Cup',
    platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
    hallOfLameVisible: true,
    ...overrides,
    ...points,
  };
}

/** A platform points profile picked. */
function picked(platformPointsProfileId: string): LeaguePointsChoice {
  return { pointsSource: PointsSource.PROFILE, platformPointsProfileId };
}

/** The league's own points, 1st place first. */
function custom(...customPoints: number[]): LeaguePointsChoice {
  return { pointsSource: PointsSource.CUSTOM, customPoints };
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

    expect(league).toMatchObject({ leagueCode: 'OFFICE', status: LeagueStatus.ACTIVE, iconKey: LeagueIconKey.TROPHY });
    expect(membership).toMatchObject({ role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE });
    const squadMembership = world.squadMembershipOf(league.id, creator.id);
    expect(squadMembership?.status).toBe(SquadMembershipStatus.ACTIVE);
    expect(world.tables.squads.get(expectDefined(squadMembership).squadId)?.status).toBe(SquadStatus.ACTIVE);
  });

  it('refuses a league code already in use with LEAGUE_CODE_CONFLICT and creates nothing', async () => {
    const world = inMemoryLeagueWorld();
    world.addLeague({ leagueCode: 'TAKEN' });
    const creator = world.addUser();

    const attempt = serviceFor(world).createLeague({ createdBy: creator.id, name: 'Dup', leagueCode: 'TAKEN' });

    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_CODE_CONFLICT', details: { field: 'leagueCode' } });
    expect(world.tables.leagues.where(() => true)).toHaveLength(1);
    expect(world.tables.memberships.where(() => true)).toHaveLength(0);
  });

  it('refuses every email role address as a league code, since league email comes from <code>@, and creates nothing', async () => {
    const world = inMemoryLeagueWorld();
    const creator = world.addUser();
    const service = serviceFor(world);

    for (const leagueCode of ['NOREPLY', 'POSTMASTER', 'ABUSE', 'ADMIN', 'SUPPORT', 'SECURITY', 'BOUNCE', 'HOSTMASTER', 'WEBMASTER']) {
      await expect(service.createLeague({ createdBy: creator.id, name: 'Role', leagueCode }))
        .rejects.toMatchObject({ code: 'LEAGUE_CODE_RESERVED', details: { field: 'leagueCode' } });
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

  it('returns no rows for a viewer with no leagues', async () => {
    const world = inMemoryLeagueWorld();
    await expect(serviceFor(world).listLeagues({ userId: world.addUser().id })).resolves.toEqual([]);
  });
});

describe('LeagueService — lifecycle', () => {
  it('inactivates an active league and refuses a second inactivation with LEAGUE_ALREADY_INACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const service = serviceFor(world);

    await expect(service.inactivateLeague(league.id)).resolves.toMatchObject({ status: LeagueStatus.INACTIVE });
    await expect(service.inactivateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_INACTIVE' });
  });

  it('reactivates an inactive league and refuses activating an active one with LEAGUE_ALREADY_ACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ status: LeagueStatus.INACTIVE });
    const service = serviceFor(world);

    await expect(service.activateLeague(league.id)).resolves.toMatchObject({ status: LeagueStatus.ACTIVE });
    await expect(service.activateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_ACTIVE' });
  });

  it('answers LEAGUE_ALREADY_INACTIVE when another inactivation wins between its read and its move', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const move = world.leagues.inactivate.bind(world.leagues);
    // The other request's move lands just before this one's.
    world.leagues.inactivate = async (id) => { await move(id); return move(id); };

    await expect(serviceFor(world).inactivateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_INACTIVE' });
    await expect(world.leagues.findById(league.id)).resolves.toMatchObject({ status: LeagueStatus.INACTIVE });
  });

  it('answers LEAGUE_ALREADY_ACTIVE when another activation wins between its read and its move', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ status: LeagueStatus.INACTIVE });
    const move = world.leagues.activate.bind(world.leagues);
    world.leagues.activate = async (id) => { await move(id); return move(id); };

    await expect(serviceFor(world).activateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_ACTIVE' });
  });

  it('answers 404 LEAGUE_NOT_FOUND when the league is deleted between its read and its move', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ status: LeagueStatus.INACTIVE });
    world.leagues.activate = async (id) => { world.tables.leagues.remove(id); return null; };

    await expect(serviceFor(world).activateLeague(league.id)).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it.each([
    ['inactivateLeague', (service: LeagueService) => service.inactivateLeague('missing')],
    ['activateLeague', (service: LeagueService) => service.activateLeague('missing')],
    ['updateLeagueDetails', (service: LeagueService) => service.updateLeagueDetails('missing', { name: 'x', iconKey: LeagueIconKey.TROPHY })],
    ['deleteInactiveLeague', (service: LeagueService) => service.deleteInactiveLeague('missing', 'X')],
    ['updateCupSettings', (service: LeagueService) => service.updateCupSettings('missing', settings(), ALL_FEATURES)],
  ])('%s on an unknown league throws LEAGUE_NOT_FOUND naming the league', async (_name, act) => {
    const attempt = act(serviceFor(inMemoryLeagueWorld()));
    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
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
    const league = world.addLeague({ name: 'Frozen', status: LeagueStatus.INACTIVE, iconKey: LeagueIconKey.TROPHY });
    const service = serviceFor(world);

    await expect(service.updateLeagueDetails(league.id, { name: 'Thawed', iconKey: LeagueIconKey.SOCCER_BALL }))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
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
      platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id,
      hallOfLameVisible: false,
    }, picked(TOP_TEN_PROFILE.id)), ALL_FEATURES);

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

    await service.updateCupSettings(league.id, settings({}, custom(10, 6, 3)), ALL_FEATURES);
    const first = world.tables.leagues.get(league.id)?.platformPointsProfileId;
    await service.updateCupSettings(league.id, settings({}, custom(10, 6, 3)), ALL_FEATURES);
    const same = world.tables.leagues.get(league.id)?.platformPointsProfileId;
    await service.updateCupSettings(league.id, settings({}, custom(12, 6)), ALL_FEATURES);
    const changed = world.tables.leagues.get(league.id)?.platformPointsProfileId;

    expect(first).not.toBe(STANDARD_PROFILE.id);
    expect(same).toBe(first);
    expect(changed).not.toBe(first);
  });

  it('removes the league\'s own custom points once it picks a platform profile and nothing froze them', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const pointsProfiles = new InMemoryPointsProfiles(() => world.tables.leagues.rows.values());
    const service = new LeagueService({ now: () => new Date(), membershipCache: leagueMembershipCache, leagues: world.leagues, memberships: world.memberships, squads: world.squads, squadMemberships: world.squadMemberships, users: world.users, ...profileDeps(pointsProfiles), leagueDelete: NO_LEAGUE_DELETE });

    await service.updateCupSettings(league.id, settings({}, custom(5)), ALL_FEATURES);
    const own = world.tables.leagues.get(league.id)?.platformPointsProfileId;
    await service.updateCupSettings(league.id, settings(), ALL_FEATURES);

    expect(pointsProfiles.profiles.some((profile) => profile.id === own)).toBe(false);
    expect(world.tables.leagues.get(league.id)).toMatchObject({ platformPointsProfileId: STANDARD_PROFILE.id });
  });

  it('refuses custom points earning more lower down with CUP_CUSTOM_POINTS_INVALID naming customPoints, and leaves the settings unchanged', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup' });

    await expect(serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'New Cup' }, custom(1, 5)), ALL_FEATURES))
      .rejects.toMatchObject({ code: 'CUP_CUSTOM_POINTS_INVALID', details: { field: 'customPoints' } });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', platformPointsProfileId: STANDARD_PROFILE.id });
  });

  it('refuses a league\'s own points picked by profile id, its own or another\'s, with POINTS_PROFILE_NOT_ALLOWED naming platformPointsProfileId, and an unknown championship profile with CHAMPIONSHIP_PROFILE_NOT_FOUND', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup' });
    const other = world.addLeague();
    const service = serviceFor(world);
    await service.updateCupSettings(other.id, settings({}, custom(5)), ALL_FEATURES);
    const othersOwn = world.tables.leagues.get(other.id)?.platformPointsProfileId ?? '';

    for (const leagueId of [league.id, other.id]) {
      await expect(service.updateCupSettings(leagueId, settings({ cupName: 'New Cup' }, picked(othersOwn)), ALL_FEATURES))
        .rejects.toMatchObject({ code: 'POINTS_PROFILE_NOT_ALLOWED', details: { field: 'platformPointsProfileId' } });
    }
    await expect(service.updateCupSettings(league.id, settings({ cupName: 'New Cup', platformChampionshipProfileId: 'b0000000-0000-4000-8000-0000000000ff' }), ALL_FEATURES))
      .rejects.toMatchObject({ code: 'CHAMPIONSHIP_PROFILE_NOT_FOUND' });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', platformPointsProfileId: STANDARD_PROFILE.id });
    expect(world.tables.leagues.get(other.id)).toMatchObject({ platformPointsProfileId: othersOwn });
  });

  it('refuses a Hall of Lame switch with PLAN_FEATURE_NOT_INCLUDED naming RECORD_BOOK when the plan lacks the record book, leaving the settings unchanged', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup', hallOfLameVisible: true });
    const withoutRecordBook = new Set([PlanFeature.CUP_SETTINGS]);

    await expect(serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'New Cup', hallOfLameVisible: false }), withoutRecordBook))
      .rejects.toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.RECORD_BOOK } });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', hallOfLameVisible: true });
  });

  it('saves the other championship settings without the record book while the Hall of Lame stays as it is', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ hallOfLameVisible: true });

    await serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'New Cup' }, picked(TOP_TEN_PROFILE.id)), new Set([PlanFeature.CUP_SETTINGS]));

    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'New Cup', platformPointsProfileId: TOP_TEN_PROFILE.id });
  });

  it.each([
    ['a new championship name', { cupName: 'New Cup' }],
    ['another points profile', picked(TOP_TEN_PROFILE.id)],
    ['custom points', custom(5)],
    ['another choice of contests counted', { platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id }],
  ])('refuses %s with PLAN_FEATURE_NOT_INCLUDED naming CUP_SETTINGS when the plan lacks it, and saves the settings sent as they stand', async (_case, change) => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ cupName: 'Old Cup' });
    const asHeld = settings({ cupName: 'Old Cup', platformChampionshipProfileId: league.platformChampionshipProfileId, hallOfLameVisible: league.hallOfLameVisible }, picked(league.platformPointsProfileId));
    const changed = 'pointsSource' in change ? settings({ cupName: 'Old Cup' }, change) : { ...asHeld, ...change };
    const service = serviceFor(world);

    await expect(service.updateCupSettings(league.id, changed, new Set()))
      .rejects.toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.CUP_SETTINGS } });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ cupName: 'Old Cup', platformPointsProfileId: league.platformPointsProfileId });
    await expect(service.updateCupSettings(league.id, asHeld, new Set())).resolves.toMatchObject({ cupName: 'Old Cup' });
  });

  it.each([
    ['a place changed', custom(10, 5)],
    ['a place more', custom(10, 6, 3)],
    ['a place fewer', custom(10)],
  ])('takes a league\'s own points back unchanged without the plan\'s CUP_SETTINGS, keeping its profile, and refuses them with %s', async (_case, changed) => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague();
    const service = serviceFor(world);
    const { platformPointsProfileId: own } = await service.updateCupSettings(league.id, settings({}, custom(10, 6)), ALL_FEATURES);

    await expect(service.updateCupSettings(league.id, settings({}, custom(10, 6)), new Set())).resolves.toMatchObject({ platformPointsProfileId: own });
    await expect(service.updateCupSettings(league.id, settings({}, changed), new Set()))
      .rejects.toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.CUP_SETTINGS } });
    expect(world.tables.leagues.get(league.id)).toMatchObject({ platformPointsProfileId: own });
  });

  it('refuses championship settings on an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', async () => {
    const world = inMemoryLeagueWorld();
    const league = world.addLeague({ status: LeagueStatus.INACTIVE, cupName: 'Frozen Cup' });

    await expect(serviceFor(world).updateCupSettings(league.id, settings({ cupName: 'Thawed Cup' }), ALL_FEATURES))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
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
    const league = world.addLeague({ leagueCode: 'GONE', status: LeagueStatus.INACTIVE });

    await expect(serviceFor(world).deleteInactiveLeague(league.id, 'gone'))
      .rejects.toMatchObject({ code: 'LEAGUE_DELETE_CONFIRMATION_MISMATCH' });
  });

});
