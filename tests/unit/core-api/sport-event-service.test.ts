import { CALCULATED_PRICES } from '../../support/calculated-writes';
import { overrideDepsOf } from '../../support/tier-overrides';
import { calledVia, viaAdmin, viaJobHandler, adminStart, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { recordingDerivations } from '../../support/event-derivations';
import { testEventResults } from '../../support/event-results';
import { SlotTiebreakerService } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { endOfAnswer, jobsOfAnswer } from '../../support/job-answers';
import { AdminSlotStatusService } from '../../../packages/core-api/src/modules/events/admin-slot-status-service';
import { SlotResettleService } from '../../../packages/core-api/src/modules/events/slot-resettle-service';
import { expect, jest } from '@jest/globals';
import { testDomainEvents } from '../../support/domain-events';
import { BackgroundJobType, CompetitionFormat, ProviderSyncKind, EventGrouping, MatchFormat, SeasonSlotStatus, SlotKind, SlotWindowStatus, Sport, SportEventStatus, type SportEvent, type SportLeague, HomeAway, SportEventParticipantStatus, ProviderEventIdKind, ProviderCode, StartPrecision, MatchStatus, ScoringFamily } from '@poolmaster/shared/domain';
import { legacyMatch } from '../../support/match-sides';
import type { ContestRepository } from '@poolmaster/shared/db';
import { EventLifecycleService } from '../../../packages/core-api/src/modules/events/event-lifecycle-service';
import type { SportEventChangedNotice } from '../../../packages/core-api/src/modules/notifications';
import { SeasonSlotGamesService } from '../../../packages/core-api/src/modules/events/season-slot-games-service';
import { LockTimeService } from '../../../packages/core-api/src/modules/events/lock-time-service';
import { SeasonSlotWindowService } from '../../../packages/core-api/src/modules/events/season-slot-window-service';
import { EventFactEntries } from '../../../packages/core-api/src/modules/events/event-fact-entries';
import { SportEventService } from '../../../packages/core-api/src/modules/events/service';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { ProviderGameSlateService } from '../../../packages/core-api/src/modules/events/provider-game-slate';
import { TestSeriesGameService } from '../../../packages/core-api/src/modules/events/test-series-game-service';
import { GolfRoundEntry } from '../../../packages/core-api/src/modules/events/golf-round-entry';
import { RaceResultEntry } from '../../../packages/core-api/src/modules/events/race-result-entry';
import { BoxScoreStatEntry } from '../../../packages/core-api/src/modules/events/box-score-stat-entry';
import { FieldRowPlaceEntry } from '../../../packages/core-api/src/modules/events/field-row-place-entry';
import { SportEventBracketService } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { BracketSeatService } from '../../../packages/core-api/src/modules/events/bracket-seat-service';
import { SportEventContestService } from '../../../packages/core-api/src/modules/events/sport-event-contest-service';
import { SportLeaguePageService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-page';
import { SportEventRoundService } from '../../../packages/core-api/src/modules/events/sport-event-round-service';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { SportEventParticipantService } from '../../../packages/core-api/src/modules/events/sport-event-participant-service';
import { createEventHandlers } from '../../../packages/core-api/src/modules/events/handler';
import { createEventFieldCache } from '../../../packages/core-api/src/modules/events/event-field-cache';
import { StrokePlayResultService } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import { RaceResultService } from '../../../packages/core-api/src/modules/scoring-families/finish-position/race-result-service';
import { IngestionService } from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { MatchResultService } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { SeasonSlotStartService } from '../../../packages/core-api/src/modules/events/season-slot-start-service';
import { RootAdminKickoffEntry } from '../../../packages/core-api/src/modules/events/root-admin-kickoff-entry';
import { GameSideLineEntry } from '../../../packages/core-api/src/modules/events/game-side-line-entry';
import { GameStatusEntry } from '../../../packages/core-api/src/modules/events/game-status-entry';
import { RoundCallOffEntry } from '../../../packages/core-api/src/modules/events/round-call-off-entry';
import { SportLeagueService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { asFastifyRequest } from '../../support/fastify-doubles';
import { stubInstance } from '../../support/stub-instance';
import { eventOwnFacts, IN_MEMORY_SEASON_ID, InMemorySportEvents, NO_BRACKET_SEATS, UNCONTENDED_SCOPE_LOCKS, NO_HELD_MATCHES, UTC_BRACKET_LOCK_RULE, NO_PICKS_ON_EVENT } from '../../support/in-memory-sport-events';
import { inMemoryStandardPricing } from '../../support/budget-pricing';
import {
  fakeContestConfigurationRepo,
  fakeContestRepo,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import { eventChangedJob, recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { fakeLogger } from '../../support/fake-logger';
import { expectDefined } from '../../support/expect-defined';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { NO_SETTLE_JOBS } from '../../support/event-settlement';
import { moveEventStatus } from '../../support/sport-event-status';
import { post, reg, vendor } from '../../support/provider-places';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import type { ProviderPlace, StartWithPrecision } from '@poolmaster/shared/domain';
import { RecordingCdnInvalidator } from '../../support/recording-cdn-invalidator';
import { PublicReadPath } from '../../../packages/core-api/src/core/public-cache';

/** Before every event's start in this file, so the release cutoff never depends on today. */
const NOW = new Date('2026-01-15T12:00:00.000Z');

// SportEventService's own rules — where an event's sport comes from, what creation seeds,
// and what update and delete refuse — against an in-memory store. The adapters behind the
// same ports are tested against Postgres in sport-event-repositories.integration.

/** The leagues' notices among the jobs the store's writes carried, leaving out the boards' rebuilds. */
const noticeJobs = (store: InMemorySportEvents) => store.backgroundJobs.filter((job) => job.type === BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS);

function setup(sportName: Sport = Sport.GOLF, sportEventChanged?: SportEventChangedNotice, domainEvents?: RecordingDomainEvents, logger?: ReturnType<typeof fakeLogger>, seasons?: (store: InMemorySportEvents) => ReturnType<InMemorySportEvents['seasonRepo']>) {
  const store = new InMemorySportEvents();
  const reminderRechecks = jest.fn<ContestRepository['recheckReminders']>().mockResolvedValue(undefined);
  // Members were told of no move recently unless a test says so (#1735).
  const toldRecently = jest.fn(async (_sportEventIds: readonly string[]) => new Set<string>());
  const lastToldStarts = jest.fn(async (_sportEventIds: readonly string[]) => new Map<string, Date>());
  const sport = store.addSport(sportName);
  const sportLeague = store.addSportLeague(sport.id);
  const sportEvents = store.sportEventRepo();
  // The real lifecycle over the same store: a release is a status change like any other.
  const lifecycle = new EventLifecycleService(
    {
      contests: fakeContestRepo(),
      configurations: fakeContestConfigurationRepo(),
      matches: store.matchRepo(),
      findings: { raise: jest.fn(async () => undefined), resolveOfEvent: jest.fn(async () => 0) },
      goLiveJobs: NO_SETTLE_JOBS.jobs,
    },
    sportEvents,
    // What follows a release or a moved start, collected by the app's handler map.
    testDomainEvents({ sportEventChanged }),
    NO_SETTLE_JOBS,
    () => new Date(),
  );
  // The edits' result changes reach the results step (#3113), which writes their jobs to the store.
  const results = testEventResults(domainEvents ?? testDomainEvents({ sportEventChanged }), sportEvents);
  const derivations = recordingDerivations(undefined, { results });
  const cdn = new RecordingCdnInvalidator();
  const service = calledVia(new SportEventService({ ...eventOwnFacts(sportEvents),
    cdn,
    derivations,
    ...UNCONTENDED_SCOPE_LOCKS,
    unitOfWork: passThroughUnitOfWork,
    sportEvents,
    sportLeagues: store.sportLeagueRepo(),
    sports: store.sportRepo(),
    templates: { findOfferedContestTypes: async () => new Map() },
    seasons: seasons?.(store) ?? store.seasonRepo(),
    rounds: new SportEventRoundService({ rounds: store.roundRepo() }),
    tiers: new SportEventTierService({ ...overrideDepsOf(store).wiring, sportEvents, tiers: store.tierRepo(), valuations: store.valuationRepo(), ...UNCONTENDED_SCOPE_LOCKS, field: store.fieldRepo(), matches: store.matchRepo(), participants: store.participantRepo(), platformTierProfiles: store.platformTierProfileRepo(), platformPricingProfiles: store.platformPricingProfileRepo(), ratings: store.ratingRepo(), now: () => new Date() }),
    bracket: new SportEventBracketService({ derivations, now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_SCOPE_LOCKS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
      sportEvents,
      rounds: store.roundRepo(),
      field: store.fieldRepo(),
      matches: store.matchRepo(),
      ...NO_PICKS_ON_EVENT,
      contests: { recheckReminders: async () => undefined },
    }),
    // No bracket seats in these tests: a game with no code is placed by date or left unplaced.
    seats: { matchHolders: async () => [] },
    lifecycle,
    contests: { recheckReminders: reminderRechecks },
    rescheduleNotices: { toldRecently, lastToldStarts },
    domainEvents: domainEvents ?? testDomainEvents(),
    logger,
    now: () => NOW,
  }), viaAdmin(), { importProviderSeason: viaJobHandler, keepProviderEventsCurrent: viaJobHandler, tellSettledStart: viaJobHandler, autoReleaseEvent: viaJobHandler });
  return { store, service, sportLeague, lifecycle, sportEvents, reminderRechecks, toldRecently, lastToldStarts, derivations, cdn };
}

const MANUAL_INPUT = {
  name: 'Harbour Open',
  startDate: new Date('2026-06-04T12:00:00.000Z'),
};

/** What `setup` gives that an event made by a test needs. */
type EventContext = Pick<ReturnType<typeof setup>, 'store' | 'service' | 'sportLeague'>;

/**
 * An event with no Season slots, as one made before slots were matched was: made through
 * createEvent on a test slot, then unlinked from it.
 */
async function slotlessEvent({ store, service, sportLeague }: EventContext, input: { name: string }) {
  const created = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: input.name });
  // Its rounds keep the slot they are played in (#2006): only the event's list of slots goes.
  store.slotsByEvent.delete(created.event.id);
  return { ...created, event: expectDefined(await store.sportEventRepo().findById(created.event.id)) };
}

/** The provider the slate tests import from: BALLDONTLIE, the only provider with a row. */
const FEED = ProviderCode.BALLDONTLIE;

/** The provider's id for an event, from its one mapping. */
function feedIdOf(event: SportEvent): string | undefined {
  return event.providerMappings[0]?.externalId;
}

describe('SportEventService.createEvent', () => {
  it('creates a test event on a test slot as a DRAFT with no provider ids, the four golf rounds asked for in its one slot, six tiers and the slot\'s dates', async () => {
    const { store, service, sportLeague } = setup();
    const endsAt = new Date('2026-06-07T23:00:00.000Z');
    const seasonSlotId = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { endsAt });

    const created = await service.createEvent({ seasonSlotIds: [seasonSlotId], name: MANUAL_INPUT.name, rounds: 4 });

    expect(created.event).toMatchObject({
      sport: Sport.GOLF,
      providerMappings: [],
      status: SportEventStatus.DRAFT,
      roundCount: 4,
      startDate: MANUAL_INPUT.startDate,
      endDate: endsAt,
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId: IN_MEMORY_SEASON_ID,
      championshipYear: 2026,
    });
    expect(created.slots.map((slot) => slot.id)).toEqual([seasonSlotId]);
    expect(store.roundRows.map((round) => [round.roundNumber, round.slot.seasonSlotId])).toEqual([1, 2, 3, 4].map((roundNumber) => [roundNumber, seasonSlotId]));
    // The summary is read after the rounds and tiers exist, so its counts include them.
    expect(created.tierCount).toBe(6);
  });

  it('derives the new event as created with it, so its slot\'s locks are worked out in the same write, and queues no lock job (#3078, #3117)', async () => {
    const { store, service, sportLeague, derivations } = setup();

    const created = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });

    expect(derivations.calls).toEqual([{ sportEventId: created.event.id, wrote: [EventWrite.EVENT_CREATED] }]);
    expect(store.backgroundJobs.filter((job) => job.type === BackgroundJobType.REFRESH_EVENT_LOCKS)).toEqual([]);
  });

  it('puts each event in its sport league\'s current Season, the league\'s own, so a year later the same event goes in the new Season', async () => {
    const { store, service, sportLeague } = setup();

    const first = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });
    store.seasonYears.set('season-2027', 2027);
    sportLeague.currentSeasonId = 'season-2027';
    const second = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });

    expect([first.event.sportLeagueId, second.event.sportLeagueId]).toEqual([sportLeague.id, sportLeague.id]);
    expect([first.event.sportLeagueSeasonId, second.event.sportLeagueSeasonId]).toEqual([IN_MEMORY_SEASON_ID, 'season-2027']);
  });

  it('refuses a slot the sync keeps with 422 SEASON_SLOT_NOT_TEST, creating nothing', async () => {
    const { store, service, sportLeague } = setup();
    const seasonSlotId = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { isTestData: false, label: null });

    await expect(service.createEvent({ seasonSlotIds: [seasonSlotId], name: MANUAL_INPUT.name }))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_TEST', statusCode: 422 });
    expect(store.events).toHaveLength(0);
  });

  it('refuses a test slot outside its league\'s current Season with 422 SEASON_SLOT_NOT_CURRENT, creating nothing', async () => {
    const { store, service, sportLeague } = setup();
    const seasonSlotId = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { sportLeagueSeasonId: 'season-2025' });

    await expect(service.createEvent({ seasonSlotIds: [seasonSlotId], name: MANUAL_INPUT.name }))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_CURRENT', statusCode: 422 });
    expect(store.events).toHaveLength(0);
  });

  it('refuses a test slot that already has an event with 409 SEASON_SLOT_TAKEN, creating nothing more', async () => {
    const { store, service, sportLeague } = setup();
    const seasonSlotId = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate);
    await service.createEvent({ seasonSlotIds: [seasonSlotId], name: MANUAL_INPUT.name });

    await expect(service.createEvent({ seasonSlotIds: [seasonSlotId], name: 'Another Open' }))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_TAKEN', statusCode: 409 });
    expect(store.events).toHaveLength(1);
  });

  it('clears the public event pages at the CDN once when it creates a test event, and not when a create is refused', async () => {
    const { store, service, sportLeague, cdn } = setup();
    const seasonSlotId = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate);

    await service.createEvent({ seasonSlotIds: [seasonSlotId], name: MANUAL_INPUT.name });
    expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES]]);

    cdn.reset();
    await expect(service.createEvent({ seasonSlotIds: [seasonSlotId], name: 'Another Open' })).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKEN' });
    expect(cdn.calls).toEqual([]);
  });

  it('refuses the second of two creates racing for one slot with 409 SEASON_SLOT_TAKEN when the database\'s slot key raises', async () => {
    // The other create wrote its slot row after this one read the slot as free.
    const { store, service, sportLeague } = setup(Sport.GOLF, undefined, undefined, undefined, (world) => ({
      ...world.seasonRepo(),
      findSlotsByIds: async (ids) => ids.map((id) => {
        const { sportLeagueId, sportLeagueSeasonId, ...slot } = expectDefined(world.seasonSlots.find((each) => each.id === id));
        return { slot, sportLeagueId, sportLeagueSeasonId, sportEventId: null };
      }),
    }));
    const seasonSlotId = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate);
    store.slotsByEvent.set('racing-event', [expectDefined(store.seasonSlots.at(0))]);

    await expect(service.createEvent({ seasonSlotIds: [seasonSlotId], name: MANUAL_INPUT.name }))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_TAKEN', statusCode: 409 });
  });

  it('creates a test bracket on several test slots, a round in each in the order given, its FINAL slot\'s round last (#2006)', async () => {
    const { store, service, sportLeague } = setup(Sport.BASKETBALL);
    const semifinal = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { slotKind: SlotKind.SEMIFINAL, name: 'Final Four' });
    const final = store.addTestSlot(sportLeague, new Date('2026-06-06T12:00:00.000Z'), { slotKind: SlotKind.FINAL, name: 'National Championship' });

    const created = await service.createEvent({ seasonSlotIds: [semifinal, final], name: 'Test Bracket' });

    expect(created.event.roundCount).toBe(2);
    expect(created.slots.map((slot) => slot.id)).toEqual([semifinal, final]);
    expect(store.roundRows.map((round) => [round.roundNumber, round.slot.seasonSlotId, round.scheduledDate])).toEqual([
      [1, semifinal, MANUAL_INPUT.startDate],
      [2, final, new Date('2026-06-06T12:00:00.000Z')],
    ]);
  });

  it('makes one round on a one-slot test event when no round count is asked for', async () => {
    const { store, service, sportLeague } = setup();

    const created = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });

    expect(created.event.roundCount).toBe(1);
  });

  it('refuses a round count for a test event on several slots with 422 EVENT_ROUNDS_FROM_SLOTS, creating nothing: it plays a round in each', async () => {
    const { store, service, sportLeague } = setup(Sport.BASKETBALL);
    const semifinal = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { slotKind: SlotKind.SEMIFINAL, name: 'Final Four' });
    const final = store.addTestSlot(sportLeague, new Date('2026-06-06T12:00:00.000Z'), { slotKind: SlotKind.FINAL, name: 'National Championship' });

    await expect(service.createEvent({ seasonSlotIds: [semifinal, final], name: 'Test Bracket', rounds: 3 }))
      .rejects.toMatchObject({ code: 'EVENT_ROUNDS_FROM_SLOTS', statusCode: 422 });
    expect(store.roundRows).toEqual([]);
  });

  it('refuses test slots of more than one Season with 422 SEASON_SLOTS_NOT_ONE_SEASON, creating nothing', async () => {
    const { store, service, sportLeague } = setup(Sport.BASKETBALL);
    const thisSeason = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { slotKind: SlotKind.SEMIFINAL });
    const lastSeason = store.addTestSlot(sportLeague, MANUAL_INPUT.startDate, { slotKind: SlotKind.FINAL, sportLeagueSeasonId: 'season-2025' });

    await expect(service.createEvent({ seasonSlotIds: [thisSeason, lastSeason], name: 'Test Bracket' }))
      .rejects.toMatchObject({ code: 'SEASON_SLOTS_NOT_ONE_SEASON', statusCode: 422 });
    expect(store.events).toHaveLength(0);
  });

  it('fails with 404 SEASON_SLOT_NOT_FOUND for an unknown slot', async () => {
    const { service } = setup();

    await expect(service.createEvent({ seasonSlotIds: ['missing'], name: MANUAL_INPUT.name }))
      .rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportEventService.requireTestEvent (#2074)', () => {
  it('answers a test event, one covering a test slot, so the admin result routes may write to it', async () => {
    const { store, service, sportLeague } = setup();
    const created = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });

    await expect(service.requireTestEvent(created.event.id, [ProviderSyncKind.SCORES])).resolves.toBeUndefined();
  });

  it('refuses an event covering only slots the sync keeps, or no slot, with 409 SPORT_EVENT_NOT_TEST_DATA', async () => {
    const context = setup();
    const { store, service, sportLeague } = context;
    const synced = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });
    store.slotsByEvent.set(synced.event.id, [{ ...expectDefined(store.seasonSlots.at(0)), isTestData: false }]);
    const slotless = await slotlessEvent(context, { name: 'Slotless Open' });

    for (const eventId of [synced.event.id, slotless.event.id]) {
      await expect(service.requireTestEvent(eventId, [ProviderSyncKind.SCORES])).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_TEST_DATA', statusCode: 409 });
    }
  });

  it('answers 404 EVENT_NOT_FOUND for an unknown event', async () => {
    const { service } = setup();

    await expect(service.requireTestEvent('missing', [ProviderSyncKind.SCORES])).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

/** A root admin's edit with a note: a synced event's name or venue changed is a correction of its feed's (#3285). */
const ADMIN_EDIT = { userId: 'admin-1', note: 'Corrected by hand' };

describe('SportEventService.updateEvent by a root admin (#2625)', () => {
  it('takes an edit of an event\'s details, such as its name; its dates are its slots\' and are not among them', async () => {
    const { store, service, sportLeague } = setup();
    const { event } = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });

    const edited = await service.updateEvent(event.id, { name: 'Renamed Open' }, ADMIN_EDIT);

    expect(edited.event.name).toBe('Renamed Open');
  });
});

/** A provider event's one place (a string is a vendor id), its games spanning its dates. */
function playOf(place: ProviderPlace | string, startDate: Date, endDate: Date | null) {
  return { place: typeof place === 'string' ? vendor(place) : place, startsAt: startDate, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: endDate ?? startDate, endsAtPrecision: StartPrecision.DATE_TIME };
}

/** A provider event whose games are all in one place, coded by its own id, and whose feed lists its four rounds. */
function providerEvent(externalId: string, name: string, venue: string | null, startDate: Date, endDate: Date | null, idKind: ProviderEventIdKind = ProviderEventIdKind.EVENT) {
  return { externalId, idKind, name, venue, location: null, startDate, end: timedEnd(endDate), rounds: 4, providerSlots: [playOf(externalId, startDate, endDate)] };
}

/** A provider event's end as a stored instant; null for none. */
function endAtOf(event: { end: StartWithPrecision | null }): Date | null {
  return event.end?.at ?? null;
}

/** An end stated with its time of day, as the feeds here state one; null for none. */
function timedEnd(endDate: Date | null): StartWithPrecision | null {
  return endDate === null ? null : { at: endDate, precision: StartPrecision.DATE_TIME };
}

/** A synced slot for each provider event, mapped by its place and listed by a template. */
function slotsFor(store: InMemorySportEvents, sportLeague: SportLeague, events: ReadonlyArray<{ providerSlots: ReadonlyArray<{ place: ProviderPlace }> }>): string[] {
  return events.flatMap((event) => event.providerSlots.map((play) => store.addSyncSlot(sportLeague, play.place)));
}

/** The import's input for the in-memory league's Season. */
const importOf = (sportLeague: SportLeague, providerEvents: ReadonlyArray<Parameters<SportEventService['importProviderSeason']>[0]['providerEvents'][number]>) => ({
  sportLeagueId: sportLeague.id,
  sportLeagueSeasonId: IN_MEMORY_SEASON_ID,
  providerCode: FEED,
  sportLeagueProviderMappingId: 'provider-mapping',
  providerEvents,
});

// #385: a tour's provider slate for a Season, imported in one action and safe to run again.
describe('SportEventService.importProviderSeason', () => {
  const slate = [
    providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date('2026-03-05T12:00:00.000Z'), new Date('2026-03-08T23:00:00.000Z')),
    providerEvent('pga-2026-b', 'Bravo Classic', null, new Date('2026-04-09T12:00:00.000Z'), new Date('2026-04-12T23:00:00.000Z')),
    providerEvent('pga-2026-c', 'Harbour Open', null, new Date('2026-06-04T12:00:00.000Z'), new Date('2026-06-07T23:00:00.000Z')),
  ];

  it('creates every provider event the tour lacks, each linked to its provider event for scores with four rounds', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, slate);

    const result = await service.importProviderSeason(importOf(sportLeague, slate));

    expect(result.skipped).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(result.created.map(({ event }) => ({ externalId: feedIdOf(event), sportLeagueSeasonId: event.sportLeagueSeasonId, rounds: event.roundCount })))
      .toEqual(slate.map(({ externalId }) => ({ externalId, sportLeagueSeasonId: IN_MEMORY_SEASON_ID, rounds: 4 })));
  });

  it('makes no event yet for a tournament whose feed lists no rounds, reporting it as NO_ROUNDS_LISTED, and makes it once the feed lists them, never with a guessed count (#2355)', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    const unlisted = { ...slate[0], rounds: undefined };

    const first = await service.importProviderSeason(importOf(sportLeague, [unlisted]));
    const second = await service.importProviderSeason(importOf(sportLeague, [{ ...unlisted, rounds: 3 }]));

    expect(first.created).toEqual([]);
    expect(first.skipped).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', reason: 'NO_ROUNDS_LISTED' }]);
    expect(second.created.map(({ event }) => event.roundCount)).toEqual([3]);
  });

  it('makes no event for a tournament of a format its provider does not score, reporting it as FORMAT_NOT_SCORED, and makes one of a scored format with that format (#2430)', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, slate.slice(0, 2));
    store.scoredFormatsByMapping.set('provider-mapping', [CompetitionFormat.INDIVIDUAL_SCORE]);
    const team = { ...slate[0], format: CompetitionFormat.TEAM_SCORE };
    const individual = { ...slate[1], format: CompetitionFormat.INDIVIDUAL_SCORE };

    const result = await service.importProviderSeason(importOf(sportLeague, [team, individual]));

    expect(result.skipped).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', reason: 'FORMAT_NOT_SCORED' }]);
    expect(result.unscoredFormats).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', format: CompetitionFormat.TEAM_SCORE, linked: false }]);
    expect(result.created.map(({ event }) => ({ externalId: feedIdOf(event), format: event.format }))).toEqual([{ externalId: 'pga-2026-b', format: CompetitionFormat.INDIVIDUAL_SCORE }]);
  });

  it('reports an event already made whose feed now names a format its provider does not score as unscored and linked, leaving the event in place (#2430)', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    store.scoredFormatsByMapping.set('provider-mapping', [CompetitionFormat.INDIVIDUAL_SCORE]);
    await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    const again = await service.importProviderSeason(importOf(sportLeague, [{ ...slate[0], format: CompetitionFormat.TEAM_SCORE }]));

    expect(again.skipped).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', reason: 'ALREADY_LINKED' }]);
    expect(again.unscoredFormats).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', format: CompetitionFormat.TEAM_SCORE, linked: true }]);
  });

  it('gives a one-slot head-to-head event whose feed states no round count one round, its slot, never a made-up four (#2355)', async () => {
    const { store, service, sportLeague } = setup();
    const bowl = { ...providerEvent('cfb-2026-rose-bowl', 'Rose Bowl', null, new Date('2027-01-01T22:00:00.000Z'), new Date('2027-01-01T22:00:00.000Z'), ProviderEventIdKind.SEASON_SLATE), rounds: undefined };
    const [slotId] = slotsFor(store, sportLeague, [bowl]);
    store.slotMatchFormats.set(slotId, MatchFormat.HEAD_TO_HEAD);

    const { created } = await service.importProviderSeason(importOf(sportLeague, [bowl]));

    expect(created.map(({ event }) => event.roundCount)).toEqual([1]);
  });

  it('gives a one-slot head-to-head event whose feed states seven rounds its seven rounds, every one on that slot, as a draw played in one place has (#3653)', async () => {
    const { store, service, sportLeague } = setup();
    const draw = { ...providerEvent('draw-2026', 'Harbour Open', null, new Date('2027-08-30T15:00:00.000Z'), new Date('2027-09-13T18:00:00.000Z')), rounds: 7 };
    const [slotId] = slotsFor(store, sportLeague, [draw]);
    store.slotMatchFormats.set(slotId, MatchFormat.HEAD_TO_HEAD);

    const { created } = await service.importProviderSeason(importOf(sportLeague, [draw]));

    expect(created.map(({ event }) => event.roundCount)).toEqual([7]);
    // Each round starts with the slot until its games date it, never one a day.
    const rounds = await store.roundRepo().findBySportEvent(expectDefined(created.at(0)).event.id);
    expect(new Set(rounds.map((round) => round.scheduledDate.toISOString()))).toEqual(new Set([draw.startDate.toISOString()]));
  });

  it('gives each event of a provider event split by slot one round, since the round count its feed states is for no one of them (#3653)', async () => {
    const { store, service, sportLeague } = setup();
    const start = new Date('2027-04-18T17:00:00.000Z');
    const weeks = { ...providerEvent('season-2027', 'Season', null, start, start), rounds: 3, providerSlots: [playOf('w1', start, start), playOf('w2', new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000), new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000))] };
    for (const slotId of slotsFor(store, sportLeague, [{ providerSlots: [weeks.providerSlots[0]] }, { providerSlots: [weeks.providerSlots[1]] }])) store.slotMatchFormats.set(slotId, MatchFormat.HEAD_TO_HEAD);

    const { created, skipped } = await service.importProviderSeason(importOf(sportLeague, [weeks]));

    expect(skipped).toEqual([]);
    expect(created.map(({ event }) => event.roundCount)).toEqual([1, 1]);
  });

  it('makes no event across several head-to-head slots whose feed states a round count other than its slot count, skipping it as ROUND_COUNT_MISMATCH with the count stated and the slots (#3653)', async () => {
    const { store, service, sportLeague } = setup();
    const start = new Date('2027-04-18T17:00:00.000Z');
    const playoffs = { ...providerEvent('playoffs-2027', 'Playoffs', null, start, start), rounds: 3 };
    const twoRounds = { ...playoffs, providerSlots: [playOf('r1', start, start), playOf('r2', new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000), new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000))] };
    // One competition whose slots make one event, a round in each: a postseason.
    store.competitionNames.set('playoffs-competition', 'Playoffs');
    store.competitionGroupings.set('playoffs-competition', EventGrouping.ONE_EVENT);
    for (const slotId of slotsFor(store, sportLeague, [{ providerSlots: [twoRounds.providerSlots[0]] }, { providerSlots: [twoRounds.providerSlots[1]] }])) {
      store.slotMatchFormats.set(slotId, MatchFormat.HEAD_TO_HEAD);
      store.slotCompetitions.set(slotId, 'playoffs-competition');
    }

    const imported = await service.importProviderSeason(importOf(sportLeague, [twoRounds]));

    expect(imported.created).toEqual([]);
    expect(imported.skipped).toEqual([{ externalId: 'playoffs-2027', name: 'Playoffs', reason: 'ROUND_COUNT_MISMATCH' }]);
    expect(imported.roundCountMismatches).toEqual([{ externalId: 'playoffs-2027', name: 'Playoffs', stated: 3, slots: 2 }]);
  });

  it('makes no event from a Season\'s slate whose games reach a competition with no name and carry no play name, skipping it as NO_EVENT_NAME and reporting its slot as unnamed, and names one by its competition once it has one (#2442)', async () => {
    const unnamed = setup();
    const slateOfBowl = { ...providerEvent('2026', 'unused', null, new Date('2027-01-01T22:00:00.000Z'), new Date('2027-01-01T22:00:00.000Z'), ProviderEventIdKind.SEASON_SLATE), name: null, rounds: undefined };
    const [slotId] = slotsFor(unnamed.store, unnamed.sportLeague, [slateOfBowl]);
    unnamed.store.slotMatchFormats.set(slotId, MatchFormat.HEAD_TO_HEAD);

    const skipped = await unnamed.service.importProviderSeason(importOf(unnamed.sportLeague, [slateOfBowl]));

    expect(skipped.created).toEqual([]);
    expect(skipped.skipped).toEqual([{ externalId: '2026', name: null, reason: 'NO_EVENT_NAME' }]);
    expect(skipped.unnamedSlots).toEqual([{ seasonSlotId: slotId, externalId: '2026' }]);

    const named = setup();
    const [namedSlotId] = slotsFor(named.store, named.sportLeague, [slateOfBowl]);
    named.store.slotMatchFormats.set(namedSlotId, MatchFormat.HEAD_TO_HEAD);
    named.store.slotCompetitions.set(namedSlotId, 'bowls-competition');
    named.store.competitionNames.set('bowls-competition', 'Bowl Games');
    named.store.competitionGroupings.set('bowls-competition', EventGrouping.ONE_EVENT);

    const made = await named.service.importProviderSeason(importOf(named.sportLeague, [slateOfBowl]));

    expect(made.skipped).toEqual([]);
    expect(made.created.map(({ event }) => event.name)).toEqual(['Bowl Games']);
    expect(made.unnamedSlots).toEqual([]);
  });

  it('creates a tournament whose feed lists three rounds with three rounds, never the four a 72-hole event plays (#2355)', async () => {
    const { store, service, sportLeague } = setup();
    const threeRounds = { ...slate[0], rounds: 3 };
    slotsFor(store, sportLeague, [threeRounds]);

    const { created } = await service.importProviderSeason(importOf(sportLeague, [threeRounds]));

    expect(created.map(({ event }) => event.roundCount)).toEqual([3]);
  });

  it('puts each created event on the Season slot its code maps to, and gives the slot its games\' dates', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    const [slotId] = slotsFor(store, sportLeague, [slate[0]]);

    const { created } = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    const eventId = created[0].event.id;
    const slots = expectDefined((await sportEvents.findSlots([eventId])).get(eventId));
    expect(slots.map((slot) => ({ id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt })))
      .toEqual([{ id: slotId, startsAt: slate[0].startDate, endsAt: endAtOf(slate[0]) }]);
    expect(created[0].event).toEqual(expect.objectContaining({ startDate: slate[0].startDate, endDate: endAtOf(slate[0]) }));
  });

  it('derives a new event as created only once its slot\'s first dates are written, in the same write, so its lock is worked out from them and entries open', async () => {
    // The created event's locks need its slot's dates: the import writes the events and their
    // slots' dates, then derives each event it created (#3117).
    const datedWrites: Array<{ slotIds: string[]; derivedBefore: number }> = [];
    let derivedSoFar = () => 0;
    const { store, service, sportLeague, derivations } = setup(Sport.GOLF, undefined, undefined, undefined, (inMemory) => {
      const seasons = inMemory.seasonRepo();
      return {
        ...seasons,
        recordSyncedSlots: async (record) => {
          datedWrites.push({ slotIds: record.slotDates.map((dated) => dated.seasonSlotId), derivedBefore: derivedSoFar() });
          return seasons.recordSyncedSlots(record);
        },
      };
    });
    derivedSoFar = () => derivations.calls.length;
    const [slotId] = slotsFor(store, sportLeague, [slate[0]]);

    const { created } = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    expect(datedWrites).toEqual([{ slotIds: [slotId], derivedBefore: 0 }]);
    // Created, and its slot's dates written by the same sync: one derivation of both.
    expect(derivations.calls).toEqual([{ sportEventId: created[0].event.id, wrote: [EventWrite.EVENT_CREATED, EventWrite.SLOTS_RESCHEDULED] }]);
  });

  it('takes an event\'s dates from the slots its games matched, leaving out games whose code no mapping includes', async () => {
    const { store, service, sportLeague } = setup();
    const playoffs = {
      ...providerEvent('nfl-2026-postseason', 'NFL Playoffs', null, new Date('2026-03-07T18:00:00.000Z'), new Date('2026-04-02T18:00:00.000Z')),
      providerSlots: [
        playOf(post(1), new Date('2026-03-07T18:00:00.000Z'), new Date('2026-03-08T18:00:00.000Z')),
        playOf(post(4), new Date('2026-04-02T18:00:00.000Z'), new Date('2026-04-02T18:00:00.000Z')),
      ],
    };
    store.addSyncSlot(sportLeague, post(1));

    const result = await service.importProviderSeason(importOf(sportLeague, [playoffs]));

    expect(result.created[0].event).toEqual(expect.objectContaining({ startDate: new Date('2026-03-07T18:00:00.000Z'), endDate: new Date('2026-03-08T18:00:00.000Z') }));
    expect(result.unmatched).toEqual([{ place: post(4), eventName: 'NFL Playoffs' }]);
  });

  it('creates no event for a provider event whose place no mapping includes, and reports the place once however many events carry it', async () => {
    const { service, sportLeague } = setup();
    const preseason = [
      { ...providerEvent('nfl-2026-pre-1', 'Preseason Week 1', null, slate[0].startDate, endAtOf(slate[0])), providerSlots: [playOf(post(9), slate[0].startDate, endAtOf(slate[0]))] },
      { ...providerEvent('nfl-2026-pre-1b', 'Preseason Week 1 again', null, slate[1].startDate, endAtOf(slate[1])), providerSlots: [playOf(post(9), slate[1].startDate, endAtOf(slate[1]))] },
    ];

    const result = await service.importProviderSeason(importOf(sportLeague, preseason));

    expect(result.created).toEqual([]);
    expect(result.skipped.map((row) => row.reason)).toEqual(['NO_SLOT', 'NO_SLOT']);
    expect(result.unmatched).toEqual([{ place: post(9), eventName: 'Preseason Week 1' }]);
  });

  it('creates no event for a slot no contest template lists, though the slot still takes its games\' dates', async () => {
    const { store, service, sportLeague } = setup();
    const slotId = store.addSyncSlot(sportLeague, slate[0].externalId, { covered: false });

    const result = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    expect(result.created).toEqual([]);
    expect(result.skipped).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', reason: 'NO_TEMPLATE' }]);
    expect(store.seasonSlots.find((slot) => slot.id === slotId)).toEqual(expect.objectContaining({ startsAt: slate[0].startDate, endsAt: endAtOf(slate[0]) }));
  });

  it('keeps a COMPLETED slot\'s dates when the feed still codes a later game to it, and names its event once for a SLOT_CHANGED_AFTER_COMPLETED finding (#2351)', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    const { created } = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));
    const eventId = created[0].event.id;
    const slot = expectDefined(store.seasonSlots.find((each) => each.startsAt?.getTime() === slate[0].startDate.getTime()));
    slot.status = SeasonSlotStatus.COMPLETED;
    const late = new Date('2026-05-10T12:00:00.000Z');

    const again = await service.importProviderSeason(importOf(sportLeague, [{ ...slate[0], providerSlots: [playOf(slate[0].externalId, slate[0].startDate, late), playOf(slate[0].externalId, late, late)] }]));

    expect(store.seasonSlots.find((each) => each.id === slot.id)).toEqual(expect.objectContaining({ startsAt: slate[0].startDate, endsAt: endAtOf(slate[0]) }));
    expect(again.changedAfterCompleted).toEqual([{ sportEventId: eventId, seasonSlotId: slot.id }]);
  });

  it('reports no completed slot changed when every game still falls inside its dates', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    await service.importProviderSeason(importOf(sportLeague, [slate[0]]));
    const slot = expectDefined(store.seasonSlots.find((each) => each.startsAt?.getTime() === slate[0].startDate.getTime()));
    slot.status = SeasonSlotStatus.COMPLETED;

    const again = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    expect(again.changedAfterCompleted).toEqual([]);
  });

  it('creates no second event on a slot another event already plays', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    const twin = { ...slate[0], externalId: 'pga-2026-a-twin' };

    const result = await service.importProviderSeason(importOf(sportLeague, [slate[0], twin]));

    expect(result.created.map(({ event }) => feedIdOf(event))).toEqual(['pga-2026-a']);
    expect(result.skipped).toEqual([{ externalId: 'pga-2026-a-twin', name: 'Alpha Open', reason: 'SLOT_TAKEN' }]);
  });

  it.each([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED])('makes no event on a %s slot no event plays, skipping the provider event as SLOT_FINISHED and reporting the slot once, however many of the feed\'s events list it (#3505)', async (status) => {
    const { store, service, sportLeague } = setup();
    const [slotId] = slotsFor(store, sportLeague, [slate[0]]);
    const slot = expectDefined(store.seasonSlots.find((each) => each.id === slotId));
    slot.status = status;
    const twin = { ...slate[0], externalId: 'pga-2026-a-twin' };

    const result = await service.importProviderSeason(importOf(sportLeague, [slate[0], twin]));

    expect(result.created).toEqual([]);
    expect(result.skipped.map((row) => row.reason)).toEqual(['SLOT_FINISHED', 'SLOT_FINISHED']);
    expect(result.finishedSlotsListed).toEqual([{ seasonSlotId: slot.id, externalId: 'pga-2026-a' }]);
  });

  it('reports no finished slot where the feed\'s event plays it already, or nothing lists it free', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    await service.importProviderSeason(importOf(sportLeague, [slate[0]]));
    const slot = expectDefined(store.seasonSlots.find((each) => each.startsAt?.getTime() === slate[0].startDate.getTime()));
    slot.status = SeasonSlotStatus.COMPLETED;

    const again = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    expect(again.finishedSlotsListed).toEqual([]);
    expect(again.skipped.map((row) => row.reason)).toEqual(['ALREADY_LINKED']);
  });

  it('makes a one-event competition\'s event without a later round a root admin cancelled, which takes no event, and reports that round (#3505)', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    const [firstRound, secondRound] = [store.addSyncSlot(sportLeague, post(1)), store.addSyncSlot(sportLeague, post(2))];
    for (const id of [firstRound, secondRound]) store.slotCompetitions.set(id, 'playoffs');
    store.competitionGroupings.set('playoffs', EventGrouping.ONE_EVENT);
    expectDefined(store.seasonSlots.find((each) => each.id === secondRound)).status = SeasonSlotStatus.CANCELLED;
    const playoffs = { ...providerEvent('nba-2026-postseason', 'NBA Playoffs', null, slate[0].startDate, slate[0].startDate), providerSlots: [playOf(post(1), slate[0].startDate, slate[0].startDate), playOf(post(2), slate[1].startDate, slate[1].startDate)] };

    const { created, finishedSlotsListed } = await service.importProviderSeason(importOf(sportLeague, [playoffs]));
    const eventId = created[0].event.id;

    expect(expectDefined((await sportEvents.findSlots([eventId])).get(eventId)).map((slot) => slot.id)).toEqual([firstRound]);
    expect(finishedSlotsListed).toEqual([{ seasonSlotId: secondRound, externalId: 'nba-2026-postseason' }]);
  });

  it('makes a one-event competition\'s event over all its free slots at once, so a playoff\'s later rounds are its rounds before any game reaches them, and dates a later round once its games do (#2182)', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    const [firstRound, secondRound] = [store.addSyncSlot(sportLeague, post(1)), store.addSyncSlot(sportLeague, post(2))];
    for (const id of [firstRound, secondRound]) store.slotCompetitions.set(id, 'playoffs');
    store.competitionGroupings.set('playoffs', EventGrouping.ONE_EVENT);
    const roundOne = playOf(post(1), slate[0].startDate, slate[0].startDate);
    const playoffs = { ...providerEvent('nba-2026-postseason', 'NBA Playoffs', null, slate[0].startDate, slate[0].startDate), providerSlots: [roundOne] };
    const { created } = await service.importProviderSeason(importOf(sportLeague, [playoffs]));
    const eventId = created[0].event.id;

    expect(created[0].event.roundCount).toBe(2);
    expect(expectDefined((await sportEvents.findSlots([eventId])).get(eventId)).map((slot) => slot.id)).toEqual([firstRound, secondRound]);

    const again = await service.importProviderSeason(importOf(sportLeague, [{ ...playoffs, providerSlots: [roundOne, playOf(post(2), slate[1].startDate, endAtOf(slate[1]))] }]));

    expect(again.skipped.map((row) => row.reason)).toEqual(['ALREADY_LINKED']);
    expect(store.seasonSlots.find((slot) => slot.id === secondRound)).toEqual(expect.objectContaining({ startsAt: slate[1].startDate, endsAt: endAtOf(slate[1]) }));
  });

  it('makes a one-event competition\'s event from a first round no contest template lists, such as a play-in before the playoffs, when its later rounds are listed', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    const playIn = store.addSyncSlot(sportLeague, post(1), { covered: false });
    const firstRound = store.addSyncSlot(sportLeague, post(2));
    for (const id of [playIn, firstRound]) store.slotCompetitions.set(id, 'playoffs');
    store.competitionGroupings.set('playoffs', EventGrouping.ONE_EVENT);
    const playoffs = { ...providerEvent('nba-2026-postseason', 'NBA Playoffs', null, slate[0].startDate, slate[0].startDate), providerSlots: [playOf(post(1), slate[0].startDate, slate[0].startDate)] };

    const { created, skipped } = await service.importProviderSeason(importOf(sportLeague, [playoffs]));

    expect(skipped).toEqual([]);
    expect(created).toHaveLength(1);
    expect(expectDefined((await sportEvents.findSlots([created[0].event.id])).get(created[0].event.id)).map((slot) => slot.id)).toEqual([playIn, firstRound]);
  });

  it('still refuses a one-event competition\'s event whose first round no template lists once that round has started, though its later rounds are listed and free', async () => {
    const { store, service, sportLeague } = setup();
    const playIn = store.addSyncSlot(sportLeague, post(1), { covered: false });
    const firstRound = store.addSyncSlot(sportLeague, post(2));
    for (const id of [playIn, firstRound]) store.slotCompetitions.set(id, 'playoffs');
    store.competitionGroupings.set('playoffs', EventGrouping.ONE_EVENT);
    const started = new Date('2026-01-08T12:00:00.000Z');
    const playoffs = { ...providerEvent('nba-2026-postseason', 'NBA Playoffs', null, started, started), providerSlots: [playOf(post(1), started, started)] };

    const { created, skipped } = await service.importProviderSeason(importOf(sportLeague, [playoffs]));

    expect(created).toEqual([]);
    expect(skipped.map((row) => row.reason)).toEqual(['ALREADY_STARTED']);
  });

  it('makes no event from slots no contest template lists when the competition\'s other free rounds are unlisted too', async () => {
    const { store, service, sportLeague } = setup();
    const playIn = store.addSyncSlot(sportLeague, post(1), { covered: false });
    const firstRound = store.addSyncSlot(sportLeague, post(2), { covered: false });
    for (const id of [playIn, firstRound]) store.slotCompetitions.set(id, 'playoffs');
    store.competitionGroupings.set('playoffs', EventGrouping.ONE_EVENT);
    const playoffs = { ...providerEvent('nba-2026-postseason', 'NBA Playoffs', null, slate[0].startDate, slate[0].startDate), providerSlots: [playOf(post(1), slate[0].startDate, slate[0].startDate)] };

    const { created, skipped } = await service.importProviderSeason(importOf(sportLeague, [playoffs]));

    expect(created).toEqual([]);
    expect(skipped.map((row) => row.reason)).toEqual(['NO_TEMPLATE']);
  });

  it('finds a one-event competition\'s event by its slots under the Season\'s provider slate, making no second event and writing no mapping for the slate\'s id', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    const [firstRound, secondRound] = [store.addSyncSlot(sportLeague, post(1)), store.addSyncSlot(sportLeague, post(2))];
    for (const id of [firstRound, secondRound]) store.slotCompetitions.set(id, 'playoffs');
    store.competitionGroupings.set('playoffs', EventGrouping.ONE_EVENT);
    const roundOne = playOf(post(1), slate[0].startDate, slate[0].startDate);
    const { created } = await service.importProviderSeason(importOf(sportLeague, [{ ...providerEvent('nfl-2026-postseason', 'NFL Playoffs', null, slate[0].startDate, slate[0].startDate), providerSlots: [roundOne] }]));

    const season = await service.importProviderSeason(importOf(sportLeague, [{ ...providerEvent('2026', 'NFL 2026 Season', null, slate[0].startDate, endAtOf(slate[1]), ProviderEventIdKind.SEASON_SLATE), providerSlots: [roundOne, playOf(post(2), slate[1].startDate, endAtOf(slate[1]))] }]));

    expect(season.created).toEqual([]);
    expect(season.slateEvents).toEqual(new Map([[created[0].event.id, '2026']]));
    expect(await sportEvents.findByProviderRefs(FEED, sportLeague.id, ['2026'])).toEqual([]);
  });

  it('makes one event per slot when the competition groups an event per slot, such as a regular season\'s weeks, and one event over both slots when it groups one event (#2182)', async () => {
    const weeks = (store: InMemorySportEvents, sportLeague: SportLeague, grouping: EventGrouping) => {
      const ids = [store.addSyncSlot(sportLeague, reg(1)), store.addSyncSlot(sportLeague, reg(2))];
      for (const id of ids) store.slotCompetitions.set(id, 'regular-season');
      store.competitionGroupings.set('regular-season', grouping);
      return ids;
    };
    const season = { ...providerEvent('nfl-2026-regular', 'NFL Regular Season', null, slate[0].startDate, endAtOf(slate[1])), providerSlots: [playOf(reg(1), slate[0].startDate, endAtOf(slate[0])), playOf(reg(2), slate[1].startDate, endAtOf(slate[1]))] };
    const perSlot = setup();
    const [weekOne, weekTwo] = weeks(perSlot.store, perSlot.sportLeague, EventGrouping.EVENT_PER_SLOT);
    const oneEvent = setup();
    const [firstSlot, secondSlot] = weeks(oneEvent.store, oneEvent.sportLeague, EventGrouping.ONE_EVENT);

    const split = await perSlot.service.importProviderSeason(importOf(perSlot.sportLeague, [season]));
    const whole = await oneEvent.service.importProviderSeason(importOf(oneEvent.sportLeague, [season]));

    expect(split.created.map(({ slots }) => slots.map((slot) => slot.id))).toEqual([[weekOne], [weekTwo]]);
    expect(whole.created.map(({ slots }) => slots.map((slot) => slot.id))).toEqual([[firstSlot, secondSlot]]);
  });

  it('stores no name for an event-per-slot week event, whatever the provider calls the Season, reading it back as its league and week number, and keeps it nameless on every later sync (#2314)', async () => {
    const { store, service, sportLeague } = setup();
    const ids = [store.addSyncSlot(sportLeague, reg(1)), store.addSyncSlot(sportLeague, reg(2))];
    ids.forEach((id, index) => {
      store.slotCompetitions.set(id, 'regular-season');
      Object.assign(expectDefined(store.seasonSlots.find((slot) => slot.id === id)), { slotKind: SlotKind.WEEK, name: null, weekNumber: index + 1 });
    });
    store.competitionGroupings.set('regular-season', EventGrouping.EVENT_PER_SLOT);
    const season = { ...providerEvent('2026', 'NFL 2026 Regular Season', null, slate[0].startDate, endAtOf(slate[1])), providerSlots: [playOf(reg(1), slate[0].startDate, endAtOf(slate[0])), playOf(reg(2), slate[1].startDate, endAtOf(slate[1]))] };

    const made = await service.importProviderSeason(importOf(sportLeague, [season]));
    const again = await service.importProviderSeason(importOf(sportLeague, [season]));

    expect(made.created.map(({ event }) => [event.name, event.weekName])).toEqual([
      [null, { league: sportLeague.name, weekNumber: 1 }],
      [null, { league: sportLeague.name, weekNumber: 2 }],
    ]);
    expect(again.created).toEqual([]);
    expect([...again.eventNames.values()]).toEqual([{ name: null }, { name: null }]);
  });

  it('keeps a week slot\'s proper name on its event, storing a name only for a week that has one (#2314)', async () => {
    const { store, service, sportLeague } = setup();
    const id = store.addSyncSlot(sportLeague, reg(1));
    Object.assign(expectDefined(store.seasonSlots.find((slot) => slot.id === id)), { slotKind: SlotKind.WEEK, name: 'Kickoff Week', weekNumber: 1 });
    const season = { ...providerEvent('2026', 'NFL 2026 Regular Season', null, slate[0].startDate, endAtOf(slate[0])), providerSlots: [playOf(reg(1), slate[0].startDate, endAtOf(slate[0]))] };

    const made = await service.importProviderSeason(importOf(sportLeague, [season]));

    expect(made.created.map(({ event }) => [event.name, event.weekName])).toEqual([['Kickoff Week', null]]);
  });

  it('names an event-per-slot event that is not a week by its slot\'s proper name over the provider\'s name (#2314)', async () => {
    const { store, service, sportLeague } = setup();
    const id = store.addSyncSlot(sportLeague, reg(1));
    Object.assign(expectDefined(store.seasonSlots.find((slot) => slot.id === id)), { slotKind: SlotKind.FINAL, name: 'Rose Bowl' });
    const season = { ...providerEvent('2026', 'College football 2026 season', null, slate[0].startDate, endAtOf(slate[0])), providerSlots: [playOf(reg(1), slate[0].startDate, endAtOf(slate[0]))] };

    const made = await service.importProviderSeason(importOf(sportLeague, [season]));

    expect(made.created.map(({ event }) => event.name)).toEqual(['Rose Bowl']);
  });

  it('skips an event already linked to the provider event, and creates one whose name a hand-made event of the Season shares, telling events apart by feed id, never by name', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, slate);
    store.addEvent({ sportLeagueId: sportLeague.id, providerRef: { providerCode: FEED, externalId: 'pga-2026-a' } });
    await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name });

    const result = await service.importProviderSeason(importOf(sportLeague, slate));

    expect(result.created.map(({ event }) => feedIdOf(event))).toEqual(['pga-2026-b', 'pga-2026-c']);
    expect(result.skipped).toEqual([{ externalId: 'pga-2026-a', name: 'Alpha Open', reason: 'ALREADY_LINKED' }]);
  });

  it('creates the provider\'s event beside a "Test- " event the test data loaded with its name and dates, and leaves the test event as it was (#1850)', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    slotsFor(store, sportLeague, [slate[0]]);
    const { event: testEvent } = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, slate[0].startDate)], name: 'Test- Alpha Open' });
    const before = await sportEvents.findById(testEvent.id);

    const result = await service.importProviderSeason(importOf(sportLeague, [slate[0]]));

    expect(result.created.map(({ event }) => ({ name: event.name, externalId: feedIdOf(event) }))).toEqual([{ name: 'Alpha Open', externalId: 'pga-2026-a' }]);
    expect(result.skipped).toEqual([]);
    expect(await sportEvents.findById(testEvent.id)).toEqual(before);
  });

  it('creates nothing on a second run, reporting every event as already linked', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, slate);
    await service.importProviderSeason(importOf(sportLeague, slate));

    const again = await service.importProviderSeason(importOf(sportLeague, slate));

    expect(again.created).toEqual([]);
    expect(again.skipped.map((row) => row.reason)).toEqual(['ALREADY_LINKED', 'ALREADY_LINKED', 'ALREADY_LINKED']);
  });

  it('creates only the provider events that have not started, reporting each one that already started as skipped', async () => {
    const { store, service, sportLeague } = setup();
    const past = providerEvent('pga-2026-past', 'Winter Open', null, new Date('2026-01-08T12:00:00.000Z'), new Date('2026-01-11T23:00:00.000Z'));
    const startingNow = providerEvent('pga-2026-now', 'Noon Open', null, NOW, new Date('2026-01-18T23:00:00.000Z'));
    const future = slate[0];
    slotsFor(store, sportLeague, [past, startingNow, future]);

    const result = await service.importProviderSeason(importOf(sportLeague, [past, startingNow, future]));

    expect(result.created.map(({ event }) => feedIdOf(event))).toEqual(['pga-2026-a']);
    expect(result.skipped).toEqual([
      { externalId: 'pga-2026-past', name: 'Winter Open', reason: 'ALREADY_STARTED' },
      { externalId: 'pga-2026-now', name: 'Noon Open', reason: 'ALREADY_STARTED' },
    ]);
  });

  it('judges a start by the first game its slots hold, creating an event for a slate begun long before its slots\' games (#2012)', async () => {
    const { store, service, sportLeague } = setup();
    store.addSyncSlot(sportLeague, post(1));
    const seasonLong = {
      ...providerEvent('ncaaf-2026-cfp', 'College Football Playoff', null, new Date('2026-01-03T18:00:00.000Z'), endAtOf(slate[0])),
      providerSlots: [
        playOf(reg(1), new Date('2026-01-03T18:00:00.000Z'), new Date('2026-01-03T18:00:00.000Z')),
        playOf(post(1), slate[0].startDate, endAtOf(slate[0])),
      ],
    };

    const result = await service.importProviderSeason(importOf(sportLeague, [seasonLong]));

    expect(result.skipped).toEqual([]);
    expect(result.created[0].event).toEqual(expect.objectContaining({ startDate: slate[0].startDate }));
  });

  it('places a game with no code in the window that holds it, confirms a tentative window and dates its slot only by a game between two seeds on the event\'s field, and says which date-window slots still need dates (#2012)', async () => {
    const { store, service, sportLeague } = setup();
    const kickoff = slate[0].startDate;
    const window = (status: SlotWindowStatus) => ({ startsAt: new Date(kickoff.getTime() - 60_000), endsAt: new Date(kickoff.getTime() + 60_000), status });
    const firstRound = store.addWindowSlot(sportLeague, 'ROUND_OF_16', window(SlotWindowStatus.TENTATIVE));
    const final = store.addWindowSlot(sportLeague, 'FINAL', null);
    const checks = (firstRoundNeedsDates: boolean) => [{ seasonSlotId: firstRound, failing: firstRoundNeedsDates }, { seasonSlotId: final, failing: true }];
    const playoffOf = (...teams: string[][]) => ({
      ...providerEvent('ncaaf-2026-cfp', 'College Football Playoff', null, kickoff, kickoff),
      providerSlots: teams.map((pair) => ({ place: null, startsAt: kickoff, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: kickoff, endsAtPrecision: StartPrecision.DATE_TIME, teams: pair })),
    });
    const slotOf = () => store.seasonSlots.find((slot) => slot.id === firstRound);

    // Made before its seeds are placed: on the slot, but no game is the event's own yet.
    const made = await service.importProviderSeason(importOf(sportLeague, [playoffOf(['1', '2'])]));
    expect(made.created).toHaveLength(1);
    expect(store.slotWindows.get(firstRound)?.status).toBe(SlotWindowStatus.TENTATIVE);
    expect(slotOf()?.startsAt).toBeNull();
    expect(made.slotsNeedingDates).toEqual(checks(true));

    // Seeds placed: another bowl in the window, between unseeded schools, still confirms nothing.
    const eventId = made.created[0].event.id;
    for (const feedId of ['1', '2']) store.addToField(eventId, store.addParticipant(sportLeague.sportId, `Seed ${feedId}`, { externalId: feedId }).id);
    store.addParticipant(sportLeague.sportId, 'Unseeded', { externalId: '9' });
    const bowl = await service.importProviderSeason(importOf(sportLeague, [playoffOf(['9', '8'])]));
    expect(store.slotWindows.get(firstRound)?.status).toBe(SlotWindowStatus.TENTATIVE);
    expect(bowl.slotsNeedingDates).toEqual(checks(true));

    // The game between the two seeds confirms the window and dates the slot.
    const seeded = await service.importProviderSeason(importOf(sportLeague, [playoffOf(['9', '8'], ['1', '2'])]));
    expect(store.slotWindows.get(firstRound)?.status).toBe(SlotWindowStatus.CONFIRMED);
    expect(slotOf()?.startsAt).toEqual(kickoff);
    expect(seeded.slotsNeedingDates).toEqual(checks(false));
  });

  it('makes no event that crosses competitions: a slate reaching the bowls and the CFP makes the CFP event on the CFP slot alone, and the bowls an event of their own, named for their competition, only once their games are confirmed, while the linked CFP event never takes the bowls slot (#2154, #2349)', async () => {
    const { store, service, sportLeague } = setup();
    const kickoff = slate[0].startDate;
    const around = { startsAt: new Date(kickoff.getTime() - 60_000), endsAt: new Date(kickoff.getTime() + 60_000), status: SlotWindowStatus.CONFIRMED };
    const firstRound = store.addWindowSlot(sportLeague, 'ROUND_OF_16', around);
    const bowls = store.addWindowSlot(sportLeague, 'BOWLS', { ...around, endsAt: new Date(kickoff.getTime() + 86_400_000) });
    store.restOfPhaseSlotIds.add(bowls);
    store.slotCompetitions.set(bowls, 'bowls-competition');
    store.competitionNames.set('bowls-competition', 'Bowl Games');
    store.slotCompetitions.set(firstRound, 'cfp-competition');
    for (const competition of ['bowls-competition', 'cfp-competition']) store.competitionGroupings.set(competition, EventGrouping.ONE_EVENT);
    const seasonOf = (...teams: string[][]) => ({
      ...providerEvent('ncaaf-2026', 'College Football Playoff', null, kickoff, kickoff),
      providerSlots: teams.map((pair, index) => ({ place: null, startsAt: new Date(kickoff.getTime() + index * 3_600_000), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(kickoff.getTime() + index * 3_600_000), endsAtPrecision: StartPrecision.DATE_TIME, teams: pair, gameIds: [`game-${index}`] })),
    });

    const made = await service.importProviderSeason(importOf(sportLeague, [seasonOf(['1', '2'], ['8', '9'])]));

    // Nothing is confirmed on the bowls, so their window places no game and makes no event.
    expect(made.created.map(({ event, slots }) => [event.name, slots.map((slot) => slot.id)])).toEqual([['College Football Playoff', [firstRound]]]);
    expect(made.unplaced).toHaveLength(2);
    store.placedGameIds.set(bowls, ['game-0', 'game-1']);
    const again = await service.importProviderSeason(importOf(sportLeague, [seasonOf(['1', '2'], ['8', '9'])]));
    expect(store.seasonSlots.find((slot) => slot.id === bowls)).toEqual(expect.objectContaining({ startsAt: kickoff, endsAt: new Date(kickoff.getTime() + 3_600_000) }));
    expect(again.created.map(({ event, slots }) => [event.name, slots.map((slot) => slot.id)])).toEqual([['Bowl Games', [bowls]]]);
    const cfpEventId = made.created[0].event.id;
    expect(store.slotsByEvent.get(cfpEventId)?.map((slot) => slot.id)).toEqual([firstRound]);
    // The sync that keeps events current keeps the bowls event's name, and the CFP its own.
    expect([...again.eventNames.values()]).toEqual([{ name: 'Bowl Games' }]);
  });

  it('gives a linked event that holds no slot yet to the playoff its slate reaches, not to the rest of the phase, though a confirmed bowl kicks off first (#2154, #2349)', async () => {
    const { store, service, sportLeague } = setup();
    const kickoff = slate[0].startDate;
    const later = new Date(kickoff.getTime() + 3_600_000);
    const firstRound = store.addWindowSlot(sportLeague, 'ROUND_OF_16', { startsAt: new Date(later.getTime() - 60_000), endsAt: new Date(later.getTime() + 60_000), status: SlotWindowStatus.CONFIRMED });
    const bowls = store.addWindowSlot(sportLeague, 'BOWLS', { startsAt: new Date(kickoff.getTime() - 60_000), endsAt: new Date(kickoff.getTime() + 86_400_000), status: SlotWindowStatus.CONFIRMED });
    store.restOfPhaseSlotIds.add(bowls);
    store.slotCompetitions.set(bowls, 'bowls-competition');
    store.placedGameIds.set(bowls, ['bowl']);
    const linked = store.addEvent({ sportLeagueId: sportLeague.id, providerRef: { providerCode: FEED, externalId: 'ncaaf-2026' } });
    const season = {
      ...providerEvent('ncaaf-2026', 'College football 2026 season', null, kickoff, later),
      providerSlots: [
        { place: null, startsAt: kickoff, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: kickoff, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['8', '9'], gameIds: ['bowl'] },
        { place: null, startsAt: later, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: later, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['1', '2'], gameIds: ['quarterfinal'] },
      ],
    };

    const result = await service.importProviderSeason(importOf(sportLeague, [season]));

    expect(store.slotsByEvent.get(linked.id)?.map((slot) => slot.id)).toEqual([firstRound]);
    expect(result.created.map(({ slots }) => slots.map((slot) => slot.id))).toEqual([[bowls]]);
  });

  it('writes no placement of its own and never moves a confirmed game: a quarterfinal confirmed on the bowls stays there once its seeds are on the CFP field, and is reported (#2349)', async () => {
    const { store, service, sportLeague } = setup();
    const kickoff = slate[0].startDate;
    const around = { startsAt: new Date(kickoff.getTime() - 60_000), endsAt: new Date(kickoff.getTime() + 60_000), status: SlotWindowStatus.CONFIRMED };
    const firstRound = store.addWindowSlot(sportLeague, 'ROUND_OF_16', around);
    const bowls = store.addWindowSlot(sportLeague, 'BOWLS', { ...around, endsAt: new Date(kickoff.getTime() + 86_400_000) });
    store.restOfPhaseSlotIds.add(bowls);
    store.slotCompetitions.set(bowls, 'bowls-competition');
    store.placedGameIds.set(bowls, ['bowl']);
    const season = {
      ...providerEvent('ncaaf-2026', 'College football 2026 season', null, kickoff, kickoff),
      providerSlots: [
        { place: null, startsAt: kickoff, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: kickoff, endsAtPrecision: StartPrecision.DATE_TIME, teams: ['1', '2'], gameIds: ['quarterfinal'] },
        { place: null, startsAt: new Date(kickoff.getTime() + 3_600_000), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(kickoff.getTime() + 3_600_000), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['8', '9'], gameIds: ['bowl'] },
      ],
    };

    const made = await service.importProviderSeason(importOf(sportLeague, [season]));
    // The quarterfinal's seeds are not placed and no one confirmed it: it waits, unplaced.
    expect(Object.fromEntries(store.placedGameIds)).toEqual({ [bowls]: ['bowl'] });
    expect(made.unplaced.flatMap((game) => game.gameIds)).toEqual(['quarterfinal']);

    store.placedGameIds.set(bowls, ['bowl', 'quarterfinal']);
    const cfp = expectDefined(made.created.find(({ slots }) => slots.some((slot) => slot.id === firstRound))).event.id;
    for (const feedId of ['1', '2']) store.addToField(cfp, store.addParticipant(sportLeague.sportId, `Seed ${feedId}`, { externalId: feedId }).id);
    const seated = await service.importProviderSeason(importOf(sportLeague, [season]));

    expect(Object.fromEntries(store.placedGameIds)).toEqual({ [bowls]: ['bowl', 'quarterfinal'] });
    expect(seated.conflicted.flatMap((game) => game.gameIds)).toEqual(['quarterfinal']);
  });

  it('names no slot needing dates for a Season with no slot placed by date window', async () => {
    const { store, service, sportLeague } = setup();
    slotsFor(store, sportLeague, slate);

    expect((await service.importProviderSeason(importOf(sportLeague, slate))).slotsNeedingDates).toBeNull();
  });

  it('says of each conference slot whether its conference has no team in the Season, none once each has teams, and null for a Season with no conference slot', async () => {
    const { store, service, sportLeague } = setup();
    const [east, west] = slotsFor(store, sportLeague, slate.slice(0, 2));
    const keys = (await service.importProviderSeason(importOf(sportLeague, slate))).slotsWithoutConferenceTeams;
    expect(keys).toBeNull();

    store.slotConferenceTeams.set(expectDefined(east), new Set(['1', '2']));
    store.slotConferenceTeams.set(expectDefined(west), new Set());
    const missing = (await service.importProviderSeason(importOf(sportLeague, slate))).slotsWithoutConferenceTeams;
    store.slotConferenceTeams.set(expectDefined(west), new Set(['3']));
    const filled = (await service.importProviderSeason(importOf(sportLeague, slate))).slotsWithoutConferenceTeams;

    expect(missing).toEqual([{ seasonSlotId: east, failing: false }, { seasonSlotId: west, failing: true }]);
    expect(filled).toEqual([{ seasonSlotId: east, failing: false }, { seasonSlotId: west, failing: false }]);
  });

  it('reports a started provider event that is already linked as already linked, so the linked event keeps updating', async () => {
    const { store, service, sportLeague } = setup();
    store.addEvent({ sportLeagueId: sportLeague.id, providerRef: { providerCode: FEED, externalId: 'pga-2026-past' } });
    const past = providerEvent('pga-2026-past', 'Winter Open', null, new Date('2026-01-08T12:00:00.000Z'), null);

    const result = await service.importProviderSeason(importOf(sportLeague, [past]));

    expect(result.created).toEqual([]);
    expect(result.skipped).toEqual([{ externalId: 'pga-2026-past', name: 'Winter Open', reason: 'ALREADY_LINKED' }]);
  });
});

// #2011: an open phase's tournaments match their Season slot by name the first time, then by code.
describe('SportEventService.importProviderSeason by tournament name', () => {
  const masters = providerEvent('17', 'Masters Tournament 2027', 'Augusta National', new Date('2026-04-09T12:00:00.000Z'), new Date('2026-04-12T23:00:00.000Z'));

  it('creates the Season slot of the one definition the tournament\'s name matches, links it to the tournament\'s code, and puts the new event on it', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    store.slotNamePatterns.push({ slotDefinitionId: 'masters', pattern: 'masters tournament' });
    store.templateCoveredDefinitionIds.add('masters');

    const result = await service.importProviderSeason(importOf(sportLeague, [masters]));

    const created = store.seasonSlots.filter((slot) => slot.slotDefinitionId === 'masters');
    expect(created).toHaveLength(1);
    expect(store.slotLinks.get(created[0].id)).toBe('17');
    expect(result.unmatched).toEqual([]);
    expect(result.unplacedNames).toEqual([]);
    const eventId = result.created[0].event.id;
    expect(expectDefined((await sportEvents.findSlots([eventId])).get(eventId)).map((slot) => slot.id)).toEqual([created[0].id]);
  });

  it('matches a linked tournament by its code on the next sync even after its name changed, creating no second slot', async () => {
    const { store, service, sportLeague } = setup();
    store.slotNamePatterns.push({ slotDefinitionId: 'masters', pattern: 'masters tournament' });
    store.templateCoveredDefinitionIds.add('masters');
    await service.importProviderSeason(importOf(sportLeague, [masters]));

    const renamed = await service.importProviderSeason(importOf(sportLeague, [{ ...masters, name: 'The Masters presented by Someone' }]));

    expect(store.seasonSlots.filter((slot) => slot.slotDefinitionId === 'masters')).toHaveLength(1);
    expect(renamed.unplacedNames).toEqual([]);
    expect(renamed.skipped).toEqual([{ externalId: '17', name: 'The Masters presented by Someone', reason: 'ALREADY_LINKED' }]);
  });

  it('places nothing for a name no pattern matches, and reports it once by its normalized name rather than as an unmapped code', async () => {
    const { store, service, sportLeague } = setup();
    store.slotNamePatterns.push({ slotDefinitionId: 'masters', pattern: 'masters tournament' });

    const result = await service.importProviderSeason(importOf(sportLeague, [
      providerEvent('40', 'The New Open 2027', null, new Date('2026-05-01T12:00:00.000Z'), null),
      providerEvent('41', 'The New Open', null, new Date('2027-05-01T12:00:00.000Z'), null),
    ]));

    expect(result.created).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(result.unplacedNames).toEqual([{ normalizedName: 'the new open', name: 'The New Open 2027', reason: 'UNMATCHED' }]);
    expect(store.seasonSlots.filter((slot) => !slot.isTestData)).toEqual([]);
  });

  it('reports a name the patterns of two definitions match as ambiguous, and links it to neither', async () => {
    const { store, service, sportLeague } = setup();
    store.slotNamePatterns.push({ slotDefinitionId: 'twin-a', pattern: 'twin championship' }, { slotDefinitionId: 'twin-b', pattern: 'twin championship' });

    const result = await service.importProviderSeason(importOf(sportLeague, [providerEvent('50', 'Twin Championship', null, new Date('2026-05-01T12:00:00.000Z'), null)]));

    expect(result.unplacedNames).toEqual([{ normalizedName: 'twin championship', name: 'Twin Championship', reason: 'AMBIGUOUS' }]);
    expect(store.slotLinks.size).toBe(0);
  });

  it('reports a name whose matched slot has no phase in the Season, creating no slot and raising no unmapped code, rather than dropping it', async () => {
    const { store, service, sportLeague } = setup();
    store.slotNamePatterns.push({ slotDefinitionId: 'masters', pattern: 'masters tournament' });
    store.templateCoveredDefinitionIds.add('masters');
    store.definitionsWithoutSeasonPhase.add('masters');

    const result = await service.importProviderSeason(importOf(sportLeague, [masters]));

    expect(result.unplacedNames).toEqual([{ normalizedName: 'masters tournament', name: 'Masters Tournament 2027', reason: 'SEASON_COMPETITION_MISSING' }]);
    expect(result.created).toEqual([]);
    expect(result.unmatched).toEqual([]);
    expect(store.seasonSlots.filter((slot) => slot.slotDefinitionId === 'masters')).toEqual([]);
  });

  it('matches by name only in a league with NAME_PATTERN mappings: elsewhere a code no mapping includes is an unmapped code', async () => {
    const { service, sportLeague } = setup();

    const result = await service.importProviderSeason(importOf(sportLeague, [masters]));

    expect(result.unmatched).toEqual([{ place: vendor('17'), eventName: 'Masters Tournament 2027' }]);
    expect(result.unplacedNames).toEqual([]);
  });
});

describe('SportEventService.findCoveredEventsUnlisted (#2431)', () => {
  const covered = (externalId: string, startDate: Date, status: SportEventStatus = SportEventStatus.SCHEDULED) => ({ sportEventId: `event-${externalId}`, name: `Open ${externalId}`, externalId, startDate, status });

  it('answers each covered event whose id the feed\'s slate no longer lists, started once under way or past its start, and never one the slate lists', async () => {
    const { service, store } = setup();
    const seasonId = 'season-2026';
    const later = new Date(NOW.getTime() + 86_400_000);
    store.coveredAtProvider.set(seasonId, [
      covered('listed', later),
      covered('dropped', later),
      covered('dropped-past-start', new Date(NOW.getTime() - 1)),
      covered('dropped-under-way', later, SportEventStatus.IN_PROGRESS),
    ]);

    const unlisted = await service.findCoveredEventsUnlisted({
      sportLeagueSeasonId: seasonId,
      sportLeagueProviderMappingId: 'mapping',
      providerEvents: [providerEvent('listed', 'Listed', null, later, null)],
    });

    expect(unlisted).toEqual([
      { sportEventId: 'event-dropped', externalId: 'dropped', started: false },
      { sportEventId: 'event-dropped-past-start', externalId: 'dropped-past-start', started: true },
      { sportEventId: 'event-dropped-under-way', externalId: 'dropped-under-way', started: true },
    ]);
  });

  it('counts a covered event the feed called off before its start as started, by the one event-started rule', async () => {
    const { service, store } = setup();
    const later = new Date(NOW.getTime() + 86_400_000);
    store.coveredAtProvider.set('season', [covered('called-off', later, SportEventStatus.CANCELLED)]);

    const unlisted = await service.findCoveredEventsUnlisted({ sportLeagueSeasonId: 'season', sportLeagueProviderMappingId: 'mapping', providerEvents: [] });

    expect(unlisted).toEqual([{ sportEventId: 'event-called-off', externalId: 'called-off', started: true }]);
  });

  it('compares only the slate\'s ids that name one of our events: a Season slate\'s id lists no event, so a covered event is unlisted beside it', async () => {
    const { service, store } = setup();
    const later = new Date(NOW.getTime() + 86_400_000);
    store.coveredAtProvider.set('season', [covered('week-1', later)]);

    const unlisted = await service.findCoveredEventsUnlisted({
      sportLeagueSeasonId: 'season',
      sportLeagueProviderMappingId: 'mapping',
      providerEvents: [providerEvent('week-1', 'Slate', null, later, null, ProviderEventIdKind.SEASON_SLATE)],
    });

    expect(unlisted.map((event) => event.externalId)).toEqual(['week-1']);
  });
});

describe('SportEventService.keepProviderEventsCurrent (#1727)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const listed = providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date('2026-03-05T12:00:00.000Z'), new Date('2026-03-08T23:00:00.000Z'));
  const listedEnd = expectDefined(endAtOf(listed));

  async function linkedEvent(status?: SportEventStatus, sportName?: Sport, notice?: SportEventChangedNotice) {
    const built = setup(sportName, notice);
    slotsFor(built.store, built.sportLeague, [listed]);
    const { created } = await built.service.importProviderSeason(importOf(built.sportLeague, [listed]));
    const { event } = created[0];
    if (status) await moveEventStatus(built.store.sportEventRepo(), event.id, status);
    return { ...built, eventId: event.id };
  }

  it('writes a released event\'s new provider venue and dates but holds a root admin\'s correction of its name out of the feed, moving its rounds and telling its leagues of the moved start, though its dates come from its slots', async () => {
    const notice = recordingSportEventChangedNotice();
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent(SportEventStatus.SCHEDULED, Sport.GOLF, notice);
    await service.updateEvent(eventId, { name: 'Admin Renamed Open' }, ADMIN_EDIT);
    const moved = providerEvent('pga-2026-a', 'Alpha Invitational', 'B Links', new Date(listed.startDate.getTime() + 7 * DAY), new Date(listedEnd.getTime() + 7 * DAY));
    await service.importProviderSeason(importOf(sportLeague, [moved]));

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [moved] });

    // Each change carries the details as they were and as written, the events sync's change row (#3283).
    expect(changes).toEqual([{
      sportEventId: eventId, externalId: 'pga-2026-a', name: 'Admin Renamed Open', changed: ['venue', 'startDate', 'end'], membersToldRecently: false,
      before: { venue: 'A Links', startDate: listed.startDate, end: timedEnd(listedEnd) },
      after: { venue: 'B Links', startDate: moved.startDate, end: moved.end },
    }]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ name: 'Admin Renamed Open', venue: 'B Links', startDate: moved.startDate, endDate: endAtOf(moved) }));
    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith(eventId, { kind: 'RESCHEDULED' });
  });

  it('moves a start the feed moved again inside the gap after members were told, but tells nobody and says so; it asks only of the events whose start moved (#1735)', async () => {
    const notice = recordingSportEventChangedNotice();
    const { service, sportLeague, sportEvents, eventId, toldRecently } = await linkedEvent(SportEventStatus.SCHEDULED, Sport.GOLF, notice);
    toldRecently.mockResolvedValue(new Set([eventId]));
    const moved = providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date(listed.startDate.getTime() + DAY), new Date(listedEnd.getTime() + DAY));
    await service.importProviderSeason(importOf(sportLeague, [moved]));

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [moved] });

    expect(changes).toEqual([expect.objectContaining({ sportEventId: eventId, externalId: 'pga-2026-a', changed: ['startDate', 'end'], membersToldRecently: true })]);
    expect(toldRecently).toHaveBeenCalledTimes(1);
    expect(toldRecently).toHaveBeenCalledWith([eventId]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ startDate: moved.startDate, endDate: endAtOf(moved) }));
    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
  });

  describe('a round count its feed states for an event it already made (#3653)', () => {
    const restated = (rounds: number) => ({ ...listed, rounds });
    /** The event's one Season slot, of the field slot definition its rounds were made in, as the read of its slots gives it. */
    const onItsSlot = (store: InMemorySportEvents, sportLeague: SportLeague, eventId: string) => {
      store.addTestSlot(sportLeague, listed.startDate, { isTestData: false, slotDefinitionId: 'test-field-slot-definition', endsAt: listedEnd });
      store.slotsByEvent.set(eventId, [expectDefined(store.seasonSlots.at(-1))]);
    };
    const roundsOf = async (store: InMemorySportEvents, eventId: string) => (await store.roundRepo().findBySportEvent(eventId)).map((round) => [round.roundNumber, round.scheduledDate.toISOString()]);

    it('adds the rounds its feed now states to an event not yet started, numbered on and dated a day apart as its rounds were made, and says so', async () => {
      const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
      onItsSlot(store, sportLeague, eventId);

      const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(5)] });

      expect(roundCounts).toEqual([{ sportEventId: eventId, externalId: 'pga-2026-a', name: 'Alpha Open', outcome: 'ADDED', stated: 5, held: 4 }]);
      expect((await roundsOf(store, eventId)).at(-1)).toEqual([5, new Date(listed.startDate.getTime() + 4 * DAY).toISOString()]);
      expect(await roundsOf(store, eventId)).toHaveLength(5);
    });

    it('keeps every round of an event its feed now gives fewer, calling it a mismatch, never removing one', async () => {
      const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
      onItsSlot(store, sportLeague, eventId);

      const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(3)] });

      expect(roundCounts).toEqual([expect.objectContaining({ sportEventId: eventId, outcome: 'MISMATCH', stated: 3, held: 4 })]);
      expect(await roundsOf(store, eventId)).toHaveLength(4);
    });

    it('decides again under the event\'s lock, so an event that started between the read and the lock takes no round and is called a mismatch', async () => {
      const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
      onItsSlot(store, sportLeague, eventId);
      // The event starts while the sync waits for its lock.
      const lockEach = jest.spyOn(UNCONTENDED_SCOPE_LOCKS.scopeLocks, 'lockEach').mockImplementationOnce(async () => {
        await moveEventStatus(store.sportEventRepo(), eventId, SportEventStatus.IN_PROGRESS);
      });

      const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(5)] });
      lockEach.mockRestore();

      expect(roundCounts).toEqual([expect.objectContaining({ sportEventId: eventId, outcome: 'MISMATCH', stated: 5, held: 4 })]);
      expect(await roundsOf(store, eventId)).toHaveLength(4);
    });

    describe('set against the rounds not called off (#3679)', () => {
      /** Round `roundNumber`'s one Game, called off. */
      const callOff = (store: InMemorySportEvents, eventId: string, roundNumber: number) => {
        store.matchRows.push(legacyMatch({ id: `called-off-${roundNumber}`, sportEventId: eventId, roundNumber, status: MatchStatus.CANCELLED }));
      };

      it('agrees with a feed that states one round fewer once that round is called off, keeping every round', async () => {
        const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.IN_PROGRESS);
        onItsSlot(store, sportLeague, eventId);
        callOff(store, eventId, 4);

        const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(3)] });

        expect(roundCounts).toEqual([expect.objectContaining({ sportEventId: eventId, outcome: 'AGREES', stated: 3, held: 3 })]);
        expect(await roundsOf(store, eventId)).toHaveLength(4);
      });

      it('calls a count equal to every round a mismatch once one is called off, since the called-off round counts for nobody', async () => {
        const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.IN_PROGRESS);
        onItsSlot(store, sportLeague, eventId);
        callOff(store, eventId, 2);

        const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(4)] });

        expect(roundCounts).toEqual([expect.objectContaining({ sportEventId: eventId, outcome: 'MISMATCH', stated: 4, held: 3 })]);
      });

      it('adds no round to an event not yet started that has a round called off, calling the larger count a mismatch', async () => {
        const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
        onItsSlot(store, sportLeague, eventId);
        callOff(store, eventId, 4);

        const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(5)] });

        expect(roundCounts).toEqual([expect.objectContaining({ sportEventId: eventId, outcome: 'MISMATCH', stated: 5, held: 3 })]);
        expect(await roundsOf(store, eventId)).toHaveLength(4);
      });
    });

    it('adds no round to an event that has started, calling the larger count a mismatch', async () => {
      const { service, store, sportLeague, eventId } = await linkedEvent(SportEventStatus.IN_PROGRESS);
      onItsSlot(store, sportLeague, eventId);

      const { roundCounts } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [restated(5)] });

      expect(roundCounts).toEqual([expect.objectContaining({ sportEventId: eventId, outcome: 'MISMATCH', stated: 5, held: 4 })]);
      expect(await roundsOf(store, eventId)).toHaveLength(4);
    });
  });

  it('names an event whose held-back start the feed left where it was, telling nobody itself; its job tells members once, from the start they were last told (#1735, #3150)', async () => {
    const notice = recordingSportEventChangedNotice();
    const { service, store, sportLeague, eventId, lastToldStarts } = await linkedEvent(SportEventStatus.SCHEDULED, Sport.GOLF, notice);
    const told = new Date(listed.startDate.getTime() - DAY);
    lastToldStarts.mockResolvedValue(new Map([[eventId, told]]));

    const kept = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [listed] });

    expect(kept).toEqual({ changes: [], unchanged: [{ sportEventId: eventId, externalId: 'pga-2026-a', name: 'Alpha Open' }], settledStartEventIds: [eventId], roundCounts: [{ sportEventId: eventId, externalId: 'pga-2026-a', name: 'Alpha Open', outcome: 'AGREES', stated: 4, held: 4 }] });
    expect(lastToldStarts).toHaveBeenCalledWith([eventId]);
    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
    // The job answers the change email's job (#3152); the runner writes it with the outcome.
    const answer = await service.tellSettledStart(eventId);
    await expect(endOfAnswer(answer)).resolves.toEqual({ changedCount: 1 });
    expect(notice.sportEventChangedJobs).toHaveBeenCalledTimes(1);
    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith(eventId, { kind: 'RESCHEDULED' });
    expect(jobsOfAnswer(answer).filter((job) => job.type === BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS)).toHaveLength(1);
    expect(noticeJobs(store)).toEqual([]);
  });

  it('reads the told starts of every listed event in one read and tells none of them in the sync, however many held-back starts settled, naming each for its own job (#3150)', async () => {
    const notice = recordingSportEventChangedNotice();
    const built = setup(Sport.GOLF, notice);
    const feed = ['a', 'b', 'c'].map((code, index) => providerEvent(`pga-2026-${code}`, `${code} Open`, 'A Links', new Date(listed.startDate.getTime() + index * 7 * DAY), new Date(listedEnd.getTime() + index * 7 * DAY)));
    slotsFor(built.store, built.sportLeague, feed);
    const { created } = await built.service.importProviderSeason(importOf(built.sportLeague, feed));
    const eventIds = created.map(({ event }) => event.id);
    for (const eventId of eventIds) await moveEventStatus(built.store.sportEventRepo(), eventId, SportEventStatus.SCHEDULED);
    built.lastToldStarts.mockResolvedValue(new Map(eventIds.map((eventId) => [eventId, new Date(listed.startDate.getTime() - DAY)])));
    const update = jest.spyOn(built.sportEvents, 'edit');

    const kept = await built.service.keepProviderEventsCurrent({ sportLeagueId: built.sportLeague.id, providerCode: FEED, providerEvents: feed });

    expect(new Set(kept.settledStartEventIds)).toEqual(new Set(eventIds));
    expect(built.lastToldStarts).toHaveBeenCalledTimes(1);
    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('names no event whose start members were told, or were never told of a move, and asks nothing of one the feed moved this run (#1735)', async () => {
    const notice = recordingSportEventChangedNotice();
    const { service, sportLeague, eventId, lastToldStarts } = await linkedEvent(SportEventStatus.SCHEDULED, Sport.GOLF, notice);
    lastToldStarts.mockResolvedValueOnce(new Map([[eventId, listed.startDate]])).mockResolvedValueOnce(new Map());

    const toldItsStart = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [listed] });
    const neverTold = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [listed] });
    lastToldStarts.mockClear();
    const moved = providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date(listed.startDate.getTime() + DAY), new Date(listedEnd.getTime() + DAY));
    await service.importProviderSeason(importOf(sportLeague, [moved]));
    const movedNow = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [moved] });

    expect([toldItsStart.settledStartEventIds, neverTold.settledStartEventIds, movedNow.settledStartEventIds]).toEqual([[], [], []]);
    expect(lastToldStarts).not.toHaveBeenCalled();
    expect(notice.sportEventChangedJobs.mock.calls.map(([, change]) => change)).toEqual([{ kind: 'RESCHEDULED' }]);
  });

  it('tells nothing from a settled start\'s job, and leaves no row, when members were since told the start, were never told of a move, or the event is gone (#3150)', async () => {
    const notice = recordingSportEventChangedNotice();
    const { service, eventId, lastToldStarts } = await linkedEvent(SportEventStatus.SCHEDULED, Sport.GOLF, notice);
    lastToldStarts.mockResolvedValueOnce(new Map([[eventId, listed.startDate]])).mockResolvedValueOnce(new Map());

    const answers = [await service.tellSettledStart(eventId), await service.tellSettledStart(eventId), await service.tellSettledStart('no-such-event')];

    expect(answers).toEqual([DISCARD_BACKGROUND_JOB, DISCARD_BACKGROUND_JOB, DISCARD_BACKGROUND_JOB]);
    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
  });

  it('asks about no event whose start the feed left where it was (#1735)', async () => {
    const { service, sportLeague, toldRecently } = await linkedEvent(SportEventStatus.SCHEDULED);

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [{ ...listed, venue: 'B Links' }] });

    expect(changes.map((change) => [change.changed, change.membersToldRecently])).toEqual([[['venue'], false]]);
    expect(toldRecently).toHaveBeenCalledWith([]);
  });

  it('writes the format the feed names over a released event\'s, and keeps it when a later feed names none (#2430)', async () => {
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);

    const { changes: named } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [{ ...listed, format: CompetitionFormat.TEAM_SCORE }] });
    const { changes: silent } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [listed] });

    expect(named.map((change) => change.changed)).toEqual([['format']]);
    expect(silent).toEqual([]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ format: CompetitionFormat.TEAM_SCORE }));
  });

  it('keeps the name of an event its competition names, writing the provider\'s slate name over it never, though it still takes the provider\'s venue (#2154)', async () => {
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
    await sportEvents.edit(eventId, { name: 'Bowl Games' });
    const renamed = { ...listed, name: 'College football 2026 season', venue: 'B Links' };

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [renamed], eventNames: new Map([[eventId, { name: 'Bowl Games' }]]) });

    expect(changes.map((change) => change.changed)).toEqual([['venue']]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ name: 'Bowl Games', venue: 'B Links' }));
  });

  it('changes only the name, venue and end of an event under way, never the start that already happened', async () => {
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent(SportEventStatus.IN_PROGRESS);
    const delayed = providerEvent('pga-2026-a', 'Alpha Open', 'Rain Links', new Date(listed.startDate.getTime() + DAY), new Date(listedEnd.getTime() + DAY));
    await service.importProviderSeason(importOf(sportLeague, [delayed]));

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [delayed] });

    expect(changes.map((change) => change.changed)).toEqual([['venue', 'end']]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ venue: 'Rain Links', startDate: listed.startDate, endDate: endAtOf(delayed) }));
  });

  it('keeps a slotted event\'s dates on its slots\' when the provider event\'s own dates differ, so they are worked out one way', async () => {
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
    const before = await sportEvents.findById(eventId);

    const { changes } = await service.keepProviderEventsCurrent({
      sportLeagueId: sportLeague.id,
      providerCode: FEED,
      providerEvents: [{ ...listed, startDate: new Date(listed.startDate.getTime() - DAY), end: timedEnd(new Date(listedEnd.getTime() + DAY)) }],
    });

    expect(changes).toEqual([]);
    expect(await sportEvents.findById(eventId)).toEqual(before);
  });

  it('moves a slotted event\'s dates with its slots on a later sync, after the import gave the slots the games\' new dates', async () => {
    const { store, service, sportLeague, sportEvents, eventId } = await linkedEvent(SportEventStatus.SCHEDULED);
    const rescheduled = providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date(listed.startDate.getTime() + 2 * DAY), new Date(listedEnd.getTime() + 3 * DAY));
    await service.importProviderSeason(importOf(sportLeague, [rescheduled]));

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [{ ...rescheduled, end: null }] });

    expect(changes.map((change) => change.changed)).toEqual([['startDate', 'end']]);
    const slot = expectDefined(store.seasonSlots.find((each) => each.startsAt?.getTime() === rescheduled.startDate.getTime()));
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ startDate: slot.startsAt, endDate: slot.endsAt }));
  });

  it.each([SportEventStatus.COMPLETED, SportEventStatus.CANCELLED])('leaves a %s event exactly as it is, whatever the provider now says', async (status) => {
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent(status);
    const before = await sportEvents.findById(eventId);

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [{ ...listed, name: 'Renamed', startDate: new Date(listed.startDate.getTime() + DAY) }] });

    expect(changes).toEqual([]);
    expect(await sportEvents.findById(eventId)).toEqual(before);
  });

  it('keeps the venue and end when the provider stops sending them, and changes nothing when the details still match', async () => {
    const { service, sportLeague, sportEvents, eventId } = await linkedEvent();

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [{ ...listed, venue: null, end: null }, { ...listed, externalId: 'not-linked' }] });

    expect(changes).toEqual([]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ venue: 'A Links', endDate: endAtOf(listed) }));
  });

  it('never changes a "Test- " event, which no provider event is linked to, though the provider sends an event of its name (#1850)', async () => {
    const { store, service, sportLeague, sportEvents } = setup();
    const { event: testEvent } = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, listed.startDate)], name: 'Test- Alpha Open' });
    const before = await sportEvents.findById(testEvent.id);

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [{ ...listed, name: 'Test- Alpha Open', startDate: new Date(listed.startDate.getTime() + DAY) }] });

    expect(changes).toEqual([]);
    expect(await sportEvents.findById(testEvent.id)).toEqual(before);
  });

  it('logs an event whose update a domain rule refuses and still keeps the league\'s other events current', async () => {
    const logger = fakeLogger();
    const { store, service, sportLeague, sportEvents } = setup(Sport.GOLF, undefined, undefined, logger);
    const second = providerEvent('pga-2026-b', 'Bravo Classic', 'A Links', new Date('2026-04-09T12:00:00.000Z'), new Date('2026-04-12T23:00:00.000Z'));
    slotsFor(store, sportLeague, [listed, second]);
    const { created } = await service.importProviderSeason(importOf(sportLeague, [listed, second]));
    const [failing, kept] = created.map(({ event }) => event.id);
    const realWrite = sportEvents.writeFacts.bind(sportEvents);
    jest.spyOn(sportEvents, 'writeFacts').mockImplementation(async (write) => {
      if (write.sportEventId === failing) throw new SportEventError('round shift refused', 'ROUND_BEYOND_SCHEDULE', 422);
      return realWrite(write);
    });

    const { changes } = await service.keepProviderEventsCurrent({
      sportLeagueId: sportLeague.id,
      providerCode: FEED,
      providerEvents: [{ ...listed, name: 'Alpha Renamed' }, { ...second, name: 'Bravo Renamed' }],
    });

    expect(changes).toEqual([{ sportEventId: kept, externalId: 'pga-2026-b', name: 'Bravo Classic', changed: ['name'], before: { name: 'Bravo Classic' }, after: { name: 'Bravo Renamed' }, membersToldRecently: false }]);
    expect((await sportEvents.findById(kept))?.name).toBe('Bravo Renamed');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ sportEventId: failing, externalId: 'pga-2026-a', error: 'round shift refused' }),
      'Could not keep a synced event current with its provider',
    );
  });

  it('fails the sync when an event\'s update fails for any reason but a domain rule\'s refusal, carrying on with no other event (#3069)', async () => {
    const { store, service, sportLeague, sportEvents } = setup(Sport.GOLF);
    const second = providerEvent('pga-2026-b', 'Bravo Classic', 'A Links', new Date('2026-04-09T12:00:00.000Z'), new Date('2026-04-12T23:00:00.000Z'));
    slotsFor(store, sportLeague, [listed, second]);
    const { created } = await service.importProviderSeason(importOf(sportLeague, [listed, second]));
    const [failing, other] = created.map(({ event }) => event.id);
    const realWrite = sportEvents.writeFacts.bind(sportEvents);
    jest.spyOn(sportEvents, 'writeFacts').mockImplementation(async (write) => {
      if (write.sportEventId === failing) throw new Error('database unavailable');
      return realWrite(write);
    });

    await expect(service.keepProviderEventsCurrent({
      sportLeagueId: sportLeague.id,
      providerCode: FEED,
      providerEvents: [{ ...listed, name: 'Alpha Renamed' }, { ...second, name: 'Bravo Renamed' }],
    })).rejects.toThrow('database unavailable');
    expect((await sportEvents.findById(expectDefined(other)))?.name).toBe('Bravo Classic');
  });

  it('never touches an event of another sport league linked to the same provider event', async () => {
    const { service, store, sportEvents, eventId } = await linkedEvent();
    const otherLeague = store.addSportLeague(store.sportLeagues[0].sportId, 'Other Tour');

    const { changes } = await service.keepProviderEventsCurrent({ sportLeagueId: otherLeague.id, providerCode: FEED, providerEvents: [{ ...listed, name: 'Renamed' }] });

    expect(changes).toEqual([]);
    expect(await sportEvents.findById(eventId)).toEqual(expect.objectContaining({ name: 'Alpha Open' }));
  });
});

describe('SportEventService.releaseEvent (#431)', () => {
  /**
   * A draft whose field holds `golfers` active golfers, the first `tiered` of them in a tier and
   * the first `priced` of them priced with the Standard profile (all, unless `priced` says).
   * `priced: null` leaves the event with no prices assigned at all.
   */
  async function draftWithField(
    store: InMemorySportEvents,
    golfers: number,
    tiered: number,
    overrides: Parameters<InMemorySportEvents['addEvent']>[0] = {},
    priced: number | null = golfers,
  ) {
    const event = store.addEvent({ status: SportEventStatus.DRAFT, ...overrides });
    await store.addRounds(event.id, [{ roundNumber: 1, scheduledDate: event.startDate }]);
    await store.addTiers(event.id, [{ tierKey: 'tier-1', tierNumber: 1 }]);
    const tierId = store.tierRows[0].id;
    const entries = Array.from({ length: golfers }, (_, index) => store.addToField(event.id, `participant-${index}`));
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), entries.slice(0, tiered).map((entry, index) => ({
      sportEventParticipantId: entry.id,
      sportEventSlotTierId: tierId,
      tierOrderIndex: index + 1,
      source: 'MANUAL',
    })));
    if (priced !== null) {
      await store.valuationRepo().assignSlotPrices({ write: CALCULATED_PRICES,
        slot: store.tierSetSlotOf(event.id),
        pricing: inMemoryStandardPricing(),
        assignments: entries.slice(0, priced).map((entry) => ({ sportEventParticipantId: entry.id, price: 6000, source: 'AUTO_RANKING' })),
      });
    }
    return event;
  }

  it('releases a draft with a loaded, fully tiered field before its start: DRAFT becomes SCHEDULED, and its statuses are derived with the release so it catches up with its slots', async () => {
    const { store, service, derivations } = setup();
    const event = await draftWithField(store, 3, 3);

    const offered = (await service.requireAdminSummaryWithReleaseChecks(event.id)).releaseConsequence;
    const released = await service.releaseEvent(event.id);

    // The release answers what the event's root admin read offered (#3300), and the event lands there.
    expect(released).toEqual({ sportEventId: event.id, consequence: offered });
    expect(released.consequence).toMatchObject({ eventBecomes: SportEventStatus.SCHEDULED, locksTiers: true, locksSeeds: false, undoable: false });
    expect(store.events[0].status).toBe(SportEventStatus.SCHEDULED);
    expect(derivations.calls).toEqual([{ sportEventId: event.id, wrote: [EventWrite.LIFECYCLE_RESUMED] }]);
  });

  it('offers no release consequence on the read exactly when the release is refused, and none once released', async () => {
    const { store, service } = setup();
    const unready = await draftWithField(store, 3, 2);

    expect((await service.requireAdminSummaryWithReleaseChecks(unready.id)).releaseConsequence).toBeNull();
    await expect(service.releaseEvent(unready.id)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_READY', statusCode: 422 });

    const fresh = setup();
    const ready = await draftWithField(fresh.store, 3, 3);
    await fresh.service.releaseEvent(ready.id);
    expect((await fresh.service.requireAdminSummaryWithReleaseChecks(ready.id)).releaseConsequence).toBeUndefined();
  });

  it('refuses a basketball draft whose bracket is not loaded with 422 SPORT_EVENT_NOT_READY, though its field is tiered and priced', async () => {
    const { store, service, sportLeague } = setup(Sport.BASKETBALL);
    const event = await draftWithField(store, 2, 2, { sport: Sport.BASKETBALL, sportLeagueId: sportLeague.id });

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({
      code: 'SPORT_EVENT_NOT_READY',
      statusCode: 422,
      message: expect.stringContaining('its bracket is not loaded'),
    });
    expect(store.events[0].status).toBe(SportEventStatus.DRAFT);
  });

  it('releases a basketball draft once its bracket holds every active team', async () => {
    const { store, service, sportLeague } = setup(Sport.BASKETBALL);
    const event = await draftWithField(store, 2, 2, { sport: Sport.BASKETBALL, sportLeagueId: sportLeague.id });
    const [home, away] = store.field;
    await store.matchRepo().replaceBracket(event.id, [{
      id: 'final', roundNumber: 1, matchNumber: 1,
      sides: [{ sideNumber: 1, sportEventParticipantId: away.id, homeAway: HomeAway.NONE }, { sideNumber: 2, sportEventParticipantId: home.id, homeAway: HomeAway.NONE }],
      isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null, advancesToMatchId: null, advancesToSideNumber: null, loserAdvancesToMatchId: null, loserAdvancesToSideNumber: null, seedGroupId: null, gameOneLock: null,
    }]);

    await expect(service.releaseEvent(event.id)).resolves.toMatchObject({ consequence: { eventBecomes: SportEventStatus.SCHEDULED } });
  });

  it('lists what a draft still needs before release in the refusal\'s words, a bracket sport\'s bracket included, and nothing once it is ready', async () => {
    const { store, service, sportLeague } = setup(Sport.BASKETBALL);
    const unready = await draftWithField(store, 3, 2, { sport: Sport.BASKETBALL, sportLeagueId: sportLeague.id }, null);
    const golf = setup();
    const ready = await draftWithField(golf.store, 3, 3);

    await expect(service.releaseBlockersOf(unready.id)).resolves.toEqual([
      '1 active participant(s) have no tier',
      'its prices have not been assigned',
      expect.stringContaining('its bracket is not loaded'),
    ]);
    await expect(golf.service.releaseBlockersOf(ready.id)).resolves.toEqual([]);
  });

  it('refuses a draft whose field is empty with 422 SPORT_EVENT_NOT_READY, leaving it a draft', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 0, 0);

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_READY', statusCode: 422 });
    expect(store.events[0].status).toBe(SportEventStatus.DRAFT);
  });

  it('refuses a draft with an active golfer in no tier with 422 SPORT_EVENT_NOT_READY', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 3, 2);

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({
      code: 'SPORT_EVENT_NOT_READY',
      message: expect.stringContaining('1 active participant(s) have no tier'),
    });
  });

  it('refuses a draft with a tier no active participant is in with 422 SPORT_EVENT_NOT_READY, naming the empty tier in the sport\'s words', async () => {
    const { store, service } = setup(Sport.AUTO_RACING);
    const event = await draftWithField(store, 3, 3, { sport: Sport.AUTO_RACING });
    await store.addTiers(event.id, [{ tierKey: 'tier-2', tierNumber: 2 }]);

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({
      code: 'SPORT_EVENT_NOT_READY',
      statusCode: 422,
      message: expect.stringContaining('Tier 2 has no drivers'),
    });
    expect(store.events[0].status).toBe(SportEventStatus.DRAFT);
  });

  it('counts a tier holding only a withdrawn participant as empty, so the draft is not released', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 2, 2);
    await store.addTiers(event.id, [{ tierKey: 'tier-2', tierNumber: 2 }]);
    const withdrawn = store.addToField(event.id, 'participant-withdrawn');
    withdrawn.status = SportEventParticipantStatus.WITHDRAWN;
    const tier2Id = store.tierRows.filter((tier) => tier.tierKey === 'tier-2').map((tier) => tier.id)[0];
    await store.valuationRepo().assignTiers(store.tierSetSlotOf(event.id), [{ sportEventParticipantId: withdrawn.id, sportEventSlotTierId: tier2Id, tierOrderIndex: 3 }]);

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({
      code: 'SPORT_EVENT_NOT_READY',
      message: expect.stringContaining('Tier 2 has no golfers'),
    });
  });

  it('refuses a draft whose prices were never assigned with 422 SPORT_EVENT_NOT_READY (#93)', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 3, 3, {}, null);

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({
      code: 'SPORT_EVENT_NOT_READY',
      message: expect.stringContaining('its prices have not been assigned'),
    });
    expect(store.events[0].status).toBe(SportEventStatus.DRAFT);
  });

  it('refuses a draft with an active golfer who has no price with 422 SPORT_EVENT_NOT_READY (#93)', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 3, 3, {}, 2);

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({
      code: 'SPORT_EVENT_NOT_READY',
      message: expect.stringContaining('1 active participant(s) have no price'),
    });
  });

  it('ignores a withdrawn golfer with no tier or price: only active golfers must be tiered and priced', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 2, 2);
    const withdrawn = store.addToField(event.id, 'participant-withdrawn');
    withdrawn.status = SportEventParticipantStatus.WITHDRAWN;

    await expect(service.releaseEvent(event.id)).resolves.toMatchObject({ consequence: { eventBecomes: SportEventStatus.SCHEDULED } });
  });

  it('refuses an event that is already released with 409 SPORT_EVENT_NOT_DRAFT, and an unknown one with 404', async () => {
    const { store, service } = setup();
    const event = await draftWithField(store, 3, 3, { status: SportEventStatus.SCHEDULED });

    await expect(service.releaseEvent(event.id)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_DRAFT', statusCode: 409 });
    await expect(service.releaseEvent('missing')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportEventService — read, update, delete', () => {
  it('lists events with their field, tier and admin counts for a root admin\'s read, zero where there are none', async () => {
    const { store, service } = setup();
    const event = store.addSlottedEvent();
    store.contestsByEvent.set(event.id, 2);
    store.addToField(event.id, 'participant-x');

    const [summary] = await service.listEventsForAdmin({ sportLeagueSeasonId: event.sportLeagueSeasonId });

    expect(summary).toMatchObject({
      participantCount: 1,
      tierCount: 0,
      adminCounts: { untieredParticipantCount: 1, unpricedParticipantCount: 1, emptyTierNumbers: [], contestCount: 2 },
    });
  });

  // #1198 — the admin counts are five more queries per read and count contests across every
  // league, so a member's read runs only the field and tier counts.
  it('lists events for a member with only the field and tier counts, never running the admin counts', async () => {
    const { store, service, sportEvents } = setup();
    const event = store.addEvent();
    store.contestsByEvent.set(event.id, 2);
    store.addToField(event.id, 'participant-x');
    const adminCounts = [
      jest.spyOn(sportEvents, 'countUntieredActiveParticipants'),
      jest.spyOn(sportEvents, 'countUnpricedActiveParticipants'),
      jest.spyOn(sportEvents, 'findEmptyTierNumbers'),
      jest.spyOn(sportEvents, 'countContests'),
    ];

    const [summary] = await service.listReleasedEvents({ sportLeagueSeasonId: event.sportLeagueSeasonId });

    expect(summary).toMatchObject({ participantCount: 1, tierCount: 0, adminCounts: null });
    for (const count of adminCounts) {
      expect(count).not.toHaveBeenCalled();
    }
  });

  it('lists a sport\'s events a contest can be made on, leaving a finished one out: the API decides which', async () => {
    const { store, service } = setup();
    const scheduled = store.addEvent({ status: SportEventStatus.SCHEDULED });
    const live = store.addEvent({ status: SportEventStatus.IN_PROGRESS });
    store.addEvent({ status: SportEventStatus.COMPLETED });

    const listed = await service.listReleasedEvents({ sport: Sport.GOLF });

    expect(listed.map(({ event }) => event.id).sort()).toEqual([scheduled.id, live.id].sort());
  });

  it('gives a member a sport\'s offerable events of sport leagues switched on, and a root admin switched-off leagues\' too, a draft to neither', async () => {
    const { store, service } = setup();
    const sportId = store.sports[0]?.id ?? 'sport-golf';
    const on = store.addSportLeague(sportId, 'Tour On');
    const off = store.addSportLeague(sportId, 'Tour Off');
    off.isActive = false;
    const offered = store.addEvent({ status: SportEventStatus.SCHEDULED, sportLeagueId: on.id });
    const draft = store.addEvent({ status: SportEventStatus.DRAFT, sportLeagueId: on.id });
    const switchedOff = store.addEvent({ status: SportEventStatus.SCHEDULED, sportLeagueId: off.id });

    const forMember = await service.listReleasedEvents({ sport: Sport.GOLF });
    const forRootAdmin = await service.listEventsForAdmin({ sport: Sport.GOLF });

    expect(forMember.map(({ event }) => event.id)).toEqual([offered.id]);
    expect(forRootAdmin.map(({ event }) => event.id).sort()).toEqual([offered.id, switchedOff.id].sort());
    expect(forRootAdmin.map(({ event }) => event.id)).not.toContain(draft.id);
  });

  it('gives a member one Season\'s released events and a root admin its drafts too', async () => {
    const { store, service } = setup();
    const released = store.addEvent({ status: SportEventStatus.SCHEDULED });
    const draft = store.addEvent({ status: SportEventStatus.DRAFT });

    const forMember = await service.listReleasedEvents({ sportLeagueSeasonId: IN_MEMORY_SEASON_ID });
    const forRootAdmin = await service.listEventsForAdmin({ sportLeagueSeasonId: IN_MEMORY_SEASON_ID });

    expect(forMember.map(({ event }) => event.id)).toEqual([released.id]);
    expect(forRootAdmin.map(({ event }) => event.id).sort()).toEqual([released.id, draft.id].sort());
  });

  it('lists one sport league\'s events in every status', async () => {
    const { store, service } = setup();
    const sportId = store.sports[0]?.id ?? 'sport-golf';
    const league = store.addSportLeague(sportId, 'Own Tour');
    const draft = store.addEvent({ status: SportEventStatus.DRAFT, sportLeagueId: league.id });
    const done = store.addEvent({ status: SportEventStatus.COMPLETED, sportLeagueId: league.id });
    store.addEvent({ status: SportEventStatus.SCHEDULED });

    const listed = await service.listEventsForAdmin({ sportLeagueId: league.id });

    expect(listed.map(({ event }) => event.id).sort()).toEqual([draft.id, done.id].sort());
  });

  it('reads one event with no counts at all, and 404s a draft for a released-only read or an unknown id', async () => {
    const { store, service, sportEvents } = setup();
    const draft = store.addEvent({ status: SportEventStatus.DRAFT });
    const countParticipants = jest.spyOn(sportEvents, 'countParticipants');
    const countTiers = jest.spyOn(sportEvents, 'countTiers');

    await expect(service.requireEvent(draft.id)).resolves.toMatchObject({ id: draft.id });
    await expect(service.requireReleasedEvent(draft.id)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await expect(service.requireEvent('missing')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    expect(countParticipants).not.toHaveBeenCalled();
    expect(countTiers).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing named', {}],
    ['a sport and a sport league', { sport: Sport.GOLF, sportLeagueId: 'pga' }],
    ['a Season and a sport league', { sportLeagueSeasonId: IN_MEMORY_SEASON_ID, sportLeagueId: 'pga' }],
    ['a sport and a Season', { sport: Sport.GOLF, sportLeagueSeasonId: IN_MEMORY_SEASON_ID }],
  ])('refuses a list naming %s with 400 SPORT_EVENT_FILTER_REQUIRED: exactly one list is named', async (_label, query) => {
    const { store, service } = setup();
    store.addEvent();

    await expect(service.listEventsForAdmin(query)).rejects.toMatchObject({ code: 'SPORT_EVENT_FILTER_REQUIRED', statusCode: 400 });
  });

  it('refuses a member\'s list of one sport league with 400 SPORT_EVENT_FILTER_REQUIRED, reading no events: a league list is a root admin\'s', async () => {
    const { store, service, sportEvents } = setup();
    const league = store.addSportLeague(store.sports[0]?.id ?? 'sport-golf', 'Own Tour');
    store.addEvent({ sportLeagueId: league.id, status: SportEventStatus.DRAFT });
    const findBySportLeague = jest.spyOn(sportEvents, 'findBySportLeague');

    await expect(service.listReleasedEvents({ sportLeagueId: league.id })).rejects.toMatchObject({ code: 'SPORT_EVENT_FILTER_REQUIRED', statusCode: 400 });
    expect(findBySportLeague).not.toHaveBeenCalled();
  });

  it('updates a test event\'s name and venue as sent, clearing a field set to null, with no note', async () => {
    const { store, service, sportLeague } = setup();
    const { event } = await service.createEvent({ seasonSlotIds: [store.addTestSlot(sportLeague, MANUAL_INPUT.startDate)], name: MANUAL_INPUT.name, venue: 'Old Course' });

    const updated = await service.updateEvent(event.id, { name: 'Renamed', venue: null }, { userId: 'admin-1', note: null });

    expect(updated.event).toMatchObject({ name: 'Renamed', venue: undefined });
  });

  it('refuses a synced event\'s changed name, venue or location without a note, and a cleared venue with one (#3285, #3710)', async () => {
    const { store, service } = setup();
    const event = store.addEvent({ venue: 'Old Course' });

    await expect(service.updateEvent(event.id, { venue: 'New Course' }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    await expect(service.updateEvent(event.id, { venue: null }, ADMIN_EDIT)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_REMOVE_TO_CLEAR', statusCode: 409 });
    // A location the feed states is corrected as its venue is, with a note (#3710).
    await expect(service.updateEvent(event.id, { location: 'Fife' }, { userId: 'admin-1', note: null })).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_NOTE_REQUIRED', statusCode: 422 });
    // A name or venue sent as it stands is no change, and needs no note.
    await expect(service.updateEvent(event.id, { venue: 'Old Course', autoLifecycleEnabled: false }, { userId: 'admin-1', note: null })).resolves.toMatchObject({ event: { venue: 'Old Course', autoLifecycleEnabled: false } });
  });

  it('derives an event\'s statuses with the edit that switches its automatic lifecycle back on, so it catches up with its slots, and not while it stays on or goes off', async () => {
    const { store, service, derivations } = setup();
    const off = store.addEvent({ autoLifecycleEnabled: false });

    await service.updateEvent(off.id, { autoLifecycleEnabled: true }, ADMIN_EDIT);
    expect(derivations.calls).toEqual([{ sportEventId: off.id, wrote: [EventWrite.LIFECYCLE_RESUMED] }]);

    await service.updateEvent(off.id, { autoLifecycleEnabled: true }, ADMIN_EDIT);
    await service.updateEvent(off.id, { autoLifecycleEnabled: false }, ADMIN_EDIT);
    expect(derivations.calls).toHaveLength(1);
  });

  it('edits an event the provider has an id for, and 404s an unknown one', async () => {
    const { store, service } = setup();
    const linked = store.addEvent({ providerRef: { providerCode: FEED, externalId: 'pga-2026-linked' } });

    await expect(service.updateEvent(linked.id, { name: 'Renamed Open' }, ADMIN_EDIT)).resolves.toMatchObject({ event: { name: 'Renamed Open' } });
    await expect(service.updateEvent('missing', { name: 'x' }, ADMIN_EDIT)).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });

  it('deletes an event with no contests, and refuses one with contests with 409 EVENT_HAS_CONTESTS', async () => {
    const { store, service } = setup();
    const free = store.addEvent();
    const busy = store.addEvent();
    store.contestsByEvent.set(busy.id, 1);

    await service.deleteEvent(free.id);

    expect(store.events.map((event) => event.id)).toEqual([busy.id]);
    await expect(service.deleteEvent(busy.id)).rejects.toMatchObject({ code: 'EVENT_HAS_CONTESTS', statusCode: 409 });
    await expect(service.deleteEvent('missing')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportEventService — a start the feed moves keeps the round schedule and the leagues in step (#2625)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const listed = providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date('2026-03-05T12:00:00.000Z'), new Date('2026-03-08T23:00:00.000Z'));
  const listedEnd = expectDefined(endAtOf(listed));

  function roundsOf(store: InMemorySportEvents, sportEventId: string) {
    return store.roundRows
      .filter((round) => round.sportEventId === sportEventId)
      .sort((left, right) => left.roundNumber - right.roundNumber)
      .map((round) => ({ roundNumber: round.roundNumber, scheduledDate: round.scheduledDate.getTime() }));
  }

  async function feedEvent(status?: SportEventStatus, notice?: SportEventChangedNotice, domainEvents?: RecordingDomainEvents) {
    const built = setup(Sport.GOLF, notice, domainEvents);
    slotsFor(built.store, built.sportLeague, [listed]);
    const { created } = await built.service.importProviderSeason(importOf(built.sportLeague, [listed]));
    const eventId = created[0].event.id;
    if (status) await moveEventStatus(built.store.sportEventRepo(), eventId, status);
    return { ...built, eventId };
  }

  /** The feed moves the event's dates by `days`: its slots first, then the event from them. */
  async function feedMovesStart({ service, sportLeague }: Awaited<ReturnType<typeof feedEvent>>, days: number) {
    const moved = providerEvent('pga-2026-a', 'Alpha Open', 'A Links', new Date(listed.startDate.getTime() + days * DAY), new Date(listedEnd.getTime() + days * DAY));
    await service.importProviderSeason(importOf(sportLeague, [moved]));
    await service.keepProviderEventsCurrent({ sportLeagueId: sportLeague.id, providerCode: FEED, providerEvents: [moved] });
    return moved.startDate;
  }

  it('moves every round by the same amount as the start, so automatic lifecycle starts it on the new date', async () => {
    const built = await feedEvent(SportEventStatus.SCHEDULED);
    const before = roundsOf(built.store, built.eventId);

    await feedMovesStart(built, 7);

    expect(roundsOf(built.store, built.eventId)).toEqual(before.map((round) => ({ ...round, scheduledDate: round.scheduledDate + 7 * DAY })));
  });

  it('tells nobody when the feed moves the start of an event not yet released, since no league plays it', async () => {
    const notice = recordingSportEventChangedNotice();
    const built = await feedEvent(undefined, notice);

    await feedMovesStart(built, 7);

    expect(expectDefined(await built.store.sportEventRepo().findById(built.eventId)).startDate).toEqual(new Date(listed.startDate.getTime() + 7 * DAY));
    expect(notice.sportEventChangedJobs).not.toHaveBeenCalled();
    expect(noticeJobs(built.store)).toEqual([]);
  });

  it('tells nobody, and moves nothing, when telling the leagues a released event moved fails before the edit is written, failing the sync', async () => {
    const notice = recordingSportEventChangedNotice();
    notice.sportEventChangedJobs.mockRejectedValueOnce(new Error('database unavailable'));
    const built = await feedEvent(SportEventStatus.SCHEDULED, notice);
    const before = roundsOf(built.store, built.eventId);

    await expect(feedMovesStart(built, 7)).rejects.toThrow('database unavailable');

    expect(expectDefined(await built.store.sportEventRepo().findById(built.eventId)).startDate).toEqual(listed.startDate);
    expect(roundsOf(built.store, built.eventId)).toEqual(before);
    expect(noticeJobs(built.store)).toEqual([]);
  });

  it('has the reminder sweep look again at the event\'s contests when its start moves, but not on an edit that leaves the start (#1170)', async () => {
    const built = await feedEvent(SportEventStatus.SCHEDULED);

    await built.service.updateEvent(built.eventId, { location: 'Pebble Beach' }, ADMIN_EDIT);
    expect(built.reminderRechecks).not.toHaveBeenCalled();

    await feedMovesStart(built, 1);
    expect(built.reminderRechecks.mock.calls).toEqual([[{ sportEventId: built.eventId }, NOW]]);
  });

  it('leaves the round schedule alone when an admin edit does not change the start', async () => {
    const built = await feedEvent(SportEventStatus.SCHEDULED);
    const before = roundsOf(built.store, built.eventId);

    await built.service.updateEvent(built.eventId, { name: 'Renamed', venue: 'B Links' }, ADMIN_EDIT);

    expect(roundsOf(built.store, built.eventId)).toEqual(before);
  });

  it('writes the event\'s live standings job with an admin edit, and with a moved start alongside the leagues\' notice, waking the runner after each (#1466)', async () => {
    const domainEvents = new RecordingDomainEvents();
    const notice = recordingSportEventChangedNotice();
    const built = await feedEvent(SportEventStatus.SCHEDULED, notice, domainEvents);
    built.store.backgroundJobs.length = 0;
    domainEvents.changedSportEventIds.length = 0;

    await built.service.updateEvent(built.eventId, { autoLifecycleEnabled: false }, ADMIN_EDIT);
    await feedMovesStart(built, 1);

    expect(built.store.backgroundJobs).toEqual([ eventLiveStandingsJob(built.eventId, adminStart()), eventChangedJob(built.eventId, 'RESCHEDULED'), eventLiveStandingsJob(built.eventId, SYSTEM_START)]);
    expect(domainEvents.changedSportEventIds).toEqual([built.eventId, built.eventId]);
  });
  it('writes no live standings job and moves no results version for an admin edit that sends every value as it was (#3113)', async () => {
    const built = await feedEvent(SportEventStatus.SCHEDULED, recordingSportEventChangedNotice(), new RecordingDomainEvents());
    await built.service.updateEvent(built.eventId, { name: 'Renamed Open', venue: 'Augusta National', location: 'Augusta, GA' }, ADMIN_EDIT);
    built.store.backgroundJobs.length = 0;
    const version = built.store.resultsVersions.get(built.eventId) ?? 0;

    await built.service.updateEvent(built.eventId, { name: 'Renamed Open', venue: 'Augusta National', location: 'Augusta, GA' }, ADMIN_EDIT);

    expect(built.store.backgroundJobs).toEqual([]);
    expect(built.store.resultsVersions.get(built.eventId) ?? 0).toBe(version);
  });
});

describe('event read handlers count admin numbers for a root admin only (#1198)', () => {
  type ListEventsRequest = Parameters<ReturnType<typeof createEventHandlers>['listEvents']>[0];
  type GetEventRequest = Parameters<ReturnType<typeof createEventHandlers>['getEvent']>[0];

  const MEMBER = { userId: 'member-1', email: 'member-1@unit.test', isRootAdmin: false, sessionId: null };
  const ROOT_ADMIN = { userId: 'admin-1', email: 'admin-1@unit.test', isRootAdmin: true, sessionId: null };
  const log = fakeLogger();

  function setupHandlers() {
    const context = setup();
    const listBracket = mockFn<SportEventBracketService['listBracket']>(async () => []);
    const handlers = createEventHandlers({
      now: () => new Date(),
      fieldCache: createEventFieldCache(),
      services: {
        sportEvents: context.service,
        eventFacts: stubInstance(EventFactEntries, {}),
        rounds: stubInstance(SportEventRoundService, {}),
        contests: stubInstance(SportEventContestService, {}),
        seats: stubInstance(BracketSeatService, {}),
        bracket: stubInstance(SportEventBracketService, { listBracket }),
        tiers: stubInstance(SportEventTierService, {}),
        field: stubInstance(SportEventParticipantService, {}),
        strokePlayResults: stubInstance(StrokePlayResultService, {}),
        raceResults: stubInstance(RaceResultService, {}),
        matchResults: stubInstance(MatchResultService, {}),
        sideLineEntries: stubInstance(GameSideLineEntry, {}),
        kickoffEntries: stubInstance(RootAdminKickoffEntry, {}),
        seasonSlotStarts: stubInstance(SeasonSlotStartService, {}),
        sportLeagues: stubInstance(SportLeagueService, {}),
        providerGames: stubInstance(ProviderGameSlateService, {}),
        testSeriesGames: stubInstance(TestSeriesGameService, {}),
        golfRoundEntries: stubInstance(GolfRoundEntry, {}),
        gameStatusEntries: stubInstance(GameStatusEntry, {}),
        roundCallOffs: stubInstance(RoundCallOffEntry, {}),
        roundCallOffOwners: { [ScoringFamily.HEAD_TO_HEAD]: null, [ScoringFamily.STROKE_PLAY]: null, [ScoringFamily.FINISH_POSITION]: null },
        raceResultEntries: stubInstance(RaceResultEntry, {}),
        boxScoreStatEntries: stubInstance(BoxScoreStatEntry, {}),
        placeEntries: stubInstance(FieldRowPlaceEntry, {}),
      },
      ingestion: stubInstance(IngestionService, {}),
      eventOverviews: stubInstance(SportLeaguePageService, { listUpcomingEvents: () => Promise.resolve([]) }),
      slotTiebreakers: stubInstance(SlotTiebreakerService, {}),
      slotStatuses: stubInstance(AdminSlotStatusService, {}),
      slotResettles: stubInstance(SlotResettleService, {}),
      slotGames: stubInstance(SeasonSlotGamesService, {}),
      unplacedGames: { unplacedGames: () => Promise.reject(new Error('Not called here')) },
      slotWindows: stubInstance(SeasonSlotWindowService, {}),
      lockTimes: stubInstance(LockTimeService, {}),
      jobs: { enqueueAll: async () => 0 },
    });
    const countContests = jest.spyOn(context.sportEvents, 'countContests');
    return { ...context, handlers, listBracket, countContests };
  }

  it('gives a member\'s event list null admin counts, without counting contests across leagues', async () => {
    const { store, handlers, countContests } = setupHandlers();
    const event = store.addEvent({ status: SportEventStatus.SCHEDULED });
    store.contestsByEvent.set(event.id, 3);

    const response = await handlers.listEvents(asFastifyRequest<ListEventsRequest>({ query: { sportLeagueSeasonId: IN_MEMORY_SEASON_ID }, authUser: MEMBER, log, contextLogger: log }));

    expect(response.events).toEqual([expect.objectContaining({ id: event.id, adminCounts: null })]);
    expect(countContests).not.toHaveBeenCalled();
  });

  it('gives a root admin\'s event list each event\'s admin counts, drafts included', async () => {
    const { store, handlers } = setupHandlers();
    const event = store.addEvent({ status: SportEventStatus.DRAFT });
    store.contestsByEvent.set(event.id, 3);

    const response = await handlers.listEvents(asFastifyRequest<ListEventsRequest>({ query: { sportLeagueSeasonId: IN_MEMORY_SEASON_ID }, authUser: ROOT_ADMIN, log, contextLogger: log }));

    expect(response.events).toEqual([expect.objectContaining({ id: event.id, adminCounts: expect.objectContaining({ contestCount: 3 }) })]);
  });

  it('answers a sport\'s list with only events a contest can be made on, so contest setup sends the sport alone', async () => {
    const { store, handlers } = setupHandlers();
    const scheduled = store.addEvent({ status: SportEventStatus.SCHEDULED });
    store.addEvent({ status: SportEventStatus.COMPLETED });

    const response = await handlers.listEvents(asFastifyRequest<ListEventsRequest>({
      query: { sport: Sport.GOLF },
      authUser: MEMBER,
      log,
      contextLogger: log,
    }));

    expect(response.events.map((event) => event.id)).toEqual([scheduled.id]);
  });

  it('gives a member one event with null admin counts, and a root admin the same event with them', async () => {
    const { store, handlers } = setupHandlers();
    const event = store.addEvent({ status: SportEventStatus.SCHEDULED });
    store.contestsByEvent.set(event.id, 2);

    const member = await handlers.getEvent(asFastifyRequest<GetEventRequest>({ params: { eventId: event.id }, authUser: MEMBER }));
    const admin = await handlers.getEvent(asFastifyRequest<GetEventRequest>({ params: { eventId: event.id }, authUser: ROOT_ADMIN }));

    expect(member.event.adminCounts).toBeNull();
    expect(admin.event.adminCounts).toMatchObject({ contestCount: 2 });
  });

  it('answers a member\'s bracket read on a draft with 404 from one event read, counting nothing', async () => {
    const { store, handlers, sportEvents, listBracket } = setupHandlers();
    const draft = store.addEvent({ status: SportEventStatus.DRAFT });
    const countParticipants = jest.spyOn(sportEvents, 'countParticipants');

    await expect(handlers.getEventBracket(asFastifyRequest<GetEventRequest>({ params: { eventId: draft.id }, authUser: MEMBER })))
      .rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await expect(handlers.getEventBracket(asFastifyRequest<GetEventRequest>({ params: { eventId: draft.id }, authUser: ROOT_ADMIN })))
      .resolves.toEqual({ matches: [] });
    expect(listBracket).toHaveBeenCalledTimes(1);
    expect(countParticipants).not.toHaveBeenCalled();
  });
});

