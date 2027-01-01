import { CALCULATED_PRICES } from '../../support/calculated-writes';
import { overrideDepsOf } from '../../support/tier-overrides';
import { recordingDerivations } from '../../support/event-derivations';
import { expect, jest } from '@jest/globals';
import { fakeLogger } from '../../support/fake-logger';
import { testDomainEvents } from '../../support/domain-events';
import {
  JobSchedule,
  JobStartedAs,
  AutoReleaseCheckOutcome,
  BackgroundJobType,
  CompetitionFormat,
  JobErrorType,
  ReleaseAttemptOutcome,
  ReleaseAttemptSkipReason,
  ReleaseCheckHold,
  ReleaseCheckKey,
  SlotKind,
  Sport,
  SportEventStatus,
  type ReleaseAttemptResult,
  ProviderCode } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { EventLifecycleService } from '../../../packages/core-api/src/modules/events/event-lifecycle-service';
import { releaseAttemptJobOutcome, releaseAttemptResultToJson } from '../../../packages/core-api/src/modules/events/release-sport-event-job';
import { SportEventService } from '../../../packages/core-api/src/modules/events/service';
import { SportEventAutoReleaseScheduler } from '../../../packages/core-api/src/modules/events/sport-event-auto-release-scheduler';
import { SportEventBracketService } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { SportEventRoundService } from '../../../packages/core-api/src/modules/events/sport-event-round-service';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { pricingProfileDefinitions, STANDARD_PRICING } from '../../support/budget-pricing';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaSweep, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';
import { eventOwnFacts, slotDatesOver, InMemorySportEvents, NO_BRACKET_SEATS, UNCONTENDED_EVENT_ROWS, NO_HELD_MATCHES, UTC_BRACKET_LOCK_RULE, NO_PICKS_ON_EVENT } from '../../support/in-memory-sport-events';
import { fakeContestConfigurationRepo, fakeContestRepo } from '../../support/repo-fakes';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';

import { buildProviderMapping } from '../../factories';
import { runnableSweep } from '../../support/runnable-sweep';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { syncedBy } from '../../support/selected-mapping';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { unexercised } from '../../support/unexercised';
import type { WholeSportEvent } from '../../support/sport-event-reads';
import { TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const PROVIDER = ProviderCode.BALLDONTLIE;

function setup() {
  const store = new InMemorySportEvents();
  const sport = store.addSport(Sport.GOLF);
  const sportLeague = store.addSportLeague(sport.id);
  sportLeague.syncProviders = syncedBy(buildProviderMapping({ providerCode: PROVIDER }));
  const sportEvents = store.sportEventRepo();
  const lifecycle = new EventLifecycleService(
    { contests: fakeContestRepo(), configurations: fakeContestConfigurationRepo(), eventGames: store.eventGames(), findings: { raise: jest.fn(async () => undefined), resolveOfEvent: jest.fn(async () => 0) }, goLiveJobs: NO_SETTLE_JOBS.jobs },
    sportEvents,
    testDomainEvents(),
    NO_SETTLE_JOBS,
    () => new Date(),
    TEST_TUNING.checkEvery.fastMs,
  );
  // The release job releases a draft; a root admin reads it (#3414).
  const service = calledVia(new SportEventService({ years: OPEN_CHAMPIONSHIP_YEARS, ...eventOwnFacts(sportEvents), slotDates: slotDatesOver(store.seasonRepo()), domainEvents: testDomainEvents(), derivations: recordingDerivations(), ...UNCONTENDED_EVENT_ROWS, unitOfWork: passThroughUnitOfWork,
    sportEvents,
    templates: { findContestTypesOfSetups: async () => new Map() },
    releaseFacts: store.releaseFacts(),
    eventContests: store.eventContests(),
    bracketSeats: { linkTestPlayInSlots: async () => undefined },
    sportLeagues: store.sportLeagueRepo(),
    seasons: store.seasonRepo(),
    syncSlots: store.syncSlots(),
    playedSessions: { ofMapping: unexercised('PlayedSessionsReader.ofMapping') },
    slotNamePatterns: store.slotNamePatternRepo(),
    rounds: new SportEventRoundService({ years: OPEN_CHAMPIONSHIP_YEARS, rounds: store.roundRepo() }),
    tiers: new SportEventTierService({ years: OPEN_CHAMPIONSHIP_YEARS, ...overrideDepsOf(store).wiring, sportEvents, tiers: store.tierRepo(), setSlots: store.setSlots(), valuations: store.valuationRepo(), seasonTeams: store.seasonTeams(), ...UNCONTENDED_EVENT_ROWS, field: store.fieldRepo(), eventGames: store.eventGames(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), sportLeagues: store.sportLeagueRepo(), pricingProfileDefinitions, ratings: store.ratingRepo(), now: () => new Date() }),
    bracket: new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations: recordingDerivations(), now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
      sportEvents,
      rounds: store.roundRepo(),
      field: store.fieldRepo(),
      matches: store.matchRepo(),
      ...store.gameReaders(),
      ...NO_PICKS_ON_EVENT,
      contests: { recheckRemindersOnEvent: async () => undefined },
    }),
    // No bracket seats in these tests: a game with no code is placed by date or left unplaced.
    seats: { matchHolders: async () => [] },
    lifecycle,
    contests: { recheckRemindersOnEvent: async () => undefined },
    rescheduleNotices: { toldRecently: async () => new Set<string>(), lastToldStarts: async () => new Map<string, Date>() },
    now: () => NOW,
  }), viaAdmin(), { autoReleaseEvent: viaJobHandler });
  const jobRows = inMemoryBackgroundJobs(() => NOW);
  const scheduler = runnableSweep((sweeps) => calledVia(new SportEventAutoReleaseScheduler({ intervalMs: TEST_TUNING.checkEvery.housekeepingMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    sportEvents,
    jobs: scheduleDoorOf(new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), JobSchedule.SPORT_EVENT_AUTO_RELEASE),
    jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
    now: () => NOW,
  }), viaSweep));
  return { store, service, sportLeague, scheduler, jobRows };
}

/**
 * A synced DRAFT golf event starting `daysAhead` days from now with a round, a field of three
 * golfers in a tier and priced: every ready check passes.
 */
async function readySyncedDraft(store: InMemorySportEvents, sportLeagueId: string, daysAhead: number, overrides: Partial<WholeSportEvent> = {}) {
  const event = store.addEvent({
    status: SportEventStatus.DRAFT,
    sportLeagueId,
    providerRef: { providerCode: PROVIDER, externalId: `draft-${daysAhead}` },
    syncProviderCode: PROVIDER,
    startDate: new Date(NOW.getTime() + daysAhead * DAY_MS),
    ...overrides,
  });
  await store.addRounds(event.id, [{ roundNumber: 1, scheduledDate: event.startDate }]);
  await store.addTiers(event.id, [{ tierKey: 'tier-1', tierNumber: 1 }]);
  const tierId = store.tierRows.find((tier) => tier.sportEventSlotId === store.tierSetSlotOf(event.id).id)?.id ?? '';
  const entries = ['a', 'b', 'c'].map((name) => {
    const participantId = `participant-${event.id}-${name}`;
    return store.addToField(event.id, participantId);
  });
  await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), entries.map((entry, index) => ({ sportEventParticipantId: entry.id, sportEventSlotTierId: tierId, tierOrderIndex: index + 1, source: 'MANUAL' })));
  await store.valuationRepo().assignSlotPrices({ write: CALCULATED_PRICES,
    slot: store.tierSetSlotOf(event.id),
    salaryCap: STANDARD_PRICING.budget,
    assignments: entries.map((entry) => ({ sportEventParticipantId: entry.id, price: 6000, source: 'AUTO_RANKING' })),
  });
  return event;
}

function statusOf(store: InMemorySportEvents, sportEventId: string) {
  return store.events.find((event) => event.id === sportEventId)?.status;
}

describe('SportEventService.autoReleaseEvent: one automatic release attempt (#1823)', () => {
  it('releases a synced draft in its window whose every ready check passes, reporting every check with its value', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);

    const result = await service.autoReleaseEvent(event.id);

    expect(result).toEqual({
      outcome: ReleaseAttemptOutcome.RELEASED,
      checks: [
        { key: ReleaseCheckKey.ROUNDS_SCHEDULED, passed: true, holds: ReleaseCheckHold.AUTOMATIC_RELEASE, value: 1 },
        { key: ReleaseCheckKey.FIELD_LOADED, passed: true, holds: ReleaseCheckHold.EVERY_RELEASE, value: 3 },
        { key: ReleaseCheckKey.TIERS_ASSIGNED, passed: true, holds: ReleaseCheckHold.EVERY_RELEASE, value: 0 },
        { key: ReleaseCheckKey.TIERS_FILLED, passed: true, holds: ReleaseCheckHold.EVERY_RELEASE, value: [] },
        { key: ReleaseCheckKey.PRICES_ASSIGNED, passed: true, holds: ReleaseCheckHold.EVERY_RELEASE, value: 0 },
        { key: ReleaseCheckKey.CONTEST_SETUPS_ON, passed: true, holds: ReleaseCheckHold.AUTOMATIC_RELEASE, value: 1 },
      ],
    });
    expect(statusOf(store, event.id)).toBe(SportEventStatus.SCHEDULED);
  });

  it('holds a draft whose sport league offers no active contest setup, and one with no rounds scheduled', async () => {
    const { store, service, sportLeague } = setup();
    const noSetups = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);

    await expect(service.autoReleaseEvent(noSetups.id)).resolves.toMatchObject({
      outcome: ReleaseAttemptOutcome.HELD,
      checks: expect.arrayContaining([{ key: ReleaseCheckKey.CONTEST_SETUPS_ON, passed: false, holds: ReleaseCheckHold.AUTOMATIC_RELEASE, value: 0 }]),
    });
    store.contestSetupCounts.delete(sportLeague.id);
    const noRounds = await readySyncedDraft(store, sportLeague.id, 3);
    store.roundRows = store.roundRows.filter((round) => round.sportEventId !== noRounds.id);

    await expect(service.autoReleaseEvent(noRounds.id)).resolves.toMatchObject({
      outcome: ReleaseAttemptOutcome.HELD,
      checks: expect.arrayContaining([{ key: ReleaseCheckKey.ROUNDS_SCHEDULED, passed: false, holds: ReleaseCheckHold.AUTOMATIC_RELEASE, value: 0 }]),
    });
    expect(statusOf(store, noSetups.id)).toBe(SportEventStatus.DRAFT);
    expect(statusOf(store, noRounds.id)).toBe(SportEventStatus.DRAFT);
  });

  it('skips an event outside its league\'s window, one whose league turned automatic release off, an unsynced one and one already released, changing none', async () => {
    const { store, service, sportLeague } = setup();
    const outside = await readySyncedDraft(store, sportLeague.id, 8);
    // An event no provider syncs (#2338): a test event, or one of a league no provider syncs.
    const unsynced = await readySyncedDraft(store, sportLeague.id, 3, { syncProviderCode: undefined });
    const released = await readySyncedDraft(store, sportLeague.id, 3, { status: SportEventStatus.SCHEDULED });

    await expect(service.autoReleaseEvent(outside.id)).resolves.toEqual({ outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.OUTSIDE_WINDOW });
    await expect(service.autoReleaseEvent(unsynced.id)).resolves.toEqual({ outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.NOT_SYNCED });
    await expect(service.autoReleaseEvent(released.id)).resolves.toEqual({ outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.NOT_DRAFT });
    sportLeague.autoReleaseDaysBeforeStart = null;
    const inWindow = await readySyncedDraft(store, sportLeague.id, 3);
    await expect(service.autoReleaseEvent(inWindow.id)).resolves.toEqual({ outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.AUTO_RELEASE_OFF });
    expect(statusOf(store, outside.id)).toBe(SportEventStatus.DRAFT);
    expect(statusOf(store, inWindow.id)).toBe(SportEventStatus.DRAFT);
  });

  it('judges the window by the event\'s next slot to start, so a draft whose first slot started releases while a later slot is days away (#2049)', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, -1);
    store.addRoundSlots(event.id, [{ slotKind: SlotKind.TOURNAMENT, startsAt: new Date(NOW.getTime() + 3 * DAY_MS) }]);

    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.RELEASED });
    expect(statusOf(store, event.id)).toBe(SportEventStatus.SCHEDULED);
  });

  it('skips a draft with no slot left to start as outside its window (#2049)', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, -1);

    await expect(service.autoReleaseEvent(event.id)).resolves.toEqual({ outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.OUTSIDE_WINDOW });
  });

  it('reports a skipped attempt as stored JSON with its reason alone', () => {
    expect(releaseAttemptResultToJson({ outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.NOT_DRAFT }))
      .toEqual({ outcome: 'SKIPPED', reason: 'NOT_DRAFT' });
  });

  it('reports the attempt as stored JSON, each check with its hold and its value as it is', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);

    const json = releaseAttemptResultToJson(await service.autoReleaseEvent(event.id));

    expect(json).toMatchObject({ outcome: 'RELEASED', checks: expect.arrayContaining([{ key: 'FIELD_LOADED', passed: true, holds: 'EVERY_RELEASE', value: 3 }]) });
  });

  it('reports a release as one changed event, a hold as CHECK_FAILED with nothing changed, and a skip as nothing changed, each with the attempt as its result (#1861)', () => {
    const released: ReleaseAttemptResult = { outcome: ReleaseAttemptOutcome.RELEASED, checks: [{ key: ReleaseCheckKey.FIELD_LOADED, passed: true, holds: ReleaseCheckHold.EVERY_RELEASE, value: 3 }] };
    const held: ReleaseAttemptResult = { outcome: ReleaseAttemptOutcome.HELD, checks: [{ key: ReleaseCheckKey.FIELD_LOADED, passed: false, holds: ReleaseCheckHold.EVERY_RELEASE, value: 0 }], sameHoldAsBefore: false };
    const skipped: ReleaseAttemptResult = { outcome: ReleaseAttemptOutcome.SKIPPED, reason: ReleaseAttemptSkipReason.NOT_DRAFT };

    expect(releaseAttemptJobOutcome(released)).toEqual({ changedCount: 1, result: releaseAttemptResultToJson(released) });
    expect(releaseAttemptJobOutcome(held)).toEqual({ changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: releaseAttemptResultToJson(held) });
    expect(releaseAttemptJobOutcome(skipped)).toEqual({ changedCount: 0, result: { outcome: 'SKIPPED', reason: 'NOT_DRAFT' } });
  });
});

describe('SportEventService ready checks on a root admin\'s read (#1823)', () => {
  it('carries a draft\'s checks on a root admin\'s read of it, none once it is released, and a member\'s read finds no draft and no checks', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);

    expect((await service.requireAdminSummaryWithReleaseChecks(event.id)).releaseChecks).toHaveLength(6);
    await expect(service.requireReleasedSummary(event.id)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await service.releaseEvent(event.id);
    expect((await service.requireAdminSummaryWithReleaseChecks(event.id)).releaseChecks).toBeUndefined();
    expect((await service.requireReleasedSummary(event.id)).releaseChecks).toBeUndefined();
  });

  it('says whether a hold is for the same failed checks as the stored one: not the first, yes the same again, not a changed one (#1865)', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);

    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD, sameHoldAsBefore: false });
    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD, sameHoldAsBefore: true });
    store.roundRows = store.roundRows.filter((round) => round.sportEventId !== event.id);
    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD, sameHoldAsBefore: false });
    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD, sameHoldAsBefore: true });
  });

  it('lets a root admin release a draft the automatic release would hold for its rounds or league setups', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);
    store.roundRows = store.roundRows.filter((round) => round.sportEventId !== event.id);

    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD });
    await expect(service.releaseEvent(event.id)).resolves.toMatchObject({ consequence: { eventBecomes: SportEventStatus.SCHEDULED } });
  });

  it('still refuses a manual release of a draft with an untiered golfer, as before', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.addToField(event.id, 'participant-untiered');

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_READY', statusCode: 422, message: expect.stringContaining('have no tier') });
  });

  it('refuses every release of a draft whose feed names a format its provider does not score, and releases one of a scored format (#2430)', async () => {
    const { store, service, sportLeague } = setup();
    store.scoredFormatsByLeague.set(sportLeague.id, [CompetitionFormat.INDIVIDUAL_SCORE]);
    const team = await readySyncedDraft(store, sportLeague.id, 3, { format: CompetitionFormat.TEAM_SCORE });
    const individual = await readySyncedDraft(store, sportLeague.id, 4, { format: CompetitionFormat.INDIVIDUAL_SCORE });

    await expect(service.releaseEvent(team.id)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_READY', statusCode: 422, message: expect.stringContaining('its provider does not score team stroke play') });
    await expect(service.autoReleaseEvent(team.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD });
    await expect(service.releaseEvent(individual.id)).resolves.toMatchObject({ consequence: { eventBecomes: SportEventStatus.SCHEDULED } });
  });

  it('holds every release of a seated event with fixed pairing while a seat is empty inside the window, releases it once filled, and only warns before the window', async () => {
    const { store, service, sportLeague } = setup();
    const inWindow = await readySyncedDraft(store, sportLeague.id, 3);
    store.emptySeatCounts.set(inWindow.id, 1);
    const early = await readySyncedDraft(store, sportLeague.id, 20);
    store.emptySeatCounts.set(early.id, 1);

    await expect(service.autoReleaseEvent(inWindow.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.HELD });
    await expect(service.releaseEvent(inWindow.id)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_READY', statusCode: 422, message: expect.stringContaining('1 bracket seat(s) have no team') });
    const earlyChecks = (await service.requireAdminSummaryWithReleaseChecks(early.id)).releaseChecks;
    expect(earlyChecks).toContainEqual({ key: ReleaseCheckKey.SEATS_FILLED, passed: false, holds: ReleaseCheckHold.NOTHING, value: { emptySeats: 1, unnamedSeedGroups: [] } });
    await expect(service.releaseEvent(early.id)).resolves.toMatchObject({ consequence: { eventBecomes: SportEventStatus.SCHEDULED } });

    store.emptySeatCounts.set(inWindow.id, 0);
    await expect(service.autoReleaseEvent(inWindow.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.RELEASED });
  });

  it('lets a root admin release a draft whose first slot already started: a late release serves the slots still to start (#2049)', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, -1);

    await expect(service.releaseEvent(event.id)).resolves.toMatchObject({ consequence: { eventBecomes: SportEventStatus.SCHEDULED } });
  });
});

describe('SportEventService stores each automatic release check on the event (#1847)', () => {
  it('stores a held check with its time and the keys of the checks that failed, so the Sports page can count it', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);

    await service.autoReleaseEvent(event.id);

    expect(store.autoReleaseChecks.get(event.id)).toEqual({
      checkedAt: NOW,
      outcome: AutoReleaseCheckOutcome.HELD,
      failedChecks: [ReleaseCheckKey.CONTEST_SETUPS_ON],
    });
  });

  it('overwrites a held check with RELEASED and no failed checks once a later check releases the event', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);
    await service.autoReleaseEvent(event.id);
    store.contestSetupCounts.delete(sportLeague.id);

    await service.autoReleaseEvent(event.id);

    expect(store.autoReleaseChecks.get(event.id)).toEqual({ checkedAt: NOW, outcome: AutoReleaseCheckOutcome.RELEASED, failedChecks: [] });
  });

  it('clears a held check when a root admin releases the event by hand', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);
    await service.autoReleaseEvent(event.id);

    await service.releaseEvent(event.id);

    expect(store.autoReleaseChecks.has(event.id)).toBe(false);
  });

  it('leaves the stored check as it was when an attempt is skipped', async () => {
    const { store, service, sportLeague } = setup();
    const event = await readySyncedDraft(store, sportLeague.id, 3);
    store.contestSetupCounts.set(sportLeague.id, 0);
    await service.autoReleaseEvent(event.id);
    const held = store.autoReleaseChecks.get(event.id);
    sportLeague.autoReleaseDaysBeforeStart = null;

    await expect(service.autoReleaseEvent(event.id)).resolves.toMatchObject({ outcome: ReleaseAttemptOutcome.SKIPPED });
    expect(store.autoReleaseChecks.get(event.id)).toBe(held);
  });
});

describe('SportEventAutoReleaseScheduler: the hourly sweep (#1823)', () => {
  it('queues one release job for each synced draft inside its league\'s window, and none for one outside it or in an off league', async () => {
    const { store, sportLeague, scheduler, jobRows } = setup();
    const inWindow = await readySyncedDraft(store, sportLeague.id, 6);
    await readySyncedDraft(store, sportLeague.id, 8);
    const offLeague = store.addSportLeague(sportLeague.sportId, 'Korn Ferry Tour');
    offLeague.syncProviders = syncedBy(buildProviderMapping({ providerCode: PROVIDER }));
    offLeague.autoReleaseDaysBeforeStart = null;
    await readySyncedDraft(store, offLeague.id, 2);

    await scheduler.runSweep();

    expect(jobRows.rows.map((row) => [row.type, row.payload])).toEqual([
      [BackgroundJobType.RELEASE_SPORT_EVENT, { sportEventId: inWindow.id }],
    ]);
  });

  it('follows each league\'s own window: a 2-day league leaves an event 3 days out alone', async () => {
    const { store, sportLeague, scheduler, jobRows } = setup();
    sportLeague.autoReleaseDaysBeforeStart = 2;
    await readySyncedDraft(store, sportLeague.id, 3);
    const close = await readySyncedDraft(store, sportLeague.id, 1);

    await scheduler.runSweep();

    expect(jobRows.rows.map((row) => row.payload)).toEqual([{ sportEventId: close.id }]);
  });

  it('queues no second job for an event whose job has not run yet, however often it sweeps', async () => {
    const { store, sportLeague, scheduler, jobRows } = setup();
    await readySyncedDraft(store, sportLeague.id, 3);

    await scheduler.runSweep();
    await scheduler.runSweep();

    expect(jobRows.rows).toHaveLength(1);
  });

  it('sweeps on its timer once started, and no more once stopped', async () => {
    jest.useFakeTimers();
    try {
      const { store, sportLeague, scheduler, jobRows } = setup();
      await readySyncedDraft(store, sportLeague.id, 3);

      scheduler.start();
      await jest.advanceTimersByTimeAsync(60 * 1000);
      scheduler.stop();

      expect(jobRows.rows).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('logs that it started and, after each sweep, how many drafts it looked at and queued; with no clock given it sweeps by the real time', async () => {
    const { store, sportLeague, jobRows } = setup();
    await readySyncedDraft(store, sportLeague.id, 3);
    const logger = fakeLogger();
    const logged = runnableSweep((sweeps) => calledVia(new SportEventAutoReleaseScheduler({ intervalMs: TEST_TUNING.checkEvery.housekeepingMs, sweeps, now: () => new Date(),
      unitOfWork: passThroughUnitOfWork,
      sportEvents: store.sportEventRepo(),
      jobs: new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }),
      jobLock: { runExclusive: async (_key, work) => { await work(); return true; } },
      logger,
    }), viaSweep));

    logged.start();
    logged.stop();
    await logged.runSweep();

    expect(logger.info).toHaveBeenCalledWith('Sport event automatic release scheduler started');
    expect(logger.info).toHaveBeenCalledWith({ action: 'events.autoRelease.swept', data: expect.objectContaining({ candidateCount: expect.any(Number) }) }, 'Sport event automatic release sweep finished');
  });

  it('leaves alone a test event on a test slot, which is released by hand only', async () => {
    const { store, sportLeague, scheduler, jobRows } = setup();
    const draft = await readySyncedDraft(store, sportLeague.id, 3, { providerMappings: [] });
    const seasonSlotId = store.addTestSlot(sportLeague, draft.startDate);
    store.slotsByEvent.set(draft.id, store.seasonSlots.filter((slot) => slot.id === seasonSlotId));

    await scheduler.runSweep();

    expect(jobRows.rows).toEqual([]);
  });
});
