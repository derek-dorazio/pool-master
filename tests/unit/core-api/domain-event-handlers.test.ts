import { JobSchedule, JobStartedAs, BackgroundJobSubjectKind, BackgroundJobType, ContestEntryStatus, ContestStatus, isDeclaredStatusMove, JobTrigger, ProviderCode, ProviderSyncStart, SeasonScheduleState, SeasonSlotStatus, SPORT_EVENT_STATUS_MOVES, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import {
  DOMAIN_EVENT_HANDLERS,
  DomainEventType,
  DomainEvents,
  type ContestEntrySlotStatusChanged,
  type ContestStatusChanged,
  type WriterDomainEvent,
  type DomainEventHandler,
  type DomainEventHandlerContext,
  type DomainEventHandlerMap,
  type GameDecided,
  type MatchGameDecided,
  type SportEventFieldSynced,
  type SportEventRescheduled,
  type SportEventResultsChanged,
  type SportEventStatusChanged,
} from '../../../packages/core-api/src/modules/domain-events';
import {
  DOMAIN_EVENT_TABLE_END,
  DOMAIN_EVENT_TABLE_START,
  renderDomainEventTable,
  withDomainEventTable,
} from '../../../packages/core-api/src/modules/domain-events/domain-event-table';
import { inMemoryBackgroundJobs, TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { eventContestsActivationJob } from '../../support/slot-tiebreaker-jobs';
import { NOBODY_TOLD } from '../../support/domain-events';
import { scheduleDoorOf } from '../../support/job-schedule-doors';
import { CLEAR_EVENT_PAGES_ON } from '../../../packages/core-api/src/modules/event-pages/clear-event-pages-job';
import { eventChangedJob, recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { expectDefined } from '../../support/expect-defined';
import { DISCARD_BACKGROUND_JOB, RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { buildPlayerTierSetsJobHandler } from '../../../packages/core-api/src/modules/events/player-tier-sets-job';
import { settleContestJobHandler } from '../../../packages/core-api/src/modules/contests/settle-slot-job-requests';
import { recheckAllRemindersJobHandler, recheckEventRemindersJobHandler } from '../../../packages/core-api/src/modules/notifications/recheck-reminders-job';
import { instanceOf } from '../../support/narrow';
import { mockFn } from '../../support/mock-fn';
import { endOfAnswer, jobsOfAnswer } from '../../support/job-answers';
import type { ContestRepository } from '@poolmaster/shared/db';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';
/** The Provider row a sync read, as its follow-ups name it (#3421). */
const PROVIDER_ROW = { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE };

const START = new Date('2026-05-02T20:00:00.000Z');
const SETTLE_AT = new Date('2026-05-04T23:00:00.000Z');
/** When a test's rating run rated its league. */
const RATED_AT = new Date('2026-05-05T01:00:00.000Z');

function statusChanged(from: SportEventStatus, to: SportEventStatus, overrides: Partial<SportEventStatusChanged> = {}): SportEventStatusChanged {
  return {
    type: DomainEventType.SPORT_EVENT_STATUS_CHANGED,
    sportEvent: { id: 'sport-event-1', sportLeagueId: 'sport-league-1', startDate: START },
    from,
    to,
    ...overrides,
  };
}

function rescheduled(status: SportEventStatus): SportEventRescheduled {
  return {
    type: DomainEventType.SPORT_EVENT_RESCHEDULED,
    sportEvent: { id: 'sport-event-1', startDate: START, status },
    membersToldRecently: false,
  };
}

function weekStatusChanged(from: ContestEntryStatus, to: ContestEntryStatus): ContestEntrySlotStatusChanged {
  return {
    type: DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED,
    contestEntrySlot: { contestId: 'contest-1', contestEntryId: 'entry-1', contestSeasonSlotId: 'contest-slot-1' },
    from,
    to,
  };
}

function contestChanged(from: readonly ContestStatus[], to: ContestStatus, overrides: Partial<ContestStatusChanged> = {}): ContestStatusChanged {
  return { type: DomainEventType.CONTEST_STATUS_CHANGED, contest: { id: 'contest-1' }, from, to, sportEventId: 'sport-event-1', ...overrides };
}

/**
 * A real queue over the in-memory job table, whose wake is watched. The handler map is the unit
 * here: the start its jobs record is the queue's input, set by whichever entry point's write collects.
 */
function watchedQueue() {
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });
  jest.spyOn(queue, 'queued');
  return queue;
}

function domainEvents(overrides: Partial<ConstructorParameters<typeof DomainEvents>[0]> = {}) {
  const queue = overrides.queue ?? watchedQueue();
  return {
    queue,
    events: new DomainEvents({ queue, sportEventChanged: NOBODY_TOLD, ...overrides }),
  };
}

const typesOf = (jobs: readonly BackgroundJobRequest[]) => jobs.map((job) => job.type);

const DECIDED_AT = new Date('2026-05-02T23:30:00.000Z');

const resultsChanged: SportEventResultsChanged = { type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: 'sport-event-1' };
const gameDecided: GameDecided = { type: DomainEventType.GAME_DECIDED, sportEventId: 'sport-event-1', sportEventRoundMatchId: 'game-1', decidedAt: DECIDED_AT };

/** The job looking again at the event's contests' entry reminders, one waiting per event. */
const REMINDERS_RECHECK = {
  type: BackgroundJobType.RECHECK_EVENT_REMINDERS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
  dedupeKey: 'RECHECK_EVENT_REMINDERS:sport-event-1',
  subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: 'sport-event-1' },
};
const LIVE_STANDINGS = {
  type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
  dedupeKey: 'SPORT_EVENT_LIVE_STANDINGS:sport-event-1',
};
/** The event pages' one waiting clear (#3884). */
const EVENT_PAGES_CLEAR: unknown = expect.objectContaining({ type: BackgroundJobType.CLEAR_EVENT_PAGES, payload: { round: 'FIRST' }, dedupeKey: BackgroundJobType.CLEAR_EVENT_PAGES });

describe('DOMAIN_EVENT_HANDLERS, the one map of what follows each change', () => {
  it('is pinned: adding, removing or reordering a follow-up changes this list, so it shows in review', () => {
    const pinned = Object.fromEntries(Object.entries(DOMAIN_EVENT_HANDLERS).map(([type, handlers]) => [type, handlers.map((handler) => handler.key)]));

    expect(pinned).toEqual({
      SPORT_EVENT_STATUS_CHANGED: [
        'tell-leagues-event-cancelled',
        'build-player-tier-sets-on-release',
        'clear-event-pages-on-event-status',
      ],
      SPORT_EVENT_RESCHEDULED: [
        'tell-leagues-event-rescheduled',
        'clear-event-pages-on-rescheduled',
      ],
      SPORT_EVENT_RESULTS_CHANGED: [
        'tell-live-standings-for-changed-results',
      ],
      SPORT_EVENT_GAMES_CHANGED: [
        'recheck-event-reminders',
        'clear-event-pages-on-games-changed',
      ],
      SPORT_EVENT_BRACKET_WRITTEN: [
        'refresh-bracket-written-slot-dates',
        'refresh-bracket-written-locks',
        'refresh-bracket-written-slot-tiebreakers',
      ],
      GAMES_PLACED_PAST_SCORES_WINDOW: [
        'sync-scores-of-late-placed-games',
      ],
      MATCHES_PLACEABLE: [
        'sync-field-of-placeable-matches',
      ],
      GAME_DECIDED: [
        'recheck-event-reminders-for-decided-game',
        'tell-live-standings-for-decided-game',
      ],
      MATCH_GAME_DECIDED: [
        'settle-decided-game-contests',
      ],
      CONTEST_ENTRY_SLOT_STATUS_CHANGED: [],
      CONTEST_STATUS_CHANGED: [
        'tell-league-contest-started',
        'tell-league-contest-settled',
        'crown-contest-cups',
        'time-opened-contest-go-live',
      ],
      SPORT_EVENT_FIELD_SYNCED: [
        'value-synced-field',
      ],
      PARTICIPANT_PROVIDER_MAPPED: [
        'resolve-mapped-participant-findings',
      ],
      PARTICIPANT_NAMES_CHANGED: [
        'raise-participant-event-versions',
      ],
      GAMES_POSTPONED_OR_MOVED: [
        'void-unplayed-game-picks',
        'clear-event-pages-on-games-postponed',
      ],
      GAME_PICKS_VOIDED: [
        'reopen-voided-entry-weeks',
      ],
      SLOT_TIEBREAKER_GAMES_CHANGED: [
        'tell-tiebreaker-game-changed',
      ],
      SEASON_SLOT_STATUS_CHANGED: [
        'settle-finished-slot-contests',
        'rate-league-on-slot-completed',
        'crown-slot-cups',
        'clear-event-pages-on-slot-status',
      ],
      CONTEST_LOCKS_MOVED: [
        'time-moved-locks-go-live',
        'recheck-event-reminders-for-moved-locks',
        'tell-contests-lock-moved',
        'clear-event-pages-on-locks-moved',
      ],
      GAME_PLAYER_SCORES_WRITTEN: [
        'rate-league-on-scores-written',
      ],
      PLAYER_FIELD_ROWS_WRITTEN: [
        'rate-league-on-player-field-rows',
      ],
      PLAYER_RATINGS_WRITTEN: [
        'score-unscored-rating-games',
        'backfill-rating-box-scores',
        'build-player-tier-sets-on-ratings',
      ],
      CONTEST_EVENT_STANDINGS_FROZEN: [
        'tell-live-standings-for-frozen-standings',
      ],
      CONTEST_RESULTS_CORRECTED: [
        'tell-commissioners-results-corrected',
        'flag-crowned-cup-correction',
      ],
      SETTLED_SLOT_CORRECTED: [
        'resettle-corrected-slot',
      ],
      SPORT_LEAGUE_LOCK_PROFILE_CHANGED: [
        'refresh-lock-profile-locks',
      ],
      SPORT_LEAGUE_SEASON_CREATED: [
        'sync-created-season',
      ],
      SEASON_SCHEDULE_STATE_CHANGED: [
        'crown-season-cups',
      ],
      ENTRY_REMINDER_HOURS_CHANGED: [
        'recheck-all-reminders',
      ],
      CONTEST_ENTRY_REMINDER_SENT: ['send-contest-entry-reminder'],
      SWEEPSTAKES_DRAWN: ['send-sweepstakes-draw-receipts'],
      LEAGUE_CHAMPIONSHIP_YEAR_CLOSED: [
        'send-year-in-review',
      ],
      LEAGUE_MEMBER_JOINED: [
        'tell-member-joined',
        'welcome-joiner',
      ],
      SPORT_EVENTS_CREATED: [
        'clear-event-pages-on-events-created',
      ],
      SPORT_EVENT_DETAILS_CHANGED: [
        'clear-event-pages-on-details-changed',
      ],
      SEASON_SLOT_DATES_MOVED: [
        'clear-event-pages-on-slot-dates-moved',
      ],
      SPORT_EVENT_FIELD_CHANGED: [
        'clear-event-pages-on-field-changed',
      ],
      SEASON_SLOT_SEATS_CHANGED: [
        'clear-event-pages-on-seats-changed',
      ],
      SPORT_EVENT_DELETED: [
        'clear-event-pages-on-event-deleted',
      ],
      PLAYER_TIER_SET_BUILT: [
        'clear-event-pages-on-player-set-built',
      ],
      MATCH_SIDES_CHANGED: [
        'clear-event-pages-on-sides-changed',
      ],
      GAME_CANCELLATIONS_CHANGED: [
        'clear-event-pages-on-cancellations-changed',
      ],
    });
  });

  it('stores every job a handler of the map asks for as a follow-up to a change, whoever made the change', async () => {
    const jobs = inMemoryBackgroundJobs();
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: () => ({ trigger: JobTrigger.ADMIN, startedByUserId: '00000000-0000-4000-8000-0000000000a1' }) });
    const created = { type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId: '00000000-0000-4000-8000-000000000001', sportLeagueSeasonId: '00000000-0000-4000-8000-000000000002', syncStart: ProviderSyncStart.SCHEDULED } as const;

    await queue.enqueueAll((await new DomainEvents({ queue, sportEventChanged: NOBODY_TOLD }).collect(created)).jobs);

    expect(jobs.rows.map((row) => [row.type, row.trigger, row.startedAs])).toEqual([[BackgroundJobType.SYNC_LEAGUE_EVENTS, JobTrigger.ADMIN, JobStartedAs.FOLLOW_UP]]);
  });

  it('does not compile when built over a schedule\'s door or a person\'s own-request door, so no follow-up is stored as anything else', () => {
    // @ts-expect-error A schedule's door states SCHEDULE_RUN; the map takes only the follow-up door.
    const overSchedule = () => new DomainEvents({ queue: scheduleDoorOf(watchedQueue(), JobSchedule.SYNC_TICK), sportEventChanged: NOBODY_TOLD });
    // @ts-expect-error A person's door states OWN_REQUEST; the map takes only the follow-up door.
    const overOwnRequest = () => new DomainEvents({ queue: watchedQueue().as(JobStartedAs.OWN_REQUEST), sportEventChanged: NOBODY_TOLD });

    expect([overSchedule, overOwnRequest]).toHaveLength(2);
  });

  it('has an entry for every domain event type, and no entry for a type that does not exist', () => {
    expect(Object.keys(DOMAIN_EVENT_HANDLERS).sort()).toEqual(Object.values(DomainEventType).sort());
  });

  it('gives every handler a key of its own, so the pin and the generated table name each one once', () => {
    const keys = Object.values(DOMAIN_EVENT_HANDLERS).flatMap((handlers) => handlers.map((handler) => handler.key));

    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it('queues only job types each handler declares, for every status change the model allows, so the generated table is the truth', async () => {
    const { events } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });
    const declared = new Set(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.flatMap((handler) => handler.queues));
    const declaredRescheduled = new Set(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_RESCHEDULED.flatMap((handler) => handler.queues));

    for (const from of Object.values(SportEventStatus)) {
      for (const to of Object.values(SportEventStatus).filter((each) => isDeclaredStatusMove(SPORT_EVENT_STATUS_MOVES, from, each))) {
        for (const type of typesOf((await events.collect(statusChanged(from, to))).jobs)) expect(declared).toContain(type);
      }
    }
    for (const status of Object.values(SportEventStatus)) {
      for (const type of typesOf((await events.collect(rescheduled(status))).jobs)) expect(declaredRescheduled).toContain(type);
    }
    for (const event of [resultsChanged, gameDecided]) {
      const declaredFor = new Set(DOMAIN_EVENT_HANDLERS[event.type].flatMap((handler) => handler.queues));
      for (const type of typesOf((await events.collectResults([event])).jobs)) expect(declaredFor).toContain(type);
    }
    // A week submitted or sent back to draft has no follow-up since boards are computed on read (#3114).
    for (const from of Object.values(ContestEntryStatus)) {
      for (const to of Object.values(ContestEntryStatus)) {
        expect((await events.collect(weekStatusChanged(from, to))).jobs).toEqual([]);
      }
    }
    const declaredContest = new Set(DOMAIN_EVENT_HANDLERS.CONTEST_STATUS_CHANGED.flatMap((handler) => handler.queues));
    for (const from of Object.values(ContestStatus)) {
      for (const to of Object.values(ContestStatus)) {
        const jobs = (await events.collect(contestChanged([from], to))).jobs;
        for (const type of typesOf(jobs)) expect(declaredContest).toContain(type);
      }
    }
  });
});

describe('SPORT_EVENT_STATUS_CHANGED handlers', () => {

  it('takes no contest live when an event starts: contests go live at their locks (#3078)', () => {
    expect(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.flatMap((candidate) => candidate.queues)).not.toContain(BackgroundJobType.ACTIVATE_EVENT_CONTESTS);
  });

  it('settles nothing of its own when an event completes or is cancelled, since it finishes because its slots did (18.A)', () => {
    expect(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.flatMap((handler) => handler.queues)).not.toContain(BackgroundJobType.SETTLE_SLOT_CONTESTS);
  });
});

describe('SPORT_EVENT_FIELD_SYNCED handlers', () => {
  const [follow] = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_FIELD_SYNCED;
  const fieldSynced = (status: SportEventStatus): SportEventFieldSynced => ({
    type: DomainEventType.SPORT_EVENT_FIELD_SYNCED,
    sportEvent: { id: 'sport-event-1', status },
    provider: PROVIDER_ROW,
  });

  it('queues one job per event that tiers and prices the field the sync wrote, carrying only our ids: the sync wrote the games already (#3061)', async () => {
    expect(follow.when?.(fieldSynced(SportEventStatus.DRAFT))).toBe(true);
    expect(await follow.jobs(fieldSynced(SportEventStatus.DRAFT), { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([{
      type: BackgroundJobType.VALUE_SYNCED_FIELD,
      payload: { sportEventId: 'sport-event-1', provider: PROVIDER_ROW },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: 'VALUE_SYNCED_FIELD:sport-event-1',
      subject: { kind: BackgroundJobSubjectKind.SPORT_EVENT, id: 'sport-event-1' },
    }]);
  });

  it('follows a sync of every event still to be played, and of no finished or cancelled one', () => {
    for (const status of [SportEventStatus.DRAFT, SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS]) {
      expect(follow.when?.(fieldSynced(status))).toBe(true);
    }
    for (const status of [SportEventStatus.COMPLETED, SportEventStatus.CANCELLED]) {
      expect(follow.when?.(fieldSynced(status))).toBe(false);
    }
  });
});

describe('SPORT_LEAGUE_LOCK_PROFILE_CHANGED handlers (#3080)', () => {
  const [refresh] = DOMAIN_EVENT_HANDLERS.SPORT_LEAGUE_LOCK_PROFILE_CHANGED;
  const changed = (sportEventIds: readonly string[]) => ({ type: DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED, sportLeagueId: 'league-1', fromPlatformLockProfileId: 'standard', toPlatformLockProfileId: 'early-start', sportEventIds } as const);

  it('queues one lock refresh for each event the new profile moves, by id only, each held to one waiting per event, and none for a change that moves no event', async () => {
    const context = { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD };

    const jobs = await refresh.jobs(changed(['event-1', 'event-2']), context);
    expect(jobs.map(({ type, payload, dedupeKey }) => ({ type, payload, dedupeKey }))).toEqual([
      { type: BackgroundJobType.REFRESH_EVENT_LOCKS, payload: { sportEventId: 'event-1' }, dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:event-1` },
      { type: BackgroundJobType.REFRESH_EVENT_LOCKS, payload: { sportEventId: 'event-2' }, dedupeKey: `${BackgroundJobType.REFRESH_EVENT_LOCKS}:event-2` },
    ]);
    expect(await refresh.jobs(changed([]), context)).toEqual([]);
  });
});

describe('SPORT_LEAGUE_SEASON_CREATED handlers', () => {
  const [sync] = DOMAIN_EVENT_HANDLERS.SPORT_LEAGUE_SEASON_CREATED;

  const sportLeagueId = '00000000-0000-4000-8000-000000000001';
  const sportLeagueSeasonId = '00000000-0000-4000-8000-000000000002';

  it('queues one events sync of the league that a root admin\'s new Season names, so its events are read at once, when the clock starts its provider\'s syncs', async () => {
    const created = { type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId, sportLeagueSeasonId, syncStart: ProviderSyncStart.SCHEDULED } as const;

    expect(sync.when?.(created) ?? true).toBe(true);
    expect(await sync.jobs(created, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.SYNC_LEAGUE_EVENTS,
      payload: { of: SyncLeagueEventsOf.SEASON, sportLeagueId, sportLeagueSeasonId },
      sportLeagueId,
    })]);
  });

  it('queues no events sync for a Season whose provider\'s syncs start on load, which has no document to read until one is loaded', () => {
    const created = { type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId, sportLeagueSeasonId, syncStart: ProviderSyncStart.ON_LOAD } as const;

    expect(sync.when?.(created)).toBe(false);
  });
});

describe('PARTICIPANT_PROVIDER_MAPPED handlers', () => {
  const [resolve] = DOMAIN_EVENT_HANDLERS.PARTICIPANT_PROVIDER_MAPPED;

  it('queues one job that resolves the unmapped participant findings of every feed id the write mapped', async () => {
    const mapped = { type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED, sportLeagueId: 'league-1', provider: PROVIDER_ROW, externalIds: ['p-1', 'p-2'] } as const;

    expect(resolve.when?.(mapped)).toBe(true);
    expect(await resolve.jobs(mapped, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS,
      payload: { sportLeagueId: 'league-1', provider: PROVIDER_ROW, externalIds: ['p-1', 'p-2'] },
      sportLeagueId: 'league-1',
    })]);
  });

  it('queues nothing for a write that mapped no feed id', () => {
    expect(resolve.when?.({ type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED, sportLeagueId: 'league-1', provider: PROVIDER_ROW, externalIds: [] })).toBe(false);
  });
});

describe('PARTICIPANT_NAMES_CHANGED handlers (#3910)', () => {
  const [raise] = DOMAIN_EVENT_HANDLERS.PARTICIPANT_NAMES_CHANGED;

  it('queues one job that raises the schedule version of every event showing the participants the write renamed, each named once', async () => {
    const renamed = { type: DomainEventType.PARTICIPANT_NAMES_CHANGED, participantIds: ['p-2', 'p-1', 'p-2'] } as const;

    expect(raise.when).toBeUndefined();
    expect(await raise.jobs(renamed, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS,
      payload: { participantIds: ['p-1', 'p-2'] },
    })]);
  });
});

describe('Status bubbling handlers (#2013)', () => {
  it('a slot that starts or finishes takes no contest live: contests go live at their locks, whatever the feed calls the slot (#3078)', () => {
    expect(DOMAIN_EVENT_HANDLERS.SEASON_SLOT_STATUS_CHANGED.flatMap((candidate) => candidate.queues)).not.toContain(BackgroundJobType.ACTIVATE_EVENT_CONTESTS);
  });

  it('a slot that completes or is cancelled queues the settlement of its contests at the moment it finished, held to one waiting per slot; a slot that starts queues none', async () => {
    const settleSlot = expectDefined(DOMAIN_EVENT_HANDLERS.SEASON_SLOT_STATUS_CHANGED.find((handler) => handler.key === 'settle-finished-slot-contests'), 'handler');
    const moved = (to: SeasonSlotStatus) => ({ type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot: false, from: SeasonSlotStatus.IN_PROGRESS, to, changedAt: SETTLE_AT } as const);

    for (const to of [SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]) {
      expect(settleSlot.when?.(moved(to))).toBe(true);
      expect(await settleSlot.jobs(moved(to), { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
        type: BackgroundJobType.SETTLE_SLOT_CONTESTS,
        payload: { seasonSlotId: 'slot-1', sportEventId: 'event-1', settleAt: SETTLE_AT.toISOString() },
        sportEventId: 'event-1',
        dedupeKey: 'SETTLE_SLOT_CONTESTS:slot-1',
      })]);
    }
    expect(settleSlot.when?.(moved(SeasonSlotStatus.IN_PROGRESS))).toBe(false);
  });
});

describe('Player rating handlers (#2028)', () => {
  const rateOnSlot = expectDefined(DOMAIN_EVENT_HANDLERS.SEASON_SLOT_STATUS_CHANGED.find((handler) => handler.key === 'rate-league-on-slot-completed'), 'handler');
  const [rateOnScores] = DOMAIN_EVENT_HANDLERS.GAME_PLAYER_SCORES_WRITTEN;
  const [rateOnField] = DOMAIN_EVENT_HANDLERS.PLAYER_FIELD_ROWS_WRITTEN;
  const [scoreUnscored] = DOMAIN_EVENT_HANDLERS.PLAYER_RATINGS_WRITTEN;
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });
  const RATE_LEAGUE: unknown = expect.objectContaining({ type: BackgroundJobType.RATE_LEAGUE_PLAYERS, payload: { sportLeagueId: 'league-1' }, dedupeKey: 'RATE_LEAGUE_PLAYERS:league-1' });
  const slotMoved = (to: SeasonSlotStatus, isTestSlot = false) => ({ type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot, from: SeasonSlotStatus.IN_PROGRESS, to, changedAt: SETTLE_AT } as const);

  it('a Season slot completed rates its league again, held to one waiting per league; a test slot or a slot not completed queues none', async () => {
    expect(rateOnSlot.when?.(slotMoved(SeasonSlotStatus.COMPLETED))).toBe(true);
    expect(await rateOnSlot.jobs(slotMoved(SeasonSlotStatus.COMPLETED), context())).toEqual([RATE_LEAGUE]);
    expect(rateOnSlot.when?.(slotMoved(SeasonSlotStatus.COMPLETED, true))).toBe(false);
    expect(rateOnSlot.when?.(slotMoved(SeasonSlotStatus.CANCELLED))).toBe(false);
  });

  it('scores written for Games a rating window may hold rate the league again; scores of Games still being played do not', async () => {
    const written = (inRatingWindow: boolean) => ({ type: DomainEventType.GAME_PLAYER_SCORES_WRITTEN, sportLeagueId: 'league-1', inRatingWindow, contestScoredSportEventIds: [] } as const);

    expect(rateOnScores.when?.(written(true))).toBe(true);
    expect(await rateOnScores.jobs(written(true), context())).toEqual([RATE_LEAGUE]);
    expect(rateOnScores.when?.(written(false))).toBe(false);
  });

  it('a player field written rates its league again', async () => {
    expect(await rateOnField.jobs({ type: DomainEventType.PLAYER_FIELD_ROWS_WRITTEN, sportLeagueId: 'league-1', sportEventId: 'event-1' }, context())).toEqual([RATE_LEAGUE]);
  });

  it('a rating run that found Games unscored under the composite queues one scoring per event naming its Games; one that found none queues nothing', async () => {
    const written = (unscoredGames: { sportEventId: string; sportEventRoundMatchGameIds: string[] }[]) => ({ type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames, missingHistoryProviderCode: null, asOfSeasonSlotId: null, ratedAt: RATED_AT } as const);

    expect(scoreUnscored.when?.(written([]))).toBe(false);
    expect(await scoreUnscored.jobs(written([{ sportEventId: 'event-1', sportEventRoundMatchGameIds: ['g2', 'g1'] }, { sportEventId: 'event-2', sportEventRoundMatchGameIds: ['g3'] }]), context()))
      .toEqual([
        expect.objectContaining({ type: BackgroundJobType.SCORE_GAME_PLAYERS, payload: { sportLeagueId: 'league-1', sportEventId: 'event-1', sportEventRoundMatchGameIds: ['g1', 'g2'] } }),
        expect.objectContaining({ type: BackgroundJobType.SCORE_GAME_PLAYERS, payload: { sportLeagueId: 'league-1', sportEventId: 'event-2', sportEventRoundMatchGameIds: ['g3'] } }),
      ]);
  });

  it('the same Games of an event asked to be scored twice share one dedupe key, so a second rating run before the scoring job runs queues none, while other Games get a key of their own', async () => {
    const written = (sportEventRoundMatchGameIds: string[]) => ({ type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames: [{ sportEventId: 'event-1', sportEventRoundMatchGameIds }], missingHistoryProviderCode: null, asOfSeasonSlotId: null, ratedAt: RATED_AT } as const);
    const keyOf = async (sportEventRoundMatchGameIds: string[]) => (await scoreUnscored.jobs(written(sportEventRoundMatchGameIds), context()))[0]?.dedupeKey;

    const first = await keyOf(['game-a', 'game-b']);
    expect(first).toMatch(/^SCORE_GAME_PLAYERS:event-1:[0-9a-f]{64}$/);
    expect(await keyOf(['game-b', 'game-a'])).toBe(first);
    expect(await keyOf(['game-a'])).not.toBe(first);
  });
});

describe('The rating box score backfill handler (#2029)', () => {
  const backfillMissing = expectDefined(DOMAIN_EVENT_HANDLERS.PLAYER_RATINGS_WRITTEN.find((handler) => handler.key === 'backfill-rating-box-scores'), 'handler');
  const written = (missingHistoryProviderCode: ProviderCode | null) => ({ type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames: [], missingHistoryProviderCode, asOfSeasonSlotId: null, ratedAt: RATED_AT } as const);

  it('a rating run missing history in a provider-synced league queues one backfill of its league from that Provider, held to one waiting; one missing nothing queues none', async () => {
    const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: inMemoryBackgroundJobs(), currentStart: () => TEST_JOB_START });

    expect(backfillMissing.when?.(written(null))).toBe(false);
    expect(backfillMissing.when?.(written(ProviderCode.BALLDONTLIE))).toBe(true);
    expect(await backfillMissing.jobs(written(ProviderCode.BALLDONTLIE), { queue, sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
      payload: { sportLeagueId: 'league-1', askedGameIds: [] },
      dedupeKey: 'BACKFILL_RATING_BOX_SCORES:league-1',
    })]);
    expect(await backfillMissing.jobs(written(null), { queue, sportEventChanged: NOBODY_TOLD })).toEqual([]);
  });
});

describe('The player tier set handlers (#2030)', () => {
  const onRelease = expectDefined(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.find((handler) => handler.key === 'build-player-tier-sets-on-release'), 'handler');
  const onRatings = expectDefined(DOMAIN_EVENT_HANDLERS.PLAYER_RATINGS_WRITTEN.find((handler) => handler.key === 'build-player-tier-sets-on-ratings'), 'handler');
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

  it('an event released queues one build of its league\'s first player sets, from no rating slot; no other status move does', async () => {
    const moved = (from: SportEventStatus, to: SportEventStatus) => ({ type: DomainEventType.SPORT_EVENT_STATUS_CHANGED, sportEvent: { id: 'event-1', sportLeagueId: 'league-1', startDate: START }, from, to } as const);

    expect(onRelease.when?.(moved(SportEventStatus.DRAFT, SportEventStatus.SCHEDULED))).toBe(true);
    expect(onRelease.when?.(moved(SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS))).toBe(false);
    expect(await onRelease.jobs(moved(SportEventStatus.DRAFT, SportEventStatus.SCHEDULED), context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.BUILD_PLAYER_TIER_SETS,
      payload: { of: 'FIRST_SLOTS' as const, sportLeagueId: 'league-1' },
      dedupeKey: 'BUILD_PLAYER_TIER_SETS:league-1:release',
    })]);
  });

  it('a league\'s players rated again queue one build of its due player sets from the slot the ratings are as of, held to one waiting per slot and rating run', async () => {
    const written = { type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames: [], missingHistoryProviderCode: null, asOfSeasonSlotId: 'slot-5', ratedAt: RATED_AT } as const;

    expect(onRatings.when).toBeUndefined();
    expect(await onRatings.jobs(written, context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.BUILD_PLAYER_TIER_SETS,
      payload: { of: 'RATINGS' as const, sportLeagueId: 'league-1', ratedAsOfSeasonSlotId: 'slot-5', ratedAt: RATED_AT.toISOString() },
      dedupeKey: `BUILD_PLAYER_TIER_SETS:league-1:slot-5:${RATED_AT.toISOString()}`,
    })]);
  });

  it('a league\'s players rated as of no completed slot queue a build of its first slots, the same build a release waits as', async () => {
    const written = { type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames: [], missingHistoryProviderCode: null, asOfSeasonSlotId: null, ratedAt: RATED_AT } as const;

    expect(await onRatings.jobs(written, context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.BUILD_PLAYER_TIER_SETS,
      payload: { of: 'FIRST_SLOTS' as const, sportLeagueId: 'league-1' },
      dedupeKey: 'BUILD_PLAYER_TIER_SETS:league-1:release',
    })]);
  });
});

describe('Rescheduled slot handlers (#2689)', () => {
  it('locks set or moved queue the go-live job to work out its time again and recheck the event\'s reminders from the new lock, one of each waiting per event (#3078)', async () => {
    const { events } = domainEvents();
    const moved = { type: DomainEventType.CONTEST_LOCKS_MOVED, sportEventId: 'event-1', slotLocks: [], gameLocks: [] } as const;

    expect((await events.collectAll([moved, moved])).jobs.map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.ACTIVATE_EVENT_CONTESTS, { sportEventId: 'event-1' }, 'ACTIVATE_EVENT_CONTESTS:event-1'],
      [BackgroundJobType.RECHECK_EVENT_REMINDERS, { sportEventId: 'event-1' }, 'RECHECK_EVENT_REMINDERS:event-1'],
      [BackgroundJobType.CLEAR_EVENT_PAGES, { round: 'FIRST' }, BackgroundJobType.CLEAR_EVENT_PAGES],
    ]);
  });

  it('asks the contests on the event to tell a moved lock only when a lock it names had one before, never for locks set for the first time (#3440)', async () => {
    const notice = recordingSportEventChangedNotice();
    const { events } = domainEvents({ sportEventChanged: notice });
    const firstLock = { seasonSlotId: 'week-5', locksAt: new Date('2027-10-08T00:10:00Z'), previousLocksAt: null };
    const set = { type: DomainEventType.CONTEST_LOCKS_MOVED, sportEventId: 'event-1', slotLocks: [firstLock], gameLocks: [] } as const;
    const moved = { ...set, slotLocks: [{ ...firstLock, previousLocksAt: new Date('2027-10-07T00:10:00Z') }] } as const;

    await events.collectAll([set]);
    expect(notice.lockMovedJobs).not.toHaveBeenCalled();

    expect(typesOf((await events.collectAll([moved])).jobs)).toContain(BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS);
    expect(notice.lockMovedJobs).toHaveBeenCalledWith(moved);
  });
});

describe('Status derivations are not follow-ups (#3111)', () => {
  it('no write queues a derived fact of its event but a root admin\'s bracket write, whose slot dates, locks and tiebreaker games alone still follow by job, and a sport league\'s new lock profile, whose events\' locks follow by job, one per event (#3080); every event writer derives them and every status in its own unit of work (#3111)', () => {
    const derivedJobs: ReadonlySet<string> = new Set([
      BackgroundJobType.REFRESH_SEASON_SLOT_DATES, BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, BackgroundJobType.REFRESH_EVENT_LOCKS,
    ]);
    const queuedBy = Object.entries(DOMAIN_EVENT_HANDLERS).flatMap(([type, handlers]: [string, readonly { queues: readonly string[] }[]]) => handlers.flatMap((handler) => handler.queues.filter((job) => derivedJobs.has(job)).map((job) => [type, job])));
    expect(queuedBy).toEqual([
      [DomainEventType.SPORT_EVENT_BRACKET_WRITTEN, BackgroundJobType.REFRESH_SEASON_SLOT_DATES],
      [DomainEventType.SPORT_EVENT_BRACKET_WRITTEN, BackgroundJobType.REFRESH_EVENT_LOCKS],
      [DomainEventType.SPORT_EVENT_BRACKET_WRITTEN, BackgroundJobType.REFRESH_SLOT_TIEBREAKERS],
      [DomainEventType.SPORT_LEAGUE_LOCK_PROFILE_CHANGED, BackgroundJobType.REFRESH_EVENT_LOCKS],
    ]);
  });
});

describe('Cup crowning handlers (#2036)', () => {
  const crownContestCups = expectDefined(DOMAIN_EVENT_HANDLERS.CONTEST_STATUS_CHANGED.find((handler) => handler.key === 'crown-contest-cups'), 'handler');
  const crownSlotCups = expectDefined(DOMAIN_EVENT_HANDLERS.SEASON_SLOT_STATUS_CHANGED.find((handler) => handler.key === 'crown-slot-cups'), 'handler');
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });
  const slotMoved = (to: SeasonSlotStatus, isTestSlot = false) => ({ type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot, from: SeasonSlotStatus.IN_PROGRESS, to, changedAt: SETTLE_AT } as const);

  it('a contest gone final queues one crowning run over the cups that count it, held to one waiting per contest; any other move queues none', async () => {
    expect(crownContestCups.when?.(contestChanged([ContestStatus.ACTIVE], ContestStatus.COMPLETED))).toBe(true);
    expect(await crownContestCups.jobs(contestChanged([ContestStatus.ACTIVE], ContestStatus.COMPLETED), context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.CROWN_DUE_CUPS,
      payload: { of: 'CONTEST', contestId: 'contest-1' },
      dedupeKey: 'CROWN_DUE_CUPS:CONTEST:contest-1',
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
    })]);
    expect(crownContestCups.when?.(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE))).toBe(false);
  });

  it('a real Season slot completed or cancelled queues one crowning run over every league\'s cups covering it, scoped to its sports league; a test slot or a slot still playing queues none', async () => {
    expect(crownSlotCups.when?.(slotMoved(SeasonSlotStatus.COMPLETED))).toBe(true);
    expect(crownSlotCups.when?.(slotMoved(SeasonSlotStatus.CANCELLED))).toBe(true);
    expect(await crownSlotCups.jobs(slotMoved(SeasonSlotStatus.COMPLETED), context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.CROWN_DUE_CUPS,
      payload: { of: 'SEASON_SLOT', sportLeagueId: 'league-1', seasonSlotId: 'slot-1' },
      dedupeKey: 'CROWN_DUE_CUPS:SEASON_SLOT:slot-1',
      sportLeagueId: 'league-1',
    })]);
    expect(crownSlotCups.when?.(slotMoved(SeasonSlotStatus.COMPLETED, true))).toBe(false);
    expect(crownSlotCups.when?.(slotMoved(SeasonSlotStatus.IN_PROGRESS))).toBe(false);
  });

  it('a Season stated complete queues one crowning run over its all-slots cups, held to one waiting per Season and scoped to its sports league; a schedule cleared or stated incomplete queues none (#2644)', async () => {
    const crownSeasonCups = expectDefined(DOMAIN_EVENT_HANDLERS.SEASON_SCHEDULE_STATE_CHANGED.find((handler) => handler.key === 'crown-season-cups'), 'handler');
    const stated = (from: SeasonScheduleState | null, to: SeasonScheduleState | null) => ({ type: DomainEventType.SEASON_SCHEDULE_STATE_CHANGED, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', from, to, changedAt: SETTLE_AT } as const);

    expect(crownSeasonCups.when?.(stated(null, SeasonScheduleState.COMPLETE))).toBe(true);
    expect(crownSeasonCups.when?.(stated(SeasonScheduleState.INCOMPLETE, SeasonScheduleState.COMPLETE))).toBe(true);
    expect(await crownSeasonCups.jobs(stated(null, SeasonScheduleState.COMPLETE), context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.CROWN_DUE_CUPS,
      payload: { of: 'SEASON', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' },
      dedupeKey: 'CROWN_DUE_CUPS:SEASON:season-1',
      sportLeagueId: 'league-1',
      subject: { kind: BackgroundJobSubjectKind.SPORT_LEAGUE_SEASON, id: 'season-1' },
    })]);
    expect(crownSeasonCups.when?.(stated(SeasonScheduleState.COMPLETE, null))).toBe(false);
    expect(crownSeasonCups.when?.(stated(null, SeasonScheduleState.INCOMPLETE))).toBe(false);
  });
});

describe('SPORT_EVENT_RESCHEDULED handlers', () => {
  const [tell] = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_RESCHEDULED;

  it('tells the leagues on a released event whose start moved, by the event alone', async () => {
    const notice = recordingSportEventChangedNotice();
    const event = rescheduled(SportEventStatus.SCHEDULED);

    expect(await tell.jobs(event, { queue: watchedQueue(), sportEventChanged: notice }))
      .toEqual([eventChangedJob('sport-event-1', 'RESCHEDULED')]);
    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith('sport-event-1', { kind: 'RESCHEDULED' });
  });

  it('tells no league of a feed\'s move inside the gap after members were told of an earlier one (#1735)', () => {
    expect(tell.when?.({ ...rescheduled(SportEventStatus.SCHEDULED), membersToldRecently: true })).toBe(false);
    expect(tell.when?.(rescheduled(SportEventStatus.SCHEDULED))).toBe(true);
  });

  it('tells the leagues of a scheduled event only: a draft\'s commissioners cannot see it, and a started event\'s picks are closed', () => {
    const told = Object.values(SportEventStatus).filter((status) => tell.when?.(rescheduled(status)));

    expect(told).toEqual([SportEventStatus.SCHEDULED]);
  });
});

describe('SPORT_EVENT_RESULTS_CHANGED handlers', () => {
  it('tells its live contests their standings on every change to a score, result, standing, field or game, and the write that changed it wakes the runner once committed', async () => {
    const { queue, events } = domainEvents();

    const written = await events.collectResults([resultsChanged]);

    expect(written.jobs).toEqual([LIVE_STANDINGS]);
    expect(queue.queued).not.toHaveBeenCalled();
    written.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });
});

describe('GAME_DECIDED handlers', () => {
  it('looks again at its contests\' reminders and tells its live contests their standings, and takes no contest live nor settles a squares contest nor clears the event pages, whoever decided the match (#3913)', async () => {
    const { events } = domainEvents();

    expect((await events.collectResults([gameDecided])).jobs).toEqual([REMINDERS_RECHECK, LIVE_STANDINGS]);
  });
});

describe('result changes (#3113)', () => {
  it('are collected only by the results step: a writer\'s collect, collectAll or collectEach of one does not compile, so every result change gives its event a new results version', async () => {
    const { events } = domainEvents();

    // @ts-expect-error a result change is raised only by the event derivations' results step
    await events.collect(resultsChanged);
    // @ts-expect-error a result change is raised only by the event derivations' results step
    await events.collectAll([gameDecided]);
    expect((await events.collectResults([resultsChanged, gameDecided])).jobs.length).toBeGreaterThan(0);
  });
});

describe('MATCH_GAME_DECIDED handlers', () => {
  it('settles the squares contests played on that one Game at the moment it was decided, one job waiting per Game', async () => {
    const { events } = domainEvents();
    const matchGameDecided: MatchGameDecided = { type: DomainEventType.MATCH_GAME_DECIDED, sportEventId: 'sport-event-1', sportEventRoundMatchGameId: 'game-1-g3', decidedAt: DECIDED_AT };

    expect((await events.collect(matchGameDecided)).jobs).toEqual([{
      type: BackgroundJobType.SETTLE_GAME_CONTESTS,
      payload: { sportEventId: 'sport-event-1', sportEventRoundMatchGameId: 'game-1-g3', completedAt: DECIDED_AT.toISOString() },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: 'SETTLE_GAME_CONTESTS:game-1-g3',
      subject: { kind: BackgroundJobSubjectKind.GAME, id: 'game-1-g3' },
    }]);
  });

  it('wakes the runner once for a write that decides several Games together', async () => {
    const { events, queue } = domainEvents();
    const decidedGame = (id: string): MatchGameDecided => ({ type: DomainEventType.MATCH_GAME_DECIDED, sportEventId: 'sport-event-1', sportEventRoundMatchGameId: id, decidedAt: DECIDED_AT });

    const written = await events.collectAll([decidedGame('game-1-g1'), decidedGame('game-1-g2')]);

    expect(typesOf(written.jobs)).toEqual([BackgroundJobType.SETTLE_GAME_CONTESTS, BackgroundJobType.SETTLE_GAME_CONTESTS]);
    written.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });
});

describe('SPORT_EVENT_GAMES_CHANGED handlers', () => {
  it('looks again at its contests\' reminders, one job waiting per event however many writes; its writer derives its slot dates, locks and tiebreaker games (#3111)', async () => {
    const { events } = domainEvents();
    const gamesChanged = { type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: 'sport-event-1' } as const;

    expect((await events.collect(gamesChanged)).jobs).toEqual([REMINDERS_RECHECK, EVENT_PAGES_CLEAR]);
  });
});

describe('SPORT_EVENT_BRACKET_WRITTEN handlers', () => {
  it('dates the slots, works out the locks and runs the tiebreaker rule again by job, one of each waiting per event however many bracket writes', async () => {
    const { events } = domainEvents();
    const bracketWritten = { type: DomainEventType.SPORT_EVENT_BRACKET_WRITTEN, sportEventId: 'sport-event-1' } as const;
    const job = (type: BackgroundJobType): unknown => expect.objectContaining({ type, payload: { sportEventId: 'sport-event-1' }, dedupeKey: `${type}:sport-event-1` });

    expect((await events.collect(bracketWritten)).jobs).toEqual([
      job(BackgroundJobType.REFRESH_SEASON_SLOT_DATES),
      job(BackgroundJobType.REFRESH_EVENT_LOCKS),
      job(BackgroundJobType.REFRESH_SLOT_TIEBREAKERS),
    ]);
  });
});

describe('GAMES_PLACED_PAST_SCORES_WINDOW handlers (#3278)', () => {
  const [sync] = DOMAIN_EVENT_HANDLERS.GAMES_PLACED_PAST_SCORES_WINDOW;
  const sportEventId = '00000000-0000-4000-8000-000000000003';

  it('queues one scores sync of the event a feed placed Games of after their scores window, so their scores are read at once, when the clock starts its scores provider\'s syncs', async () => {
    const placed = { type: DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW, sportEventId, scoresSyncStart: ProviderSyncStart.SCHEDULED } as const;

    expect(sync.when?.(placed) ?? true).toBe(true);
    expect(await sync.jobs(placed, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.SYNC_EVENT_SCORES,
      payload: { of: 'OWN_RUN', sportEventId },
    })]);
  });

  it('queues no scores sync for an event whose scores provider\'s syncs start on load, which reads its scores when its document is loaded', () => {
    const placed = { type: DomainEventType.GAMES_PLACED_PAST_SCORES_WINDOW, sportEventId, scoresSyncStart: ProviderSyncStart.ON_LOAD } as const;

    expect(sync.when?.(placed)).toBe(false);
  });
});

describe('collecting one write\'s several events (#1969)', () => {
  it('collects one job for a write that raises the same event twice, by the job\'s dedupe key', async () => {
    const { events } = domainEvents();
    const started = contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE);

    const written = await events.collectAll([started, started]);

    expect(written.jobs.map((job) => job.dedupeKey)).toEqual(['CONTEST_STARTED_EMAILS:contest-1']);
  });

  it('keeps every job that has no dedupe key when one write collects several events, since the queue holds no key to merge them by', async () => {
    const queue = watchedQueue();
    const unkeyed: typeof queue.request = (type, payload, options) => ({ ...queue.request(type, payload, options), dedupeKey: undefined });
    const { events } = domainEvents({ queue: { request: unkeyed, queued: () => queue.queued(), startedAs: queue.startedAs } });
    const started = contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE);

    const written = await events.collectAll([started, started]);

    expect(typesOf(written.jobs)).toEqual([BackgroundJobType.CONTEST_STARTED_EMAILS, BackgroundJobType.CONTEST_STARTED_EMAILS]);
  });
});

describe('CONTEST_STATUS_CHANGED handlers', () => {
  const handler = (key: string): DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> => {
    const found = DOMAIN_EVENT_HANDLERS.CONTEST_STATUS_CHANGED.find((candidate) => candidate.key === key);
    if (!found) throw new Error(`No handler ${key}`);
    return found;
  };
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });
  const told = (event: ContestStatusChanged) => DOMAIN_EVENT_HANDLERS.CONTEST_STATUS_CHANGED
    .filter((candidate) => candidate.when?.(event) ?? true).map((candidate) => candidate.key);

  it('tells the league "Contest is live" for an open contest its event\'s start took live, keyed once per contest', async () => {
    const started = handler('tell-league-contest-started');
    const event = contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE);

    expect(started.when?.(event)).toBe(true);
    expect(await started.jobs(event, context())).toEqual([{
      type: BackgroundJobType.CONTEST_STARTED_EMAILS,
      payload: { contestId: 'contest-1', sportEventId: 'sport-event-1' },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: 'CONTEST_STARTED_EMAILS:contest-1',
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
    }]);
  });

  it('tells the league its final results for a contest settlement completed, from any status it settles from', async () => {
    const settled = handler('tell-league-contest-settled');
    const event = contestChanged([ContestStatus.OPEN, ContestStatus.ACTIVE], ContestStatus.COMPLETED, { sportEventId: undefined });

    expect(settled.when?.(event)).toBe(true);
    expect(await settled.jobs(event, context())).toEqual([{
      type: BackgroundJobType.CONTEST_SETTLED_EMAILS,
      payload: { contestId: 'contest-1' },
      sportEventId: undefined,
      runAt: undefined,
      start: TEST_JOB_START, startedAs: JobStartedAs.FOLLOW_UP,
      dedupeKey: 'CONTEST_SETTLED_EMAILS:contest-1',
      subject: { kind: BackgroundJobSubjectKind.CONTEST, id: 'contest-1' },
    }]);
  });

  it('tells nothing when a commissioner opens a draft with no event: its reminders start from the move itself', () => {
    expect(told(contestChanged([ContestStatus.DRAFT], ContestStatus.OPEN, { sportEventId: undefined }))).toEqual([]);
  });

  it('runs the go-live job now on the event a commissioner\'s opened contest goes live on, so it works out that cutoff and waits for it (#2927)', async () => {
    const { events } = domainEvents();

    const opened = await events.collect(contestChanged([ContestStatus.DRAFT], ContestStatus.OPEN, { sportEventId: 'sport-event-1' }));

    expect(opened.jobs).toEqual(expect.arrayContaining([eventContestsActivationJob('sport-event-1', TEST_JOB_START)]));
    expect(told(contestChanged([ContestStatus.DRAFT], ContestStatus.OPEN, { sportEventId: 'sport-event-1' }))).toEqual(['time-opened-contest-go-live']);
  });

  it('runs exactly one email handler for each move it tells, and none for a move it does not', () => {
    expect(told(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE))).toEqual(['tell-league-contest-started']);
    expect(told(contestChanged([ContestStatus.ACTIVE], ContestStatus.COMPLETED))).toEqual(['tell-league-contest-settled', 'crown-contest-cups']);
    expect(told(contestChanged([ContestStatus.DRAFT], ContestStatus.ACTIVE))).toEqual([]);
  });

  it('fails the move of a contest that went live without the event that moved it, rather than queue an email naming none', () => {
    expect(() => handler('tell-league-contest-started').jobs(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE, { sportEventId: undefined }), context()))
      .toThrow('without the sport event that moved it');
  });

  it('reads nothing: collecting the moves of many contests at once costs no read per contest', async () => {
    const refuse = () => { throw new Error('A contest status handler read through its context'); };
    const noReads: Omit<DomainEventHandlerContext, 'queue'> = {
      sportEventChanged: { sportEventChangedJobs: refuse, tiebreakerGamesChangedJobs: refuse, lockMovedJobs: refuse },
    };
    const { events } = domainEvents(noReads);
    const contestIds = Array.from({ length: 20 }, (_, index) => `contest-${index}`);

    const batch = await events.collectEach(
      contestIds.map((id) => contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE, { contest: { id } })),
      (event) => event.contest.id,
    );

    expect(typesOf(batch.jobsFor(contestIds))).toEqual(contestIds.flatMap(() => [BackgroundJobType.CONTEST_STARTED_EMAILS]));
  });
});

describe('DomainEvents.collect', () => {
  it('collects the jobs of each handler whose `when` takes the event, in map order, and wakes the runner only once told the write committed', async () => {
    const { queue, events } = domainEvents();

    const collected = await events.collect(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE));

    expect(typesOf(collected.jobs)).toEqual([BackgroundJobType.CONTEST_STARTED_EMAILS]);
    expect(queue.queued).not.toHaveBeenCalled();
    collected.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });

  it('collects nothing and wakes nothing for an event none of its handlers take', async () => {
    const { queue, events } = domainEvents();

    const collected = await events.collect({ type: DomainEventType.CONTEST_ENTRY_SLOT_STATUS_CHANGED, contestEntrySlot: { contestId: 'contest-1', contestEntryId: 'entry-1', contestSeasonSlotId: 'slot-1' }, from: ContestEntryStatus.DRAFT, to: ContestEntryStatus.SUBMITTED });
    collected.queued();

    expect(collected.jobs).toEqual([]);
    expect(queue.queued).not.toHaveBeenCalled();
  });

  it('fails the collection when a handler\'s read fails, so the writer makes no change without its follow-ups', async () => {
    const notice = recordingSportEventChangedNotice();
    notice.sportEventChangedJobs.mockRejectedValueOnce(new Error('database unavailable'));
    const { events } = domainEvents({ sportEventChanged: notice });

    await expect(events.collect(statusChanged(SportEventStatus.SCHEDULED, SportEventStatus.CANCELLED))).rejects.toThrow('database unavailable');
  });
});

describe('DomainEvents.collectEach, for a guarded batch write', () => {
  const events: SportEventRescheduled[] = [
    { ...rescheduled(SportEventStatus.SCHEDULED), sportEvent: { id: 'event-a', startDate: START, status: SportEventStatus.SCHEDULED } },
    { ...rescheduled(SportEventStatus.SCHEDULED), sportEvent: { id: 'event-b', startDate: START, status: SportEventStatus.SCHEDULED } },
  ];

  it('hands the write the jobs of only the subjects it moved, and wakes the runner once it committed', async () => {
    const { queue, events: domain } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });

    const batch = await domain.collectEach(events, (event) => event.sportEvent.id);

    // The members' notice, and the event pages' clear a moved start queues (#3884).
    expect(batch.jobsFor(['event-b'])).toEqual([eventChangedJob('event-b', 'RESCHEDULED'), expect.objectContaining({ type: BackgroundJobType.CLEAR_EVENT_PAGES })]);
    batch.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });

  it('hands no jobs for a moved subject it was given no event about', async () => {
    const { events: domain } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });

    const batch = await domain.collectEach(events, (event) => event.sportEvent.id);

    expect(batch.jobsFor(['event-c', 'event-a'])).toEqual([eventChangedJob('event-a', 'RESCHEDULED'), expect.objectContaining({ type: BackgroundJobType.CLEAR_EVENT_PAGES })]);
  });

  it('wakes nothing when the write moved none of its subjects', async () => {
    const { queue, events: domain } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });

    const batch = await domain.collectEach(events, (event) => event.sportEvent.id);

    expect(batch.jobsFor([])).toEqual([]);
    batch.queued();
    expect(queue.queued).not.toHaveBeenCalled();
  });

  it('keeps every event\'s jobs when two events are about one subject', async () => {
    const { events: domain } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });
    const twice: SportEventRescheduled[] = [events[0], { ...events[0], sportEvent: { ...events[0].sportEvent, startDate: new Date('2026-04-18T20:00:00.000Z') } }];

    const batch = await domain.collectEach(twice, (event) => event.sportEvent.id);

    // Each move's notice and its event pages' clear; the clear's one key keeps one waiting in the store.
    expect(batch.jobsFor(['event-a'])).toHaveLength(4);
  });
});

describe('The generated domain event table in docs/BACKGROUND-JOBS.md', () => {
  it('lists every handler in map order with the job types it queues', () => {
    expect(renderDomainEventTable(DOMAIN_EVENT_HANDLERS)).toBe([
      DOMAIN_EVENT_TABLE_START,
      '| Domain event | Handler | Queues |',
      '|---|---|---|',
      '| `SPORT_EVENT_STATUS_CHANGED` | `tell-leagues-event-cancelled` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `SPORT_EVENT_STATUS_CHANGED` | `build-player-tier-sets-on-release` | `BUILD_PLAYER_TIER_SETS` |',
      '| `SPORT_EVENT_STATUS_CHANGED` | `clear-event-pages-on-event-status` | `CLEAR_EVENT_PAGES` |',
      '| `SPORT_EVENT_RESCHEDULED` | `tell-leagues-event-rescheduled` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `SPORT_EVENT_RESCHEDULED` | `clear-event-pages-on-rescheduled` | `CLEAR_EVENT_PAGES` |',
      '| `SPORT_EVENT_RESULTS_CHANGED` | `tell-live-standings-for-changed-results` | `SPORT_EVENT_LIVE_STANDINGS` |',
      '| `SPORT_EVENT_GAMES_CHANGED` | `recheck-event-reminders` | `RECHECK_EVENT_REMINDERS` |',
      '| `SPORT_EVENT_GAMES_CHANGED` | `clear-event-pages-on-games-changed` | `CLEAR_EVENT_PAGES` |',
      '| `SPORT_EVENT_BRACKET_WRITTEN` | `refresh-bracket-written-slot-dates` | `REFRESH_SEASON_SLOT_DATES` |',
      '| `SPORT_EVENT_BRACKET_WRITTEN` | `refresh-bracket-written-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `SPORT_EVENT_BRACKET_WRITTEN` | `refresh-bracket-written-slot-tiebreakers` | `REFRESH_SLOT_TIEBREAKERS` |',
      '| `GAMES_PLACED_PAST_SCORES_WINDOW` | `sync-scores-of-late-placed-games` | `SYNC_EVENT_SCORES` |',
      '| `MATCHES_PLACEABLE` | `sync-field-of-placeable-matches` | `SYNC_EVENT_FIELD` |',
      '| `GAME_DECIDED` | `recheck-event-reminders-for-decided-game` | `RECHECK_EVENT_REMINDERS` |',
      '| `GAME_DECIDED` | `tell-live-standings-for-decided-game` | `SPORT_EVENT_LIVE_STANDINGS` |',
      '| `MATCH_GAME_DECIDED` | `settle-decided-game-contests` | `SETTLE_GAME_CONTESTS` |',
      '| `CONTEST_ENTRY_SLOT_STATUS_CHANGED` | none | none |',
      '| `CONTEST_STATUS_CHANGED` | `tell-league-contest-started` | `CONTEST_STARTED_EMAILS` |',
      '| `CONTEST_STATUS_CHANGED` | `tell-league-contest-settled` | `CONTEST_SETTLED_EMAILS` |',
      '| `CONTEST_STATUS_CHANGED` | `crown-contest-cups` | `CROWN_DUE_CUPS` |',
      '| `CONTEST_STATUS_CHANGED` | `time-opened-contest-go-live` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `SPORT_EVENT_FIELD_SYNCED` | `value-synced-field` | `VALUE_SYNCED_FIELD` |',
      '| `PARTICIPANT_PROVIDER_MAPPED` | `resolve-mapped-participant-findings` | `RESOLVE_MAPPED_PARTICIPANT_FINDINGS` |',
      '| `PARTICIPANT_NAMES_CHANGED` | `raise-participant-event-versions` | `RAISE_PARTICIPANT_EVENT_VERSIONS` |',
      '| `GAMES_POSTPONED_OR_MOVED` | `void-unplayed-game-picks` | `VOID_UNPLAYED_GAME_PICKS` |',
      '| `GAMES_POSTPONED_OR_MOVED` | `clear-event-pages-on-games-postponed` | `CLEAR_EVENT_PAGES` |',
      '| `GAME_PICKS_VOIDED` | `reopen-voided-entry-weeks` | `REOPEN_VOIDED_ENTRY_WEEKS` |',
      '| `SLOT_TIEBREAKER_GAMES_CHANGED` | `tell-tiebreaker-game-changed` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `settle-finished-slot-contests` | `SETTLE_SLOT_CONTESTS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `rate-league-on-slot-completed` | `RATE_LEAGUE_PLAYERS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `crown-slot-cups` | `CROWN_DUE_CUPS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `clear-event-pages-on-slot-status` | `CLEAR_EVENT_PAGES` |',
      '| `CONTEST_LOCKS_MOVED` | `time-moved-locks-go-live` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `CONTEST_LOCKS_MOVED` | `recheck-event-reminders-for-moved-locks` | `RECHECK_EVENT_REMINDERS` |',
      '| `CONTEST_LOCKS_MOVED` | `tell-contests-lock-moved` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `CONTEST_LOCKS_MOVED` | `clear-event-pages-on-locks-moved` | `CLEAR_EVENT_PAGES` |',
      '| `GAME_PLAYER_SCORES_WRITTEN` | `rate-league-on-scores-written` | `RATE_LEAGUE_PLAYERS` |',
      '| `PLAYER_FIELD_ROWS_WRITTEN` | `rate-league-on-player-field-rows` | `RATE_LEAGUE_PLAYERS` |',
      '| `PLAYER_RATINGS_WRITTEN` | `score-unscored-rating-games` | `SCORE_GAME_PLAYERS` |',
      '| `PLAYER_RATINGS_WRITTEN` | `backfill-rating-box-scores` | `BACKFILL_RATING_BOX_SCORES` |',
      '| `PLAYER_RATINGS_WRITTEN` | `build-player-tier-sets-on-ratings` | `BUILD_PLAYER_TIER_SETS` |',
      '| `CONTEST_EVENT_STANDINGS_FROZEN` | `tell-live-standings-for-frozen-standings` | `SPORT_EVENT_LIVE_STANDINGS` |',
      '| `CONTEST_RESULTS_CORRECTED` | `tell-commissioners-results-corrected` | `CONTEST_RESULTS_CORRECTED_EMAILS` |',
      '| `CONTEST_RESULTS_CORRECTED` | `flag-crowned-cup-correction` | `FLAG_CROWNED_CUP_CORRECTION` |',
      '| `SETTLED_SLOT_CORRECTED` | `resettle-corrected-slot` | `RESETTLE_SLOT_CONTESTS` |',
      '| `SPORT_LEAGUE_LOCK_PROFILE_CHANGED` | `refresh-lock-profile-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `SPORT_LEAGUE_SEASON_CREATED` | `sync-created-season` | `SYNC_LEAGUE_EVENTS` |',
      '| `SEASON_SCHEDULE_STATE_CHANGED` | `crown-season-cups` | `CROWN_DUE_CUPS` |',
      '| `ENTRY_REMINDER_HOURS_CHANGED` | `recheck-all-reminders` | `RECHECK_ALL_REMINDERS` |',
      '| `CONTEST_ENTRY_REMINDER_SENT` | `send-contest-entry-reminder` | `SEND_CONTEST_ENTRY_REMINDER` |',
      '| `SWEEPSTAKES_DRAWN` | `send-sweepstakes-draw-receipts` | `SWEEPSTAKES_DRAW_RECEIPTS` |',
      '| `LEAGUE_CHAMPIONSHIP_YEAR_CLOSED` | `send-year-in-review` | `YEAR_IN_REVIEW_EMAILS` |',
      '| `LEAGUE_MEMBER_JOINED` | `tell-member-joined` | `LEAGUE_MEMBER_JOINED_EMAIL` |',
      '| `LEAGUE_MEMBER_JOINED` | `welcome-joiner` | `LEAGUE_JOIN_SUCCESS_EMAIL` |',
      '| `SPORT_EVENTS_CREATED` | `clear-event-pages-on-events-created` | `CLEAR_EVENT_PAGES` |',
      '| `SPORT_EVENT_DETAILS_CHANGED` | `clear-event-pages-on-details-changed` | `CLEAR_EVENT_PAGES` |',
      '| `SEASON_SLOT_DATES_MOVED` | `clear-event-pages-on-slot-dates-moved` | `CLEAR_EVENT_PAGES` |',
      '| `SPORT_EVENT_FIELD_CHANGED` | `clear-event-pages-on-field-changed` | `CLEAR_EVENT_PAGES` |',
      '| `SEASON_SLOT_SEATS_CHANGED` | `clear-event-pages-on-seats-changed` | `CLEAR_EVENT_PAGES` |',
      '| `SPORT_EVENT_DELETED` | `clear-event-pages-on-event-deleted` | `CLEAR_EVENT_PAGES` |',
      '| `PLAYER_TIER_SET_BUILT` | `clear-event-pages-on-player-set-built` | `CLEAR_EVENT_PAGES` |',
      '| `MATCH_SIDES_CHANGED` | `clear-event-pages-on-sides-changed` | `CLEAR_EVENT_PAGES` |',
      '| `GAME_CANCELLATIONS_CHANGED` | `clear-event-pages-on-cancellations-changed` | `CLEAR_EVENT_PAGES` |',
      DOMAIN_EVENT_TABLE_END,
    ].join('\n'));
  });

  it('says so on purpose for an event type nothing follows', () => {
    const nothingFollows: DomainEventHandlerMap = { SPORT_EVENT_STATUS_CHANGED: [], SPORT_EVENT_RESCHEDULED: [], SPORT_EVENT_RESULTS_CHANGED: [], SPORT_EVENT_GAMES_CHANGED: [], SPORT_EVENT_BRACKET_WRITTEN: [], GAMES_PLACED_PAST_SCORES_WINDOW: [], MATCHES_PLACEABLE: [], GAME_DECIDED: [], MATCH_GAME_DECIDED: [], CONTEST_ENTRY_SLOT_STATUS_CHANGED: [], CONTEST_STATUS_CHANGED: [], SPORT_EVENT_FIELD_SYNCED: [], PARTICIPANT_PROVIDER_MAPPED: [], PARTICIPANT_NAMES_CHANGED: [], GAMES_POSTPONED_OR_MOVED: [], GAME_PICKS_VOIDED: [], SLOT_TIEBREAKER_GAMES_CHANGED: [], SEASON_SLOT_STATUS_CHANGED: [], CONTEST_LOCKS_MOVED: [], GAME_PLAYER_SCORES_WRITTEN: [], PLAYER_FIELD_ROWS_WRITTEN: [], PLAYER_RATINGS_WRITTEN: [], CONTEST_RESULTS_CORRECTED: [], CONTEST_EVENT_STANDINGS_FROZEN: [], SETTLED_SLOT_CORRECTED: [], SPORT_LEAGUE_LOCK_PROFILE_CHANGED: [], SPORT_LEAGUE_SEASON_CREATED: [], SEASON_SCHEDULE_STATE_CHANGED: [], ENTRY_REMINDER_HOURS_CHANGED: [], LEAGUE_CHAMPIONSHIP_YEAR_CLOSED: [], LEAGUE_MEMBER_JOINED: [], SPORT_EVENTS_CREATED: [], SPORT_EVENT_DETAILS_CHANGED: [], SEASON_SLOT_DATES_MOVED: [], SPORT_EVENT_FIELD_CHANGED: [], SEASON_SLOT_SEATS_CHANGED: [], SPORT_EVENT_DELETED: [], PLAYER_TIER_SET_BUILT: [], MATCH_SIDES_CHANGED: [], GAME_CANCELLATIONS_CHANGED: [], CONTEST_ENTRY_REMINDER_SENT: [], SWEEPSTAKES_DRAWN: [] };

    expect(renderDomainEventTable(nothingFollows)).toContain('| `SPORT_EVENT_RESCHEDULED` | none | none |');
  });

  it('replaces only the table between its markers, and refuses a document without them', () => {
    const document = `before\n${DOMAIN_EVENT_TABLE_START}\nstale\n${DOMAIN_EVENT_TABLE_END}\nafter`;

    expect(withDomainEventTable(document, 'TABLE')).toBe('before\nTABLE\nafter');
    expect(() => withDomainEventTable('no markers here', 'TABLE')).toThrow('markers are missing');
  });
});

/** The box score read a waiting job answers, as `FinalBoxScoreWait` builds it. */
const BOX_SCORE_READ: BackgroundJobRequest = { type: BackgroundJobType.SYNC_EVENT_BOX_SCORES, payload: {}, start: { trigger: JobTrigger.SYSTEM }, startedAs: JobStartedAs.FOLLOW_UP };

describe('settleContestJobHandler', () => {
  it.each([
    ['a contest it completed', { slotsSettled: 1, standingsUpserted: 2, completed: true, waiting: null }, 2],
    ['a contest still waiting for a slot', { slotsSettled: 1, standingsUpserted: 0, completed: false, waiting: null }, 1],
  ])('settles %s at the job\'s settle time and reports each slot it froze, and the contest when it completed', async (_case, settled, changedCount) => {
    const settleContest = jest.fn().mockResolvedValue({ contestId: 'contest-1', ...settled });

    await expect(settleContestJobHandler({ settleContest })({ contestId: 'contest-1', settleAt: '2026-05-31T22:00:00.000Z' })).resolves.toEqual({ changedCount });
    expect(settleContest).toHaveBeenCalledWith('contest-1', { settleAt: new Date('2026-05-31T22:00:00.000Z') });
  });
  it('runs again when a contest picking players waits on its Games\' final box scores, answering the reads it waits on and settling nothing until then', async () => {
    const recheckAt = new Date('2026-05-31T22:02:00.000Z');
    const settleContest = jest.fn().mockResolvedValue({ contestId: 'contest-1', slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: { games: 1, recheckAt, readJobs: [BOX_SCORE_READ] } });

    const answer = await settleContestJobHandler({ settleContest })({ contestId: 'contest-1', settleAt: '2026-05-31T22:00:00.000Z' });

    expect(jobsOfAnswer(answer)).toEqual([BOX_SCORE_READ]);
    const end = await endOfAnswer(answer);
    expect(end).toBeInstanceOf(RunAgainLater);
    expect(end).toMatchObject({ at: recheckAt });
  });
});

describe('buildPlayerTierSetsJobHandler', () => {
  const RATED = '2027-01-10T12:00:00.000Z';
  const payload = { of: 'RATINGS' as const, sportLeagueId: 'league-1', ratedAsOfSeasonSlotId: 'slot-1', ratedAt: RATED };

  it('[RATINGS] builds as of the payload\'s ratings and reports each set it wrote', async () => {
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: ['es-1'], waiting: null, ratedBeforeFinalBoxScores: false });

    await expect(buildPlayerTierSetsJobHandler({ buildDue })(payload)).resolves.toEqual({ changedCount: 1, result: { sportEventSlotIds: ['es-1'] } });
    expect(buildDue).toHaveBeenCalledWith('league-1', 'slot-1', new Date(RATED));
  });
  it('[FIRST_SLOTS] builds the league\'s first slots, with no rated slot and no rating time', async () => {
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: [], waiting: null, ratedBeforeFinalBoxScores: false });

    await buildPlayerTierSetsJobHandler({ buildDue })({ of: 'FIRST_SLOTS' as const, sportLeagueId: 'league-1' });

    expect(buildDue).toHaveBeenCalledWith('league-1', null);
  });
  it('runs again when the rated slot\'s Games wait on their final box scores', async () => {
    const recheckAt = new Date('2027-01-10T12:02:00.000Z');
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: [], waiting: { games: 1, recheckAt, readJobs: [BOX_SCORE_READ] }, ratedBeforeFinalBoxScores: false });

    const answer = await buildPlayerTierSetsJobHandler({ buildDue })(payload);

    expect(jobsOfAnswer(answer)).toEqual([BOX_SCORE_READ]);
    const end = await endOfAnswer(answer);
    expect(end).toBeInstanceOf(RunAgainLater);
    expect(end).toMatchObject({ at: recheckAt });
  });
  it('discards a build whose ratings were written before the slot\'s last final box score read', async () => {
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: [], waiting: null, ratedBeforeFinalBoxScores: true });

    await expect(buildPlayerTierSetsJobHandler({ buildDue })(payload)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});

describe('recheckEventRemindersJobHandler', () => {
  it('marks the event\'s open and live contests due for the reminder sweep at the job\'s run time and reports no count of its own', async () => {
    const recheckRemindersOnEvent = mockFn<ContestRepository['recheckRemindersOnEvent']>(async () => undefined);
    const now = new Date('2026-12-02T10:00:00.000Z');

    await expect(recheckEventRemindersJobHandler({ recheckRemindersOnEvent }, () => now)({ sportEventId: 'sport-event-1' })).resolves.toEqual({ changedCount: 0 });
    expect(recheckRemindersOnEvent).toHaveBeenCalledWith('sport-event-1', now);
  });

  it('marks them due at the clock\'s time when given no clock of its own', async () => {
    const recheckRemindersOnEvent = mockFn<ContestRepository['recheckRemindersOnEvent']>(async () => undefined);
    const before = Date.now();

    await recheckEventRemindersJobHandler({ recheckRemindersOnEvent }, () => new Date())({ sportEventId: 'sport-event-1' });

    const at = instanceOf(recheckRemindersOnEvent.mock.calls[0]?.[1], Date);
    expect(at.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('send-year-in-review', () => {
  it('queues one YEAR_IN_REVIEW_EMAILS job for the league and year that closed, keyed so a second close waits on the same job (#2666)', async () => {
    const sendReview = expectDefined(DOMAIN_EVENT_HANDLERS.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED.find((candidate) => candidate.key === 'send-year-in-review'));

    const jobs = await sendReview.jobs({ type: DomainEventType.LEAGUE_CHAMPIONSHIP_YEAR_CLOSED, leagueId: 'league-1', championshipYear: 2026 }, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

    expect(jobs).toEqual([expect.objectContaining({
      type: BackgroundJobType.YEAR_IN_REVIEW_EMAILS,
      payload: { leagueId: 'league-1', championshipYear: 2026 },
      dedupeKey: 'YEAR_IN_REVIEW_EMAILS:league-1:2026',
    })]);
  });
});

describe('recheck-all-reminders', () => {
  it('queues one RECHECK_ALL_REMINDERS job when the reminder hours change, keyed so a second change waits on the same job', async () => {
    const recheckAll = expectDefined(DOMAIN_EVENT_HANDLERS.ENTRY_REMINDER_HOURS_CHANGED.find((candidate) => candidate.key === 'recheck-all-reminders'));

    const jobs = await recheckAll.jobs({ type: DomainEventType.ENTRY_REMINDER_HOURS_CHANGED }, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

    expect(jobs).toEqual([expect.objectContaining({
      type: BackgroundJobType.RECHECK_ALL_REMINDERS,
      payload: {},
      dedupeKey: BackgroundJobType.RECHECK_ALL_REMINDERS,
    })]);
  });

  it('marks every open and live contest due for the reminder sweep at the job\'s run time and reports no count of its own', async () => {
    const recheckRemindersOfOpenContests = mockFn<ContestRepository['recheckRemindersOfOpenContests']>(async () => undefined);
    const now = new Date('2026-12-05T10:00:00.000Z');

    await expect(recheckAllRemindersJobHandler({ recheckRemindersOfOpenContests }, () => now)()).resolves.toEqual({ changedCount: 0 });
    expect(recheckRemindersOfOpenContests).toHaveBeenCalledWith(now);
  });

  it('marks them due at the clock\'s time when given no clock of its own', async () => {
    const recheckRemindersOfOpenContests = mockFn<ContestRepository['recheckRemindersOfOpenContests']>(async () => undefined);
    const before = Date.now();

    await recheckAllRemindersJobHandler({ recheckRemindersOfOpenContests }, () => new Date())();

    const at = instanceOf(recheckRemindersOfOpenContests.mock.calls[0]?.[0], Date);
    expect(at.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('what follows a Re-settle (18.B)', () => {
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

  it('tells a re-settled contest\'s commissioners and checks its crowned cups once per contest job that re-settled it', async () => {
    const event = { type: DomainEventType.CONTEST_RESULTS_CORRECTED, contestId: 'contest-1', seasonSlotId: 'slot-1', resettleJobId: 'job-1' } as const;
    const jobs = await Promise.all(DOMAIN_EVENT_HANDLERS.CONTEST_RESULTS_CORRECTED.map(async (handler) => handler.jobs(event, context())));

    expect(jobs.flat().map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS, { contestId: 'contest-1', seasonSlotId: 'slot-1', resettleJobId: 'job-1' }, `${BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS}:job-1`],
      [BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION, { contestId: 'contest-1', seasonSlotId: 'slot-1' }, `${BackgroundJobType.FLAG_CROWNED_CUP_CORRECTION}:job-1:contest-1`],
    ]);
  });
});

describe('what follows a correction to a settled slot (#3060)', () => {
  const CORRECTED_AT = new Date('2026-05-04T23:00:00.000Z');
  const DUE = new Date(CORRECTED_AT.getTime() + 30 * 60 * 1000);
  const corrected = (correctedAt: Date) => ({ type: DomainEventType.SETTLED_SLOT_CORRECTED, seasonSlotId: 'slot-1', sportEventId: 'sport-event-1', correctedAt } as const);

  it('queues the slot\'s automatic Re-settle half an hour after the correction, asked for as of then', async () => {
    const jobs = await Promise.all(DOMAIN_EVENT_HANDLERS.SETTLED_SLOT_CORRECTED.map(async (handler) => handler.jobs(corrected(CORRECTED_AT), { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })));

    expect(jobs.flat().map((job) => [job.type, job.payload, job.runAt, job.dedupeKey])).toEqual([
      [BackgroundJobType.RESETTLE_SLOT_CONTESTS, { of: 'CORRECTION', seasonSlotId: 'slot-1', sportEventId: 'sport-event-1', requestedAt: DUE.toISOString(), askedAt: DUE.toISOString() }, DUE, 'RESETTLE_SLOT_CONTESTS:slot-1'],
    ]);
  });

  it('queues one Re-settle for corrections while it waits, and a new one for a correction after it was claimed', async () => {
    const rows = inMemoryBackgroundJobs();
    const { events } = domainEvents({ queue: new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs: rows, currentStart: () => TEST_JOB_START }) });
    const write = async (correctedAt: Date) => {
      const followUps = await events.collectAll([corrected(correctedAt)]);
      await rows.enqueueAll(followUps.jobs);
    };

    await write(CORRECTED_AT);
    await write(new Date(CORRECTED_AT.getTime() + 10 * 60 * 1000));
    expect(rows.rows.filter((row) => row.type === BackgroundJobType.RESETTLE_SLOT_CONTESTS)).toHaveLength(1);

    await rows.claimDue({ now: DUE, limit: 1, leaseUntil: new Date(DUE.getTime() + 60_000) });
    await write(new Date(DUE.getTime() + 60_000));
    expect(rows.rows.filter((row) => row.type === BackgroundJobType.RESETTLE_SLOT_CONTESTS).map((row) => row.status)).toEqual(['RUNNING', 'QUEUED']);
  });
});

describe('The event pages\' clear, one handler over the changes the pages show (#3884)', () => {
  /** One change of each kind an event page shows, as its writer says it. */
  const shown: readonly WriterDomainEvent[] = [
    { type: DomainEventType.SPORT_EVENTS_CREATED, sportEventIds: ['event-1', 'event-2'] },
    { type: DomainEventType.SPORT_EVENT_DETAILS_CHANGED, sportEventId: 'event-1' },
    rescheduled(SportEventStatus.SCHEDULED),
    { type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: ['slot-1'] },
    statusChanged(SportEventStatus.DRAFT, SportEventStatus.SCHEDULED),
    { type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot: false, from: SeasonSlotStatus.SCHEDULED, to: SeasonSlotStatus.IN_PROGRESS, changedAt: SETTLE_AT },
    { type: DomainEventType.CONTEST_LOCKS_MOVED, sportEventId: 'event-1', slotLocks: [], gameLocks: [] },
    { type: DomainEventType.SPORT_EVENT_FIELD_CHANGED, sportEventId: 'event-1' },
    { type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: 'event-1' },
    { type: DomainEventType.GAMES_POSTPONED_OR_MOVED, sportEventId: 'event-1' },
    { type: DomainEventType.SEASON_SLOT_SEATS_CHANGED, seasonSlotId: 'slot-1' },
    { type: DomainEventType.SPORT_EVENT_DELETED, sportEventId: 'event-1' },
    { type: DomainEventType.PLAYER_TIER_SET_BUILT, sportEventId: 'event-1', sportEventSlotId: 'event-slot-1' },
  ];
  /**
   * What only the results step says (#3113) that the pages show: a later side filled and a game
   * cancelled or put back (#3913). A decided game alone is not among them.
   */
  const shownByResults = [
    { type: DomainEventType.MATCH_SIDES_CHANGED, sportEventId: 'event-1' },
    { type: DomainEventType.GAME_CANCELLATIONS_CHANGED, sportEventId: 'event-1' },
  ] as const;
  const read = Object.keys(CLEAR_EVENT_PAGES_ON) as (keyof typeof CLEAR_EVENT_PAGES_ON)[];
  const clearsOf = (jobs: readonly BackgroundJobRequest[]) => jobs.filter((job) => job.type === BackgroundJobType.CLEAR_EVENT_PAGES);

  it('is followed by the one clear handler for each change the pages read, and by none for any other change', () => {
    for (const [type, handlers] of Object.entries(DOMAIN_EVENT_HANDLERS) as [DomainEventType, readonly { key: string; queues: readonly BackgroundJobType[] }[]][]) {
      const clearing = handlers.filter((handler) => handler.queues.includes(BackgroundJobType.CLEAR_EVENT_PAGES)).map((handler) => handler.key);
      const shows = (read as readonly DomainEventType[]).includes(type);
      expect([type, clearing]).toEqual([type, shows ? [CLEAR_EVENT_PAGES_ON[type as (typeof read)[number]].key] : []]);
    }
    expect([...shown, ...shownByResults].map((event) => event.type).sort()).toEqual([...read].sort());
  });

  it('queues one clear of every page for each change the pages show, under the one key that keeps one waiting', async () => {
    const { events } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });

    for (const event of shown) {
      const clears = clearsOf((await events.collect(event)).jobs);
      expect([event.type, clears.map((job) => [job.payload, job.dedupeKey])]).toEqual([event.type, [[{ round: 'FIRST' }, BackgroundJobType.CLEAR_EVENT_PAGES]]]);
    }
    for (const event of shownByResults) {
      const clears = clearsOf((await events.collectResults([event])).jobs);
      expect([event.type, clears.map((job) => [job.payload, job.dedupeKey])]).toEqual([event.type, [[{ round: 'FIRST' }, BackgroundJobType.CLEAR_EVENT_PAGES]]]);
    }
    // A decided game alone changes nothing a page shows (#3913).
    expect(clearsOf((await events.collectResults([gameDecided])).jobs)).toEqual([]);
  });

  it('queues no clear for a change no page shows, such as a contest\'s status or an entry\'s week', async () => {
    const { events } = domainEvents();

    expect(clearsOf((await events.collect(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE))).jobs)).toEqual([]);
    expect(clearsOf((await events.collect(weekStatusChanged(ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED))).jobs)).toEqual([]);
  });

  it('queues one clear for many changes in one unit of work, as a sync that moves many events and slots does', async () => {
    const { events } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });

    expect(clearsOf((await events.collectAll(shown)).jobs)).toHaveLength(1);
  });
});
