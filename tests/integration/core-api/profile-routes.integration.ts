/**
 * The root admin's tier profile routes (#1844) through the app against real Postgres:
 * every route's response parsed with its DTO, the stable error codes, root admin only, and the
 * list reads costing the same statements for 2 profiles as for 20.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { FieldOrderBasis, PricingProfile, Sport, TierProfileType } from '@poolmaster/shared/domain';
import {
  PlatformTierProfileListResponseSchema,
  PlatformTierProfileResponseSchema,
  type ErrorEnvelope,
  type PlatformTierProfileWriteRequest,
} from '@poolmaster/shared/dto';
import { errorDetailsOf, refusedFieldOf } from '@poolmaster/contract/error-details';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  withoutJsonBodyHeaders,
} from '../helpers';
import { get, okBody } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';

const made = { platformTierProfileNames: new Set<string>(), sportLeagueIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: [...made.sportLeagueIds] } } });
  await prisma.platformTierProfile.deleteMany({ where: { name: { in: [...made.platformTierProfileNames] } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The tier profile as the list shows it, or undefined when the list has none by that id. */
async function listedTierProfile(id: string, viewer: TestUserResult) {
  return okBody(await get('/api/v1/tier-profiles/', viewer), PlatformTierProfileListResponseSchema).platformTierProfiles.find((profile) => profile.id === id);
}

function send(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, viewer: TestUserResult, payload?: object) {
  return getApp().inject({ method, url, ...(payload ? { headers: viewer.headers, payload } : { headers: withoutJsonBodyHeaders(viewer.headers) }) });
}

function errorCode(response: { json: () => unknown }): string {
  return zErrorEnvelope.parse(response.json()).error.code;
}

/** The test's code for a profile it names: capital letters, digits and underscores. */
function codeOf(name: string): string {
  return `TEST_${name.toUpperCase().replaceAll(/[^A-Z0-9]+/g, '_')}`;
}

type EqualGroupsWrite = Extract<PlatformTierProfileWriteRequest, { lastTier: 'ALL_REMAINING' }>;
type RangesWrite = Extract<PlatformTierProfileWriteRequest, { type: typeof TierProfileType.RANGES }>;

const ODDS_FIRST = [FieldOrderBasis.ODDS, FieldOrderBasis.SEED, FieldOrderBasis.RANKING];
const SEED_FIRST = [FieldOrderBasis.SEED, FieldOrderBasis.ODDS, FieldOrderBasis.RANKING];
const SEED_RANGES = [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: 4 }, { tierNumber: 3, fromValue: 5, toValue: null }];

function tierWrite(name: string, overrides: Partial<EqualGroupsWrite> = {}): EqualGroupsWrite {
  made.platformTierProfileNames.add(name);
  return { code: codeOf(name), name, description: 'A profile for this test.', type: TierProfileType.EQUAL_GROUPS, sources: ODDS_FIRST, tierCount: 6, tierSize: 10, lastTier: 'ALL_REMAINING', ...overrides };
}

function rangesWrite(name: string, overrides: Partial<RangesWrite> = {}): RangesWrite {
  made.platformTierProfileNames.add(name);
  return { code: codeOf(name), name, description: 'A profile for this test.', type: TierProfileType.RANGES, sources: SEED_FIRST, ranges: SEED_RANGES, ...overrides };
}

/** The rows a source list is stored as, for a seed written straight to the database. */
function sourceRows(sources: readonly FieldOrderBasis[]) {
  return { create: sources.map((basis, orderIndex) => ({ basis, orderIndex })) };
}

/** A golf sport league naming these profiles, so they are in use. */
async function leagueNaming(ids: { platformTierProfileId?: string; pricingProfile?: PricingProfile }): Promise<string> {
  const prisma = getPrisma();
  const golf = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.GOLF } });
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), ...ids, sportId: golf.id, name: `Profile tour ${randomUUID().slice(0, 8)}` } });
  made.sportLeagueIds.add(league.id);
  return league.id;
}

describe('Contract verification (tier profiles)', () => {
  it('creates, lists and deletes a tier profile, each response matching its DTO, and offers no edit: a PUT answers 404 and the profile keeps its code and layout', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Tier Profile Admin', isRootAdmin: true });
    const name = `Capped ${randomUUID().slice(0, 8)}`;

    const created = await send('POST', '/api/v1/tier-profiles/', rootAdmin, { ...tierWrite(name), lastTier: 'CAPPED', lastTierMax: 15 });
    expect(created.statusCode).toBe(201);
    const { platformTierProfile } = PlatformTierProfileResponseSchema.parse(created.json());
    expect(platformTierProfile).toMatchObject({ name, tierCount: 6, tierSize: 10, lastTier: 'CAPPED', lastTierMax: 15, sportLeagueCount: 0 });

    await leagueNaming({ platformTierProfileId: platformTierProfile.id });

    const listResponse = await get('/api/v1/tier-profiles/', rootAdmin);
    expect(listResponse.statusCode).toBe(200);
    const listed = PlatformTierProfileListResponseSchema.parse(listResponse.json());
    expect(listed.platformTierProfiles.find((profile) => profile.id === platformTierProfile.id)).toMatchObject({ name, sportLeagueCount: 1 });
    expect(listed.platformTierProfiles.find((profile) => profile.code === 'TIERS_6_OF_10')?.sportLeagueCount).toBeGreaterThan(0);

    const edit = await send('PUT', `/api/v1/tier-profiles/${platformTierProfile.id}`, rootAdmin, { ...tierWrite(name, { tierCount: 4, tierSize: 8 }), code: 'RENAMED_CODE' });
    expect(edit.statusCode).toBe(404);
    expect(await listedTierProfile(platformTierProfile.id, rootAdmin))
      .toMatchObject({ code: platformTierProfile.code, tierCount: 6, tierSize: 10, lastTier: 'CAPPED', lastTierMax: 15 });

    const unused = PlatformTierProfileResponseSchema.parse((await send('POST', '/api/v1/tier-profiles/', rootAdmin, tierWrite(`Unused ${randomUUID().slice(0, 8)}`))).json()).platformTierProfile;
    const deleted = await send('DELETE', `/api/v1/tier-profiles/${unused.id}`, rootAdmin);
    expect(deleted.statusCode).toBe(204);
    expect(await listedTierProfile(unused.id, rootAdmin)).toBeUndefined();
  });

  it('refuses a tier profile create or delete with its stable codes: 404 unknown, 409 name taken, 409 in use, 422 ranges with a gap, 400 a capped last tier with no maximum', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Tier Profile Refusals Admin', isRootAdmin: true });
    const name = `Refused ${randomUUID().slice(0, 8)}`;
    const { platformTierProfile } = PlatformTierProfileResponseSchema.parse((await send('POST', '/api/v1/tier-profiles/', rootAdmin, tierWrite(name))).json());
    await leagueNaming({ platformTierProfileId: platformTierProfile.id });

    const unknown = randomUUID();
    const responses = {
      deleteUnknown: await send('DELETE', `/api/v1/tier-profiles/${unknown}`, rootAdmin),
      nameTaken: await send('POST', '/api/v1/tier-profiles/', rootAdmin, { ...tierWrite(name, { tierSize: 8 }), code: `${codeOf(name)}_OTHER` }),
      inUse: await send('DELETE', `/api/v1/tier-profiles/${platformTierProfile.id}`, rootAdmin),
      invalid: await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(`Gap ${randomUUID().slice(0, 8)}`, { ranges: [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 3, toValue: null }] })),
      noCap: await send('POST', '/api/v1/tier-profiles/', rootAdmin, { ...tierWrite(`No cap ${randomUUID().slice(0, 8)}`), lastTier: 'CAPPED' }),
    };

    expect(Object.fromEntries(Object.entries(responses).map(([key, response]) => [key, [response.statusCode, errorCode(response)]]))).toEqual({
      deleteUnknown: [404, 'PLATFORM_TIER_PROFILE_NOT_FOUND'],
      nameTaken: [409, 'PLATFORM_TIER_PROFILE_NAME_TAKEN'],
      inUse: [409, 'PLATFORM_TIER_PROFILE_IN_USE'],
      invalid: [422, 'PLATFORM_TIER_PROFILE_INVALID'],
      noCap: [400, 'FST_ERR_VALIDATION'],
    });
    await expect(getPrisma().platformTierProfile.count({ where: { id: platformTierProfile.id } })).resolves.toBe(1);
  });

  it('creates and lists a tier profile whose last tier takes everyone left with no cap in the answer, and leaves out a cap sent with it', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Uncapped Profile Admin', isRootAdmin: true });

    const created = await send('POST', '/api/v1/tier-profiles/', rootAdmin, { ...tierWrite(`No limit ${randomUUID().slice(0, 8)}`), lastTierMax: 15 });

    expect(created.statusCode).toBe(201);
    const { platformTierProfile } = PlatformTierProfileResponseSchema.parse(created.json());
    expect(platformTierProfile).toMatchObject({ lastTier: 'ALL_REMAINING', tierCount: 6, tierSize: 10 });
    expect(created.json()).not.toHaveProperty('platformTierProfile.lastTierMax');
    expect(await listedTierProfile(platformTierProfile.id, rootAdmin)).not.toHaveProperty('lastTierMax');
  });

  it('creates a ranges tier profile ordered by seed first and lists it with its sources and ranges, matching its DTO', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Ranges Profile Admin', isRootAdmin: true });
    const name = `Seed ranges ${randomUUID().slice(0, 8)}`;

    const created = await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(name));

    expect(created.statusCode).toBe(201);
    const { platformTierProfile } = PlatformTierProfileResponseSchema.parse(created.json());
    expect(platformTierProfile).toMatchObject({ name, type: 'RANGES', sources: SEED_FIRST, ranges: SEED_RANGES });
    expect(await listedTierProfile(platformTierProfile.id, rootAdmin)).toMatchObject({ ranges: SEED_RANGES });
  });

  it('refuses (400) a tier profile write with no description, or a blank one, writing nothing (#2194)', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Description Refusals Admin', isRootAdmin: true });
    const tierName = `No description ${randomUUID().slice(0, 8)}`;
    const blankName = `Blank description ${randomUUID().slice(0, 8)}`;
    const withoutDescription = { ...tierWrite(tierName), description: undefined };

    const responses = [
      await send('POST', '/api/v1/tier-profiles/', rootAdmin, withoutDescription),
      await send('POST', '/api/v1/tier-profiles/', rootAdmin, tierWrite(blankName, { description: '   ' })),
    ];

    expect(responses.map((response) => response.statusCode)).toEqual([400, 400]);
    await expect(getPrisma().platformTierProfile.count({ where: { name: { in: [tierName, blankName] } } })).resolves.toBe(0);
  });

  it('refuses (422 PLATFORM_TIER_PROFILE_INVALID) a ranges profile ordered by odds first, or with a gap between tiers, writing nothing', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Ranges Refusals Admin', isRootAdmin: true });
    const byOdds = `Ranges by odds ${randomUUID().slice(0, 8)}`;
    const gapped = `Ranges gapped ${randomUUID().slice(0, 8)}`;

    const responses = [
      await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(byOdds, { sources: ODDS_FIRST })),
      await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(gapped, { ranges: [{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 3, toValue: null }] })),
    ];

    expect(responses.map((response) => [response.statusCode, errorCode(response)])).toEqual([[422, 'PLATFORM_TIER_PROFILE_INVALID'], [422, 'PLATFORM_TIER_PROFILE_INVALID']]);
    expect(responses.map((response) => refusedFieldOf(response.json<ErrorEnvelope>().error))).toEqual(['sources', 'ranges']);
    await expect(getPrisma().platformTierProfile.count({ where: { name: { in: [byOdds, gapped] } } })).resolves.toBe(0);
  });

  it('refuses a tier profile that lists a source twice with 422 PLATFORM_TIER_PROFILE_INVALID naming sources, never as a name already taken, and saves nothing', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Repeated Source Admin', isRootAdmin: true });
    const equalGroups = `Twice ${randomUUID().slice(0, 8)}`;
    const ranges = `Twice ranges ${randomUUID().slice(0, 8)}`;

    const responses = [
      await send('POST', '/api/v1/tier-profiles/', rootAdmin, tierWrite(equalGroups, { sources: ['ODDS', 'SEED', 'ODDS'] })),
      await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(ranges, { sources: ['SEED', 'SEED'] })),
    ];

    expect(responses.map((response) => [response.statusCode, errorCode(response)])).toEqual([[422, 'PLATFORM_TIER_PROFILE_INVALID'], [422, 'PLATFORM_TIER_PROFILE_INVALID']]);
    expect(responses.map((response) => refusedFieldOf(response.json<ErrorEnvelope>().error))).toEqual(['sources', 'sources']);
    await expect(getPrisma().platformTierProfile.count({ where: { name: { in: [equalGroups, ranges] } } })).resolves.toBe(0);
  });

  it('refuses (422 PROFILE_FIRST_SOURCES_DIFFER) a league settings change to a seed-first tier profile while its pricing profile starts with odds, and takes the pair together', async () => {
    const rootAdmin = await createTestUser({ displayName: 'League Profiles Admin', isRootAdmin: true });
    const tiers = PlatformTierProfileResponseSchema.parse((await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(`League seeds ${randomUUID().slice(0, 8)}`))).json()).platformTierProfile;
    const sportLeagueId = await leagueNaming({});

    const refused = await send('PATCH', `/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformTierProfileId: tiers.id });
    const together = await send('PATCH', `/api/v1/sport-leagues/${sportLeagueId}`, rootAdmin, { platformTierProfileId: tiers.id, pricingProfile: PricingProfile.STANDARD_BY_SEED });

    expect([refused.statusCode, errorCode(refused)]).toEqual([422, 'PROFILE_FIRST_SOURCES_DIFFER']);
    expect(refusedFieldOf(refused.json<ErrorEnvelope>().error)).toBe('pricingProfile');
    expect(together.statusCode).toBe(200);
    await expect(getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId } })).resolves.toMatchObject({ platformTierProfileId: tiers.id, pricingProfile: PricingProfile.STANDARD_BY_SEED });
  });

  it('refuses (409 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL) naming, for a league whose playoff has two teams of each seed, a tier profile whose first tier is the 1 seeds alone, its details saying how many teams the tier would hold, and the league keeps its profile', async () => {
    const rootAdmin = await createTestUser({ displayName: 'Playoff Tiers Admin', isRootAdmin: true });
    const thin = PlatformTierProfileResponseSchema.parse((await send('POST', '/api/v1/tier-profiles/', rootAdmin, rangesWrite(`Top seeds alone ${randomUUID().slice(0, 8)}`))).json()).platformTierProfile;
    const nfl = await getPrisma().sportLeague.findFirstOrThrow({ where: { urlSegment: 'nfl' }, select: { id: true, platformTierProfileId: true } });

    const refused = await send('PATCH', `/api/v1/sport-leagues/${nfl.id}`, rootAdmin, { platformTierProfileId: thin.id });

    expect([refused.statusCode, errorCode(refused)]).toEqual([409, 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL']);
    expect(errorDetailsOf('PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', refused.json<ErrorEnvelope>().error)).toEqual({ field: 'platformTierProfileId', tierNumber: 1, teamCount: 2, minTeamCount: 4 });
    await expect(getPrisma().sportLeague.findUniqueOrThrow({ where: { id: nfl.id }, select: { platformTierProfileId: true } })).resolves.toEqual({ platformTierProfileId: nfl.platformTierProfileId });
  });

  it('refuses every profile route to a member who is not a root admin with 403, writing nothing', async () => {
    const member = await createTestUser({ displayName: 'Profile Non Admin' });
    const name = `Forbidden ${randomUUID().slice(0, 8)}`;

    const responses = [
      await get('/api/v1/tier-profiles/', member),
      await send('POST', '/api/v1/tier-profiles/', member, tierWrite(name)),
    ];

    expect(responses.map((response) => [response.statusCode, response.json<ErrorEnvelope>().error.code])).toEqual(
      Array.from({ length: 2 }, () => [403, 'ROOT_ADMIN_ACCESS_REQUIRED']),
    );
    await expect(getPrisma().platformTierProfile.count({ where: { name } })).resolves.toBe(0);
  });
});

/** The leagues and profiles the last scaling seed made, removed before the next seeds its own. */
const lastSeed = { sportLeagueIds: [] as string[], platformTierProfileIds: [] as string[] };

/** `rows` tier profiles, each named by a sport league, and a root admin to list them; the previous seed's are gone. */
async function seedProfiles(rows: number) {
  const prisma = getPrisma();
  await prisma.sportLeague.deleteMany({ where: { id: { in: lastSeed.sportLeagueIds } } });
  await prisma.platformTierProfile.deleteMany({ where: { id: { in: lastSeed.platformTierProfileIds } } });
  Object.assign(lastSeed, { sportLeagueIds: [], platformTierProfileIds: [] });
  const prefix = `Scaling tier ${randomUUID().slice(0, 8)}`;
  for (let index = 0; index < rows; index++) {
    const name = `${prefix} ${index}`;
    // Every other profile is ranges, so the list reads both layouts' rows however many there are.
    const { sources, ...write } = index % 2 === 0 ? tierWrite(name) : rangesWrite(name);
    const data = write.type === TierProfileType.RANGES
      ? { code: write.code, name: write.name, description: write.description, type: write.type, sources: sourceRows(sources), ranges: { create: write.ranges } }
      : { ...write, sources: sourceRows(sources) };
    const profile = await prisma.platformTierProfile.create({ data });
    lastSeed.platformTierProfileIds.push(profile.id);
    lastSeed.sportLeagueIds.push(await leagueNaming({ platformTierProfileId: profile.id }));
  }
  return { rootAdmin: await createTestUser({ displayName: `Scaling Profiles ${prefix}`, isRootAdmin: true }) };
}

describe('profile lists cost the same statements for 2 profiles as for 20', () => {
  it('GET the tier profiles, each with its league count: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/tier-profiles/',
      seed: (rows) => seedProfiles(rows),
      call: ({ rootAdmin }) => get('/api/v1/tier-profiles/', rootAdmin),
      rowsShown: (response) => okBody(response, PlatformTierProfileListResponseSchema).platformTierProfiles.filter((profile) => profile.name.startsWith('Scaling tier') && profile.sportLeagueCount === 1).length,
    });
  });
});
