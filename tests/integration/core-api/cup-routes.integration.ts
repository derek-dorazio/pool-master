/**
 * The by-id cup routes' plan gate (#2036, #961): a cup of a championship year the league has
 * closed needs PAST_YEARS, as the season list's year needs it. Only a crowned cup's year can be closed.
 */
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { CupName, CupStatus, LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { cleanupTestData, createTestUser, ensureSeasonCupDefinition, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { fixtureSeasonId, fixtureTourId } from '../../support/event-edition';
import { CLOSED_YEAR_ROW, STANDARD_PROFILE } from '../../support/points-profiles';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A Premium league with a crowned 2025 cup in its closed 2025 year and an open 2026 cup, and its commissioner. */
async function seedLeague() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Gate', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Gate Cup', leagueCode: `CPG${suffix.toUpperCase()}`, name: `Cup Gate ${suffix}`, plan: LeaguePlan.PREMIUM } });
  await prisma.leagueMembership.create({ data: { leagueId: league.id, userId: commissioner.user.id, role: 'COMMISSIONER' } });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, name: `Eagles ${suffix}`, createdBy: commissioner.user.id } });
  const sportLeagueId = await fixtureTourId(prisma);
  const cupDefinitionId = await ensureSeasonCupDefinition(sportLeagueId, prisma);
  const cupOf = async (year: number, crowned: Partial<Prisma.CupUncheckedCreateInput> = {}) => prisma.cup.create({
    data: { leagueId: league.id, sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, year), cupDefinitionId, ...crowned },
  });
  // As the crowning writes it: when, the profile it scored on and the parts of its name.
  const crowned = {
    status: CupStatus.CROWNED, crownedAt: new Date(), crownedPointsProfileId: STANDARD_PROFILE.id,
    crownedChampionshipYear: 2025, crownedSportLeagueName: 'Fixture Tour', crownedNameKind: CupName.SEASON,
  };
  await prisma.leagueChampionshipYear.create({ data: { leagueId: league.id, championshipYear: 2025, closedAt: new Date(), ...CLOSED_YEAR_ROW } });
  return { league, commissioner, squad, lastYears: await cupOf(2025, crowned), thisYears: await cupOf(2026) };
}

/** Saves PLAN_CONFIG through the root admin route, as the pricing page does, and answers how to put it back. */
async function savePlanConfig(change: (value: ReturnType<typeof PLAN_SETTINGS.defaults>) => ReturnType<typeof PLAN_SETTINGS.defaults>) {
  const rootAdmin = await createTestUser({ isRootAdmin: true });
  const url = `/api/v1/platform/settings/${PLAN_SETTINGS.key}`;
  const read = async () => (await getApp().inject({ method: 'GET', url, headers: rootAdmin.headers })).json<{ value: ReturnType<typeof PLAN_SETTINGS.defaults>; updatedAt: string | null }>();
  const save = async (value: ReturnType<typeof PLAN_SETTINGS.defaults>) => {
    const { updatedAt } = await read();
    const saved = await getApp().inject({ method: 'PUT', url, headers: rootAdmin.headers, payload: { key: PLAN_SETTINGS.key, value, expectedUpdatedAt: updatedAt } });
    expect(saved.statusCode).toBe(200);
  };
  const before = (await read()).value;
  await save(change(before));
  return () => save(before);
}

describe('The by-id cup routes\' plan gate (#961)', () => {
  it('asks for PAST_YEARS to read a cup\'s projection or a team\'s points in it when the cup\'s year is closed, and not for a cup of a year still open', async () => {
    const { league, commissioner, squad, lastYears, thisYears } = await seedLeague();
    // Premium with PAST_YEARS moved up to Platinum: cups, but only of open years.
    const restore = await savePlanConfig((value) => ({ ...value, features: { ...value.features, [PlanFeature.PAST_YEARS]: LeaguePlan.PLATINUM } }));
    try {
      const get = (url: string) => getApp().inject({ method: 'GET', url: `/api/v1/leagues/${league.id}/cups/${url}`, headers: commissioner.headers });
      const refused = { error: { code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.PAST_YEARS } } };

      for (const url of [`${lastYears.id}/projection`, `${lastYears.id}/squads/${squad.id}`]) {
        const response = await get(url);
        expect([url, response.statusCode]).toEqual([url, 403]);
        expect(response.json()).toMatchObject(refused);
      }
      expect((await get(`${thisYears.id}/squads/${squad.id}`)).statusCode).toBe(200);
    } finally {
      await restore();
    }
  });
});
