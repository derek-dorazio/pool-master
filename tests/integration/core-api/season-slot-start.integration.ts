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
  HomeAway,
  ProviderCode,
  SeasonSlotStatus,
  Sport,
  SLOT_START_SYNC_KINDS,
  SportEventStatus,
  StartPrecision,
} from '@poolmaster/shared/domain';
import { zStandingAdminOverridesResponse, zAdminOverrideActionResponse, zErrorEnvelope, zSeasonSlotStartConsequenceDto, zSeasonSlotStartResponse } from '@poolmaster/contract/sdk/schemas';
import { testDomainEvents } from '../../support/domain-events';
import { feedWrite } from '../../support/feed-bracket-load';
import { seedFootballWeek } from '../list-route-seeds';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { linkUndatedSyncedSlot, testSlotIdIn } from '../../support/test-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { selectSyncProvider } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { recordStatements } from '../statement-log';
import { expectSameStatementCount } from '../query-scaling';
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
  viaJobUnit,
  withoutJsonBodyHeaders,
  integrationSeasonSlotDates,
} from '../helpers';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = new Date(Date.UTC(2027, 3, 8));
const TEE_TIME = new Date(Date.UTC(2027, 3, 8, 12, 40));
const WEEK = 7 * 86_400_000;
const NOTE = 'The tour published its first tee time.';

/**
 * Runs `use` with a golf league at the PoolMaster provider, which names our keys as the test data
 * provider does and is always seeded. `load` marks an event as one loaded there as documents: the
 * event holds the id its load wrote, and every sync of its league reads that provider.
 */
async function withLoadedDocuments(use: (load: (sportLeagueId: string, sportEventId: string) => Promise<void>) => Promise<void>): Promise<void> {
  const prisma = getPrisma();
  const ourKeys = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
  const code = `td-${randomUUID().slice(0, 12)}`;
  const providerLeague = await prisma.providerLeague.create({
    data: {
      provider: { connect: { id: ourKeys.id } }, code, name: `Test data ${code}`, sport: { connect: { sport: Sport.GOLF } },
      webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120,
    },
    select: { id: true },
  });
  const loadedEventIds: string[] = [];
  try {
    await use(async (sportLeagueId, sportEventId) => {
      loadedEventIds.push(sportEventId);
      const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId, providerLeagueId: providerLeague.id }, select: { id: true } });
      await selectSyncProvider(prisma, sportLeagueId, mapping.id);
      await prisma.sportEventProviderMapping.create({ data: { sportEventId, providerId: ourKeys.id, sportLeagueProviderMappingId: mapping.id, externalId: sportEventId } });
    });
  } finally {
    await prisma.adminOverride.deleteMany({ where: { seasonSlot: { eventSlot: { sportEventId: { in: loadedEventIds } } } } });
    await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
    await prisma.sportEventProviderMapping.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
    await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: providerLeague.id } });
    await prisma.providerLeague.delete({ where: { id: providerLeague.id } });
  }
}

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

  it('refuses a test slot with 422 SEASON_SLOT_START_TEST_SLOT and a slot under way with 409 SEASON_SLOT_START_NOT_SCHEDULED, writing nothing', async () => {
    const test = await dayOnlySlot({ isTestData: true });
    const underWay = await dayOnlySlot();
    await setSlotStatusByHand(getPrisma(), [underWay.seasonSlotId], SeasonSlotStatus.IN_PROGRESS, underWay.admin.user.id);

    const responses = [await enter(test.url, test.admin.headers), await enter(underWay.url, underWay.admin.headers)];

    expect(responses.map((response) => [response.statusCode, zErrorEnvelope.parse(response.json()).error.code])).toEqual([
      [422, 'SEASON_SLOT_START_TEST_SLOT'],
      [409, 'SEASON_SLOT_START_NOT_SCHEDULED'],
    ]);
    await expect(slotStart(underWay.seasonSlotId)).resolves.toMatchObject({ startsAt: DAY, startsAtPrecision: StartPrecision.DATE });
  });

  it('enters a start on a test slot loaded as documents as on any fed slot, and refuses one its documents timed with 409 SEASON_SLOT_START_FED, where a test slot made by hand answers 422 SEASON_SLOT_START_TEST_SLOT (#3706)', async () => {
    const prisma = getPrisma();
    const loaded = await dayOnlySlot({ isTestData: true });
    const timed = await dayOnlySlot({ isTestData: true });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: timed.seasonSlotId }, data: { startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME } });
    const byHand = await dayOnlySlot({ isTestData: true });
    await withLoadedDocuments(async (load) => {
      // The loaded slots' events hold the ids their load wrote at it, and every sync of their leagues reads it; the hand-made one's event holds none.
      for (const slot of [loaded, timed, byHand]) {
        const event = await createEventOnSlots(prisma, { name: `Open ${slot.seasonSlotId}`, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonSlotIds: [slot.seasonSlotId] });
        if (slot === byHand) continue;
        await load(slot.sportLeagueId, event.id);
      }

      const responses = [await enter(loaded.url, loaded.admin.headers), await enter(timed.url, timed.admin.headers), await enter(byHand.url, byHand.admin.headers)];

      expect(responses.map((response) => [response.statusCode, response.statusCode === 200 ? null : zErrorEnvelope.parse(response.json()).error.code])).toEqual([
        [200, null],
        [409, 'SEASON_SLOT_START_FED'],
        [422, 'SEASON_SLOT_START_TEST_SLOT'],
      ]);
      await expect(slotStart(loaded.seasonSlotId)).resolves.toMatchObject({ startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME });
      await expect(slotStart(byHand.seasonSlotId)).resolves.toMatchObject({ startsAt: DAY, startsAtPrecision: StartPrecision.DATE });
    });
  });

  it('enters a start on a test slot loaded as documents in the same number of statements whether its event has 2 slots or 20 (#3994)', async () => {
    const prisma = getPrisma();
    await withLoadedDocuments(async (load) => {
      await expectSameStatementCount({
        route: 'PUT /api/v1/events/season-slots/{seasonSlotId}/start',
        seed: async (slots) => {
          const slot = await dayOnlySlot({ isTestData: true });
          const others: string[] = [];
          for (let week = 1; week < slots; week += 1) {
            others.push(await testSlotIdIn(prisma, slot.sportLeagueId, slot.sportLeagueSeasonId, new Date(DAY.getTime() + week * WEEK), new Date(DAY.getTime() + week * WEEK), true));
          }
          const event = await createEventOnSlots(prisma, { name: `Open ${slot.seasonSlotId}`, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonSlotIds: [slot.seasonSlotId, ...others] });
          await load(slot.sportLeagueId, event.id);
          return { ...slot, eventSlots: 1 + others.length };
        },
        call: async ({ url, admin, eventSlots }) => ({ entered: await enter(url, admin.headers), eventSlots }),
        rowsShown: ({ entered, eventSlots }) => {
          expect(entered.statusCode).toBe(200);
          return eventSlots;
        },
      });
    });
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

    const removed = await getApp().inject({ method: 'DELETE', url: `/api/v1/sport-leagues/${sportLeagueId}`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect(removed.statusCode).toBe(204);
    await expect(getPrisma().sportLeague.count({ where: { id: sportLeagueId } })).resolves.toBe(0);
  });
});

describe('PrismaSportLeagueSeasonRepository.recordSyncedSlots with a start fill (#3498)', () => {
  it('writes the feed\'s timed start and closes the fill it replaced in the same transaction, carrying the start the fill held', async () => {
    const { url, admin, seasonSlotId } = await dayOnlySlot();
    const { adminOverrideId } = zSeasonSlotStartResponse.parse((await enter(url, admin.headers)).json());
    const fed = new Date(Date.UTC(2027, 3, 8, 11, 0));
    const at = new Date();

    await asWriteRoute(() => integrationAdapters(getAppPrisma()).sportLeagueSeasons.recordSyncedSlots({
      slotDates: [{ seasonSlotId, startsAt: fed, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(Date.UTC(2027, 3, 11)), endsAtPrecision: StartPrecision.DATE, read: { startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME } }],
      confirmedWindows: [],
      startFills: { at, effects: [{ seasonSlotId, overrideId: adminOverrideId, effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: { at: TEE_TIME.toISOString(), precision: StartPrecision.DATE_TIME } }] },
      jobs: [],
    }));

    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: fed, startsAtPrecision: StartPrecision.DATE_TIME });
    await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: adminOverrideId }, select: { status: true, closeReason: true } }))
      .resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED });
  });
});

describe('A slot dated from its Games and a root admin\'s start entered at the same moment (#3909)', () => {
  const WEEK_DAY = new Date(Date.UTC(2027, 8, 12));
  const KICKOFF = new Date(Date.UTC(2027, 8, 12, 17));
  const ENTERED = new Date(Date.UTC(2027, 8, 12, 16, 25));

  /** A synced football week whose slot the feed dated by its day only, no Game placed yet, and a root admin. */
  async function weekWithNoGame() {
    const prisma = getPrisma();
    const { event } = await seedFootballWeek({ games: 0, startDate: KICKOFF, status: SportEventStatus.SCHEDULED, championshipYear: 2027 });
    const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } }, select: { id: true, sportEventSlotId: true } });
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: round.sportEventSlotId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { startsAt: WEEK_DAY, startsAtPrecision: StartPrecision.DATE, endsAt: WEEK_DAY, endsAtPrecision: StartPrecision.DATE } });
    const admin = await createTestUser({ isRootAdmin: true });
    // The slot's first Game, written as the feed's game is, in the unit of work open around it.
    const placeGame = () => integrationAdapters().sportEventRoundMatches.addMatches(event.id, feedWrite([{
      id: randomUUID(), roundNumber: 1, matchNumber: 1,
      sides: [{ sideNumber: 1, sportEventParticipantId: null, homeAway: HomeAway.AWAY }, { sideNumber: 2, sportEventParticipantId: null, homeAway: HomeAway.HOME }],
      isNeutralSite: false, scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME,
      advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
    }]));
    return { sportEventId: event.id, seasonSlotId, admin, url: `/api/v1/events/season-slots/${seasonSlotId}/start`, placeGame };
  }

  /** The derivation's dating of the slots, as the job runs it, with its fill read handed to `afterFillsRead`. */
  function slotDates(afterFillsRead: () => Promise<void> = async () => undefined) {
    const prisma = getAppPrisma();
    const { adminOverrides } = integrationAdapters(prisma);
    return integrationSeasonSlotDates(prisma, testDomainEvents(), {
      standingOverridesOn: async (subject, ids) => { const fills = await adminOverrides.standingOverridesOn(subject, ids); await afterFillsRead(); return fills; },
    });
  }
  const fillOf = (seasonSlotId: string) => getPrisma().adminOverride.findFirstOrThrow({ where: { seasonSlotId }, select: { status: true, closeReason: true } });

  it('keeps a start a root admin enters between the derivation\'s read of the slot\'s fills and its write, skipping the slot, and the next derivation replaces the fill with the Game\'s kickoff', async () => {
    const { sportEventId, seasonSlotId, admin, url, placeGame } = await weekWithNoGame();
    let fillsRead = (): void => undefined;
    const read = new Promise<void>((resolve) => { fillsRead = resolve; });
    let entryDone = (): void => undefined;
    const entered = new Promise<void>((resolve) => { entryDone = resolve; });

    // The sync places the slot's first Game and derives its dates in one unit; the Game is not yet committed when the admin's entry reads the slot.
    const derived = viaJobUnit(async () => {
      await placeGame();
      return slotDates(async () => { fillsRead(); await entered; }).refreshFromGames([sportEventId]);
    });
    await read;
    const entry = await enter(url, admin.headers, ENTERED);
    entryDone();

    expect(entry.statusCode).toBe(200);
    await expect(derived).resolves.toEqual({ changedCount: 0 });
    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: ENTERED, startsAtPrecision: StartPrecision.DATE_TIME });
    await expect(fillOf(seasonSlotId)).resolves.toEqual({ status: AdminOverrideStatus.OPEN, closeReason: null });

    // The next derivation reads the fill, and the Game's timed kickoff replaces it.
    await expect(viaJobUnit(() => slotDates().refreshFromGames([sportEventId]))).resolves.toEqual({ changedCount: 1 });
    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: KICKOFF, startsAtPrecision: StartPrecision.DATE_TIME });
    await expect(fillOf(seasonSlotId)).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED });
  });

  it('[leaves-others] works out the entered slot\'s own lock, and leaves the event\'s other slot as it was, though it is dated and has no lock yet (#4124)', async () => {
    const { sportEventId, seasonSlotId, admin, url } = await weekWithNoGame();
    const event = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { id: true, sportLeagueSeasonId: true } });
    const otherSlotId = await linkUndatedSyncedSlot(getPrisma(), event);
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: otherSlotId }, data: { startsAt: new Date(Date.UTC(2027, 8, 19, 17)), startsAtPrecision: StartPrecision.DATE_TIME } });
    const slotRow = (id: string) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id } });
    const before = await slotRow(otherSlotId);

    expect((await enter(url, admin.headers, ENTERED)).statusCode).toBe(200);

    expect(before.locksAt).toBeNull();
    expect((await slotRow(seasonSlotId)).locksAt).toEqual(new Date(ENTERED.getTime() - 5 * 60_000));
    await expect(slotRow(otherSlotId)).resolves.toEqual(before);
  });

  it('heals the other order, an entry decided on "no Game placed" landing after the derivation committed, on the next derivation: the Game\'s kickoff replaces the fill', async () => {
    const { sportEventId, seasonSlotId, admin, url, placeGame } = await weekWithNoGame();
    // What that order leaves: a Game placed in the slot and the admin's start standing over it.
    expect((await enter(url, admin.headers, ENTERED)).statusCode).toBe(200);
    await viaJobUnit(placeGame);

    await expect(viaJobUnit(() => slotDates().refreshFromGames([sportEventId]))).resolves.toEqual({ changedCount: 1 });

    await expect(slotStart(seasonSlotId)).resolves.toMatchObject({ startsAt: KICKOFF, startsAtPrecision: StartPrecision.DATE_TIME });
    await expect(fillOf(seasonSlotId)).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED });
  });
});

describe('PrismaSportLeagueSeasonRepository.writeSlotStart (#3498)', () => {
  it('writes a root admin\'s start and end on the slot, clears both when given none, and leaves another slot\'s dates alone', async () => {
    const { seasonSlotId } = await dayOnlySlot();
    const other = await dayOnlySlot();
    const otherBefore = await slotStart(other.seasonSlotId);
    const ends = new Date(Date.UTC(2027, 3, 11));
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    await asWriteRoute(() => seasons.writeSlotStart({ seasonSlotId, start: { at: TEE_TIME, precision: StartPrecision.DATE_TIME }, end: { at: ends, precision: StartPrecision.DATE }, jobs: [] }));
    await expect(slotStart(seasonSlotId)).resolves.toEqual({ startsAt: TEE_TIME, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: ends, endsAtPrecision: StartPrecision.DATE });

    await asWriteRoute(() => seasons.writeSlotStart({ seasonSlotId, start: null, end: null, jobs: [] }));
    await expect(slotStart(seasonSlotId)).resolves.toEqual({ startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null });
    await expect(slotStart(other.seasonSlotId)).resolves.toEqual(otherBefore);
  });
});

describe('SlotStartTargetsReader.findTargets, over PrismaSportLeagueSeasonRepository.findSlotStartFacts and PrismaSlotPlayReader.findSlotStartPlays (#3498)', () => {
  it('reads each slot\'s start, end, status and whether a Game is placed in it, leaving out a slot not found', async () => {
    const { seasonSlotId, sportLeagueId, sportLeagueSeasonId } = await dayOnlySlot();

    const targets = await integrationAdapters(getAppPrisma()).slotStartTargets.findTargets([seasonSlotId, randomUUID()]);

    expect(targets).toEqual([{
      seasonSlotId, sportLeagueId, sportLeagueSeasonId, datedByHand: false, status: SeasonSlotStatus.SCHEDULED,
      start: { at: DAY, precision: StartPrecision.DATE }, end: { at: new Date(Date.UTC(2027, 3, 11)), precision: StartPrecision.DATE },
      sportEventId: null, hasPlacedGames: false,
    }]);
  });

  it('findSlotStartPlays answers each played slot\'s event with whether a sync that dates slots feeds it at our own keys, in one read however many, leaving out a free slot and reading nothing for none (#3994)', async () => {
    const prisma = getPrisma();
    const [loaded, byHand, free] = [await dayOnlySlot({ isTestData: true }), await dayOnlySlot({ isTestData: true }), await dayOnlySlot()];
    const { slotPlays } = integrationAdapters(getAppPrisma());
    await withLoadedDocuments(async (load) => {
      const [loadedEvent, byHandEvent] = [await eventOn(loaded), await eventOn(byHand)];
      await load(loaded.sportLeagueId, loadedEvent.id);

      const { result, statements } = await recordStatements(() => slotPlays.findSlotStartPlays([loaded.seasonSlotId, byHand.seasonSlotId, free.seasonSlotId, randomUUID()], SLOT_START_SYNC_KINDS));
      const otherKind = await slotPlays.findSlotStartPlays([loaded.seasonSlotId], []);
      const none = await recordStatements(() => slotPlays.findSlotStartPlays([], SLOT_START_SYNC_KINDS));

      expect(result).toEqual(new Map([
        [loaded.seasonSlotId, { sportEventId: loadedEvent.id, hasPlacedGames: false, fedAtOurKeys: true }],
        [byHand.seasonSlotId, { sportEventId: byHandEvent.id, hasPlacedGames: false, fedAtOurKeys: false }],
      ]));
      expect(otherKind.get(loaded.seasonSlotId)?.fedAtOurKeys).toBe(false);
      expect([statements.length, none.statements.length]).toEqual([1, 0]);
    });

    function eventOn(slot: Awaited<ReturnType<typeof dayOnlySlot>>) {
      return createEventOnSlots(prisma, { name: `Open ${slot.seasonSlotId}`, sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, seasonSlotIds: [slot.seasonSlotId] });
    }
  });
});

describe('PrismaSportLeagueSeasonRepository.findSlotNames and findSeasonNames (#3975)', () => {
  it('names each Season slot asked as its league names it, a test slot by its label, and each Season, in one read each, leaving out ids with no row and reading nothing for none', async () => {
    const slot = await dayOnlySlot();
    const testSlot = await dayOnlySlot({ isTestData: true });
    const prisma = getPrisma();
    const { definition } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slot.seasonSlotId }, select: { definition: { select: { name: true, slotKind: true, weekNumber: true } } } });
    const { label } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: testSlot.seasonSlotId }, select: { label: true } });
    const season = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: slot.sportLeagueSeasonId }, select: { name: true } });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const slots = await recordStatements(() => seasons.findSlotNames([slot.seasonSlotId, testSlot.seasonSlotId, slot.seasonSlotId, randomUUID()]));
    const names = await recordStatements(() => seasons.findSeasonNames([slot.sportLeagueSeasonId, slot.sportLeagueSeasonId, randomUUID()]));
    const none = await recordStatements(async () => [await seasons.findSlotNames([]), await seasons.findSeasonNames([])]);

    expect(label).not.toBeNull();
    expect(slots.result.size).toBe(2);
    expect(slots.result.get(slot.seasonSlotId)).toEqual(definition);
    expect(slots.result.get(testSlot.seasonSlotId)).toMatchObject({ name: label });
    expect([...names.result]).toEqual([[slot.sportLeagueSeasonId, season.name]]);
    expect([slots, names].map(({ statements }) => statements.length)).toEqual([1, 1]);
    expect(none.statements).toHaveLength(0);
    expect(none.result.map((each) => each.size)).toEqual([0, 0]);
  });
});

describe('PrismaSportLeagueSeasonRepository.findSlotStarts (#3994)', () => {
  it('answers each slot\'s start with its precision, null for one with none, in one read however many, leaving out an unknown id and reading nothing for none', async () => {
    const [dated, undated] = [await dayOnlySlot(), await dayOnlySlot()];
    await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: undated.seasonSlotId }, data: { startsAt: null, startsAtPrecision: null, endsAt: null, endsAtPrecision: null } });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const { result, statements } = await recordStatements(() => seasons.findSlotStarts([dated.seasonSlotId, undated.seasonSlotId, dated.seasonSlotId, randomUUID()]));
    const none = await recordStatements(() => seasons.findSlotStarts([]));

    expect(result).toEqual(new Map([[dated.seasonSlotId, { at: DAY, precision: StartPrecision.DATE }], [undated.seasonSlotId, null]]));
    expect([statements.length, none.statements.length]).toEqual([1, 0]);
  });
});

describe('PrismaSportLeagueSeasonRepository.findDefinitionIdsOfSlots (#3994)', () => {
  it('answers the definitions several slots play, each once, in one read, leaving out ids with no row and reading nothing for none', async () => {
    const [slot, other] = [await dayOnlySlot(), await dayOnlySlot()];
    const definitionIdOf = async (id: string) => (await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id }, select: { sportLeagueCompetitionSlotId: true } })).sportLeagueCompetitionSlotId;
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const played = await recordStatements(() => seasons.findDefinitionIdsOfSlots([slot.seasonSlotId, slot.seasonSlotId, other.seasonSlotId, randomUUID()]));
    const none = await recordStatements(() => seasons.findDefinitionIdsOfSlots([]));

    expect(new Set(played.result)).toEqual(new Set([await definitionIdOf(slot.seasonSlotId), await definitionIdOf(other.seasonSlotId)]));
    expect([played.statements.length, none.statements.length]).toEqual([1, 0]);
  });
});

describe('PrismaSportLeagueSeasonRepository.findSlotLockKinds and findSlotLockTimes (#3975)', () => {
  it('answers each Season slot\'s lock, kind and league, and its lock alone, in one read each however many are asked, leaving out an id with no row and reading nothing for none', async () => {
    const [locked, open] = [await dayOnlySlot(), await dayOnlySlot()];
    const prisma = getPrisma();
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: locked.seasonSlotId }, data: { locksAt: DAY, lockSource: 'WINDOW' } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: open.seasonSlotId }, data: { locksAt: null, lockSource: null } });
    const { definition: { slotKind } } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: locked.seasonSlotId }, select: { definition: { select: { slotKind: true } } } });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const found = await recordStatements(() => seasons.findSlotLockKinds([locked.seasonSlotId, open.seasonSlotId, locked.seasonSlotId, randomUUID()]));
    const none = await recordStatements(() => seasons.findSlotLockKinds([]));
    const times = await recordStatements(() => seasons.findSlotLockTimes([locked.seasonSlotId, open.seasonSlotId, locked.seasonSlotId, randomUUID()]));
    const noTimes = await recordStatements(() => seasons.findSlotLockTimes([]));

    expect(found.result).toEqual(new Map([
      [locked.seasonSlotId, { lockTime: DAY, kindDefinition: kindDefinitionOf(slotKind), sportLeagueId: locked.sportLeagueId }],
      [open.seasonSlotId, { lockTime: null, kindDefinition: kindDefinitionOf(slotKind), sportLeagueId: open.sportLeagueId }],
    ]));
    expect(found.statements).toHaveLength(1);
    expect(none).toMatchObject({ result: new Map(), statements: [] });
    expect(times.result).toEqual(new Map([[locked.seasonSlotId, DAY], [open.seasonSlotId, null]]));
    expect(times.statements).toHaveLength(1);
    expect(noTimes).toMatchObject({ result: new Map(), statements: [] });
  });
});

describe('PrismaSportLeagueSeasonRepository.findSetChoiceSlots (#3993)', () => {
  it('answers each Season slot\'s definition, status, lock and place in play, in one read however many are asked, leaving out an id with no row and reading nothing for none', async () => {
    const [locked, open] = [await dayOnlySlot(), await dayOnlySlot()];
    const prisma = getPrisma();
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: locked.seasonSlotId }, data: { locksAt: DAY, lockSource: 'WINDOW' } });
    await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: open.seasonSlotId }, data: { locksAt: null, lockSource: null } });
    const rows = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: [locked.seasonSlotId, open.seasonSlotId] } }, include: { definition: { include: { competition: { include: { phase: true } } } } } });
    const seasons = integrationAdapters(getAppPrisma()).sportLeagueSeasons;

    const found = await recordStatements(() => seasons.findSetChoiceSlots([locked.seasonSlotId, open.seasonSlotId, locked.seasonSlotId, randomUUID()]));
    const none = await recordStatements(() => seasons.findSetChoiceSlots([]));

    expect(found.result).toEqual(new Map(rows.map((row) => [row.id, {
      slotDefinitionId: row.sportLeagueCompetitionSlotId, status: row.status, locksAt: row.id === locked.seasonSlotId ? DAY : null,
      place: {
        id: row.id, startsAt: row.startsAt, label: row.label, isTestData: row.isTestData, key: row.definition.key, slotKind: row.definition.slotKind, weekNumber: row.definition.weekNumber,
        phase: row.definition.competition.phase.phase, competitionOrderIndex: row.definition.competition.orderIndex,
      },
    }])));
    expect(found.statements).toHaveLength(1);
    expect(none).toMatchObject({ result: new Map(), statements: [] });
  });
});

describe('PrismaAdminOverrideRepository with a Season slot\'s start fill (#3498)', () => {
  it('lists the fill among every standing override and the league\'s own, named by its Season and its slot, and reads it on its slot, leaving out another league\'s', async () => {
    const { url, admin, seasonSlotId, sportLeagueId, sportLeagueSeasonId } = await dayOnlySlot();
    const { adminOverrideId } = zSeasonSlotStartResponse.parse((await enter(url, admin.headers)).json());
    const { adminOverrides: repository, adminOverridePlaces } = integrationAdapters();
    const { name: seasonName } = await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: sportLeagueSeasonId }, select: { name: true } });

    const listed = zStandingAdminOverridesResponse.parse((await getApp().inject({ method: 'GET', url: '/api/v1/admin-overrides/standing', headers: withoutJsonBodyHeaders(admin.headers) })).json());
    const ofLeague = await adminOverridePlaces.named(await repository.standingOverridesOfLeague(sportLeagueId, [AdminOverrideFact.SEASON_SLOT_START]));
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
