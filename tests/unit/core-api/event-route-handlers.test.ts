/**
 * The sport event route handlers (#1482), called with stand-in services: who may read drafts and
 * the root admin's counts, the dates a body's ISO strings become, what each write answers with,
 * and the status each provider sync refusal is sent with.
 */
import { TEST_DATA_SOURCE } from '../../support/fed-facts';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { resultBody, sideLineBody } from '../../support/match-requests';
import { sportPlay } from '../../support/sport-play';
import { expect } from '@jest/globals';
import type { SportEventPlayerFieldRow } from '@poolmaster/shared/db';
import { BackgroundJobType, ProviderSyncKind, ContestStatus, LockSource, JobTrigger, type BackgroundJobRequest, StartPrecision, RoundStatus, SportEventStatus, type SportEventContest, PlayInLinkTargetKind, PlayInOutcome, ProviderPlayoffSeeds, SlotWindowStatus, Sport, SportStat, SportEventParticipantStatus, type FieldRowStatusConsequence, type SlotStatusMoveConsequence, type SportEvent, type SportEventOverview, type UpcomingSportEvent, ProviderCode, PeriodKind, MatchStatus, AdminEntryReach, ScoringFamily } from '@poolmaster/shared/domain';
import { createEventHandlers } from '../../../packages/core-api/src/modules/events/handler';
import { createEventFieldCache } from '../../../packages/core-api/src/modules/events/event-field-cache';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import type { SportEventServices } from '../../../packages/core-api/src/modules/events/wiring';
import type { SeasonSlotSeats } from '../../../packages/core-api/src/modules/events/bracket-seat-service';
import type { SlotResettlePreview } from '../../../packages/core-api/src/modules/events/slot-resettle-service';
import type { SlotStatusSetResult } from '../../../packages/core-api/src/modules/events/admin-slot-status-service';
import {
  IngestionService,
  type ProviderManualSyncSubmissionResult,
} from '../../../packages/core-api/src/modules/ingestion/ingestion-service';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { weekRoundSlot } from '../../support/round-slots';
import { refusal } from '../../support/refusal';
import { EventFactEntries } from '../../../packages/core-api/src/modules/events/event-fact-entries';
import { SportEventService, type SportEventAdminSummary, type SportEventSummary } from '../../../packages/core-api/src/modules/events/service';
import type { SportEventRoundView } from '../../../packages/core-api/src/modules/events/sport-event-round-service';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { buildParticipant, eventSyncedBy } from '../../factories';
import { SportEventRoundService } from '../../../packages/core-api/src/modules/events/sport-event-round-service';
import { SportEventBracketService } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { SportEventParticipantService } from '../../../packages/core-api/src/modules/events/sport-event-participant-service';
import { StrokePlayResultService } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import { RaceResultService } from '../../../packages/core-api/src/modules/scoring-families/finish-position/race-result-service';
import { MatchResultService } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { RootAdminKickoffEntry } from '../../../packages/core-api/src/modules/events/root-admin-kickoff-entry';
import { SeasonSlotStartService } from '../../../packages/core-api/src/modules/events/season-slot-start-service';
import { GameSideLineEntry } from '../../../packages/core-api/src/modules/events/game-side-line-entry';
import { GameStatusEntry } from '../../../packages/core-api/src/modules/events/game-status-entry';
import { RoundCallOffEntry } from '../../../packages/core-api/src/modules/events/round-call-off-entry';
import type { RoundCalledOffEntryConsequence } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';
import { SportLeagueService } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { ProviderGameSlateService } from '../../../packages/core-api/src/modules/events/provider-game-slate';
import { SportEventContestService } from '../../../packages/core-api/src/modules/events/sport-event-contest-service';
import { BracketSeatService } from '../../../packages/core-api/src/modules/events/bracket-seat-service';
import { TestBoxScoreService } from '../../../packages/core-api/src/modules/events/test-box-score-service';
import { TestSeriesGameService } from '../../../packages/core-api/src/modules/events/test-series-game-service';
import { GolfRoundEntry } from '../../../packages/core-api/src/modules/events/golf-round-entry';
import { RaceResultEntry } from '../../../packages/core-api/src/modules/events/race-result-entry';
import { BoxScoreStatEntry } from '../../../packages/core-api/src/modules/events/box-score-stat-entry';
import { FieldRowPlaceEntry } from '../../../packages/core-api/src/modules/events/field-row-place-entry';
import { stubInstance } from '../../support/stub-instance';

const AT = new Date('2026-04-09T12:00:00.000Z');
/** What entering a slot's start does, as the entry service answers it (#3498). */
const SLOT_START_CONSEQUENCE = { contestCount: 2, locksAt: AT, locksAtOnce: false };
/** What a Re-settle of slot-1 does: one contest settled again, its year open. */
const RESETTLE_PREVIEW: SlotResettlePreview = {
  canResettle: true,
  consequence: { resettles: { contests: 1, leagues: 1 }, standsYearClosed: { contests: 0, leagues: 0 }, undoable: false },
};
/** What releasing the draft does: one slot to start, its tiers locking. */
const RELEASE_CONSEQUENCE = { eventBecomes: SportEventStatus.SCHEDULED, slotsToStart: 1, slotsStarted: 0, locksTiers: true, locksSeeds: false, undoable: false };
const ISO = AT.toISOString();
const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const WITHDRAW_CONSEQUENCE: FieldRowStatusConsequence = { toStatus: SportEventParticipantStatus.WITHDRAWN, boardsShowingIt: { contests: 2, leagues: 1 }, undoable: true };

/** A round called off (#3700): one Game, and two contests in one league on the event. */
const ROUND_CALLED_OFF: RoundCalledOffEntryConsequence = { reach: AdminEntryReach.ROUND_CALLED_OFF, gameCount: 1, contests: { contests: 2, leagues: 1 } };

const CANCEL_CONSEQUENCE: SlotStatusMoveConsequence = {
  toStatus: 'CANCELLED', settles: { contests: 3, leagues: 2 }, finishes: { contests: 1, leagues: 1 }, eventMayStillBeMade: false, eventBecomes: null, undoable: false,
};
const boom = new Error('feed down');
const admin = authUser('admin', { isRootAdmin: true, email: 'admin@example.test' });
const member = authUser('member');

function sportEvent(overrides: Partial<SportEvent> = {}): SportEvent {
  return {
    id: EVENT_ID,
    holdsUndecidedGame: false,
    providerMappings: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE', externalId: 'masters-2026' }],
    syncProviderCode: ProviderCode.BALLDONTLIE,
    kindSyncProviders: eventSyncedBy(ProviderCode.BALLDONTLIE),
    sport: 'GOLF',
    sportUrlSegment: 'golf',
    name: 'The Masters',
    weekName: null,
    status: 'SCHEDULED',
    startDate: new Date('2999-04-09T12:00:00.000Z'),
    slotDefinitions: [],
    roundCount: 0,
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    sportLeagueId: 'pga',
    autoLifecycleEnabled: true,
    createdAt: AT,
    updatedAt: AT,
    ...sportPlay(overrides.sport ?? Sport.GOLF),
    ...overrides,
  };
}
const summary: SportEventSummary = { event: sportEvent(), participantCount: 88, tierCount: 0, tierSizes: [], tierSetSlot: null, tierSets: [], adminCounts: null, slots: [], offeredContestTypes: [] };
/** The summary an admin read or write answers with: the same event with the root admin's counts. */
const adminSummary: SportEventAdminSummary = { ...summary, adminCounts: { untieredParticipantCount: 0, unpricedParticipantCount: 0, emptyTierNumbers: [], contestCount: 0 } };
const fieldRow: SportEventParticipantView = {
  entry: { id: 'sep-1', sportEventId: EVENT_ID, participantId: 'p1', status: SportEventParticipantStatus.ACTIVE, createdAt: AT, updatedAt: AT },
  participant: buildParticipant({ id: 'p1', name: 'Scottie', createdAt: AT, updatedAt: AT }),
  valuation: null, handValues: { tierOverrideId: null, priceOverrideId: null }, standing: null, fieldResults: [], matches: [], affiliatedWithSportLeague: true,
};
const round: SportEventRoundView = {
  id: 'r1', sportEventId: EVENT_ID, roundNumber: 1, scheduledDate: AT, scheduledEndAt: null, createdAt: AT, updatedAt: AT, slot: weekRoundSlot(),
  progress: { status: RoundStatus.COMPLETED, resultCount: 4, completedAt: AT },
};
/** A sport's event coming up, its set-up opening a week before its first slot (#3458). */
const UPCOMING: UpcomingSportEvent = {
  id: 'upcoming-masters', name: 'The Masters', weekName: null, sportLeagueId: 'pga',
  startsAt: new Date('2027-04-09T12:00:00.000Z'), startsAtPrecision: StartPrecision.DATE_TIME, setupOpensAt: new Date('2027-04-02T12:00:00.000Z'),
};

const PLAYER_ROW: SportEventPlayerFieldRow = {
  sportEventParticipantId: 'sep-player', participantId: 'p-player', name: 'Pat Passer', status: SportEventParticipantStatus.ACTIVE,
  teamSportEventParticipantId: 'sep-team', teamName: 'Chiefs', positionCode: 'QB', tierNumber: 2,
};

const EVENT_OVERVIEW: SportEventOverview = {
  syncHealth: 'OK',
  syncs: [{ kind: 'FIELD', health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: 'SYNC_NOW', expectedGapMinutes: null, documentDownloads: [], lastRun: null }],
  issues: [],
  releaseMode: 'AUTO',
  releaseAt: AT,
  releaseAtKind: 'PLANNED',
  tierOrderBasis: 'ODDS',
  tierOrderCoversField: true,
  tierOrderSources: ['ODDS', 'SEED', 'RANKING'],
  fieldFeed: [{ sportEventParticipantId: 'sep1', feedId: 'pga-1', lastInFeedAt: AT }],
  eventPagePath: '/play/golf/the-masters',
};
const contest: SportEventContest = { id: 'c1', name: 'Sentry pick 6', status: ContestStatus.OPEN, league: { id: 'l1', leagueCode: 'HOOPS', name: 'Office Hoops' }, contestTemplate: null, entryCount: 2, createdAt: AT };

const SEASON_SLOT_SEATS: SeasonSlotSeats = {
  seasonSlotId: 'slot-1',
  editable: true,
  sportEventId: EVENT_ID,
  groups: [{ id: 'group-1', code: 'LEAGUE', name: 'League', conferenceId: null, namedPerSeason: false, seasonName: null }],
  teams: [{ participantId: 'p1', name: 'Aces' }],
  seats: [{ id: 'seat-1', seedGroupId: 'group-1', groupSetPerSeason: false, seed: 1, matchNumber: 1, startingSideNumber: 1, participantId: 'p1', choices: [{ participantId: 'p1', name: 'Aces' }], groupChoices: [] }],
  playInLinks: [],
  providerSeeds: ProviderPlayoffSeeds.SENT,
};

function fakes() {
  const fn = <T>(value: T) => jest.fn((..._args: unknown[]) => Promise.resolve(value));
  const lockTimes = {
    adminLockOptions: fn(LOCK_OPTIONS),
    setAdminLock: fn({ toldOfMove: { contests: 2, leagues: 1 } }),
    clearAdminLock: fn({ toldOfMove: { contests: 1, leagues: 1 } }),
  };
  // A service these tests never reach: it fits any method that answers a promise, and fails if called.
  const notCalledHere = async (): Promise<never> => {
    throw new Error('These tests do not call this service.');
  };
  const services = {
    sportEvents: {
      listReleasedEvents: fn([summary]),
      listEventsForAdmin: fn([summary]),
      requireReleasedSummary: fn(summary),
      requireAdminSummaryWithReleaseChecks: fn(adminSummary),
      requireAdminSummary: fn(adminSummary),
      requireEvent: fn(sportEvent()),
      requireReleasedEvent: fn(sportEvent()),
      requireTestEvent: fn(undefined),
      requireTestDataSource: fn(TEST_DATA_SOURCE),
      createEvent: fn(adminSummary),
      updateEvent: fn(adminSummary),
      deleteEvent: fn(undefined),
      releaseEvent: fn({ sportEventId: EVENT_ID, consequence: RELEASE_CONSEQUENCE }),
    },
    rounds: { listRoundViews: fn([round]), reschedule: fn([round]) },
    contests: { listContests: fn([contest]) },
    field: {
      listEventParticipants: fn([fieldRow]),
      getEventParticipant: fn(fieldRow),
      listCachedEventParticipants: fn([fieldRow]),
      addParticipants: fn({ added: 1, skipped: 0, total: 89 }),
      listFieldCandidates: fn([buildParticipant({ id: 'p-candidate' })]),
      updateParticipants: fn([fieldRow]),
      statusMoves: fn<{ noteRequired: boolean; moves: FieldRowStatusConsequence[] }>({ noteRequired: true, moves: [WITHDRAW_CONSEQUENCE] }),
      setStatus: fn<FieldRowStatusConsequence | null>(WITHDRAW_CONSEQUENCE),
      removeParticipant: fn(undefined),
    },
    tiers: {
      listTiers: fn([]),
      replaceTiers: fn([]),
      autoAssignTiers: fn([]),
      replaceTierAssignments: fn([]),
      autoAssignPrices: fn([]),
      previewPrices: fn({ activeParticipantCount: 3, bestPrice: 12000, worstPrice: 6000 }),
      replaceTiersConsequence: fn([{ sportEventParticipantId: 'sep-1', tierKey: 'tier-3' }]),
    },
    strokePlayResults: { previewRoundScores: fn([]), applyRoundScores: fn(undefined), updateRoundScore: fn({ sideResultId: null }) },
    raceResults: { previewResults: fn({ rows: [], orderErrors: [] }), applyResults: fn(undefined) },
    matchResults: {
      enterResult: fn([]), cancelMatch: fn([]),
    },
    sideLineEntries: { enter: fn({ matches: [], entry: null }) },
    kickoffEntries: { enter: fn([]) },
    seasonSlotStarts: { preview: fn(SLOT_START_CONSEQUENCE), enter: fn({ seasonSlotId: 'slot-1', start: { at: AT, precision: StartPrecision.DATE_TIME }, adminOverrideId: 'override-1', consequence: SLOT_START_CONSEQUENCE }), writeByAdmin: fn(undefined) },
    gameStatusEntries: { enter: fn({ matches: [], entry: null }) },
    roundCallOffs: {
      read: fn({ roundNumber: 4, refusal: null, noteRequired: true, consequence: ROUND_CALLED_OFF }),
      callOff: fn(ROUND_CALLED_OFF),
    },
    golfRoundEntries: { enter: fn(null) },
    raceResultEntries: { enter: fn(null) },
    boxScoreStatEntries: { enter: fn({ entry: null, stats: [{ stat: SportStat.POINTS, value: 31 }] }) },
    placeEntries: {
      offer: fn({ place: { position: 3, displayPosition: 'T3' }, enterable: true, adminOverrideId: null }),
      enter: fn({ place: { position: 2, displayPosition: '2' }, adminOverrideId: 'override-1' }),
    },
    testBoxScores: { write: fn({ changed: true, rowsWritten: 3 }) },
    testSeriesGames: { write: fn({ sportEventRoundMatchGameId: 'game-3', created: true }) },
    bracket: {
      listBracket: fn([]),
      loadBracket: fn({ matches: [], kept: [] }),
      loadTestBracket: fn({ matches: [], kept: [] }),
      updateMatch: fn(legacyMatch({ id: 'm1', slot: weekRoundSlot() })),
      setSpread: fn(legacyMatch({ id: 'm1', slot: weekRoundSlot() })),
      proposeRoundMatchups: fn([{ matchNumber: 1, sides: [{ sideNumber: 1, sportEventParticipantId: 'row-a' }, { sideNumber: 2, sportEventParticipantId: 'row-b' }] }]),
      setRoundMatchups: fn([]),
    },
    seats: {
      seasonSlotSeats: fn(SEASON_SLOT_SEATS),
      setSeasonSlotSeats: fn(SEASON_SLOT_SEATS),
      setSeasonSeedGroupNames: fn([]),
      loadProviderSeeds: fn(SEASON_SLOT_SEATS),
      setPlayInLinks: fn({ ...SEASON_SLOT_SEATS, playInLinks: [{ slotId: 'slot-1', matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'seat-1' } }] }),
      setSeasonTeams: fn([{ participantId: 'p1', name: 'Aces', conferenceId: 'conf-1', divisionId: null }]),
    },
  };
  const eventOverviews = { getEventOverview: fn<SportEventOverview | null>(EVENT_OVERVIEW), listEventPlayerField: fn<SportEventPlayerFieldRow[] | null>([PLAYER_ROW]), listUpcomingEvents: fn<UpcomingSportEvent[]>([UPCOMING]) };
  const ingestion = { syncSportEvent: fn<ProviderManualSyncSubmissionResult>({ sport: Sport.GOLF, eventId: 'masters-2026', requestedKinds: ['FIELD'], submittedAt: AT, syncRuns: [] }) };
  const slotStatuses = { setSlotStatus: fn<SlotStatusSetResult>({ changedCount: 1, consequence: CANCEL_CONSEQUENCE }), statusMoves: fn<SlotStatusMoveConsequence[]>([CANCEL_CONSEQUENCE]) };
  const resettleJob: BackgroundJobRequest = { type: BackgroundJobType.RESETTLE_SLOT_CONTESTS, payload: {}, start: { trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' } };
  const slotResettles = { preview: fn(RESETTLE_PREVIEW), resettleJob: fn({ consequence: RESETTLE_PREVIEW.consequence, job: resettleJob }) };
  const jobs = { enqueueAll: fn(1) };
  const slotWindows = { setWindow: fn({ startsAt: new Date('2027-12-18T10:00:00.000Z'), endsAt: new Date('2027-12-21T12:00:00.000Z'), status: SlotWindowStatus.CONFIRMED }) };
  const typedServices: SportEventServices = {
    sportEvents: stubInstance(SportEventService, services.sportEvents),
    eventFacts: stubInstance(EventFactEntries, {}),
    rounds: stubInstance(SportEventRoundService, services.rounds),
    bracket: stubInstance(SportEventBracketService, services.bracket),
    tiers: stubInstance(SportEventTierService, services.tiers),
    field: stubInstance(SportEventParticipantService, services.field),
    strokePlayResults: stubInstance(StrokePlayResultService, services.strokePlayResults),
    raceResults: stubInstance(RaceResultService, services.raceResults),
    matchResults: stubInstance(MatchResultService, services.matchResults),
    sideLineEntries: stubInstance(GameSideLineEntry, services.sideLineEntries),
    kickoffEntries: stubInstance(RootAdminKickoffEntry, services.kickoffEntries),
    seasonSlotStarts: stubInstance(SeasonSlotStartService, services.seasonSlotStarts),
    gameStatusEntries: stubInstance(GameStatusEntry, services.gameStatusEntries),
    roundCallOffs: stubInstance(RoundCallOffEntry, services.roundCallOffs),
    roundCallOffOwners: { [ScoringFamily.HEAD_TO_HEAD]: null, [ScoringFamily.STROKE_PLAY]: null, [ScoringFamily.FINISH_POSITION]: null },
    golfRoundEntries: stubInstance(GolfRoundEntry, services.golfRoundEntries),
    raceResultEntries: stubInstance(RaceResultEntry, services.raceResultEntries),
    boxScoreStatEntries: stubInstance(BoxScoreStatEntry, services.boxScoreStatEntries),
    placeEntries: stubInstance(FieldRowPlaceEntry, services.placeEntries),
    sportLeagues: stubInstance(SportLeagueService, {}),
    providerGames: stubInstance(ProviderGameSlateService, {}),
    contests: stubInstance(SportEventContestService, services.contests),
    seats: stubInstance(BracketSeatService, services.seats),
    testBoxScores: stubInstance(TestBoxScoreService, services.testBoxScores),
    testSeriesGames: stubInstance(TestSeriesGameService, services.testSeriesGames),
  };
  const handlers = createEventHandlers({
    now: () => new Date(),
    fieldCache: createEventFieldCache(),
    services: typedServices,
    ingestion: stubInstance(IngestionService, ingestion),
    eventOverviews,
    slotTiebreakers: { listSlotTiebreakers: fn([]), chooseTiebreakerGame: notCalledHere },
    slotStatuses,
    slotResettles,
    slotGames: { slotGames: notCalledHere, setSlotGames: notCalledHere },
    unplacedGames: { unplacedGames: notCalledHere },
    slotWindows,
    lockTimes,
    jobs,
  });
  return { lockTimes, services, ingestion, eventOverviews, slotStatuses, slotResettles, slotWindows, jobs, handlers, resettleJob };
}
const params = { eventId: EVENT_ID };

const LOCK_AT = new Date('2099-10-04T16:55:00.000Z');
const LOCK_OPTIONS = { lock: { locksAt: LOCK_AT, lockSource: LockSource.START_TIME }, adjustRefusal: null, latestLocksAt: LOCK_AT, clear: { refusal: 'LOCK_NOT_SET_BY_ADMIN' as const, consequence: null } };

describe('event reads: drafts and admin counts are a root admin\'s', () => {
  it('passes a root admin\'s list on as asked, with the admin counts', async () => {
    const { services, handlers } = fakes();

    const reply = await callHandler(handlers.listEvents, stubRequest({ query: { sportLeagueId: 'pga' }, authUser: admin }));

    expect(services.sportEvents.listEventsForAdmin).toHaveBeenCalledWith({ sportLeagueId: 'pga' });
    expect(services.sportEvents.listReleasedEvents).not.toHaveBeenCalled();
    expect(reply.body).toMatchObject({ events: [{ id: EVENT_ID }] });
  });

  it('lets a member list a sport\'s events open for contests, or one Season\'s, without counts', async () => {
    const { services, handlers } = fakes();

    await callHandler(handlers.listEvents, stubRequest({ query: { sport: 'GOLF' }, authUser: member }));
    await callHandler(handlers.listEvents, stubRequest({ query: { sportLeagueSeasonId: 'season-2026' } }));

    expect(services.sportEvents.listReleasedEvents.mock.calls).toEqual([
      [{ sport: 'GOLF' }],
      [{ sportLeagueSeasonId: 'season-2026' }],
    ]);
    expect(services.sportEvents.listEventsForAdmin).not.toHaveBeenCalled();
  });

  it('adds a sport\'s events coming up but not yet open to its list (#3458), and none to a Season\'s', async () => {
    const { eventOverviews, handlers } = fakes();

    const sport = await callHandler(handlers.listEvents, stubRequest({ query: { sport: 'GOLF' }, authUser: member }));
    const season = await callHandler(handlers.listEvents, stubRequest({ query: { sportLeagueSeasonId: 'season-2026' } }));

    expect(eventOverviews.listUpcomingEvents.mock.calls).toEqual([['GOLF']]);
    expect(sport.body).toMatchObject({ upcoming: [{ id: UPCOMING.id, startsAt: '2027-04-09T12:00:00.000Z', startsAtPrecision: 'DATE_TIME', setupOpensAt: '2027-04-02T12:00:00.000Z' }] });
    expect(season.body).toMatchObject({ upcoming: [] });
  });

  it.each([
    ['no filter', {}],
    ['a sport league without a Season', { sportLeagueId: 'pga' }],
  ])('refuses a member\'s unbounded list with %s with 403 ROOT_ADMIN_ACCESS_REQUIRED', async (_label, query) => {
    const { services, handlers } = fakes();

    await expect(callHandler(handlers.listEvents, stubRequest({ query, authUser: member })))
      .rejects.toMatchObject({ statusCode: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expect(services.sportEvents.listReleasedEvents).not.toHaveBeenCalled();
    expect(services.sportEvents.listEventsForAdmin).not.toHaveBeenCalled();
  });

  it('reads an event and its bracket released only for a member, and with drafts for a root admin', async () => {
    const { services, handlers } = fakes();

    const event = await callHandler(handlers.getEvent, stubRequest({ params, authUser: member }));
    await callHandler(handlers.getEvent, stubRequest({ params, authUser: admin }));
    const bracket = await callHandler(handlers.getEventBracket, stubRequest({ params }));
    await callHandler(handlers.getEventBracket, stubRequest({ params, authUser: admin }));

    expect(event.body).toMatchObject({ event: { id: EVENT_ID } });
    expect(services.sportEvents.requireReleasedSummary.mock.calls).toEqual([[EVENT_ID]]);
    expect(services.sportEvents.requireAdminSummaryWithReleaseChecks.mock.calls).toEqual([[EVENT_ID]]);
    expect(services.sportEvents.requireReleasedEvent.mock.calls).toEqual([[EVENT_ID]]);
    expect(services.sportEvents.requireEvent.mock.calls).toEqual([[EVENT_ID]]);
    expect(bracket.body).toEqual({ matches: [] });
  });
});

describe('event writes', () => {
  it('creates a test event on the test slot the body names, answering 201', async () => {
    const { services, handlers } = fakes();

    const created = await callHandler(handlers.createEvent, stubRequest({ body: { seasonSlotIds: ['slot-1'], name: 'Open' } }));

    expect(created.statusCode).toBe(201);
    expect(services.sportEvents.createEvent.mock.calls).toEqual([[{ seasonSlotIds: ['slot-1'], name: 'Open' }]]);
  });

  it('updates an event with the body as sent, clearing a venue sent as null, and passes the signed-in admin and the correction\'s note apart from the changes', async () => {
    const { services, handlers } = fakes();

    await callHandler(handlers.updateEvent, stubRequest({ params, body: { name: 'Masters', venue: null } }));
    await callHandler(handlers.updateEvent, stubRequest({ params, body: { venue: 'Augusta National', note: 'The feed has the old course.' } }));

    expect(services.sportEvents.updateEvent.mock.calls).toEqual([
      [EVENT_ID, { name: 'Masters', venue: null }, { userId: expect.any(String), note: null }],
      [EVENT_ID, { venue: 'Augusta National' }, { userId: expect.any(String), note: 'The feed has the old course.' }],
    ]);
  });

  it('deletes an event with 204 and releases one answering the event\'s id and what the release did', async () => {
    const { handlers } = fakes();

    expect((await callHandler(handlers.deleteEvent, stubRequest({ params }))).statusCode).toBe(204);
    expect((await callHandler(handlers.releaseEvent, stubRequest({ params }))).body).toEqual({ eventId: EVENT_ID, consequence: RELEASE_CONSEQUENCE });
  });

});

describe('field refresh from the provider', () => {
  it('queues the event\'s field sync as the signed-in root admin with 202', async () => {
    const { ingestion, handlers } = fakes();

    const reply = await callHandler(handlers.refreshEventParticipants, stubRequest({ params, authUser: admin }));

    expect(ingestion.syncSportEvent).toHaveBeenCalledWith(EVENT_ID, ['FIELD'], 'admin', 'admin@example.test');
    expect(reply).toMatchObject({ statusCode: 202, body: { eventId: 'masters-2026' } });
  });

  it.each<[string, Error, number, string]>([
    ['an unknown event with 404 EVENT_NOT_FOUND', refusal('EVENT_NOT_FOUND', 404, 'gone'), 404, 'EVENT_NOT_FOUND'],
    ['a test event, which its provider has no id for, with 409 EVENT_NOT_LINKED', refusal('EVENT_NOT_LINKED', 409, 'test event'), 409, 'EVENT_NOT_LINKED'],
    ['a cancelled event, which no field sync runs on, with 422 EVENT_SYNC_KIND_UNAVAILABLE', refusal('EVENT_SYNC_KIND_UNAVAILABLE', 422, 'cancelled'), 422, 'EVENT_SYNC_KIND_UNAVAILABLE'],
    ['no provider with 404 SPORT_PROVIDER_NOT_FOUND', refusal('SPORT_PROVIDER_NOT_FOUND', 404), 404, 'SPORT_PROVIDER_NOT_FOUND'],
  ])('answers a field sync refused for %s, with no session read as no actor', async (_label, error, status, code) => {
    const { ingestion, handlers } = fakes();
    ingestion.syncSportEvent.mockRejectedValueOnce(error);

    await expect(callHandler(handlers.refreshEventParticipants, stubRequest({ params })))
      .rejects.toMatchObject({ statusCode: status, code });
    expect(ingestion.syncSportEvent).toHaveBeenCalledWith(EVENT_ID, ['FIELD'], '', '');
  });

  it('passes an unexpected field sync failure on to the global error handler', async () => {
    const { ingestion, handlers } = fakes();
    ingestion.syncSportEvent.mockRejectedValueOnce(boom);

    await expect(callHandler(handlers.refreshEventParticipants, stubRequest({ params, authUser: admin }))).rejects.toBe(boom);
  });
});

describe('the contests on an event (#1889)', () => {
  it('answers with the event\'s contests from the contest service, mapped flat', async () => {
    const { services, handlers } = fakes();

    const listed = await callHandler(handlers.listEventContests, stubRequest({ params, authUser: admin }));

    expect(services.contests.listContests).toHaveBeenCalledWith(EVENT_ID);
    expect(listed.body).toEqual({
      contests: [{ id: 'c1', name: 'Sentry pick 6', status: 'OPEN', leagueId: 'l1', leagueCode: 'HOOPS', leagueName: 'Office Hoops', contestTemplateId: null, contestTemplateName: null, entryCount: 2, createdAt: ISO }],
    });
  });
});

describe('the event overview', () => {
  it('answers with the event\'s overview from the League page service, mapped to the contract', async () => {
    const { eventOverviews, handlers } = fakes();

    const read = await callHandler(handlers.getEventOverview, stubRequest({ params, authUser: admin }));

    expect(eventOverviews.getEventOverview).toHaveBeenCalledWith(EVENT_ID);
    expect(read.body).toEqual({
      overview: {
        syncHealth: 'OK',
        syncs: [{ kind: 'FIELD', health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: 'SYNC_NOW', expectedGapMinutes: null, documentDownloads: [], lastRun: null }],
        issues: [],
        releaseMode: 'AUTO',
        releaseAt: ISO,
        releaseAtKind: 'PLANNED',
        tierOrderBasis: 'ODDS',
        tierOrderCoversField: true,
        tierOrderSources: ['ODDS', 'SEED', 'RANKING'],
        fieldFeed: [{ sportEventParticipantId: 'sep1', feedId: 'pga-1', lastInFeedAt: ISO }],
        eventPagePath: '/play/golf/the-masters',
      },
    });
  });

  it('refuses an event the service does not know with 404 EVENT_NOT_FOUND', async () => {
    const { eventOverviews, handlers } = fakes();
    eventOverviews.getEventOverview.mockResolvedValueOnce(null);

    await expect(callHandler(handlers.getEventOverview, stubRequest({ params, authUser: admin })))
      .rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });

  it('answers with the event\'s player rows, each with its team, position and tier in the named slot\'s player set, mapped to the contract', async () => {
    const { eventOverviews, handlers } = fakes();

    const read = await callHandler(handlers.listEventPlayerField, stubRequest({ params, query: { seasonSlotId: 'slot-1' }, authUser: admin }));

    expect(eventOverviews.listEventPlayerField).toHaveBeenCalledWith(EVENT_ID, 'slot-1');
    expect(read.body).toEqual({ players: [PLAYER_ROW] });
  });

  it('refuses player rows of an event the service does not know with 404 EVENT_NOT_FOUND', async () => {
    const { eventOverviews, handlers } = fakes();
    eventOverviews.listEventPlayerField.mockResolvedValueOnce(null);

    await expect(callHandler(handlers.listEventPlayerField, stubRequest({ params, query: {}, authUser: admin })))
      .rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
  });
});

describe('a test event\'s box score', () => {
  it('writes the lines onto the Game of a test event in its league, and checks the event is a test event first', async () => {
    const { services, handlers } = fakes();
    const body = { lines: [{ participantId: 'qb-1', teamId: 'team-1', stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2 }] }] };

    const written = await callHandler(handlers.writeGameBoxScore, stubRequest({ params: { eventId: EVENT_ID, gameId: 'game-1' }, body, authUser: admin }));

    expect(services.sportEvents.requireTestEvent).toHaveBeenCalledWith(EVENT_ID, [ProviderSyncKind.BOX_SCORES]);
    expect(services.testBoxScores.write).toHaveBeenCalledWith({ sportLeagueId: sportEvent().sportLeagueId, sportEventId: EVENT_ID, sportEventRoundMatchGameId: 'game-1', body });
    expect(written.body).toEqual({ changed: true, rowsWritten: 3 });
  });

  it('writes nothing when the event is no test event', async () => {
    const { services, handlers } = fakes();
    services.sportEvents.requireTestEvent.mockRejectedValueOnce(new SportEventError('Not a test event.', 'SPORT_EVENT_NOT_TEST_DATA', 409));

    await expect(callHandler(handlers.writeGameBoxScore, stubRequest({ params: { eventId: EVENT_ID, gameId: 'game-1' }, body: { lines: [] }, authUser: admin })))
      .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_TEST_DATA', statusCode: 409 });
    expect(services.testBoxScores.write).not.toHaveBeenCalled();
  });
});

describe('a test event\'s series game', () => {
  it('writes the game onto its match of a test event, checking the event is a test event first', async () => {
    const { services, handlers } = fakes();
    const body = { homeScore: 3, awayScore: 1 };

    const written = await callHandler(handlers.writeTestSeriesGame, stubRequest({ params: { eventId: EVENT_ID, roundNumber: 1, matchNumber: 2, gameNumber: 3 }, body, authUser: admin }));

    expect(services.sportEvents.requireTestDataSource).toHaveBeenCalledWith(EVENT_ID, [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES], admin.userId);
    expect(services.testSeriesGames.write).toHaveBeenCalledWith({ sportEventId: EVENT_ID, roundNumber: 1, matchNumber: 2, gameNumber: 3, body }, TEST_DATA_SOURCE);
    expect(written.body).toEqual({ sportEventRoundMatchGameId: 'game-3', created: true });
  });
});

describe('rounds, field and tiers', () => {
  it('lists an event\'s rounds and reschedules them, a round\'s end cleared, set or left alone', async () => {
    const { services, handlers } = fakes();

    const listed = await callHandler(handlers.listEventRounds, stubRequest({ params }));
    await callHandler(handlers.updateEventRounds, stubRequest({
      params,
      body: { rounds: [
        { roundNumber: 1, scheduledDate: ISO, scheduledEndAt: null },
        { roundNumber: 2, scheduledDate: ISO, scheduledEndAt: ISO },
        { roundNumber: 3, scheduledDate: ISO },
      ] },
    }));

    expect(listed.body).toMatchObject({ rounds: [{ id: 'r1', scheduledDate: ISO, scheduledEndAt: null, status: 'COMPLETED', resultCount: 4, completedAt: ISO }] });
    expect(services.rounds.reschedule).toHaveBeenCalledWith(EVENT_ID, [
      { roundNumber: 1, scheduledDate: AT, scheduledEndAt: null },
      { roundNumber: 2, scheduledDate: AT, scheduledEndAt: AT },
      { roundNumber: 3, scheduledDate: AT },
    ]);
  });

  it('reads the cached field and who can join it, adds to it, and answers each field write with the field', async () => {
    const { services, handlers } = fakes();

    const listed = await callHandler(handlers.listEventParticipants, stubRequest({ params }));
    const added = await callHandler(handlers.addEventParticipants, stubRequest({ params, body: { participantIds: ['p1'] } }));
    const updated = await callHandler(handlers.updateEventParticipants, stubRequest({ params, body: { participants: [], note: 'From the league' }, authUser: admin }));
    const removed = await callHandler(handlers.removeEventParticipant, stubRequest({ params: { eventId: EVENT_ID, sportEventParticipantId: 'sep-1' } }));

    expect(listed.body).toMatchObject({ participants: [{ id: 'sep-1' }] });
    expect(services.field.addParticipants).toHaveBeenCalledWith(EVENT_ID, ['p1']);
    expect(services.field.updateParticipants).toHaveBeenCalledWith(EVENT_ID, [], { userId: admin.userId, note: 'From the league' });
    const candidates = await callHandler(handlers.listEventFieldCandidates, stubRequest({ params }));
    expect(services.field.listFieldCandidates).toHaveBeenCalledWith(EVENT_ID);
    expect(candidates.body).toMatchObject({ participants: [{ id: 'p-candidate' }] });
    expect(added.body).toEqual({ added: 1, skipped: 0, total: 89 });
    expect(updated.body).toMatchObject({ participants: [{ id: 'sep-1' }] });
    expect(removed.statusCode).toBe(204);
  });

  it('reads and writes the set of the slot a slot route names, its FIELD set, answering each write with the field valued in that slot (#2044)', async () => {
    const { services, handlers } = fakes();
    const slotParams = { eventId: EVENT_ID, seasonSlotId: 'season-slot-r32' };

    expect((await callHandler(handlers.listEventSlotTiers, stubRequest({ params: slotParams }))).body).toEqual({ tiers: [] });
    expect((await callHandler(handlers.replaceEventSlotTiers, stubRequest({ params: slotParams, body: { tiers: [] }, authUser: admin }))).body).toEqual({ tiers: [] });
    for (const [handler, body] of [
      [handlers.listEventSlotParticipants, undefined],
      [handlers.autoAssignEventSlotTiers, { tierSize: 3 }],
      [handlers.replaceEventSlotTierAssignments, { note: 'From the league', assignments: [] }],
      [handlers.autoAssignEventSlotPrices, { salaryCap: 50000 }],
    ] as const) {
      expect((await callHandler(handler, stubRequest({ params: slotParams, body, authUser: admin }))).body).toMatchObject({ participants: [{ id: 'sep-1' }] });
    }
    expect(services.tiers.listTiers).toHaveBeenCalledWith(EVENT_ID, { seasonSlotId: 'season-slot-r32' });
    expect(services.tiers.replaceTiers).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'season-slot-r32', tiers: [], admin: { userId: admin.userId } });
    expect(services.tiers.autoAssignTiers).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'season-slot-r32', tierSize: 3 });
    expect(services.tiers.replaceTierAssignments).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'season-slot-r32', assignments: [], admin: { userId: admin.userId, note: 'From the league' } });
    expect(services.tiers.autoAssignPrices).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'season-slot-r32', pricing: { salaryCap: 50000 } });
    expect(services.field.listEventParticipants).toHaveBeenLastCalledWith(EVENT_ID, 'season-slot-r32');
  });

  it('answers a tier list preview with the hand placements a save of the kept tier keys would end (#3287)', async () => {
    const { services, handlers } = fakes();
    const params = { eventId: EVENT_ID, seasonSlotId: 'season-slot-r32' };

    const previewed = await callHandler(handlers.previewEventSlotTiersReplace, stubRequest({ params, query: { tierKeys: ['tier-1', 'tier-2'] }, authUser: admin }));

    expect(previewed.body).toEqual({ droppedHandPlacements: [{ sportEventParticipantId: 'sep-1', tierKey: 'tier-3' }] });
    expect(services.tiers.replaceTiersConsequence).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'season-slot-r32', tierKeys: ['tier-1', 'tier-2'] });
  });

  it('answers a slot\'s price preview with what the service prices, from the values in the query (#2107)', async () => {
    const { services, handlers } = fakes();
    const query = { salaryCap: 50000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 };

    const previewed = await callHandler(handlers.previewEventSlotPrices, stubRequest({ params: { eventId: EVENT_ID, seasonSlotId: 'season-slot-r32' }, query }));

    expect(previewed.body).toEqual({ activeParticipantCount: 3, bestPrice: 12000, worstPrice: 6000 });
    expect(services.tiers.previewPrices).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'season-slot-r32', pricing: query });
  });
});

describe('results', () => {
  const roundParams = { eventId: EVENT_ID, roundNumber: 2 };

  it('previews and applies golf round scores, race results, answering an apply with the field', async () => {
    const { services, handlers } = fakes();

    const golfPreview = await callHandler(handlers.previewGolfRoundScores, stubRequest({ params: roundParams, body: { rows: [] } }));
    const golfApplied = await callHandler(handlers.applyGolfRoundScores, stubRequest({ params: roundParams, body: { rows: [] } }));
    const racePreview = await callHandler(handlers.previewRaceResults, stubRequest({ params, body: { rows: [] } }));
    const raceApplied = await callHandler(handlers.applyRaceResults, stubRequest({ params, body: { rows: [] } }));

    expect(golfPreview.body).toMatchObject({ rows: [], rollup: { total: 0 } });
    expect(services.strokePlayResults.applyRoundScores).toHaveBeenCalledWith(EVENT_ID, 2, []);
    expect(racePreview.body).toMatchObject({ rows: [], orderErrors: [] });
    for (const reply of [golfApplied, raceApplied]) {
      expect(reply.body).toMatchObject({ participants: [{ id: 'sep-1' }] });
    }
  });

  it('enters one golfer\'s round as the root admin\'s own entry with its note, and answers that field row only', async () => {
    const { services, handlers } = fakes();

    const reply = await callHandler(handlers.updateGolfRoundScore, stubRequest({ params: { ...roundParams, sportEventParticipantId: 'sep-1' }, body: { strokes: 70, note: 'The card was signed for 70.' }, authUser: admin }));

    expect(services.golfRoundEntries.enter).toHaveBeenCalledWith(EVENT_ID, 2, 'sep-1', { strokes: 70 }, { userId: admin.userId, note: 'The card was signed for 70.' });
    expect(services.field.getEventParticipant).toHaveBeenCalledWith(EVENT_ID, 'sep-1');
    expect(reply.body).toMatchObject({ participant: { id: 'sep-1' }, entry: null });
  });

  it('enters one player\'s box score stats as the root admin\'s own entry with its note, and answers the player\'s line', async () => {
    const { services, handlers } = fakes();

    const reply = await callHandler(handlers.enterGamePlayerStats, stubRequest({ params: { eventId: EVENT_ID, gameId: 'game-1', participantId: 'player-1' }, body: { stats: [{ stat: SportStat.POINTS, value: 31 }], note: 'Official scorer changed a basket.' }, authUser: admin }));

    expect(services.boxScoreStatEntries.enter).toHaveBeenCalledWith({ sportEventId: EVENT_ID, gameId: 'game-1', participantId: 'player-1' }, [{ stat: SportStat.POINTS, value: 31 }], { userId: admin.userId, note: 'Official scorer changed a basket.' });
    expect(reply.body).toEqual({ participantId: 'player-1', gameId: 'game-1', stats: [{ stat: SportStat.POINTS, value: 31 }], entry: null });
  });

  it('answers what a field row\'s place entry offers, naming the row', async () => {
    const { services, handlers } = fakes();

    const reply = await callHandler(handlers.getEventParticipantPlace, stubRequest({ params: { eventId: EVENT_ID, sportEventParticipantId: 'sep-1' }, authUser: admin }));

    expect(services.placeEntries.offer).toHaveBeenCalledWith(EVENT_ID, 'sep-1');
    expect(reply.body).toEqual({ sportEventParticipantId: 'sep-1', place: { position: 3, displayPosition: 'T3' }, enterable: true, adminOverrideId: null });
  });

  it('enters a field row\'s place as the root admin\'s own entry with its note, and answers the place and its override', async () => {
    const { services, handlers } = fakes();

    const reply = await callHandler(handlers.enterEventParticipantPlace, stubRequest({ params: { eventId: EVENT_ID, sportEventParticipantId: 'sep-1' }, body: { position: 2, tied: false, note: 'The playoff was won at the second hole.' }, authUser: admin }));

    expect(services.placeEntries.enter).toHaveBeenCalledWith(EVENT_ID, 'sep-1', { position: 2, tied: false }, { userId: admin.userId, note: 'The playoff was won at the second hole.' });
    expect(reply.body).toEqual({ sportEventParticipantId: 'sep-1', place: { position: 2, displayPosition: '2' }, adminOverrideId: 'override-1' });
  });
});

describe('bracket', () => {
  const matchParams = { eventId: EVENT_ID, roundNumber: 2, matchNumber: 4 };
  const place = { roundNumber: 2, matchNumber: 4 };

  it('loads a bracket with each game\'s date read from the body, an unscheduled game\'s as none', async () => {
    const { services, handlers } = fakes();

    await callHandler(handlers.loadEventBracket, stubRequest({ params, body: { matches: [{ roundNumber: 1, matchNumber: 1, scheduledDate: ISO }, { roundNumber: 2, matchNumber: 1, scheduledDate: null }] } }));

    expect(services.bracket.loadTestBracket).toHaveBeenCalledWith(EVENT_ID, [{ roundNumber: 1, matchNumber: 1, scheduledDate: AT }, { roundNumber: 2, matchNumber: 1, scheduledDate: null }]);
  });

  it('edits a game, its date cleared, set or left alone', async () => {
    const { services, handlers } = fakes();

    const edited = await callHandler(handlers.updateEventBracketMatch, stubRequest({ params: matchParams, body: { scheduledDate: null }, authUser: admin }));
    await callHandler(handlers.updateEventBracketMatch, stubRequest({ params: matchParams, body: { scheduledDate: ISO }, authUser: admin }));
    await callHandler(handlers.updateEventBracketMatch, stubRequest({ params: matchParams, body: { isNeutralSite: true }, authUser: admin }));

    // The kickoff is written as the test event's source, which the test-event check gives, and as a time of day.
    expect(services.sportEvents.requireTestDataSource).toHaveBeenCalledWith(EVENT_ID, [ProviderSyncKind.FIELD], admin.userId);
    expect(services.bracket.updateMatch.mock.calls).toEqual([
      [EVENT_ID, place, { kickoff: { scheduled: null, source: TEST_DATA_SOURCE } }],
      [EVENT_ID, place, { kickoff: { scheduled: { at: AT, precision: StartPrecision.DATE_TIME }, source: TEST_DATA_SOURCE } }],
      [EVENT_ID, place, { isNeutralSite: true }],
    ]);
    expect(edited.body).toMatchObject({ match: { id: 'm1', scheduledDate: null } });
  });

  it('sets a game\'s spread through its own writer on any event, asking no test-event check and no note, and answers the match', async () => {
    const { services, handlers } = fakes();

    const set = await callHandler(handlers.setMatchSpread, stubRequest({ params: matchParams, body: { spread: -3.5 }, authUser: admin }));
    await callHandler(handlers.setMatchSpread, stubRequest({ params: matchParams, body: { spread: null }, authUser: admin }));

    expect(services.bracket.setSpread.mock.calls).toEqual([[EVENT_ID, place, -3.5], [EVENT_ID, place, null]]);
    expect(services.sportEvents.requireTestDataSource).not.toHaveBeenCalled();
    expect(services.sportEvents.requireTestEvent).not.toHaveBeenCalled();
    expect(set.body).toMatchObject({ match: { id: 'm1' } });
  });

  it('records a result, saves a side\'s line and enters a game\'s status, each answering with the bracket and the line and status with what the entry reached', async () => {
    const { services, handlers } = fakes();
    const lineParams = { eventId: EVENT_ID, gameId: 'game-1', sideNumber: 2 };
    const line = sideLineBody({ periods: [7, 3], final: { score: 17 }, note: 'The scoreboard showed it.' });

    for (const [handler, request] of [
      [handlers.recordEventMatchResult, stubRequest({ params: matchParams, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 65 }), authUser: admin })],
      [handlers.saveGameSideLine, stubRequest({ params: lineParams, body: line, authUser: admin })],
      [handlers.enterGameStatus, stubRequest({ params: { eventId: EVENT_ID, gameId: 'game-1' }, body: { status: MatchStatus.CANCELLED, note: 'Called off for weather.' }, authUser: admin })],
    ] as const) {
      // The side's line and the game status answer what the entry did as well: nothing on a test event.
      expect((await callHandler(handler, request)).body).toEqual(handler === handlers.recordEventMatchResult ? { matches: [] } : { matches: [], entry: null });
    }
    // The line reaches the side's line entry as sent, with the root admin and the note: on a
    // synced event each value sent is an override of that side's fact (#3284).
    expect(services.sideLineEntries.enter).toHaveBeenCalledWith(EVENT_ID, 'game-1', 2, { periodScores: line.periodScores, final: line.final }, { userId: admin.userId, note: 'The scoreboard showed it.' });
    // A result by hand is the test event's own data, written with its source.
    expect(services.matchResults.enterResult).toHaveBeenCalledWith(EVENT_ID, place, resultBody({ winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 65 }), TEST_DATA_SOURCE);
    // A game's status reaches the game status entry with the root admin and the note.
    expect(services.gameStatusEntries.enter).toHaveBeenCalledWith(EVENT_ID, 'game-1', MatchStatus.CANCELLED, { userId: admin.userId, note: 'Called off for weather.' });
  });

  it('answers a round\'s call-off read as the entry reads it, and passes the call-off on with the root admin and the note, answering what it reached (#3700)', async () => {
    const { handlers, services } = fakes();
    const params = { eventId: EVENT_ID, roundNumber: 4 };

    const read = await callHandler(handlers.getEventRoundCallOff, stubRequest({ params, authUser: admin }));
    const called = await callHandler(handlers.callOffEventRound, stubRequest({ params, body: { note: 'Rain washed it out.' }, authUser: admin }));

    const entry = { reach: AdminEntryReach.ROUND_CALLED_OFF, gameCount: 1, contests: { contests: 2, leagues: 1 } };
    expect(read.body).toEqual({ roundNumber: 4, refusal: null, noteRequired: true, consequence: entry });
    expect(called.body).toEqual({ roundNumber: 4, entry });
    expect(services.roundCallOffs.read).toHaveBeenCalledWith(EVENT_ID, 4);
    expect(services.roundCallOffs.callOff).toHaveBeenCalledWith(EVENT_ID, 4, { userId: admin.userId, note: 'Rain washed it out.' });
  });

  it('passes on only the values a side\'s line sends, so a line of periods alone keeps the stored final', async () => {
    const { services, handlers } = fakes();

    await callHandler(handlers.saveGameSideLine, stubRequest({ params: { eventId: EVENT_ID, gameId: 'game-1', sideNumber: 1 }, body: sideLineBody({ periods: [3] }), authUser: admin }));

    expect(services.sideLineEntries.enter).toHaveBeenCalledWith(EVENT_ID, 'game-1', 1, { periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }] }, { userId: admin.userId, note: null });
  });

  it('enters a synced Game\'s kickoff as the root admin\'s own entry with its note, as the instant sent, and answers the bracket', async () => {
    const { handlers, services } = fakes();
    const kickoff = '2027-01-12T01:30:00.000Z';

    const response = await callHandler(handlers.enterGameKickoff, stubRequest({ params: { eventId: EVENT_ID, gameId: 'game-1' }, body: { kickoff, note: 'The league published it.' }, authUser: admin }));

    expect(response.body).toEqual({ matches: [] });
    expect(services.kickoffEntries.enter).toHaveBeenCalledWith(EVENT_ID, 'game-1', new Date(kickoff), { kind: 'ADMIN', userId: admin.userId, note: 'The league published it.' });
  });

  it('proposes and sets a round\'s matchups', async () => {
    const { services, handlers } = fakes();
    const roundParams = { eventId: EVENT_ID, roundNumber: 2 };

    const proposed = await callHandler(handlers.proposeEventRoundMatchups, stubRequest({ params: roundParams }));
    const set = await callHandler(handlers.setEventRoundMatchups, stubRequest({ params: roundParams, body: { matches: [] } }));

    expect(proposed.body).toEqual({ matches: [{ matchNumber: 1, sides: [{ sideNumber: 1, sportEventParticipantId: 'row-a' }, { sideNumber: 2, sportEventParticipantId: 'row-b' }] }] });
    expect(services.bracket.setRoundMatchups).toHaveBeenCalledWith(EVENT_ID, 2, []);
    expect(set.body).toEqual({ matches: [] });
  });
});

describe('admin result writes on a test event only (#2074)', () => {
  const matchParams = { eventId: EVENT_ID, roundNumber: 2, matchNumber: 4 };
  const roundParams = { eventId: EVENT_ID, roundNumber: 2 };

  it('refuses every kept result write but a side\'s line (#2476, #3284) on an event covering no test slot before it writes anything, and checks the event before each', async () => {
    const { services, handlers } = fakes();
    const notTest = new SportEventError('covers no test slot', 'SPORT_EVENT_NOT_TEST_DATA', 409);
    services.sportEvents.requireTestEvent.mockRejectedValue(notTest);
    // A match edit makes the same check for the source it writes a kickoff as.
    services.sportEvents.requireTestDataSource.mockRejectedValue(notTest);

    const writes = [
      [handlers.loadEventBracket, stubRequest({ params, body: { matches: [] } })],
      [handlers.updateEventBracketMatch, stubRequest({ params: matchParams, body: { isNeutralSite: true }, authUser: admin })],
      [handlers.recordEventMatchResult, stubRequest({ params: matchParams, body: resultBody({ winnerSide: MatchSide.HOME, homeScore: 70, awayScore: 65 }), authUser: admin })],
      [handlers.setEventRoundMatchups, stubRequest({ params: roundParams, body: { matches: [] } })],
      [handlers.applyGolfRoundScores, stubRequest({ params: roundParams, body: { rows: [] } })],
      [handlers.applyRaceResults, stubRequest({ params, body: { rows: [] } })],
    ] as const;
    for (const [handler, request] of writes) {
      await expect(callHandler(handler, request)).rejects.toBe(notTest);
    }

    const checks = [...services.sportEvents.requireTestEvent.mock.calls, ...services.sportEvents.requireTestDataSource.mock.calls];
    expect(checks).toHaveLength(writes.length);
    expect(checks.every(([eventId]) => eventId === EVENT_ID)).toBe(true);
    for (const write of [
      services.bracket.loadBracket, services.bracket.updateMatch, services.bracket.setRoundMatchups,
      services.matchResults.enterResult, services.sideLineEntries.enter,
      services.strokePlayResults.applyRoundScores, services.raceResults.applyResults,
    ]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('leaves the previews and the reseed proposal, which write nothing, open on any event', async () => {
    const { services, handlers } = fakes();
    services.sportEvents.requireTestEvent.mockRejectedValue(new SportEventError('covers no test slot', 'SPORT_EVENT_NOT_TEST_DATA', 409));

    await callHandler(handlers.previewGolfRoundScores, stubRequest({ params: roundParams, body: { rows: [] } }));
    await callHandler(handlers.previewRaceResults, stubRequest({ params, body: { rows: [] } }));
    await callHandler(handlers.proposeEventRoundMatchups, stubRequest({ params: roundParams }));

    expect(services.sportEvents.requireTestEvent).not.toHaveBeenCalled();
  });
});

describe('a slot\'s status set by hand', () => {
  it('records the signed-in root admin as the one who set it, and refuses to run with no one signed in rather than record a blank actor', async () => {
    const { handlers, slotStatuses } = fakes();
    const slotParams = { eventId: EVENT_ID, seasonSlotId: 'slot-1' };

    await callHandler(handlers.setEventSlotStatus, stubRequest({ params: slotParams, body: { toStatus: 'COMPLETED' }, authUser: admin }));
    expect(slotStatuses.setSlotStatus).toHaveBeenCalledWith(expect.objectContaining({ seasonSlotId: 'slot-1', actorUserId: admin.userId }));

    await expect(callHandler(handlers.setEventSlotStatus, stubRequest({ params: slotParams, body: { toStatus: 'COMPLETED' } }))).rejects.toThrow('without a signed-in user');
  });

  it('answers the slot with what the move did and reads no event for it, null when the slot already had the status, and lists the moves the service offers with their consequences', async () => {
    const { handlers, slotStatuses } = fakes();
    const slotParams = { eventId: EVENT_ID, seasonSlotId: 'slot-1' };
    const request = () => stubRequest({ params: slotParams, body: { toStatus: 'CANCELLED' }, authUser: admin });

    await expect(callHandler(handlers.setEventSlotStatus, request())).resolves.toEqual(expect.objectContaining({ body: { seasonSlotId: 'slot-1', consequence: CANCEL_CONSEQUENCE } }));
    slotStatuses.setSlotStatus.mockResolvedValueOnce({ changedCount: 0, consequence: null });
    await expect(callHandler(handlers.setEventSlotStatus, request())).resolves.toEqual(expect.objectContaining({ body: { seasonSlotId: 'slot-1', consequence: null } }));

    await expect(callHandler(handlers.listEventSlotStatusMoves, stubRequest({ params: slotParams }))).resolves.toEqual(expect.objectContaining({ body: { seasonSlotId: 'slot-1', moves: [CANCEL_CONSEQUENCE] } }));
    expect(slotStatuses.statusMoves).toHaveBeenCalledWith(EVENT_ID, 'slot-1');
  });
});

describe('a field row\'s status set by hand', () => {
  it('answers the row with what the move did, null when the row already had the status, and lists the moves the service offers with their consequences', async () => {
    const { handlers, services } = fakes();
    const rowParams = { eventId: EVENT_ID, sportEventParticipantId: 'sep-1' };
    const request = () => stubRequest({ params: rowParams, body: { toStatus: 'WITHDRAWN', note: null }, authUser: admin });

    await expect(callHandler(handlers.setEventParticipantStatus, request())).resolves.toEqual(expect.objectContaining({ body: { sportEventParticipantId: 'sep-1', consequence: WITHDRAW_CONSEQUENCE } }));
    expect(services.field.setStatus).toHaveBeenCalledWith(EVENT_ID, 'sep-1', 'WITHDRAWN', { userId: admin.userId, note: null });
    services.field.setStatus.mockResolvedValueOnce(null);
    await expect(callHandler(handlers.setEventParticipantStatus, request())).resolves.toEqual(expect.objectContaining({ body: { sportEventParticipantId: 'sep-1', consequence: null } }));

    await expect(callHandler(handlers.listEventParticipantStatusMoves, stubRequest({ params: rowParams }))).resolves.toEqual(expect.objectContaining({ body: { sportEventParticipantId: 'sep-1', noteRequired: true, moves: [WITHDRAW_CONSEQUENCE] } }));
    expect(services.field.statusMoves).toHaveBeenCalledWith(EVENT_ID, 'sep-1');
  });
});

describe('a slot\'s Re-settle', () => {
  const slotParams = { eventId: EVENT_ID, seasonSlotId: 'slot-1' };

  it('records the signed-in root admin as the one who re-settled, queues the job the service answers, answers the slot and what it does, and refuses to run with no one signed in', async () => {
    const { handlers, slotResettles, jobs, resettleJob } = fakes();

    await expect(callHandler(handlers.resettleEventSlot, stubRequest({ params: slotParams, authUser: admin }))).resolves.toEqual(expect.objectContaining({ body: { seasonSlotId: 'slot-1', consequence: RESETTLE_PREVIEW.consequence } }));
    expect(slotResettles.resettleJob).toHaveBeenCalledWith({ sportEventId: EVENT_ID, seasonSlotId: 'slot-1', actorUserId: admin.userId });
    expect(jobs.enqueueAll).toHaveBeenCalledWith([resettleJob]);

    await expect(callHandler(handlers.resettleEventSlot, stubRequest({ params: slotParams }))).rejects.toThrow('without a signed-in user');
  });

  it('previews what a Re-settle would do without re-settling', async () => {
    const { handlers, slotResettles } = fakes();

    await expect(callHandler(handlers.previewEventSlotResettle, stubRequest({ params: slotParams, authUser: admin }))).resolves.toEqual(expect.objectContaining({ body: { seasonSlotId: 'slot-1', ...RESETTLE_PREVIEW } }));
    expect(slotResettles.preview).toHaveBeenCalledWith(EVENT_ID, 'slot-1');
    expect(slotResettles.resettleJob).not.toHaveBeenCalled();
  });
});

describe('a Season slot\'s bracket seats', () => {
  const slotParams = { seasonSlotId: 'slot-1' };

  it('answers the seats a root admin sets or loads from the provider, each written as the signed-in root admin', async () => {
    const { handlers, services } = fakes();
    const seats = [{ seatId: 'seat-1', participantId: 'p1' }];

    const set = await callHandler(handlers.setSeasonSlotBracketSeats, stubRequest({ params: slotParams, body: { seats }, authUser: admin }));
    const loaded = await callHandler(handlers.loadSeasonSlotProviderSeeds, stubRequest({ params: slotParams, authUser: admin }));

    expect(services.seats.setSeasonSlotSeats).toHaveBeenCalledWith('slot-1', [{ seatId: 'seat-1', participantId: 'p1', seedGroupId: null }], admin.userId, undefined);
    expect(services.seats.loadProviderSeeds).toHaveBeenCalledWith('slot-1', admin.userId);
    for (const answer of [set, loaded]) {
      expect(answer.body).toEqual({ slot: expect.objectContaining({ seasonSlotId: 'slot-1', providerSeeds: ProviderPlayoffSeeds.SENT, seats: [expect.objectContaining({ id: 'seat-1', participantId: 'p1' })] }) });
    }
  });

  it('names the seed groups before setting the seats when one save sends both', async () => {
    const { handlers, services } = fakes();
    const seats = [{ seatId: 'seat-1', participantId: 'p1' }];
    const seedGroupNames = [{ seedGroupId: 'region-1', name: 'South' }];

    await callHandler(handlers.setSeasonSlotBracketSeats, stubRequest({ params: slotParams, body: { seedGroupNames, seats }, authUser: admin }));

    expect(services.seats.setSeasonSeedGroupNames).toHaveBeenCalledWith('slot-1', seedGroupNames, admin.userId);
    expect(services.seats.setSeasonSlotSeats).toHaveBeenCalledTimes(1);
    expect(services.seats.setSeasonSeedGroupNames.mock.invocationCallOrder[0]).toBeLessThan(services.seats.setSeasonSlotSeats.mock.invocationCallOrder[0] ?? 0);
  });

  it('names the seed groups without touching the seats when a save sends only names, answering the slot as it stands', async () => {
    const { handlers, services } = fakes();

    const answer = await callHandler(handlers.setSeasonSlotBracketSeats, stubRequest({ params: slotParams, body: { seedGroupNames: [{ seedGroupId: 'region-1', name: null }] }, authUser: admin }));

    expect(services.seats.setSeasonSeedGroupNames).toHaveBeenCalledTimes(1);
    expect(services.seats.setSeasonSlotSeats).not.toHaveBeenCalled();
    expect(services.seats.seasonSlotSeats).toHaveBeenCalledWith('slot-1');
    expect(answer.body).toEqual({ slot: expect.objectContaining({ seasonSlotId: 'slot-1' }) });
  });

  it('answers a root admin\'s play-in links as the slot then stands, each link with its one target, written as the signed-in root admin', async () => {
    const { handlers, services } = fakes();
    const links = [{ matchNumber: 1, outcome: PlayInOutcome.WINNER, toSeatId: 'seat-1', toMatchNumber: null, toSideNumber: null }];

    const answer = await callHandler(handlers.setSeasonSlotPlayInLinks, stubRequest({ params: slotParams, body: { links }, authUser: admin }));

    expect(services.seats.setPlayInLinks).toHaveBeenCalledWith('slot-1', links, admin.userId);
    expect(answer.body).toEqual({ slot: expect.objectContaining({ seasonSlotId: 'slot-1', playInLinks: links }) });
  });

  it('hands on the time a past bracket was announced, which each seat set takes, as a date', async () => {
    const { handlers, services } = fakes();
    const seats = [{ seatId: 'seat-1', participantId: 'p1' }];

    await callHandler(handlers.setSeasonSlotBracketSeats, stubRequest({ params: slotParams, body: { seats, teamsSetAt: '2025-12-07T17:00:00.000Z' }, authUser: admin }));

    expect(services.seats.setSeasonSlotSeats).toHaveBeenCalledWith('slot-1', [{ seatId: 'seat-1', participantId: 'p1', seedGroupId: null }], admin.userId, new Date('2025-12-07T17:00:00.000Z'));
  });

  it('hands on a third\'s group with its team, set each Season on a seat whose group is the Season\'s (10h.3a)', async () => {
    const { handlers, services } = fakes();
    const seats = [{ seatId: 'seat-1', participantId: 'p1', seedGroupId: 'group-b' }];

    await callHandler(handlers.setSeasonSlotBracketSeats, stubRequest({ params: slotParams, body: { seats }, authUser: admin }));

    expect(services.seats.setSeasonSlotSeats).toHaveBeenCalledWith('slot-1', seats, admin.userId, undefined);
  });

  it('answers a root admin\'s Season teams with every team of the Season, written as the signed-in root admin', async () => {
    const { handlers, services } = fakes();
    const teams = [{ participantId: 'p1', conferenceId: 'conf-1', divisionId: null }];

    const answer = await callHandler(handlers.setSeasonTeams, stubRequest({ params: { sportLeagueSeasonId: 'season-1' }, body: { teams }, authUser: admin }));

    expect(services.seats.setSeasonTeams).toHaveBeenCalledWith('season-1', teams, admin.userId);
    expect(answer.body).toEqual({ teams: [{ participantId: 'p1', name: 'Aces', conferenceId: 'conf-1', divisionId: null }] });
  });

  it('refuses a load from the provider with no one signed in rather than record a blank actor', async () => {
    const { handlers, services } = fakes();

    await expect(callHandler(handlers.loadSeasonSlotProviderSeeds, stubRequest({ params: slotParams }))).rejects.toThrow('without a signed-in user');
    expect(services.seats.loadProviderSeeds).not.toHaveBeenCalled();
  });
});

describe('a Season slot\'s date window', () => {
  const body = { startsAt: '2027-12-18T10:00:00.000Z', endsAt: '2027-12-21T12:00:00.000Z', status: SlotWindowStatus.CONFIRMED };

  it('passes the window as dates with the signed-in root admin, answers it with the slot, and refuses to run with no one signed in', async () => {
    const { handlers, slotWindows } = fakes();
    const slotParams = { seasonSlotId: 'slot-1' };

    await expect(callHandler(handlers.setSeasonSlotWindow, stubRequest({ params: slotParams, body, authUser: admin })))
      .resolves.toEqual(expect.objectContaining({ body: { seasonSlotId: 'slot-1', window: body } }));
    expect(slotWindows.setWindow).toHaveBeenCalledWith('slot-1', { startsAt: new Date(body.startsAt), endsAt: new Date(body.endsAt), status: SlotWindowStatus.CONFIRMED }, admin.userId);

    await expect(callHandler(handlers.setSeasonSlotWindow, stubRequest({ params: slotParams, body }))).rejects.toThrow('without a signed-in user');
  });
});

describe('a slot\'s or Game\'s lock moved by hand (#3080)', () => {
  const slotParams = { eventId: EVENT_ID, seasonSlotId: 'slot-1' };
  const gameParams = { eventId: EVENT_ID, gameId: 'game-1' };
  const earlier = '2099-10-03T16:55:00.000Z';

  it('reads a slot\'s and a Game\'s lock options by the subject in the path, mapped as the service answered them', async () => {
    const { handlers, lockTimes } = fakes();
    const mapped = { lock: { locksAt: LOCK_AT.toISOString(), lockSource: LockSource.START_TIME }, adjustRefusal: null, latestLocksAt: LOCK_AT.toISOString(), clear: { refusal: 'LOCK_NOT_SET_BY_ADMIN', consequence: null } };

    await expect(callHandler(handlers.getSeasonSlotLockOptions, stubRequest({ params: slotParams, authUser: admin }))).resolves.toEqual(expect.objectContaining({ body: mapped }));
    await expect(callHandler(handlers.getGameLockOptions, stubRequest({ params: gameParams, authUser: admin }))).resolves.toEqual(expect.objectContaining({ body: mapped }));
    expect(lockTimes.adminLockOptions.mock.calls).toEqual([[EVENT_ID, { seasonSlotId: 'slot-1' }], [EVENT_ID, { gameId: 'game-1' }]]);
  });

  it('sets and clears a slot\'s and a Game\'s lock as the signed-in root admin, answering whom each move tells', async () => {
    const { handlers, lockTimes } = fakes();
    const actor = { userId: admin.userId };

    await expect(callHandler(handlers.setSeasonSlotLock, stubRequest({ params: slotParams, body: { locksAt: earlier }, authUser: admin }))).resolves.toEqual(expect.objectContaining({ body: { sportEventId: EVENT_ID, consequence: { toldOfMove: { contests: 2, leagues: 1 } } } }));
    await callHandler(handlers.setGameLock, stubRequest({ params: gameParams, body: { locksAt: earlier }, authUser: admin }));
    await expect(callHandler(handlers.clearSeasonSlotLock, stubRequest({ params: slotParams, authUser: admin }))).resolves.toEqual(expect.objectContaining({ body: { sportEventId: EVENT_ID, consequence: { toldOfMove: { contests: 1, leagues: 1 } } } }));
    await callHandler(handlers.clearGameLock, stubRequest({ params: gameParams, authUser: admin }));

    expect(lockTimes.setAdminLock.mock.calls).toEqual([[EVENT_ID, { seasonSlotId: 'slot-1' }, new Date(earlier), actor], [EVENT_ID, { gameId: 'game-1' }, new Date(earlier), actor]]);
    expect(lockTimes.clearAdminLock.mock.calls).toEqual([[EVENT_ID, { seasonSlotId: 'slot-1' }, actor], [EVENT_ID, { gameId: 'game-1' }, actor]]);
  });

  it('refuses to move a lock with no one signed in rather than log a blank actor', async () => {
    const { handlers, lockTimes } = fakes();

    await expect(callHandler(handlers.setSeasonSlotLock, stubRequest({ params: slotParams, body: { locksAt: earlier } }))).rejects.toThrow('without a signed-in user');
    await expect(callHandler(handlers.clearGameLock, stubRequest({ params: gameParams }))).rejects.toThrow('without a signed-in user');
    expect(lockTimes.setAdminLock).not.toHaveBeenCalled();
    expect(lockTimes.clearAdminLock).not.toHaveBeenCalled();
  });
});
