/**
 * The root admin's points and championship profiles (#2483), through the app against real
 * Postgres: the platform's seeded profiles with their places and counting, never a league's own
 * custom points, root admin only, read only, and each list costing the same statements for 2
 * profiles as for 20.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { PlatformChampionshipProfileListResponseSchema, PlatformPointsProfileListResponseSchema, type ErrorEnvelope } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get, okBody } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';

const made = { pointsProfileIds: new Set<string>(), championshipProfileIds: new Set<string>(), leagueIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.platformPointsProfile.deleteMany({ where: { id: { in: [...made.pointsProfileIds] } } });
  await prisma.platformChampionshipProfile.deleteMany({ where: { id: { in: [...made.championshipProfileIds] } } });
  await prisma.league.deleteMany({ where: { id: { in: [...made.leagueIds] } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A test TABLE points profile of three places, which the seeded reference data tests leave out by its TEST_ code. */
async function pointsProfile(label: string): Promise<string> {
  const profile = await getPrisma().platformPointsProfile.create({
    data: {
      code: `TEST_${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, '_')}`,
      kind: 'TABLE',
      pointsAfterTable: 1,
      places: { create: [{ place: 2, points: 6 }, { place: 1, points: 10 }, { place: 3, points: 3 }] },
    },
  });
  made.pointsProfileIds.add(profile.id);
  return profile.id;
}

/** A test championship profile counting cup contests. */
async function championshipProfile(label: string): Promise<string> {
  const profile = await getPrisma().platformChampionshipProfile.create({
    data: { code: `TEST_${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, '_')}`, counting: 'CUP_CONTESTS' },
  });
  made.championshipProfileIds.add(profile.id);
  return profile.id;
}

/** A league's own custom points: a points profile with no code, owned by the league. */
async function leagueCustomPoints(): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const league = await getPrisma().league.create({ data: { cupName: 'Custom Cup', leagueCode: `PTS${suffix.toUpperCase()}`, name: `Custom Points League ${suffix}` } });
  made.leagueIds.add(league.id);
  const profile = await getPrisma().platformPointsProfile.create({
    data: { kind: 'TABLE', ownerLeagueId: league.id, places: { create: [{ place: 1, points: 9 }] } },
  });
  made.pointsProfileIds.add(profile.id);
  return profile.id;
}

describe('Contract verification (points and championship profiles)', () => {
  it('lists the platform points profiles by code, each with its places 1st first and its points after the table, and never a league\'s own custom points', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Points Profile Lister', isRootAdmin: true });
    const profileId = await pointsProfile(`List ${randomUUID().slice(0, 8)}`);
    const customId = await leagueCustomPoints();

    const body = okBody(await get('/api/v1/points-profiles/', rootAdmin), PlatformPointsProfileListResponseSchema);

    expect(body.platformPointsProfiles.find((profile) => profile.code === 'STANDARD')).toMatchObject({ kind: 'TABLE', pointsAfterTable: 5 });
    expect(body.platformPointsProfiles.find((profile) => profile.code === 'FIELD_BEATEN')).toMatchObject({ kind: 'FIELD_BEATEN', places: [] });
    expect(body.platformPointsProfiles.find((profile) => profile.id === profileId)).toMatchObject({
      kind: 'TABLE',
      pointsAfterTable: 1,
      places: [{ place: 1, points: 10 }, { place: 2, points: 6 }, { place: 3, points: 3 }],
    });
    expect(body.platformPointsProfiles.some((profile) => profile.id === customId)).toBe(false);
    const codes = body.platformPointsProfiles.map((profile) => profile.code);
    expect(codes).toEqual([...codes].sort((left, right) => (left < right ? -1 : 1)));
  });

  it('lists every championship profile by code with what it counts', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Championship Profile Lister', isRootAdmin: true });
    const profileId = await championshipProfile(`List ${randomUUID().slice(0, 8)}`);

    const body = okBody(await get('/api/v1/championship-profiles/', rootAdmin), PlatformChampionshipProfileListResponseSchema);

    expect(body.platformChampionshipProfiles.find((profile) => profile.code === 'ALL_CONTESTS')).toMatchObject({ counting: 'ALL_FINISHES' });
    expect(body.platformChampionshipProfiles.find((profile) => profile.id === profileId)).toMatchObject({ counting: 'CUP_CONTESTS' });
  });

  it('offers no route that changes a points or championship profile: a PATCH answers 404', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Points Profile Editor', isRootAdmin: true });
    const pointsId = await pointsProfile(`Edit ${randomUUID().slice(0, 8)}`);
    const championshipId = await championshipProfile(`Edit ${randomUUID().slice(0, 8)}`);

    const statuses = await Promise.all([
      getApp().inject({ method: 'PATCH', url: `/api/v1/points-profiles/${pointsId}`, headers: rootAdmin.headers, payload: { pointsAfterTable: 2 } }),
      getApp().inject({ method: 'PATCH', url: `/api/v1/championship-profiles/${championshipId}`, headers: rootAdmin.headers, payload: { counting: 'ALL_FINISHES' } }),
    ]);

    expect(statuses.map((response) => response.statusCode)).toEqual([404, 404]);
  });

  it('refuses both lists to a member who is not a root admin with 403 ROOT_ADMIN_ACCESS_REQUIRED', async () => {
    const member = await createTestUser({ displayName: 'Points Profile Non Admin' });

    const responses = [await get('/api/v1/points-profiles/', member), await get('/api/v1/championship-profiles/', member)];

    expect(responses.map((response) => [response.statusCode, response.json<ErrorEnvelope>().error.code])).toEqual([
      [403, 'ROOT_ADMIN_ACCESS_REQUIRED'],
      [403, 'ROOT_ADMIN_ACCESS_REQUIRED'],
    ]);
  });
});

/** The profiles the last scaling seed made, removed before the next seeds its own. */
const lastSeed = { pointsProfileIds: [] as string[], championshipProfileIds: [] as string[] };

/** `rows` points profiles and `rows` championship profiles, and a root admin to list them. */
async function seedProfiles(rows: number) {
  const prisma = getPrisma();
  await prisma.platformPointsProfile.deleteMany({ where: { id: { in: lastSeed.pointsProfileIds } } });
  await prisma.platformChampionshipProfile.deleteMany({ where: { id: { in: lastSeed.championshipProfileIds } } });
  Object.assign(lastSeed, { pointsProfileIds: [], championshipProfileIds: [] });
  const prefix = `Scaling ${randomUUID().slice(0, 8)}`;
  for (let index = 0; index < rows; index++) {
    // poolmaster-allow-query-in-loop: scaling seed rows
    lastSeed.pointsProfileIds.push(await pointsProfile(`${prefix} ${index}`));
    // poolmaster-allow-query-in-loop: scaling seed rows
    lastSeed.championshipProfileIds.push(await championshipProfile(`${prefix} ${index}`));
  }
  return { rootAdmin: await createTestUser({ displayName: `Scaling Points ${prefix}`, isRootAdmin: true }) };
}

describe('the points and championship profile lists cost the same statements for 2 profiles as for 20', () => {
  it('GET the points profiles, each with its places: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/points-profiles/',
      seed: (rows) => seedProfiles(rows),
      call: ({ rootAdmin }) => get('/api/v1/points-profiles/', rootAdmin),
      rowsShown: (response) => okBody(response, PlatformPointsProfileListResponseSchema).platformPointsProfiles
        .filter((profile) => profile.code.startsWith('TEST_SCALING_') && profile.places.length === 3).length,
    });
  });

  it('GET the championship profiles: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/championship-profiles/',
      seed: (rows) => seedProfiles(rows),
      call: ({ rootAdmin }) => get('/api/v1/championship-profiles/', rootAdmin),
      rowsShown: (response) => okBody(response, PlatformChampionshipProfileListResponseSchema).platformChampionshipProfiles
        .filter((profile) => profile.code.startsWith('TEST_SCALING_')).length,
    });
  });
});
