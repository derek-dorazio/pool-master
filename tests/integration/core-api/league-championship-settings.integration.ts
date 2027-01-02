/**
 * #2667, #4123 — a league's championship settings through their one route against the database: a
 * commissioner saves both switches, a switched-off part's routes answer 403 LEAGUE_FEATURE_SWITCHED_OFF
 * and come back when it is turned on again, the setup guide's step time is written once, a refused
 * part leaves every setting as it was, and a plain member or an inactive league is refused.
 */
import { randomUUID } from 'crypto';
import { LeagueFeatureSwitch, LeaguePlan, PlanFeature, PointsSource } from '@poolmaster/shared/domain';
import { ChampionshipProfilesResponseSchema, LeagueResponseSchema, type UpdateLeagueChampionshipSettingsRequest } from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  asWriteRoute,
  integrationAdapters,
  eachCallAsWriteRoute,
} from '../helpers';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** Saves the league's settings as it holds them, with what this save changes. */
async function putSettings(leagueId: string, viewer: TestUserResult, changes: Partial<Omit<UpdateLeagueChampionshipSettingsRequest, 'pointsSource'>>) {
  const held = await getPrisma().league.findUniqueOrThrow({
    where: { id: leagueId },
    select: { championshipSwitch: true, cupsSwitch: true, cupName: true, platformPointsProfileId: true, platformChampionshipProfileId: true, hallOfLameVisible: true },
  });
  return getApp().inject({ method: 'PUT', url: `/api/v1/leagues/${leagueId}/championship-settings`, headers: viewer.headers, payload: { ...held, pointsSource: PointsSource.PROFILE, ...changes } });
}

const YEAR = new Date().getUTCFullYear();

describe('League championship and cups switches (#2667)', () => {
  it('turns the championship off, so its standings answer 403 LEAGUE_FEATURE_SWITCHED_OFF and the league lists it switched off, then on again; the guide step time is written once', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(1);

    const off = okBody(await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.ON }), LeagueResponseSchema).league;
    expect(off).toMatchObject({ championshipSwitch: 'OFF', cupsSwitch: 'ON' });
    expect(off.planEntitlements.switchedOff).toEqual([PlanFeature.CHAMPIONSHIP]);
    expect(off.planEntitlements.features).not.toContain(PlanFeature.CHAMPIONSHIP);
    const refused = await get(`/api/v1/leagues/${league.id}/championship/${String(YEAR)}`, commissioner);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'LEAGUE_FEATURE_SWITCHED_OFF', details: { feature: PlanFeature.CHAMPIONSHIP } } });
    const first = (await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).setupGuideChampionshipsChosenAt;
    expect(first).not.toBeNull();

    const on = okBody(await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }), LeagueResponseSchema).league;
    expect(on.planEntitlements.switchedOff).toEqual([]);
    expect((await get(`/api/v1/leagues/${league.id}/championship/${String(YEAR)}`, commissioner)).statusCode).toBe(200);
    expect((await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).setupGuideChampionshipsChosenAt).toEqual(first);
  });

  it('turns cups off, taking the cup standings and the trophy shelf away and keeping the championship', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);

    const off = okBody(await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.OFF }), LeagueResponseSchema).league;

    expect(off.planEntitlements.switchedOff).toEqual([PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF]);
    expect(off.planEntitlements.features).toContain(PlanFeature.CHAMPIONSHIP);
    const cups = await get(`/api/v1/leagues/${league.id}/cups?championshipYear=${String(YEAR)}`, commissioner);
    expect(cups.statusCode).toBe(403);
    expect(cups.json()).toMatchObject({ error: { code: 'LEAGUE_FEATURE_SWITCHED_OFF' } });
  });

  it('refuses a plain member with 409 and an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, changing nothing', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const member = await createTestUser({ displayName: `Switch Member ${randomUUID().slice(0, 8)}` });
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });

    expect((await putSettings(league.id, member, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF })).statusCode).toBe(403);
    await asWriteRoute(() => integrationAdapters().leagues.inactivate(league.id));
    const inactive = await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF });
    expect(inactive.statusCode).toBe(409);
    expect(inactive.json()).toMatchObject({ error: { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' } });
    expect(await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select: { championshipSwitch: true, cupsSwitch: true, setupGuideChampionshipsChosenAt: true } }))
      .toEqual({ championshipSwitch: 'ON', cupsSwitch: 'ON', setupGuideChampionshipsChosenAt: null });
  });
});

describe('One save of every championship setting (#4123)', () => {
  const select = { championshipSwitch: true, cupsSwitch: true, cupName: true, setupGuideChampionshipsChosenAt: true } as const;

  it('saves the switches and the championship name together, answering the league with both', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);

    const saved = okBody(await putSettings(league.id, commissioner, { cupsSwitch: LeagueFeatureSwitch.OFF, cupName: 'One Save Cup' }), LeagueResponseSchema).league;

    expect(saved).toMatchObject({ championshipSwitch: 'ON', cupsSwitch: 'OFF', cupName: 'One Save Cup' });
  });

  it('leaves the switches as they were when the championship profile sent with them does not exist', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id }, select });

    const refused = await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.OFF, cupName: 'Half Saved', platformChampionshipProfileId: randomUUID() });

    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: { code: 'CHAMPIONSHIP_PROFILE_NOT_FOUND' } });
    await expect(getPrisma().league.findUniqueOrThrow({ where: { id: league.id }, select })).resolves.toEqual(before);
  });

  it('lets a commissioner turn a switched-off part on again, a part the plan has though it is off', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);
    await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF });

    const on = okBody(await putSettings(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }), LeagueResponseSchema).league;

    expect(on.planEntitlements.switchedOff).toEqual([]);
  });

  it('refuses a switch the plan leaves out with PLAN_FEATURE_NOT_INCLUDED, changing nothing', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);
    await getPrisma().league.update({ where: { id: league.id }, data: { plan: LeaguePlan.FREE } });
    const before = await getPrisma().league.findUniqueOrThrow({ where: { id: league.id }, select });

    const refused = await putSettings(league.id, commissioner, { cupsSwitch: LeagueFeatureSwitch.OFF });

    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.CUP_STANDINGS } } });
    await expect(getPrisma().league.findUniqueOrThrow({ where: { id: league.id }, select })).resolves.toEqual(before);
  });
});

describe('Where a league\'s points come from (#4267)', () => {
  it('takes back the points the read answered, its own among them, on a plan without CUP_SETTINGS, keeping the same profile, and refuses a changed place whole', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const url = `/api/v1/leagues/${league.id}/championship-settings`;
    const select = { championshipSwitch: true, cupsSwitch: true, cupName: true, platformChampionshipProfileId: true, hallOfLameVisible: true } as const;
    const settings = await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select });
    const own = { pointsSource: PointsSource.CUSTOM, customPoints: [10, 6, 3] };
    okBody(await getApp().inject({ method: 'PUT', url, headers: commissioner.headers, payload: { ...settings, ...own } }), LeagueResponseSchema);
    const pointsProfileId = async () => (await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select: { platformPointsProfileId: true } })).platformPointsProfileId;
    const before = await pointsProfileId();
    await prisma.league.update({ where: { id: league.id }, data: { plan: LeaguePlan.FREE } });

    const { currentPoints } = okBody(await get(`/api/v1/leagues/${league.id}/championship/profiles?year=${String(YEAR)}`, commissioner), ChampionshipProfilesResponseSchema);
    expect(currentPoints).toEqual(own);
    expect((await getApp().inject({ method: 'PUT', url, headers: commissioner.headers, payload: { ...settings, ...currentPoints } })).statusCode).toBe(200);
    const refused = await getApp().inject({ method: 'PUT', url, headers: commissioner.headers, payload: { ...settings, pointsSource: PointsSource.CUSTOM, customPoints: [10, 6, 2] } });

    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.CUP_SETTINGS } } });
    await expect(pointsProfileId()).resolves.toBe(before);
  });
});

describe('PrismaLeagueFeatureSwitchRepository.save', () => {
  it('[leaves-others] writes both switches on the one league and its guide step time once (updateLeague, updateLeaguesWhere), a later save keeping the first time and another league untouched', async () => {
    const prisma = getPrisma();
    const [{ league }, other] = await Promise.all([seedLeagueWithTeams(0), seedLeagueWithTeams(0)]);
    const repo = eachCallAsWriteRoute(integrationAdapters().leagueFeatureSwitches, ['save']);
    const first = new Date('2026-06-01T00:00:00Z');

    await repo.save(league.id, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF }, first);
    await repo.save(league.id, { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.OFF }, new Date('2026-07-01T00:00:00Z'));

    const select = { championshipSwitch: true, cupsSwitch: true, setupGuideChampionshipsChosenAt: true } as const;
    await expect(prisma.league.findUniqueOrThrow({ where: { id: league.id }, select })).resolves
      .toEqual({ championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.OFF, setupGuideChampionshipsChosenAt: first });
    await expect(prisma.league.findUniqueOrThrow({ where: { id: other.league.id }, select })).resolves
      .toEqual({ championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON, setupGuideChampionshipsChosenAt: null });
  });
});
