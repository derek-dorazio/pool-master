/**
 * The root admin's scoring profile list (#2027) and a sport league's pick of one, through the app
 * against real Postgres: responses parsed with their DTOs, the stable error codes, root admin only,
 * and the list costing the same statements for 2 profiles as for 20.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Sport, SportStat } from '@poolmaster/shared/domain';
import { PlatformScoringProfileListResponseSchema, SportLeagueSettingsResponseSchema, type ErrorEnvelope } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
} from '../helpers';
import { get, okBody } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';

const made = { sportLeagueIds: new Set<string>(), platformScoringProfileIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: [...made.sportLeagueIds] } } });
  await prisma.platformScoringProfile.deleteMany({ where: { id: { in: [...made.platformScoringProfileIds] } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

function patch(url: string, viewer: TestUserResult, payload: object) {
  return getApp().inject({ method: 'PATCH', url, headers: viewer.headers, payload });
}

function errorCode(response: { json: () => unknown }): string {
  return zErrorEnvelope.parse(response.json()).error.code;
}

/** A test profile weighing three stats, which the seeded reference data test leaves out by its TEST_ code. */
async function scoringProfile(label: string): Promise<string> {
  const profile = await getPrisma().platformScoringProfile.create({
    data: {
      code: `TEST_${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, '_')}`,
      description: 'A profile for this test.',
      weights: {
        create: [
          { stat: SportStat.POINTS, points: 1, perUnits: 1, orderIndex: 1 },
          { stat: SportStat.REBOUNDS, points: 1, perUnits: 1, orderIndex: 2 },
          { stat: SportStat.ASSISTS, points: 2, perUnits: 1, orderIndex: 3 },
        ],
      },
    },
  });
  made.platformScoringProfileIds.add(profile.id);
  return profile.id;
}

/** A golf sport league naming this scoring profile, or none. */
async function leagueNaming(platformScoringProfileId: string | null): Promise<string> {
  const prisma = getPrisma();
  const golf = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), platformScoringProfileId, sportId: golf.id, name: `Scoring tour ${randomUUID().slice(0, 8)}` },
  });
  made.sportLeagueIds.add(league.id);
  return league.id;
}

describe('Contract verification (scoring profiles)', () => {
  it('lists every scoring profile by code with its weights in order and its league count, matching its DTO', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Scoring Profiles Admin', isRootAdmin: true });
    const profileId = await scoringProfile(`List ${randomUUID().slice(0, 8)}`);
    await leagueNaming(profileId);

    const listed = okBody(await get('/api/v1/scoring-profiles/', rootAdmin), PlatformScoringProfileListResponseSchema).platformScoringProfiles;
    const codes = listed.map((profile) => profile.code);

    expect(codes).toEqual([...codes].sort());
    expect(codes).toEqual(expect.arrayContaining(['BOX_SCORE', 'HAT_TRICK', 'POWER_PLAY', 'REDZONE', 'TRIPLE_THREAT']));
    expect(listed.find((profile) => profile.id === profileId)).toMatchObject({
      description: 'A profile for this test.',
      weights: [
        { stat: SportStat.POINTS, points: 1, perUnits: 1 },
        { stat: SportStat.REBOUNDS, points: 1, perUnits: 1 },
        { stat: SportStat.ASSISTS, points: 2, perUnits: 1 },
      ],
      sportLeagueCount: 1,
    });
    expect(listed.find((profile) => profile.code === 'REDZONE')?.weights).toContainEqual({ stat: SportStat.PASSING_YARDS, points: 1, perUnits: 10 });
  });

  it('names a scoring profile for a sport league, then clears it with null, each response matching its DTO', async () => {
    const rootAdmin = await createTestUser({ displayName: 'League Scoring Admin', isRootAdmin: true });
    const profileId = await scoringProfile(`Pick ${randomUUID().slice(0, 8)}`);
    const sportLeagueId = await leagueNaming(null);

    const named = await patch(`/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformScoringProfileId: profileId });
    const cleared = await patch(`/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformScoringProfileId: null });

    expect(SportLeagueSettingsResponseSchema.parse(named.json()).sportLeague.platformScoringProfileId).toBe(profileId);
    expect(SportLeagueSettingsResponseSchema.parse(cleared.json()).sportLeague.platformScoringProfileId).toBeNull();
    await expect(getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId } })).resolves.toMatchObject({ platformScoringProfileId: null });
  });

  it('refuses (404 PLATFORM_SCORING_PROFILE_NOT_FOUND) a sport league naming a scoring profile that does not exist, keeping the one it had', async () => {
    const rootAdmin = await createTestUser({ displayName: 'League Scoring Missing Admin', isRootAdmin: true });
    const profileId = await scoringProfile(`Kept ${randomUUID().slice(0, 8)}`);
    const sportLeagueId = await leagueNaming(profileId);

    const refused = await patch(`/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformScoringProfileId: randomUUID() });

    expect([refused.statusCode, errorCode(refused)]).toEqual([404, 'PLATFORM_SCORING_PROFILE_NOT_FOUND']);
    await expect(getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId } })).resolves.toMatchObject({ platformScoringProfileId: profileId });
  });

  it('refuses the scoring profile list to a member who is not a root admin with 403', async () => {
    const member = await createTestUser({ displayName: 'Scoring Profile Non Admin' });

    const response = await get('/api/v1/scoring-profiles/', member);

    expect([response.statusCode, response.json<ErrorEnvelope>().error.code]).toEqual([403, 'ROOT_ADMIN_ACCESS_REQUIRED']);
  });
});

/** The leagues and profiles the last scaling seed made, removed before the next seeds its own. */
const lastSeed = { sportLeagueIds: [] as string[], platformScoringProfileIds: [] as string[] };

/** `rows` scoring profiles of three weights, each named by a sport league, and a root admin to list them. */
async function seedScoringProfiles(rows: number) {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: lastSeed.sportLeagueIds } } });
  await prisma.platformScoringProfile.deleteMany({ where: { id: { in: lastSeed.platformScoringProfileIds } } });
  Object.assign(lastSeed, { sportLeagueIds: [], platformScoringProfileIds: [] });
  const prefix = `Scaling ${randomUUID().slice(0, 8)}`;
  for (let index = 0; index < rows; index++) {
    const profileId = await scoringProfile(`${prefix} ${index}`);
    lastSeed.platformScoringProfileIds.push(profileId);
    lastSeed.sportLeagueIds.push(await leagueNaming(profileId));
  }
  return { rootAdmin: await createTestUser({ displayName: `Scaling Scoring ${prefix}`, isRootAdmin: true }) };
}

describe('the scoring profile list costs the same statements for 2 profiles as for 20', () => {
  it('GET the scoring profiles, each with its weights and league count: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/scoring-profiles/',
      seed: (rows) => seedScoringProfiles(rows),
      call: ({ rootAdmin }) => get('/api/v1/scoring-profiles/', rootAdmin),
      rowsShown: (response) => okBody(response, PlatformScoringProfileListResponseSchema).platformScoringProfiles
        .filter((profile) => profile.code.startsWith('TEST_SCALING_') && profile.weights.length === 3 && profile.sportLeagueCount === 1).length,
    });
  });
});
