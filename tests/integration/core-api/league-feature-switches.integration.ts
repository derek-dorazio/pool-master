/**
 * #2667 — a league's championship and cups switches through their route against the database: a
 * commissioner saves both, a switched-off part's routes answer 403 LEAGUE_FEATURE_SWITCHED_OFF
 * and come back when it is turned on again, the setup guide's step time is written once, and a
 * plain member or an inactive league is refused.
 */
import { randomUUID } from 'crypto';
import { LeagueFeatureSwitch, PlanFeature } from '@poolmaster/shared/domain';
import { LeagueResponseSchema } from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma, getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  asWriteRoute,
  integrationAdapters,
  eachCallAsWriteRoute,
} from '../helpers';
import { get, okBody, seedLeagueWithTeams } from '../list-route-seeds';
import { PrismaLeagueFeatureSwitchRepository } from '../../../packages/core-api/src/adapters';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

function putSwitches(leagueId: string, viewer: TestUserResult, body: { championshipSwitch: LeagueFeatureSwitch; cupsSwitch: LeagueFeatureSwitch }) {
  return getApp().inject({ method: 'PUT', url: `/api/v1/leagues/${leagueId}/feature-switches`, headers: viewer.headers, payload: body });
}

const YEAR = new Date().getUTCFullYear();

describe('League championship and cups switches (#2667)', () => {
  it('turns the championship off, so its standings answer 403 LEAGUE_FEATURE_SWITCHED_OFF and the league lists it switched off, then on again; the guide step time is written once', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(1);

    const off = okBody(await putSwitches(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.ON }), LeagueResponseSchema).league;
    expect(off).toMatchObject({ championshipSwitch: 'OFF', cupsSwitch: 'ON' });
    expect(off.planEntitlements.switchedOff).toEqual([PlanFeature.CHAMPIONSHIP]);
    expect(off.planEntitlements.features).not.toContain(PlanFeature.CHAMPIONSHIP);
    const refused = await get(`/api/v1/leagues/${league.id}/championship/${String(YEAR)}`, commissioner);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'LEAGUE_FEATURE_SWITCHED_OFF', details: { feature: PlanFeature.CHAMPIONSHIP } } });
    const first = (await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).setupGuideChampionshipsChosenAt;
    expect(first).not.toBeNull();

    const on = okBody(await putSwitches(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.ON }), LeagueResponseSchema).league;
    expect(on.planEntitlements.switchedOff).toEqual([]);
    expect((await get(`/api/v1/leagues/${league.id}/championship/${String(YEAR)}`, commissioner)).statusCode).toBe(200);
    expect((await prisma.league.findUniqueOrThrow({ where: { id: league.id } })).setupGuideChampionshipsChosenAt).toEqual(first);
  });

  it('turns cups off, taking the cup standings and the trophy shelf away and keeping the championship', async () => {
    const { commissioner, league } = await seedLeagueWithTeams(0);

    const off = okBody(await putSwitches(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.ON, cupsSwitch: LeagueFeatureSwitch.OFF }), LeagueResponseSchema).league;

    expect(off.planEntitlements.switchedOff).toEqual([PlanFeature.CUP_STANDINGS, PlanFeature.TROPHY_SHELF]);
    expect(off.planEntitlements.features).toContain(PlanFeature.CHAMPIONSHIP);
    const cups = await get(`/api/v1/leagues/${league.id}/cups?championshipYear=${String(YEAR)}`, commissioner);
    expect(cups.statusCode).toBe(403);
    expect(cups.json()).toMatchObject({ error: { code: 'LEAGUE_FEATURE_SWITCHED_OFF' } });
  });

  it('refuses a plain member with 403 and an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, changing nothing', async () => {
    const prisma = getPrisma();
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const member = await createTestUser({ displayName: `Switch Member ${randomUUID().slice(0, 8)}` });
    await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: member.user.id, role: 'MEMBER', status: 'ACTIVE' } });

    expect((await putSwitches(league.id, member, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF })).statusCode).toBe(403);
    await asWriteRoute(() => integrationAdapters().leagues.inactivate(league.id));
    const inactive = await putSwitches(league.id, commissioner, { championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF });
    expect(inactive.statusCode).toBe(400);
    expect(inactive.json()).toMatchObject({ error: { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' } });
    expect(await prisma.league.findUniqueOrThrow({ where: { id: league.id }, select: { championshipSwitch: true, cupsSwitch: true, setupGuideChampionshipsChosenAt: true } }))
      .toEqual({ championshipSwitch: 'ON', cupsSwitch: 'ON', setupGuideChampionshipsChosenAt: null });
  });
});

describe('PrismaLeagueFeatureSwitchRepository.save', () => {
  it('[leaves-others] writes both switches on the one league and its guide step time once (updateLeague, updateLeaguesWhere), a later save keeping the first time and another league untouched', async () => {
    const prisma = getPrisma();
    const [{ league }, other] = await Promise.all([seedLeagueWithTeams(0), seedLeagueWithTeams(0)]);
    const repo = eachCallAsWriteRoute(new PrismaLeagueFeatureSwitchRepository(getAppPrisma()), ['save']);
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
