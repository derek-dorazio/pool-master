/**
 * The automatic release of a synced draft event (#1823, #2683) against real Postgres: the hourly
 * sweep queues one RELEASE_SPORT_EVENT job per draft in its league's window, and the app's job
 * runner judges each event's ready checks as they stand. A ready draft is released and locked; a
 * draft failing a check stays a draft with the hold recorded on it, and a repeated hold for the
 * same checks leaves no job row; a draft outside its window, or a test event, is never queued. Only the event's
 * fixture rows (what the sync would write) are inserted; the sweep, the job and its follow-ups are
 * the app's own. No mocks of the database.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AutoReleaseCheckOutcome, BackgroundJobType, CompetitionFormat, ContestType, MatchFormat, ParticipantType, ReleaseCheckKey, SlotPairing, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaSportEventRepository } from '../../../packages/core-api/src/adapters';
import { SportEventAutoReleaseScheduler } from '../../../packages/core-api/src/modules/events/sport-event-auto-release-scheduler';
import { fixtureSeasonId } from '../../support/event-edition';
import { createSportEventRow } from '../../support/sport-event-rows';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { newRulesConfigurationId, testRules } from '../../support/rules-configuration';
import { newScoringConfigurationId } from '../../support/scoring-configuration';
import { sportPlay } from '../../support/sport-play';
import { standardPricingIn } from '../../support/budget-pricing';
import { sportRowKeys } from '../../support/sport-rows';
import { linkTestSlot } from '../../support/test-slots';
import {
  cleanupTestData,
  createTestUser,
  drainBackgroundJobs,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { expectJobQueuedAgainWritesNothing } from '../run-twice';
import { ErrorEnvelopeSchema } from '@poolmaster/shared/dto';
import { passThroughUnitOfWork } from '../../support/unit-of-work';

const DAY_MS = 24 * 60 * 60 * 1000;
const errorCode = (response: { json: () => unknown }) => ErrorEnvelopeSchema.parse(response.json()).error.code;
const LEAGUE_PREFIX = 'Auto Release Journey';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());
// A setup pins its sport league past cleanupTestData, and a sweep's jobs outlive the test.
afterEach(async () => {
  await getPrisma().contestConfigTemplate.deleteMany({ where: { sportLeague: { name: { startsWith: LEAGUE_PREFIX } } } });
  await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.RELEASE_SPORT_EVENT } });
});

/** The hourly sweep, as index.ts wires it, holding its lock; its jobs wait for the app's runner. */
function sweep() {
  return new SportEventAutoReleaseScheduler({
    unitOfWork: passThroughUnitOfWork,
    sportEvents: new PrismaSportEventRepository(getAppPrisma()),
    jobs: integrationBackgroundJobs().queue,
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
  }).runSweep();
}

/**
 * A golf sport league of its own, synced from BALLDONTLIE's PGA TOUR, releasing its drafts on
 * their own a week before they start, with one active setup a commissioner could make a contest
 * from: a tiered one, whose tiers and prices are checks of each event whose slot it covers.
 */
async function syncedLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {}, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.GOLF), sportId: sport.id, name: `${LEAGUE_PREFIX} ${randomUUID()}`, autoReleaseDaysBeforeStart: 7 },
  });
  await syncLeagueTo(prisma, league.id, 'pga');
  const template = await prisma.contestConfigTemplate.create({
    select: { id: true },
    data: {
      sportLeagueId: league.id, templateKey: `auto-release-${randomUUID()}`, contestType: ContestType.TIERED, coverageMode: 'ONE_SLOT', name: 'Setup', description: 'Setup', sortOrder: 1,
      scoringConfigurationId: await newScoringConfigurationId(prisma), rulesConfigurationId: await newRulesConfigurationId(prisma, testRules('TIERED')),
    },
  });
  return { ...league, templateId: template.id };
}

type League = Awaited<ReturnType<typeof syncedLeague>>;

/**
 * A draft of the league starting `daysAhead` days from now, kept under BALLDONTLIE's id for it as
 * a sync creates one, on a slot the sync keeps (no test event) that the league's setup covers.
 * `ready` sets it up through the root admin's routes so every check passes (`setUp`);
 * `testEvent` puts it on a test slot instead, making it a test event.
 */
async function draftIn(league: League, daysAhead: number, { ready, testEvent = false }: { ready: boolean; testEvent?: boolean }) {
  const sportLeagueId = league.id;
  const prisma = getPrisma();
  const startDate = new Date(Date.now() + daysAhead * DAY_MS);
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, 2026), name: `Auto Release Open ${randomUUID().slice(0, 8)}`, startDate,
    status: SportEventStatus.DRAFT, autoLifecycleEnabled: true, providerRef: { providerId: 'balldontlie', externalId: `auto-${randomUUID()}` },
  });
  const seasonSlotId = await linkTestSlot(prisma, event, testEvent);
  const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueCompetitionSlotId: true } });
  await prisma.contestConfigTemplateSlot.create({ data: { sportLeagueId, templateId: league.templateId, sportLeagueCompetitionSlotId } });
  const draft = { ...event, seasonSlotId };
  if (ready) await setUp(league, draft, { tierCount: 1 });
  return draft;
}

/**
 * Sets the draft up as the sync and a root admin would: a scheduled round and one golfer on its
 * field, then `tierCount` tiers (the golfer placed in the first by rank, so any more stay empty)
 * and the Standard prices.
 */
async function setUp(league: League, event: { id: string; startDate: Date; seasonSlotId: string }, { tierCount }: { tierCount: number }) {
  const prisma = getPrisma();
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true } });
  await prisma.sportEventRound.create({ data: { sportEventId: event.id, sportEventSlotId: slot.id, roundNumber: 1, scheduledDate: event.startDate } });
  const golfer = await prisma.participant.create({ data: { sportLeagueId: league.id, name: `Golfer ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
  await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id, ranking: 1 } });
  const admin = await createTestUser({ isRootAdmin: true });
  const tiers = await getApp().inject({
    method: 'PUT', url: slotRoute(event, 'tiers'), headers: admin.headers,
    payload: { tiers: Array.from({ length: tierCount }, (_, index) => ({ tierKey: `T${String(index + 1)}`, tierNumber: index + 1 })) },
  });
  expect([tiers.statusCode, tiers.statusCode === 200 ? '' : tiers.body]).toEqual([200, '']);
  const prices = await getApp().inject({ method: 'POST', url: slotRoute(event, 'prices/auto-assign'), headers: admin.headers, payload: await standardPricingIn(prisma) });
  expect([prices.statusCode, prices.statusCode === 200 ? '' : prices.body]).toEqual([200, '']);
  return admin;
}

const slotRoute = (event: { id: string; seasonSlotId: string }, path: string) => `/api/v1/events/${event.id}/slots/${event.seasonSlotId}/${path}`;

const stored = (sportEventId: string) => getPrisma().sportEvent.findUniqueOrThrow({
  where: { id: sportEventId },
  select: { status: true, releasedAt: true, autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true },
});
const releaseJobs = (sportEventId: string) => getPrisma().backgroundJob.findMany({
  where: { type: BackgroundJobType.RELEASE_SPORT_EVENT, payload: { path: ['sportEventId'], equals: sportEventId } },
  select: { status: true },
});

describe('the automatic release of a synced draft (#1823)', () => {
  it('releases a draft in its window whose every check passes and locks its tiers and prices, holds one with an empty tier as a draft with TIERS_FILLED recorded on it, and never queues one outside its window', async () => {
    const league = await syncedLeague();
    const ready = await draftIn(league, 3, { ready: true });
    const emptyTier = await draftIn(league, 4, { ready: false });
    const admin = await setUp(league, emptyTier, { tierCount: 2 });
    const later = await draftIn(league, 20, { ready: true });

    await sweep();
    await drainBackgroundJobs();

    await expect(stored(ready.id)).resolves.toEqual({
      status: SportEventStatus.SCHEDULED, releasedAt: expect.any(Date), autoReleaseCheckedAt: expect.any(Date), autoReleaseOutcome: AutoReleaseCheckOutcome.RELEASED, autoReleaseFailedChecks: [],
    });
    await expect(stored(emptyTier.id)).resolves.toEqual({
      status: SportEventStatus.DRAFT, releasedAt: null, autoReleaseCheckedAt: expect.any(Date), autoReleaseOutcome: AutoReleaseCheckOutcome.HELD,
      autoReleaseFailedChecks: [ReleaseCheckKey.TIERS_FILLED],
    });
    await expect(stored(later.id)).resolves.toEqual({ status: SportEventStatus.DRAFT, releasedAt: null, autoReleaseCheckedAt: null, autoReleaseOutcome: null, autoReleaseFailedChecks: [] });
    await expect(releaseJobs(later.id)).resolves.toEqual([]);

    // Released, its tiers and prices are locked; the held draft's still change.
    const locked = await getApp().inject({ method: 'PUT', url: slotRoute(ready, 'tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'T1', tierNumber: 1 }] } });
    expect([locked.statusCode, errorCode(locked)]).toEqual([409, 'SPORT_EVENT_TIERS_LOCKED']);
    const lockedPrices = await getApp().inject({ method: 'POST', url: slotRoute(ready, 'prices/auto-assign'), headers: admin.headers, payload: await standardPricingIn(getPrisma()) });
    expect([lockedPrices.statusCode, errorCode(lockedPrices)]).toEqual([409, 'SPORT_EVENT_TIERS_LOCKED']);
    const held = await getApp().inject({ method: 'PUT', url: slotRoute(emptyTier, 'tiers'), headers: admin.headers, payload: { tiers: [{ tierKey: 'T1', tierNumber: 1 }] } });
    expect(held.statusCode).toBe(200);
  });

  it('[run-twice] queued again for a draft it released, the RELEASE_SPORT_EVENT job releases nothing again, moves no check time and leaves no row', async () => {
    const league = await syncedLeague();
    const ready = await draftIn(league, 3, { ready: true });
    await sweep();
    await drainBackgroundJobs();
    await expect(stored(ready.id)).resolves.toMatchObject({ status: SportEventStatus.SCHEDULED, autoReleaseOutcome: AutoReleaseCheckOutcome.RELEASED });

    await expectJobQueuedAgainWritesNothing(BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: ready.id });
  });

  it('never queues a test event, even a draft in its window whose every check passes', async () => {
    const league = await syncedLeague();
    const testDraft = await draftIn(league, 3, { ready: true, testEvent: true });

    await sweep();
    await drainBackgroundJobs();

    await expect(releaseJobs(testDraft.id)).resolves.toEqual([]);
    await expect(stored(testDraft.id)).resolves.toEqual({ status: SportEventStatus.DRAFT, releasedAt: null, autoReleaseCheckedAt: null, autoReleaseOutcome: null, autoReleaseFailedChecks: [] });
  });

  it('leaves no job row for a second hold on the same checks, only moving its check time, and releases the draft on the sweep after its checks pass', async () => {
    const league = await syncedLeague();
    const draft = await draftIn(league, 3, { ready: false });

    await sweep();
    await drainBackgroundJobs();
    const firstHold = await stored(draft.id);
    await expect(releaseJobs(draft.id)).resolves.toHaveLength(1);

    await sweep();
    await drainBackgroundJobs();
    const secondHold = await stored(draft.id);
    expect(secondHold).toEqual({ ...firstHold, autoReleaseCheckedAt: expect.any(Date) });
    expect(secondHold.autoReleaseCheckedAt?.getTime()).toBeGreaterThan(firstHold.autoReleaseCheckedAt?.getTime() ?? Infinity);
    // The repeated hold shows in Activity once: its job left no row (#1865).
    await expect(releaseJobs(draft.id)).resolves.toHaveLength(1);

    await setUp(league, draft, { tierCount: 1 });
    await sweep();
    await drainBackgroundJobs();
    // Unset up, it lacked its round and field (its tiers and prices are judged only on a field).
    expect(firstHold.autoReleaseFailedChecks).toEqual(expect.arrayContaining([ReleaseCheckKey.ROUNDS_SCHEDULED, ReleaseCheckKey.FIELD_LOADED]));
    await expect(stored(draft.id)).resolves.toMatchObject({ status: SportEventStatus.SCHEDULED, autoReleaseOutcome: AutoReleaseCheckOutcome.RELEASED, autoReleaseFailedChecks: [] });
  });

  /** A set-up draft changed so exactly one check fails, as the feed or the setup could leave it. */
  const breakOne: Record<'ROUNDS_SCHEDULED' | 'BRACKET_COMPLETE' | 'SEEDS_PRESENT' | 'FORMAT_SCORED', (draft: { id: string; seasonSlotId: string }) => Promise<unknown>> = {
    // The feed has scheduled no round yet.
    ROUNDS_SCHEDULED: (draft) => getPrisma().sportEventRound.deleteMany({ where: { sportEventId: draft.id } }),
    // The slot is played in head-to-head matches, and no bracket is loaded.
    BRACKET_COMPLETE: async (draft) => {
      const { sportLeagueCompetitionSlotId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: draft.seasonSlotId }, select: { sportLeagueCompetitionSlotId: true } });
      return getPrisma().sportLeagueCompetitionSlot.update({ where: { id: sportLeagueCompetitionSlotId }, data: { matchFormat: MatchFormat.HEAD_TO_HEAD } });
    },
    // The slot reseeds its winners, and its golfer has no seed.
    SEEDS_PRESENT: (draft) => getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: draft.seasonSlotId }, data: { pairing: SlotPairing.RESEEDED } }),
    // The feed names a format the league's provider does not score.
    FORMAT_SCORED: (draft) => getPrisma().sportEvent.update({ where: { id: draft.id }, data: { format: CompetitionFormat.OTHER } }),
  };

  it.each(Object.keys(breakOne) as (keyof typeof breakOne)[])('holds a draft in its window that fails only %s, recording that check by its key on the event', async (key) => {
    const league = await syncedLeague();
    const draft = await draftIn(league, 3, { ready: true });
    await breakOne[key](draft);

    await sweep();
    await drainBackgroundJobs();

    await expect(stored(draft.id)).resolves.toMatchObject({ status: SportEventStatus.DRAFT, autoReleaseOutcome: AutoReleaseCheckOutcome.HELD, autoReleaseFailedChecks: [ReleaseCheckKey[key]] });
  });
});
