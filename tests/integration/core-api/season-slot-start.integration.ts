/**
 * A root admin's start for a Season slot against Postgres (#3498): the routes that preview and
 * enter it, the override that says whose it is, its removal, the CHECKs that key it by the slot,
 * and the slots' feed writer closing it in the same transaction.
 */
import { randomUUID } from 'node:crypto';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  ProviderCode,
  SeasonSlotStatus,
  Sport,
  SportEventStatus,
  StartPrecision,
} from '@poolmaster/shared/domain';
import { zStandingAdminOverridesResponse, zAdminOverrideActionResponse, zErrorEnvelope, zSeasonSlotStartConsequenceDto, zSeasonSlotStartResponse } from '@poolmaster/contract/sdk/schemas';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { seedFootballWeek } from '../list-route-seeds';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { testSlotIdIn } from '../../support/test-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { selectSyncProvider } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import {
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAdapters,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = new Date(Date.UTC(2027, 3, 8));
const TEE_TIME = new Date(Date.UTC(2027, 3, 8, 12, 40));
const NOTE = 'The tour published its first tee time.';

/** A golf league's synced slot of its own, its start the day only the feed sent, and a root admin. */
async function dayOnlySlot(options: { isTestData?: boolean } = {}) {
  const prisma = getPrisma();
  const sportLeague = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Slot start ${randomUUID().slice(0, 8)}`, championshipYear: 2027 });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeague.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('fixture: the sport league has no current Season');
  const seasonSlotId = await testSlotIdIn(prisma, sportLeague.id, currentSeasonId, DAY, new Date(Date.UTC(2027, 3, 11)), options.isTestData ?? false);
  // The feed sent the day only: the start and end both day-only.
  await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { startsAt: DAY, startsAtPrecision: StartPrecision.DATE, endsAt: new Date(Date.UTC(2027, 3, 11)), endsAtPrecision: StartPrecision.DATE } });
  const admin = await createTestUser({ isRootAdmin: true });
  const url = `/api/v1/events/season-slots/${seasonSlotId}/start`;
  return { sportLeagueId: sportLeague.id, sportLeagueSeasonId: currentSeasonId, seasonSlotId, admin, url };
}

function enter(url: string, headers: Record<string, string>, startsAt = TEE_TIME) {
  return getApp().inject({ method: 'PUT', url, headers, payload: { startsAt: startsAt.toISOString(), note: NOTE } });
}

async function slotStart(seasonSlotId: string) {
  return getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { startsAt: true, startsAtPrecision: true, endsAt: true, endsAtPrecision: true } });
}

describe('GET and PUT /api/v1/events/season-slots/:seasonSlotId/start (#3498)', () => {
  it('previews entering the start, saving nothing, then writes it as a time of day with a FILL override on the slot and answers the same consequence', async () => {
    const { url, admin, seasonSlotId } = await dayOnlySlot();

    const preview = await getApp().inject({ method: 'GET', url: `${url}?startsAt=${encodeURIComponent(TEE_TIME.toISOString())}`, headers: withoutJsonBodyHeaders(admin.headers) });
    const before = await slotStart(seasonSlotId);
    const entered = await enter(url, admin.headers);

    expect([preview.statusCode, entered.statusCode]).toEqual([200, 200]);
    const consequence = zSeasonSlotStartConsequenceDto.parse(preview.json());
    const answer = zSeasonSlotStartResponse.parse(entered.json());
    // No event plays the slot yet: no contest locks by it.
    expect(consequence).toEqual({ contestCount: 0, locksAt: null, locksAtOnce: false });
    expect([answer.startsAt, answer.consequence]).toEqual([TEE_TIME.toISOString(), consequence]);
    expect(before).toMatchObject({ startsAt: DAY, startsAtPrecision: StartPrecision.DATE });
    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME, endsAtPrecision: StartPrecision.DATE });
    await expect(getPrisma().adminOverride.findMany({ where: { seasonSlotId }, select: { id: true, fact: true, kind: true, status: true, note: true, enteredByUserId: true } }))
      .resolves.toEqual([{ id: answer.adminOverrideId, fact: AdminOverrideFact.SEASON_SLOT_START, kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.OPEN, note: NOTE, enteredByUserId: admin.user.id }]);
  });

  it('refuses the start it already holds with 409 ADMIN_OVERRIDE_SAME_AS_FEED, a slot its feed timed with 409 SEASON_SLOT_START_FED, and no such slot with 404 SEASON_SLOT_NOT_FOUND', async () => {
    const { url, admin, seasonSlotId } = await dayOnlySlot();
    await enter(url, admin.headers);
    const fed = await dayOnlySlot();
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: fed.seasonSlotId }, data: { startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: TEE_TIME, endsAtPrecision: StartPrecision.DATE_TIME } });

    const responses = [
      await enter(url, admin.headers),
      await enter(fed.url, admin.headers),
      await enter(`/api/v1/events/season-slots/${randomUUID()}/start`, admin.headers),
    ];

    expect(responses.map((response) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code])).toEqual([
      [409, 'ADMIN_OVERRIDE_SAME_AS_FEED'],
      [409, 'SEASON_SLOT_START_FED'],
      [404, 'SEASON_SLOT_NOT_FOUND'],
    ]);
    await expect(getPrisma().adminOverride.count({ where: { seasonSlotId: { in: [seasonSlotId, fed.seasonSlotId] } } })).resolves.toBe(1);
  });

  it('refuses a test slot with 409 SEASON_SLOT_START_TEST_SLOT and a slot under way with 409 SEASON_SLOT_START_NOT_SCHEDULED, writing nothing', async () => {
    const test = await dayOnlySlot({ isTestData: true });
    const underWay = await dayOnlySlot();
    await setSlotStatusByHand(getPrisma(), [underWay.seasonSlotId], SeasonSlotStatus.IN_PROGRESS, underWay.admin.user.id);

    const responses = [await enter(test.url, test.admin.headers), await enter(underWay.url, underWay.admin.headers)];

    expect(responses.map((response) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code])).toEqual([
      [409, 'SEASON_SLOT_START_TEST_SLOT'],
      [409, 'SEASON_SLOT_START_NOT_SCHEDULED'],
    ]);
    await expect(slotStart(underWay.seasonSlotId)).resolves.toMatchObject({ startsAt: DAY, startsAtPrecision: StartPrecision.DATE });
  });

  it('enters a start on a test slot loaded as documents as on any fed slot, and refuses one its documents timed with 409 SEASON_SLOT_START_FED, where a test slot made by hand answers 409 SEASON_SLOT_START_TEST_SLOT (#3706)', async () => {
    const prisma = getPrisma();
    const loaded = await dayOnlySlot({ isTestData: true });
    const timed = await dayOnlySlot({ isTestData: true });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: timed.seasonSlotId }, data: { startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME } });
    const byHand = await dayOnlySlot({ isTestData: true });
    // The PoolMaster provider names our keys, as the test data provider does; it is always seeded.
    const ourKeys = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `td-${randomUUID().slice(0, 12)}`;
    const providerLeague = await prisma.providerLeague.create({
      data: {
        provider: { connect: { id: ourKeys.id } }, code, name: `Test data ${code}`, sport: { connect: { sport: Sport.GOLF } },
        webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
      },
      select: { id: true },
    });
    try {
      // The loaded slots' events hold the ids their load wrote at it, and every sync of their leagues reads it; the hand-made one's event holds none.
      for (const slot of [loaded, timed, byHand]) {
        const event = await createEventOnSlots(prisma, { name: `Open ${code}`, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonSlotIds: [slot.seasonSlotId] });
        if (slot === byHand) continue;
        const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: slot.sportLeagueId, providerLeagueId: providerLeague.id }, select: { id: true } });
        await selectSyncProvider(prisma, slot.sportLeagueId, mapping.id);
        await prisma.sportEventProviderMapping.create({ data: { sportEventId: event.id, providerId: ourKeys.id, sportLeagueProviderMappingId: mapping.id, externalId: event.id } });
      }

      const responses = [await enter(loaded.url, loaded.admin.headers), await enter(timed.url, timed.admin.headers), await enter(byHand.url, byHand.admin.headers)];

      expect(responses.map((response) => [response.statusCode, response.statusCode === 200 ? null : zErrorEnvelope.parse(response.json()).error.code])).toEqual([
        [200, null],
        [409, 'SEASON_SLOT_START_FED'],
        [409, 'SEASON_SLOT_START_TEST_SLOT'],
      ]);
      await expect(slotStart(loaded.seasonSlotId)).resolves.toMatchObject({ startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME });
      await expect(slotStart(byHand.seasonSlotId)).resolves.toMatchObject({ startsAt: DAY, startsAtPrecision: StartPrecision.DATE });
    } finally {
      await prisma.adminOverride.deleteMany({ where: { seasonSlotId: loaded.seasonSlotId } });
      await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
      await prisma.sportEventProviderMapping.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: providerLeague.id } });
      await prisma.providerLeague.delete({ where: { id: providerLeague.id } });
    }
  });

  it('refuses a slot with a Game placed in it with 409 SEASON_SLOT_START_GAMES_PLACED, writing nothing, since its Game carries the kickoff', async () => {
    const { event } = await seedFootballWeek({ games: 1, startDate: new Date(Date.UTC(2027, 8, 12, 17)), status: SportEventStatus.SCHEDULED, championshipYear: 2027 });
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const admin = await createTestUser({ isRootAdmin: true });
    const before = await slotStart(seasonSlotId);

    const response = await enter(`/api/v1/events/season-slots/${seasonSlotId}/start`, admin.headers);

    expect([response.statusCode, zErrorEnvelope.parse(response.json()).error.code]).toEqual([409, 'SEASON_SLOT_START_GAMES_PLACED']);
    await expect(slotStart(seasonSlotId)).resolves.toEqual(before);
    await expect(getPrisma().adminOverride.count({ where: { seasonSlotId } })).resolves.toBe(0);
  });

  it('refuses a member who is not a root admin with 403', async () => {
    const { url } = await dayOnlySlot();
    const member = await createTestUser();

    await expect(enter(url, member.headers)).resolves.toMatchObject({ statusCode: 403 });
  });

  it('clears the start when the fill is removed, closing the override with the start it held, so the next events sync writes what the feed states', async () => {
    const { url, admin, seasonSlotId } = await dayOnlySlot();
    const { adminOverrideId } = zSeasonSlotStartResponse.parse((await enter(url, admin.headers)).json());

    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${adminOverrideId}/removal`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect(removed.statusCode).toBe(200);
    zAdminOverrideActionResponse.parse(removed.json());
    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: null, startsAtPrecision: null });
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: adminOverrideId }, select: { status: true } })).resolves.toEqual({ status: AdminOverrideStatus.CLOSED });
  });

  it('removes the slot\'s overrides as a named step when its league is deleted, which their RESTRICT key would otherwise refuse', async () => {
    const { url, admin, sportLeagueId } = await dayOnlySlot();
    await enter(url, admin.headers);

    await asWriteRoute(() => integrationAdapters().sportLeagues.deleteUnlessUsed(sportLeagueId));

    await expect(getPrisma().sportLeague.count({ where: { id: sportLeagueId } })).resolves.toBe(0);
  });
});

describe('PrismaSportLeagueSeasonRepository.recordSyncedSlots with a start fill (#3498)', () => {
  it('writes the feed\'s timed start and closes the fill it replaced in the same transaction, carrying the start the fill held', async () => {
    const { url, admin, seasonSlotId } = await dayOnlySlot();
    const { adminOverrideId } = zSeasonSlotStartResponse.parse((await enter(url, admin.headers)).json());
    const fed = new Date(Date.UTC(2027, 3, 8, 11, 0));
    const at = new Date();

    await new PrismaSportLeagueSeasonRepository(getAppPrisma()).recordSyncedSlots({
      eventSlots: [],
      slotDates: [{ seasonSlotId, startsAt: fed, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(Date.UTC(2027, 3, 11)), endsAtPrecision: StartPrecision.DATE }],
      confirmedWindows: [],
      startFills: { at, effects: [{ overrideId: adminOverrideId, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: { at: TEE_TIME.toISOString(), precision: StartPrecision.DATE_TIME } }] },
      jobs: [],
    });

    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: fed, startsAtPrecision: StartPrecision.DATE_TIME });
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: adminOverrideId }, select: { status: true, closeReason: true } }))
      .resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED });
  });
});

describe('PrismaSportLeagueSeasonRepository.findSlotStartTargets (#3498)', () => {
  it('reads each slot\'s start, end, status and whether a Game is placed in it, leaving out a slot not found', async () => {
    const { seasonSlotId, sportLeagueId, sportLeagueSeasonId } = await dayOnlySlot();

    const targets = await new PrismaSportLeagueSeasonRepository(getAppPrisma()).findSlotStartTargets([seasonSlotId, randomUUID()]);

    expect(targets).toEqual([{
      seasonSlotId, sportLeagueId, sportLeagueSeasonId, datedByHand: false, status: SeasonSlotStatus.SCHEDULED,
      start: { at: DAY, precision: StartPrecision.DATE }, end: { at: new Date(Date.UTC(2027, 3, 11)), precision: StartPrecision.DATE },
      sportEventId: null, hasPlacedGames: false,
    }]);
  });
});

describe('PrismaAdminOverrideRepository with a Season slot\'s start fill (#3498)', () => {
  it('lists the fill among every standing override and the league\'s own, named by its Season and its slot, and reads it on its slot, leaving out another league\'s', async () => {
    const { url, admin, seasonSlotId, sportLeagueId, sportLeagueSeasonId } = await dayOnlySlot();
    const { adminOverrideId } = zSeasonSlotStartResponse.parse((await enter(url, admin.headers)).json());
    const repository = integrationAdapters().adminOverrides;
    const { name: seasonName } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { name: true } });

    const listed = zStandingAdminOverridesResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/admin-overrides/standing', headers: withoutJsonBodyHeaders(admin.headers) })).json());
    const ofLeague = await repository.standingOverridesOfLeague(sportLeagueId, [AdminOverrideFact.SEASON_SLOT_START]);
    const onSlot = await repository.standingOverridesOn(AdminOverrideSubject.SEASON_SLOT, [seasonSlotId]);

    const where = { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId, sportLeagueSeasonId, seasonSlotId };
    const entry = listed.rows.flatMap((row) => row.standingOverrides).find((each) => each.id === adminOverrideId);
    if (entry?.where.subject !== AdminOverrideSubject.SEASON_SLOT) throw new Error('the slot fill is not listed at its slot');
    expect([entry.fact, entry.where.sportLeagueSeason, entry.where.seasonSlot.id, entry.sportLeague.id]).toEqual([AdminOverrideFact.SEASON_SLOT_START, { id: sportLeagueSeasonId, name: seasonName }, seasonSlotId, sportLeagueId]);
    expect(ofLeague.map((each) => [each.id, each.where, each.named.subject === AdminOverrideSubject.SEASON_SLOT ? each.named.sportLeagueSeasonName : null])).toEqual([[adminOverrideId, where, seasonName]]);
    expect(onSlot.map((each) => [each.id, each.where])).toEqual([[adminOverrideId, where]]);
    await expect(repository.standingOverridesOfLeague(randomUUID(), [AdminOverrideFact.SEASON_SLOT_START])).resolves.toEqual([]);
  });
});
