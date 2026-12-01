/**
 * The root admin's rating profiles (#2028) and a sport league's pick of one, through the app
 * against real Postgres: responses parsed with their DTOs, the stable error codes, root admin only,
 * and the list costing the same statements for 2 profiles as for 20.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { RATING_PROFILE_GAMES_COUNTED_RANGE, Sport } from '@poolmaster/shared/domain';
import { PlatformRatingProfileListResponseSchema, PlatformRatingProfileResponseSchema, SportLeagueResponseSchema, type ErrorEnvelope } from '@poolmaster/shared/dto';
import { ErrorEnvelopeSchema } from '@poolmaster/shared/dto/errors.dto';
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

const made = { sportLeagueIds: new Set<string>(), platformRatingProfileIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: [...made.sportLeagueIds] } } });
  await prisma.platformRatingProfile.deleteMany({ where: { id: { in: [...made.platformRatingProfileIds] } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

function patch(url: string, viewer: TestUserResult, payload: object) {
  return getApp().inject({ method: 'PATCH', url, headers: viewer.headers, payload });
}

function errorCode(response: { json: () => unknown }): string {
  return ErrorEnvelopeSchema.parse(response.json()).error.code;
}

/** A test profile of the latest 4 Games, 1 dropped, which the seeded reference data test leaves out by its TEST_ code. */
async function ratingProfile(label: string): Promise<string> {
  const profile = await getPrisma().platformRatingProfile.create({
    data: { code: `TEST_${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, '_')}`, description: 'A profile for this test.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 },
  });
  made.platformRatingProfileIds.add(profile.id);
  return profile.id;
}

/** A football sport league naming this rating profile, or none. */
async function leagueNaming(platformRatingProfileId: string | null): Promise<string> {
  const prisma = getPrisma();
  const football = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.FOOTBALL } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.FOOTBALL), platformRatingProfileId, sportId: football.id, name: `Rating league ${randomUUID().slice(0, 8)}` },
  });
  made.sportLeagueIds.add(league.id);
  return league.id;
}

describe('Contract verification (rating profiles)', () => {
  it('lists every rating profile by code with its numbers and league count, and the ranges the numbers are held to, matching its DTO', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Rating Profile Lister', isRootAdmin: true });
    const profileId = await ratingProfile(`List ${randomUUID().slice(0, 8)}`);
    await leagueNaming(profileId);

    const body = okBody(await get('/api/v1/rating-profiles/', rootAdmin), PlatformRatingProfileListResponseSchema);

    expect(body.platformRatingProfiles.find((profile) => profile.code === 'STANDARD')).toMatchObject({ gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 });
    expect(body.platformRatingProfiles.find((profile) => profile.id === profileId)).toMatchObject({ sportLeagueCount: 1 });
    expect(body.numberRanges.gamesCounted).toEqual(RATING_PROFILE_GAMES_COUNTED_RANGE);
    expect(body.platformRatingProfiles.map((profile) => profile.code)).toEqual(body.platformRatingProfiles.map((profile) => profile.code).sort());
  });

  it('sets a profile\'s numbers and answers it as it now stands, matching its DTO', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Rating Profile Editor', isRootAdmin: true });
    const profileId = await ratingProfile(`Edit ${randomUUID().slice(0, 8)}`);

    const response = await patch(`/api/v1/rating-profiles/${profileId}`, rootAdmin, { gamesCounted: 6, lowestDropped: 2, baselineFillPercent: 80 });

    expect(okBody(response, PlatformRatingProfileResponseSchema).platformRatingProfile).toMatchObject({ id: profileId, gamesCounted: 6, lowestDropped: 2, baselineFillPercent: 80 });
  });

  it('refuses dropping as many Games as it counts with 422 PLATFORM_RATING_PROFILE_INVALID, a number out of range with 400, and an unknown profile with 404, changing nothing', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Rating Profile Refused', isRootAdmin: true });
    const profileId = await ratingProfile(`Refuse ${randomUUID().slice(0, 8)}`);

    const dropsAll = await patch(`/api/v1/rating-profiles/${profileId}`, rootAdmin, { gamesCounted: 3, lowestDropped: 3, baselineFillPercent: 100 });
    const tooMany = await patch(`/api/v1/rating-profiles/${profileId}`, rootAdmin, { gamesCounted: RATING_PROFILE_GAMES_COUNTED_RANGE.max + 1, lowestDropped: 1, baselineFillPercent: 100 });
    const unknown = await patch(`/api/v1/rating-profiles/${randomUUID()}`, rootAdmin, { gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100 });

    expect([dropsAll.statusCode, errorCode(dropsAll)]).toEqual([422, 'PLATFORM_RATING_PROFILE_INVALID']);
    expect(tooMany.statusCode).toBe(400);
    expect([unknown.statusCode, errorCode(unknown)]).toEqual([404, 'PLATFORM_RATING_PROFILE_NOT_FOUND']);
    expect(await getPrisma().platformRatingProfile.findUniqueOrThrow({ where: { id: profileId }, select: { gamesCounted: true, lowestDropped: true } })).toEqual({ gamesCounted: 4, lowestDropped: 1 });
  });

  it('names a rating profile for a sport league, then clears it with null, and refuses one that does not exist with 404, keeping the one it had', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Rating Profile Picker', isRootAdmin: true });
    const profileId = await ratingProfile(`Pick ${randomUUID().slice(0, 8)}`);
    const sportLeagueId = await leagueNaming(null);

    const named = await patch(`/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformRatingProfileId: profileId });
    const unknown = await patch(`/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformRatingProfileId: randomUUID() });
    const kept = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { platformRatingProfileId: true } });
    const cleared = await patch(`/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformRatingProfileId: null });

    expect(okBody(named, SportLeagueResponseSchema).sportLeague.platformRatingProfileId).toBe(profileId);
    expect([unknown.statusCode, errorCode(unknown)]).toEqual([404, 'PLATFORM_RATING_PROFILE_NOT_FOUND']);
    expect(kept.platformRatingProfileId).toBe(profileId);
    expect(okBody(cleared, SportLeagueResponseSchema).sportLeague.platformRatingProfileId).toBeNull();
  });

  it('refuses the rating profile list and an edit to a member who is not a root admin with 403', async () => {
    const member = await createTestUser({ displayName: 'Rating Profile Non Admin' });
    const profileId = await ratingProfile(`Member ${randomUUID().slice(0, 8)}`);

    const listed = await get('/api/v1/rating-profiles/', member);
    const edited = await patch(`/api/v1/rating-profiles/${profileId}`, member, { gamesCounted: 5, lowestDropped: 1, baselineFillPercent: 100 });

    expect([listed.statusCode, listed.json<ErrorEnvelope>().error.code]).toEqual([403, 'ROOT_ADMIN_ACCESS_REQUIRED']);
    expect(edited.statusCode).toBe(403);
  });
});

/** The leagues and profiles the last scaling seed made, removed before the next seeds its own. */
const lastSeed = { sportLeagueIds: [] as string[], platformRatingProfileIds: [] as string[] };

/** `rows` rating profiles, each named by a sport league, and a root admin to list them. */
async function seedRatingProfiles(rows: number) {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: lastSeed.sportLeagueIds } } });
  await prisma.platformRatingProfile.deleteMany({ where: { id: { in: lastSeed.platformRatingProfileIds } } });
  Object.assign(lastSeed, { sportLeagueIds: [], platformRatingProfileIds: [] });
  const prefix = `Scaling ${randomUUID().slice(0, 8)}`;
  for (let index = 0; index < rows; index++) {
    // poolmaster-allow-query-in-loop: scaling seed rows
    const profileId = await ratingProfile(`${prefix} ${index}`);
    lastSeed.platformRatingProfileIds.push(profileId);
    // poolmaster-allow-query-in-loop: scaling seed rows
    lastSeed.sportLeagueIds.push(await leagueNaming(profileId));
  }
  return { rootAdmin: await createTestUser({ displayName: `Scaling Rating ${prefix}`, isRootAdmin: true }) };
}

describe('the rating profile list costs the same statements for 2 profiles as for 20', () => {
  it('GET the rating profiles, each with its league count: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/rating-profiles/',
      seed: (rows) => seedRatingProfiles(rows),
      call: ({ rootAdmin }) => get('/api/v1/rating-profiles/', rootAdmin),
      rowsShown: (response) => okBody(response, PlatformRatingProfileListResponseSchema).platformRatingProfiles
        .filter((profile) => profile.code.startsWith('TEST_SCALING_') && profile.sportLeagueCount === 1).length,
    });
  });
});
