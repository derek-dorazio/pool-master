import { BackgroundJobType, ContestEntryStatus, ContestStatus, isDeclaredSportEventTransition, ProviderCode, SeasonCompetitionStatus, SeasonSlotStatus, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import { BACKGROUND_JOB_PAYLOADS, BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import {
  DOMAIN_EVENT_HANDLERS,
  DomainEventType,
  DomainEvents,
  type ContestEntrySlotStatusChanged,
  type ContestStatusChanged,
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
import { inMemoryBackgroundJobs, TEST_JOB_START, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { eventContestsActivationJob, slotTiebreakersRefreshJob } from '../../support/slot-tiebreaker-jobs';
import { NOBODY_TOLD } from '../../support/domain-events';
import { eventChangedJob, recordingSportEventChangedNotice } from '../../support/sport-event-changed-notice';
import { expectDefined } from '../../support/expect-defined';
import { DISCARD_BACKGROUND_JOB, RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { buildPlayerTierSetsJobHandler } from '../../../packages/core-api/src/modules/events/player-tier-sets-job';
import { settleContestJobHandler } from '../../../packages/core-api/src/modules/contests/settle-slot-job-requests';
import { recheckAllRemindersJobHandler, recheckEventRemindersJobHandler } from '../../../packages/core-api/src/modules/notifications/recheck-reminders-job';
import { reg } from '../../support/provider-places';
import { instanceOf } from '../../support/narrow';
import { mockFn } from '../../support/mock-fn';
import type { ContestRepository } from '@poolmaster/shared/db';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';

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

function rescheduled(status: SportEventStatus, reopening: ReadonlySet<string> = new Set()): SportEventRescheduled {
  return {
    type: DomainEventType.SPORT_EVENT_RESCHEDULED,
    sportEvent: { id: 'sport-event-1', startDate: START, status },
    previousStart: new Date('2026-04-25T20:00:00.000Z'),
    reopeningContestIds: reopening,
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

/** A real queue over the in-memory job table, whose wake is watched. */
function watchedQueue() {
  const queue = new BackgroundJobQueue({ jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart });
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

const EVENT_REBUILD = {
  type: BackgroundJobType.REBUILD_LEADERBOARDS,
  payload: { subject: 'EVENT', id: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START,
  dedupeKey: 'REBUILD_LEADERBOARDS:EVENT:sport-event-1',
};

/** The job running the event's slots' tiebreaker rule (#2048). */
const SLOT_TIEBREAKERS_REFRESH = slotTiebreakersRefreshJob('sport-event-1');

/** The job looking again at the event's contests' entry reminders, one waiting per event. */
const REMINDERS_RECHECK = {
  type: BackgroundJobType.RECHECK_EVENT_REMINDERS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START,
  dedupeKey: 'RECHECK_EVENT_REMINDERS:sport-event-1',
};
const LIVE_STANDINGS = {
  type: BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START,
  dedupeKey: 'SPORT_EVENT_LIVE_STANDINGS:sport-event-1',
};
const LOCKS_REFRESH = {
  type: BackgroundJobType.REFRESH_EVENT_LOCKS,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START,
  dedupeKey: 'REFRESH_EVENT_LOCKS:sport-event-1',
};
const SLOT_DATES_REFRESH = {
  type: BackgroundJobType.REFRESH_SEASON_SLOT_DATES,
  payload: { sportEventId: 'sport-event-1' },
  sportEventId: 'sport-event-1',
  runAt: undefined,
  start: TEST_JOB_START,
  dedupeKey: 'REFRESH_SEASON_SLOT_DATES:sport-event-1',
};

describe('DOMAIN_EVENT_HANDLERS, the one map of what follows each change', () => {
  it('is pinned: adding, removing or reordering a follow-up changes this list, so it shows in review', () => {
    const pinned = Object.fromEntries(Object.entries(DOMAIN_EVENT_HANDLERS).map(([type, handlers]) => [type, handlers.map((handler) => handler.key)]));

    expect(pinned).toEqual({
      SPORT_EVENT_STATUS_CHANGED: [
        'activate-event-contests',
        'tell-leagues-event-cancelled',
        'rebuild-event-leaderboards',
        'refresh-released-event-status',
        'build-player-tier-sets-on-release',
      ],
      SPORT_EVENT_RESCHEDULED: ['tell-leagues-event-rescheduled', 'reopen-rescheduled-event-contests', 'time-rescheduled-event-go-live'],
      SPORT_EVENT_RESULTS_CHANGED: ['rebuild-leaderboards-for-changed-results', 'tell-live-standings-for-changed-results'],
      SPORT_EVENT_GAMES_CHANGED: ['refresh-slot-tiebreakers', 'recheck-event-reminders', 'refresh-season-slot-dates', 'refresh-games-changed-locks'],
      GAME_DECIDED: ['rebuild-leaderboards-for-decided-game', 'refresh-slot-tiebreakers-for-decided-game', 'recheck-event-reminders-for-decided-game', 'activate-decided-game-contests', 'tell-live-standings-for-decided-game'],
      MATCH_GAME_DECIDED: ['settle-decided-game-contests'],
      GAME_PERIOD_SCORED: ['activate-period-scored-contests'],
      CONTEST_ENTRY_SLOT_STATUS_CHANGED: ['rebuild-contest-leaderboards'],
      CONTEST_STATUS_CHANGED: [
        'tell-league-contest-started',
        'tell-league-contest-reopened',
        'tell-league-contest-settled',
        'rebuild-moved-contest-leaderboards',
        'crown-contest-cups',
        'time-opened-contest-go-live',
      ],
      SPORT_EVENT_FIELD_SYNCED: ['sync-games-then-tier-field'],
      PARTICIPANT_PROVIDER_MAPPED: ['resolve-mapped-participant-findings'],
      MATCH_STATUS_CHANGED: ['refresh-slot-status', 'refresh-final-champion', 'refresh-status-changed-locks'],
      GAMES_POSTPONED_OR_MOVED: ['void-unplayed-game-picks', 'time-moved-games-go-live', 'refresh-postponed-or-moved-locks'],
      GAME_PICKS_VOIDED: ['reopen-voided-entry-weeks'],
      SLOT_TIEBREAKER_GAMES_CHANGED: ['tell-tiebreaker-game-changed'],
      SEASON_SLOT_STATUS_CHANGED: ['refresh-event-status', 'activate-slot-contests', 'settle-finished-slot-contests', 'refresh-season-competition-status', 'rate-league-on-slot-completed', 'crown-slot-cups'],
      SEASON_SLOTS_RESCHEDULED: ['reopen-rescheduled-slot-contests', 'recheck-event-reminders-for-rescheduled-slots', 'refresh-slot-tiebreakers-for-rescheduled-slots', 'time-rescheduled-slots-go-live', 'refresh-rescheduled-slot-locks'],
      SEASON_SLOT_WINDOW_SET: ['refresh-window-set-locks'],
      SEASON_SLOT_FOUND_UNPLAYED: ['refresh-unplayed-slot-competition'],
      SEASON_COMPETITION_STATUS_CHANGED: ['refresh-season-phase-status'],
      SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON: ['catch-up-event-status'],
      GAME_PLAYER_STATS_CHANGED: ['score-changed-game-players'],
      GAME_PLAYER_SCORES_WRITTEN: ['rate-league-on-scores-written', 'rebuild-leaderboards-for-scored-games'],
      PLAYER_FIELD_ROWS_WRITTEN: ['rate-league-on-player-field-rows'],
      PLAYER_RATINGS_WRITTEN: ['score-unscored-rating-games', 'backfill-rating-box-scores', 'build-player-tier-sets-on-ratings'],
      CONTEST_RESULTS_CORRECTED: ['rebuild-corrected-contest-leaderboards', 'tell-commissioners-results-corrected', 'flag-crowned-cup-correction'],
      SETTLED_SLOT_CORRECTED: ['resettle-corrected-slot'],
      SPORT_LEAGUE_SEASON_CREATED: ['sync-created-season'],
      ENTRY_REMINDER_HOURS_CHANGED: ['recheck-all-reminders'],
      LEAGUE_CHAMPIONSHIP_YEAR_CLOSED: ['send-year-in-review'],
    });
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
      for (const to of Object.values(SportEventStatus).filter((each) => isDeclaredSportEventTransition(from, each))) {
        // poolmaster-allow-query-in-loop: a unit test over the model's declared transitions, no database
        for (const type of typesOf((await events.collect(statusChanged(from, to))).jobs)) expect(declared).toContain(type);
      }
    }
    for (const status of Object.values(SportEventStatus)) {
      // poolmaster-allow-query-in-loop: a unit test over every status, no database
      for (const type of typesOf((await events.collect(rescheduled(status))).jobs)) expect(declaredRescheduled).toContain(type);
    }
    for (const event of [resultsChanged, gameDecided]) {
      const declaredFor = new Set(DOMAIN_EVENT_HANDLERS[event.type].flatMap((handler) => handler.queues));
      // poolmaster-allow-query-in-loop: a unit test over the results-side events, no database
      for (const type of typesOf((await events.collect(event)).jobs)) expect(declaredFor).toContain(type);
    }
    const declaredWeek = new Set(DOMAIN_EVENT_HANDLERS.CONTEST_ENTRY_SLOT_STATUS_CHANGED.flatMap((handler) => handler.queues));
    for (const from of Object.values(ContestEntryStatus)) {
      for (const to of Object.values(ContestEntryStatus)) {
        // poolmaster-allow-query-in-loop: a unit test over every pair of statuses, no database
        for (const type of typesOf((await events.collect(weekStatusChanged(from, to))).jobs)) expect(declaredWeek).toContain(type);
      }
    }
    const declaredContest = new Set(DOMAIN_EVENT_HANDLERS.CONTEST_STATUS_CHANGED.flatMap((handler) => handler.queues));
    for (const from of Object.values(ContestStatus)) {
      for (const to of Object.values(ContestStatus)) {
        // poolmaster-allow-query-in-loop: a unit test over every pair of contest statuses, no database
        const jobs = (await events.collect(contestChanged([from], to, { startsAt: START }))).jobs;
        for (const type of typesOf(jobs)) expect(declaredContest).toContain(type);
      }
    }
  });
});

describe('SPORT_EVENT_STATUS_CHANGED handlers', () => {
  const handler = (key: string): DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> => {
    const found = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.find((candidate) => candidate.key === key);
    if (!found) throw new Error(`No handler ${key}`);
    return found;
  };
  const context = () => ({ queue: watchedQueue(), sportEventChanged: recordingSportEventChangedNotice() });

  it('takes an event\'s contests live by a job when the event starts, and on no other change', async () => {
    const activate = handler('activate-event-contests');

    expect(activate.when?.(statusChanged(SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS))).toBe(true);
    for (const to of [SportEventStatus.COMPLETED, SportEventStatus.CANCELLED]) {
      expect(activate.when?.(statusChanged(SportEventStatus.IN_PROGRESS, to))).toBe(false);
    }
    expect(await activate.jobs(statusChanged(SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS), context())).toEqual([{
      type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
      payload: { sportEventId: 'sport-event-1' },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: 'ACTIVATE_EVENT_CONTESTS:sport-event-1',
    }]);
  });

  it('settles nothing of its own when an event completes or is cancelled, since it finishes because its slots did (18.A)', () => {
    expect(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.flatMap((handler) => handler.queues)).not.toContain(BackgroundJobType.SETTLE_SLOT_CONTESTS);
  });
});

describe('SPORT_EVENT_FIELD_SYNCED handlers', () => {
  const [follow] = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_FIELD_SYNCED;
  const KICKOFF = new Date('2026-09-13T17:00:00.000Z');
  const fieldSynced = (status: SportEventStatus): SportEventFieldSynced => ({
    type: DomainEventType.SPORT_EVENT_FIELD_SYNCED,
    sportEvent: { id: 'sport-event-1', status },
    providerId: 'balldontlie',
    externalId: 'week-2',
    games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], homeTeamExternalId: 'bears', awayTeamExternalId: 'lions', scheduledAt: KICKOFF }],
  });

  it('queues one job per event that syncs the provider\'s games, then tiers and prices the field, with the games as their kickoffs\' instants', async () => {
    expect(follow.when?.(fieldSynced(SportEventStatus.DRAFT))).toBe(true);
    expect(await follow.jobs(fieldSynced(SportEventStatus.DRAFT), { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([{
      type: BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS,
      payload: {
        sportEventId: 'sport-event-1',
        providerId: 'balldontlie',
        externalId: 'week-2',
        games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], homeTeamExternalId: 'bears', awayTeamExternalId: 'lions', scheduledAt: KICKOFF.toISOString() }],
      },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: 'SYNC_EVENT_GAMES_AND_TIERS:sport-event-1',
    }]);
  });

  it('carries the synced games with the job, a game with no kickoff yet as null', async () => {
    const synced: SportEventFieldSynced = {
      ...fieldSynced(SportEventStatus.DRAFT),
      games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], homeTeamExternalId: 'bears', awayTeamExternalId: 'lions', scheduledAt: null }],
    };

    const [job] = await follow.jobs(synced, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

    expect(job.payload).toEqual({
      sportEventId: 'sport-event-1',
      providerId: 'balldontlie',
      externalId: 'week-2',
      games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], homeTeamExternalId: 'bears', awayTeamExternalId: 'lions', scheduledAt: null }],
    });
  });

  it('keeps each game\'s slot code through the job\'s payload as the runner reads it, so a coded game is still placed by its code when the job runs', async () => {
    const synced: SportEventFieldSynced = {
      ...fieldSynced(SportEventStatus.DRAFT),
      games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], slotPlace: reg(2), homeTeamExternalId: 'bears', awayTeamExternalId: 'lions', scheduledAt: KICKOFF }],
    };

    const [job] = await follow.jobs(synced, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

    expect(BACKGROUND_JOB_PAYLOADS[BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS].parse(job.payload)).toMatchObject({ games: [{ slotPlace: reg(2) }] });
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

describe('SPORT_LEAGUE_SEASON_CREATED handlers', () => {
  const [sync] = DOMAIN_EVENT_HANDLERS.SPORT_LEAGUE_SEASON_CREATED;

  it('queues one events sync of the league that a root admin\'s new Season names, so its events are read at once', async () => {
    const sportLeagueId = '00000000-0000-4000-8000-000000000001';
    const sportLeagueSeasonId = '00000000-0000-4000-8000-000000000002';
    const created = { type: DomainEventType.SPORT_LEAGUE_SEASON_CREATED, sportLeagueId, sportLeagueSeasonId } as const;

    expect(await sync.jobs(created, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.SYNC_LEAGUE_EVENTS,
      payload: { of: SyncLeagueEventsOf.SEASON, sportLeagueId, sportLeagueSeasonId },
      sportLeagueId,
    })]);
  });
});

describe('PARTICIPANT_PROVIDER_MAPPED handlers', () => {
  const [resolve] = DOMAIN_EVENT_HANDLERS.PARTICIPANT_PROVIDER_MAPPED;

  it('queues one job that resolves the unmapped participant findings of every feed id the write mapped', async () => {
    const mapped = { type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED, sportLeagueId: 'league-1', providerId: 'provider-row-1', externalIds: ['p-1', 'p-2'] } as const;

    expect(resolve.when?.(mapped)).toBe(true);
    expect(await resolve.jobs(mapped, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.RESOLVE_MAPPED_PARTICIPANT_FINDINGS,
      payload: { sportLeagueId: 'league-1', providerId: 'provider-row-1', externalIds: ['p-1', 'p-2'] },
      sportLeagueId: 'league-1',
    })]);
  });

  it('queues nothing for a write that mapped no feed id', () => {
    expect(resolve.when?.({ type: DomainEventType.PARTICIPANT_PROVIDER_MAPPED, sportLeagueId: 'league-1', providerId: 'provider-row-1', externalIds: [] })).toBe(false);
  });
});

describe('Status bubbling handlers (#2013)', () => {
  const [refreshSlots] = DOMAIN_EVENT_HANDLERS.MATCH_STATUS_CHANGED;
  const [refreshEvent, activateSlotContests] = DOMAIN_EVENT_HANDLERS.SEASON_SLOT_STATUS_CHANGED;

  it('a Match that moved queues one refresh of its event\'s slot statuses, held to one waiting per event', async () => {
    const jobs = await refreshSlots.jobs({ type: DomainEventType.MATCH_STATUS_CHANGED, sportEventId: 'event-1' }, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

    expect(jobs).toEqual([expect.objectContaining({
      type: BackgroundJobType.REFRESH_SLOT_STATUS,
      payload: { sportEventId: 'event-1' },
      dedupeKey: 'REFRESH_SLOT_STATUS:event-1',
      sportEventId: 'event-1',
    })]);
  });

  it('a Season slot that moved queues one refresh of its event\'s status, held to one waiting per event', async () => {
    const moved = { type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot: false, from: 'SCHEDULED', to: 'IN_PROGRESS', changedAt: SETTLE_AT } as const;

    expect(await refreshEvent.jobs(moved, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.REFRESH_EVENT_STATUS,
      payload: { sportEventId: 'event-1' },
      dedupeKey: 'REFRESH_EVENT_STATUS:event-1',
      sportEventId: 'event-1',
    })]);
  });

  it('a released event queues one refresh of its status, so it takes up where its slots stand; no other status move does', async () => {
    const released = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_STATUS_CHANGED.find((handler) => handler.key === 'refresh-released-event-status');
    const moved = (from: SportEventStatus, to: SportEventStatus) => ({ type: DomainEventType.SPORT_EVENT_STATUS_CHANGED, sportEvent: { id: 'event-1', sportLeagueId: 'sport-league-1', startDate: new Date('2026-11-28T00:00:00.000Z') }, from, to } as const);

    expect(released?.when?.(moved(SportEventStatus.DRAFT, SportEventStatus.SCHEDULED))).toBe(true);
    expect(released?.when?.(moved(SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS))).toBe(false);
    expect(await released?.jobs(moved(SportEventStatus.DRAFT, SportEventStatus.SCHEDULED), { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.REFRESH_EVENT_STATUS,
      payload: { sportEventId: 'event-1' },
    })]);
  });

  it('a box score change queues one scoring job per event, naming that event\'s changed Games in a fixed order', async () => {
    const [score] = DOMAIN_EVENT_HANDLERS.GAME_PLAYER_STATS_CHANGED;
    const changed = {
      type: DomainEventType.GAME_PLAYER_STATS_CHANGED,
      sportLeagueId: 'league-nfl',
      events: [
        { sportEventId: 'event-1', sportEventRoundMatchGameIds: ['game-b', 'game-a'], finalBoxScoreGameIds: [] },
        { sportEventId: 'event-2', sportEventRoundMatchGameIds: [], finalBoxScoreGameIds: [] },
      ],
    } as const;

    expect(await score.jobs(changed, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([
      expect.objectContaining({
        type: BackgroundJobType.SCORE_GAME_PLAYERS,
        payload: { sportLeagueId: 'league-nfl', sportEventId: 'event-1', sportEventRoundMatchGameIds: ['game-a', 'game-b'], finalBoxScoreGameIds: [] },
      }),
    ]);
  });

  it('a Game read for the first time since its final is scored and named to be marked final, even when its box score did not change', async () => {
    const [score] = DOMAIN_EVENT_HANDLERS.GAME_PLAYER_STATS_CHANGED;
    const finalRead = {
      type: DomainEventType.GAME_PLAYER_STATS_CHANGED,
      sportLeagueId: 'league-nfl',
      events: [{ sportEventId: 'event-1', sportEventRoundMatchGameIds: ['game-b'], finalBoxScoreGameIds: ['game-c', 'game-b'] }],
    } as const;

    expect(await score.jobs(finalRead, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([
      expect.objectContaining({
        type: BackgroundJobType.SCORE_GAME_PLAYERS,
        payload: { sportLeagueId: 'league-nfl', sportEventId: 'event-1', sportEventRoundMatchGameIds: ['game-b', 'game-c'], finalBoxScoreGameIds: ['game-b', 'game-c'] },
      }),
    ]);
  });

  it('the same Games of an event asked to be scored twice share one dedupe key, so a box score read again before its scoring job runs queues none, while other Games or another final read get a key of their own', async () => {
    const [score] = DOMAIN_EVENT_HANDLERS.GAME_PLAYER_STATS_CHANGED;
    const keyOf = async (sportEventRoundMatchGameIds: readonly string[], finalBoxScoreGameIds: readonly string[]) => {
      const [job] = await score.jobs({ type: DomainEventType.GAME_PLAYER_STATS_CHANGED, sportLeagueId: 'league-nfl', events: [{ sportEventId: 'event-1', sportEventRoundMatchGameIds, finalBoxScoreGameIds }] }, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });
      return job.dedupeKey;
    };

    const first = await keyOf(['game-a', 'game-b'], ['game-a']);
    expect(first).toMatch(/^SCORE_GAME_PLAYERS:event-1:[0-9a-f]{64}$/);
    expect(await keyOf(['game-b', 'game-a'], ['game-a'])).toBe(first);
    expect(await keyOf(['game-a'], ['game-a'])).not.toBe(first);
    expect(await keyOf(['game-a', 'game-b'], [])).not.toBe(first);
  });

  it('an event switched back to its automatic lifecycle queues one refresh of its slots and one of its status, so both catch up with its Matches', async () => {
    const [catchUp] = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON;
    const switchedOn = { type: DomainEventType.SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON, sportEventId: 'event-1' } as const;

    expect(await catchUp.jobs(switchedOn, { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD })).toEqual([
      expect.objectContaining({ type: BackgroundJobType.REFRESH_SLOT_STATUS, payload: { sportEventId: 'event-1' }, dedupeKey: 'REFRESH_SLOT_STATUS:event-1' }),
      expect.objectContaining({ type: BackgroundJobType.REFRESH_EVENT_STATUS, payload: { sportEventId: 'event-1' }, dedupeKey: 'REFRESH_EVENT_STATUS:event-1' }),
    ]);
  });

  it('a slot that starts, or finishes before it was seen to start, queues its event\'s contest activation, held to one waiting per event; a slot moving on from in progress queues none', async () => {
    const context = { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD };
    const moved = (from: SeasonSlotStatus, to: SeasonSlotStatus) => ({ type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot: false, from, to, changedAt: SETTLE_AT } as const);

    for (const to of [SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED]) {
      expect(activateSlotContests.when?.(moved(SeasonSlotStatus.SCHEDULED, to))).toBe(true);
      expect(await activateSlotContests.jobs(moved(SeasonSlotStatus.SCHEDULED, to), context)).toEqual([expect.objectContaining({
        type: BackgroundJobType.ACTIVATE_EVENT_CONTESTS,
        payload: { sportEventId: 'event-1' },
        dedupeKey: 'ACTIVATE_EVENT_CONTESTS:event-1',
      })]);
    }
    expect(activateSlotContests.when?.(moved(SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED))).toBe(false);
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

  it('scores written for Games a running contest scores rebuild each such event\'s leaderboards; scores only the league\'s own profile reads rebuild none', async () => {
    const rebuild = expectDefined(DOMAIN_EVENT_HANDLERS.GAME_PLAYER_SCORES_WRITTEN.find((handler) => handler.key === 'rebuild-leaderboards-for-scored-games'), 'handler');
    const written = (contestScoredSportEventIds: string[]) => ({ type: DomainEventType.GAME_PLAYER_SCORES_WRITTEN, sportLeagueId: 'league-1', inRatingWindow: false, contestScoredSportEventIds } as const);

    expect(rebuild.when?.(written(['event-1', 'event-2']))).toBe(true);
    expect(await rebuild.jobs(written(['event-1', 'event-2']), context())).toEqual([
      expect.objectContaining({ type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: 'EVENT', id: 'event-1' }, dedupeKey: 'REBUILD_LEADERBOARDS:EVENT:event-1' }),
      expect.objectContaining({ type: BackgroundJobType.REBUILD_LEADERBOARDS, payload: { subject: 'EVENT', id: 'event-2' }, dedupeKey: 'REBUILD_LEADERBOARDS:EVENT:event-2' }),
    ]);
    expect(rebuild.when?.(written([]))).toBe(false);
  });

  it('a player field written rates its league again', async () => {
    expect(await rateOnField.jobs({ type: DomainEventType.PLAYER_FIELD_ROWS_WRITTEN, sportLeagueId: 'league-1', sportEventId: 'event-1' }, context())).toEqual([RATE_LEAGUE]);
  });

  it('a rating run that found Games unscored under the composite queues one scoring per event naming its Games; one that found none queues nothing', async () => {
    const written = (unscoredGames: { sportEventId: string; sportEventRoundMatchGameIds: string[] }[]) => ({ type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames, missingHistoryProviderCode: null, asOfSeasonSlotId: null, ratedAt: RATED_AT } as const);

    expect(scoreUnscored.when?.(written([]))).toBe(false);
    expect(await scoreUnscored.jobs(written([{ sportEventId: 'event-1', sportEventRoundMatchGameIds: ['g2', 'g1'] }, { sportEventId: 'event-2', sportEventRoundMatchGameIds: ['g3'] }]), context()))
      .toEqual([
        expect.objectContaining({ type: BackgroundJobType.SCORE_GAME_PLAYERS, payload: { sportLeagueId: 'league-1', sportEventId: 'event-1', sportEventRoundMatchGameIds: ['g1', 'g2'], finalBoxScoreGameIds: [] } }),
        expect.objectContaining({ type: BackgroundJobType.SCORE_GAME_PLAYERS, payload: { sportLeagueId: 'league-1', sportEventId: 'event-2', sportEventRoundMatchGameIds: ['g3'], finalBoxScoreGameIds: [] } }),
      ]);
  });
});

describe('The rating box score backfill handler (#2029)', () => {
  const backfillMissing = expectDefined(DOMAIN_EVENT_HANDLERS.PLAYER_RATINGS_WRITTEN.find((handler) => handler.key === 'backfill-rating-box-scores'), 'handler');
  const written = (missingHistoryProviderCode: ProviderCode | null) => ({ type: DomainEventType.PLAYER_RATINGS_WRITTEN, sportLeagueId: 'league-1', unscoredGames: [], missingHistoryProviderCode, asOfSeasonSlotId: null, ratedAt: RATED_AT } as const);

  it('a rating run missing history in a provider-synced league queues one backfill of its league from that Provider, held to one waiting; one missing nothing queues none', async () => {
    const queue = new BackgroundJobQueue({ jobs: inMemoryBackgroundJobs(), currentStart: testCurrentJobStart, providerIdOf: () => 'provider-row-1' });

    expect(backfillMissing.when?.(written(null))).toBe(false);
    expect(backfillMissing.when?.(written(ProviderCode.BALLDONTLIE))).toBe(true);
    expect(await backfillMissing.jobs(written(ProviderCode.BALLDONTLIE), { queue, sportEventChanged: NOBODY_TOLD })).toEqual([expect.objectContaining({
      type: BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
      payload: { sportLeagueId: 'league-1', askedGameIds: [] },
      providerId: 'provider-row-1',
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

describe('Reopen handlers (#2015)', () => {
  const [reopenSlots] = DOMAIN_EVENT_HANDLERS.SEASON_SLOTS_RESCHEDULED;
  const reopenEvent = expectDefined(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_RESCHEDULED.find((handler) => handler.key === 'reopen-rescheduled-event-contests'), 'handler');
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

  it('slots moved later queue one reopen per event playing them, held to one waiting per event', async () => {
    const jobs = await reopenSlots.jobs({ type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId: 'event-1', movedLater: true }, { sportEventId: 'event-2', movedLater: true }] }, context());

    expect(jobs.map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.REOPEN_EVENT_CONTESTS, { sportEventId: 'event-1' }, 'REOPEN_EVENT_CONTESTS:event-1'],
      [BackgroundJobType.REOPEN_EVENT_CONTESTS, { sportEventId: 'event-2' }, 'REOPEN_EVENT_CONTESTS:event-2'],
    ]);
  });

  it('reopens nothing for slots dated for the first time or moved earlier, and reopens only the event whose slot moved later (#2689)', async () => {
    const event = { type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId: 'event-1', movedLater: false }, { sportEventId: 'event-2', movedLater: true }] } as const;

    expect(reopenSlots.when?.({ type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId: 'event-1', movedLater: false }] })).toBe(false);
    expect((await reopenSlots.jobs(event, context())).map((job) => job.payload)).toEqual([{ sportEventId: 'event-2' }]);
  });

  it('any change of a slot\'s dates rechecks its event\'s reminders and tiebreakers, one job of each per event however many of its slots moved (#2689)', async () => {
    const [, recheck, tiebreakers] = DOMAIN_EVENT_HANDLERS.SEASON_SLOTS_RESCHEDULED;
    const queue = watchedQueue();
    const event = { type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId: 'event-1', movedLater: false }] } as const;

    const jobs = [...await recheck.jobs(event, { queue, sportEventChanged: NOBODY_TOLD }), ...await tiebreakers.jobs(event, { queue, sportEventChanged: NOBODY_TOLD })];

    expect(jobs.map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.RECHECK_EVENT_REMINDERS, { sportEventId: 'event-1' }, 'RECHECK_EVENT_REMINDERS:event-1'],
      [BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, { sportEventId: 'event-1' }, 'REFRESH_SLOT_TIEBREAKERS:event-1'],
    ]);
  });

  it('a write to an event\'s games queues the job dating its slots from their Games, one waiting per event (#2689)', async () => {
    const dates = expectDefined(DOMAIN_EVENT_HANDLERS.SPORT_EVENT_GAMES_CHANGED.find((handler) => handler.key === 'refresh-season-slot-dates'), 'handler');

    const jobs = await dates.jobs({ type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: 'event-1' }, context());

    expect(jobs.map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.REFRESH_SEASON_SLOT_DATES, { sportEventId: 'event-1' }, 'REFRESH_SEASON_SLOT_DATES:event-1'],
    ]);
  });

  it('new slot dates queue one lock-time refresh per event whose slots moved, earlier or later (#3077)', async () => {
    const locks = expectDefined(DOMAIN_EVENT_HANDLERS.SEASON_SLOTS_RESCHEDULED.find((handler) => handler.key === 'refresh-rescheduled-slot-locks'), 'handler');
    const event = { type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId: 'event-1', movedLater: false }, { sportEventId: 'event-2', movedLater: true }] } as const;

    const jobs = await locks.jobs(event, context());

    expect(jobs.map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId: 'event-1' }, 'REFRESH_EVENT_LOCKS:event-1'],
      [BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId: 'event-2' }, 'REFRESH_EVENT_LOCKS:event-2'],
    ]);
  });

  it('an event moved later queues its reopen only when the move reopens some contest', async () => {
    const moved = (reopening: string[]) => ({
      type: DomainEventType.SPORT_EVENT_RESCHEDULED,
      sportEvent: { id: 'event-1', startDate: new Date('2027-01-10T00:00:00.000Z'), status: SportEventStatus.SCHEDULED },
      previousStart: new Date('2027-01-03T00:00:00.000Z'),
      reopeningContestIds: new Set(reopening),
      membersToldRecently: false,
    } as const);

    expect(reopenEvent.when?.(moved([]))).toBe(false);
    expect(reopenEvent.when?.(moved(['contest-1']))).toBe(true);
    expect(reopenEvent.when?.({ ...moved(['contest-1']), membersToldRecently: true })).toBe(true);
    expect(await reopenEvent.jobs(moved(['contest-1']), context())).toEqual([expect.objectContaining({ type: BackgroundJobType.REOPEN_EVENT_CONTESTS, payload: { sportEventId: 'event-1' } })]);
  });
});

describe('Season competition and phase status handlers (#2158)', () => {
  const refreshCompetition = expectDefined(DOMAIN_EVENT_HANDLERS.SEASON_SLOT_STATUS_CHANGED.find((handler) => handler.key === 'refresh-season-competition-status'), 'handler');
  const refreshFinalChampion = expectDefined(DOMAIN_EVENT_HANDLERS.MATCH_STATUS_CHANGED.find((handler) => handler.key === 'refresh-final-champion'), 'handler');
  const [refreshPhase] = DOMAIN_EVENT_HANDLERS.SEASON_COMPETITION_STATUS_CHANGED;
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });
  const slotMoved = (isTestSlot: boolean) => ({ type: DomainEventType.SEASON_SLOT_STATUS_CHANGED, sportEventId: 'event-1', seasonSlotId: 'slot-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', isTestSlot, from: SeasonSlotStatus.IN_PROGRESS, to: SeasonSlotStatus.COMPLETED, changedAt: SETTLE_AT } as const);

  it('a real Season slot that moved queues one refresh of its competition, held to one waiting per competition; a test slot queues none', async () => {
    expect(refreshCompetition.when?.(slotMoved(false))).toBe(true);
    expect(refreshCompetition.when?.(slotMoved(true))).toBe(false);
    expect(await refreshCompetition.jobs(slotMoved(false), context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS,
      payload: { of: 'COMPETITION', sportLeagueId: 'league-1', seasonCompetitionId: 'competition-1' },
      dedupeKey: 'REFRESH_SEASON_COMPETITION_STATUS:COMPETITION:competition-1',
      sportLeagueId: 'league-1',
    })]);
  });

  it('a Match that moved queues one refresh of the competitions whose FINAL its event plays, held to one waiting per event, so a corrected final moves the champion', async () => {
    expect(await refreshFinalChampion.jobs({ type: DomainEventType.MATCH_STATUS_CHANGED, sportEventId: 'event-1' }, context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.REFRESH_SEASON_COMPETITION_STATUS,
      payload: { of: 'EVENT_FINALS', sportEventId: 'event-1' },
      dedupeKey: 'REFRESH_SEASON_COMPETITION_STATUS:EVENT_FINALS:event-1',
      sportEventId: 'event-1',
    })]);
  });

  it('a Season competition that moved, either way, queues one refresh of its phase, held to one waiting per phase', async () => {
    const moved = { type: DomainEventType.SEASON_COMPETITION_STATUS_CHANGED, sportLeagueId: 'league-1', seasonCompetitionId: 'competition-1', seasonPhaseId: 'phase-1', from: SeasonCompetitionStatus.COMPLETED, to: SeasonCompetitionStatus.IN_PROGRESS } as const;
    expect(refreshPhase.when?.(moved) ?? true).toBe(true);
    expect(await refreshPhase.jobs(moved, context())).toEqual([expect.objectContaining({
      type: BackgroundJobType.REFRESH_SEASON_PHASE_STATUS,
      payload: { sportLeagueId: 'league-1', seasonPhaseId: 'phase-1' },
      dedupeKey: 'REFRESH_SEASON_PHASE_STATUS:phase-1',
      sportLeagueId: 'league-1',
    })]);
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

});

describe('SPORT_EVENT_RESCHEDULED handlers', () => {
  const [tell] = DOMAIN_EVENT_HANDLERS.SPORT_EVENT_RESCHEDULED;

  it('tells the leagues on a released event whose start moved, with the previous start, leaving out the contests the new start reopens', async () => {
    const notice = recordingSportEventChangedNotice();
    const event = rescheduled(SportEventStatus.SCHEDULED, new Set(['contest-live']));

    expect(await tell.jobs(event, { queue: watchedQueue(), sportEventChanged: notice }))
      .toEqual([eventChangedJob('sport-event-1', 'RESCHEDULED')]);
    expect(notice.sportEventChangedJobs).toHaveBeenCalledWith(
      { id: 'sport-event-1', startDate: START },
      { kind: 'RESCHEDULED', previousStart: event.previousStart },
      { reopening: new Set(['contest-live']) },
    );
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
  it('rebuilds the event\'s boards and tells its live contests their standings on every change to a score, result, standing, field or game, and the write that changed it wakes the runner once committed', async () => {
    const { queue, events } = domainEvents();

    const written = await events.collect(resultsChanged);

    expect(written.jobs).toEqual([EVENT_REBUILD, LIVE_STANDINGS]);
    expect(queue.queued).not.toHaveBeenCalled();
    written.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });
});

describe('GAME_DECIDED handlers', () => {
  it('rebuilds its event\'s boards, runs its slots\' tiebreaker rule, looks again at its contests\' reminders, asks for its contests past cutoff to go live and tells its live contests their standings, and settles no squares contest, whoever decided the match', async () => {
    const { events } = domainEvents();

    expect((await events.collect(gameDecided)).jobs).toEqual([EVENT_REBUILD, SLOT_TIEBREAKERS_REFRESH, REMINDERS_RECHECK, eventContestsActivationJob('sport-event-1'), LIVE_STANDINGS]);
  });
});

describe('GAME_PERIOD_SCORED handlers', () => {
  it('asks for its event\'s contests past cutoff to go live, one job waiting per event however many period scores are saved', async () => {
    const { events } = domainEvents();
    const periodScored = { type: DomainEventType.GAME_PERIOD_SCORED, sportEventId: 'sport-event-1' } as const;

    expect((await events.collectAll([periodScored, periodScored])).jobs).toEqual([eventContestsActivationJob('sport-event-1')]);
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
      start: TEST_JOB_START,
      dedupeKey: 'SETTLE_GAME_CONTESTS:game-1-g3',
    }]);
  });

  it('wakes the runner once for a write that decides a match and several of its Games together', async () => {
    const { events, queue } = domainEvents();
    const decidedGame = (id: string): MatchGameDecided => ({ type: DomainEventType.MATCH_GAME_DECIDED, sportEventId: 'sport-event-1', sportEventRoundMatchGameId: id, decidedAt: DECIDED_AT });

    const written = await events.collectAll([gameDecided, decidedGame('game-1-g1'), decidedGame('game-1-g2')]);

    expect(typesOf(written.jobs)).toEqual([
      BackgroundJobType.REBUILD_LEADERBOARDS, BackgroundJobType.REFRESH_SLOT_TIEBREAKERS, BackgroundJobType.RECHECK_EVENT_REMINDERS, BackgroundJobType.ACTIVATE_EVENT_CONTESTS, BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS,
      BackgroundJobType.SETTLE_GAME_CONTESTS, BackgroundJobType.SETTLE_GAME_CONTESTS,
    ]);
    written.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });
});

describe('SPORT_EVENT_GAMES_CHANGED handlers', () => {
  it('runs the event\'s slots\' tiebreaker rule again, looks again at its contests\' reminders, dates its slots from their Games (#2689) and works out their lock times again (#3077), one job of each waiting per event however many writes', async () => {
    const { events } = domainEvents();
    const gamesChanged = { type: DomainEventType.SPORT_EVENT_GAMES_CHANGED, sportEventId: 'sport-event-1' } as const;

    expect((await events.collect(gamesChanged)).jobs).toEqual([SLOT_TIEBREAKERS_REFRESH, REMINDERS_RECHECK, SLOT_DATES_REFRESH, LOCKS_REFRESH]);
  });
});

describe('CONTEST_ENTRY_SLOT_STATUS_CHANGED handlers', () => {
  const [rebuild] = DOMAIN_EVENT_HANDLERS.CONTEST_ENTRY_SLOT_STATUS_CHANGED;

  it('rebuilds the contest\'s own boards, one job per contest whichever entry moved, for a week submitted or sent back to draft', async () => {
    const ctx = { queue: watchedQueue(), sportEventChanged: NOBODY_TOLD };
    const submitted = await rebuild.jobs(weekStatusChanged(ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED), ctx);
    const backToDraft = await rebuild.jobs({ ...weekStatusChanged(ContestEntryStatus.SUBMITTED, ContestEntryStatus.DRAFT), contestEntrySlot: { contestId: 'contest-1', contestEntryId: 'entry-2', contestSeasonSlotId: 'contest-slot-1' } }, ctx);

    expect(rebuild.when).toBeUndefined();
    expect(submitted).toEqual([{
      type: BackgroundJobType.REBUILD_LEADERBOARDS,
      payload: { subject: 'CONTEST', id: 'contest-1' },
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: 'REBUILD_LEADERBOARDS:CONTEST:contest-1',
    }]);
    // One dedupe key for the contest, so a burst of members submitting waits as one rebuild.
    expect(backToDraft.map((job) => job.dedupeKey)).toEqual(submitted.map((job) => job.dedupeKey));
  });

  it('collects one rebuild for a write that moves several entries of one contest, as a draw submitting every entry does (#1969)', async () => {
    const { events } = domainEvents();
    const entryMoved = (contestEntryId: string) => ({ ...weekStatusChanged(ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED), contestEntrySlot: { contestId: 'contest-1', contestEntryId, contestSeasonSlotId: 'contest-slot-1' } });

    const written = await events.collectAll([entryMoved('entry-1'), entryMoved('entry-2'), entryMoved('entry-3')]);

    expect(written.jobs.map((job) => job.dedupeKey)).toEqual(['REBUILD_LEADERBOARDS:CONTEST:contest-1']);
  });

  it('keeps every job that has no dedupe key when one write collects several events, since the queue holds no key to merge them by (#1969)', async () => {
    const queue = watchedQueue();
    const unkeyed: typeof queue.request = (type, payload, options) => ({ ...queue.request(type, payload, options), dedupeKey: undefined });
    const { events } = domainEvents({ queue: { request: unkeyed, queued: () => queue.queued() } });
    const entryMoved = (contestEntryId: string) => ({ ...weekStatusChanged(ContestEntryStatus.DRAFT, ContestEntryStatus.SUBMITTED), contestEntrySlot: { contestId: 'contest-1', contestEntryId, contestSeasonSlotId: 'contest-slot-1' } });

    const written = await events.collectAll([entryMoved('entry-1'), entryMoved('entry-2')]);

    expect(typesOf(written.jobs)).toEqual([BackgroundJobType.REBUILD_LEADERBOARDS, BackgroundJobType.REBUILD_LEADERBOARDS]);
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
      start: TEST_JOB_START,
      dedupeKey: 'CONTEST_STARTED_EMAILS:contest-1',
    }]);
  });

  it('tells the league its picks are open again for a live contest a postponement reopened, with the start they close at', async () => {
    const reopened = handler('tell-league-contest-reopened');
    const event = contestChanged([ContestStatus.ACTIVE], ContestStatus.OPEN, { startsAt: START });

    expect(reopened.when?.(event)).toBe(true);
    expect(await reopened.jobs(event, context())).toEqual([{
      type: BackgroundJobType.CONTEST_REOPENED_EMAILS,
      payload: { contestId: 'contest-1', sportEventId: 'sport-event-1', startsAt: START.toISOString() },
      sportEventId: 'sport-event-1',
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: `CONTEST_REOPENED_EMAILS:contest-1:sport-event-1:reopened-${START.toISOString()}`,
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
      start: TEST_JOB_START,
      dedupeKey: 'CONTEST_SETTLED_EMAILS:contest-1',
    }]);
  });

  it('rebuilds the moved contest\'s boards for every move, keyed once per contest, since its status shows on them and settlement completes it after its standings', async () => {
    const rebuild = handler('rebuild-moved-contest-leaderboards');
    const event = contestChanged([ContestStatus.OPEN, ContestStatus.ACTIVE], ContestStatus.COMPLETED, { sportEventId: undefined });

    expect(await rebuild.jobs(event, context())).toEqual([{
      type: BackgroundJobType.REBUILD_LEADERBOARDS,
      payload: { subject: 'CONTEST', id: 'contest-1' },
      runAt: undefined,
      start: TEST_JOB_START,
      dedupeKey: 'REBUILD_LEADERBOARDS:CONTEST:contest-1',
    }]);
  });

  it('only rebuilds the boards when a commissioner opens a draft: its reminders start from the move itself', () => {
    expect(told(contestChanged([ContestStatus.DRAFT], ContestStatus.OPEN, { sportEventId: undefined }))).toEqual(['rebuild-moved-contest-leaderboards']);
  });

  it('runs the go-live job now on the event a commissioner\'s opened contest goes live on, so it works out that cutoff and waits for it (#2927)', async () => {
    const { events } = domainEvents();

    const opened = await events.collect(contestChanged([ContestStatus.DRAFT], ContestStatus.OPEN, { sportEventId: 'sport-event-1' }));

    expect(opened.jobs).toEqual(expect.arrayContaining([eventContestsActivationJob('sport-event-1')]));
    expect(told(contestChanged([ContestStatus.DRAFT], ContestStatus.OPEN, { sportEventId: 'sport-event-1' }))).toEqual(['rebuild-moved-contest-leaderboards', 'time-opened-contest-go-live']);
  });

  it('runs exactly one email handler for each move it tells, none for a move it does not, and the boards\' rebuild for every move', () => {
    const rebuild = 'rebuild-moved-contest-leaderboards';
    expect(told(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE))).toEqual(['tell-league-contest-started', rebuild]);
    expect(told(contestChanged([ContestStatus.ACTIVE], ContestStatus.OPEN, { startsAt: START }))).toEqual(['tell-league-contest-reopened', rebuild, 'time-opened-contest-go-live']);
    expect(told(contestChanged([ContestStatus.ACTIVE], ContestStatus.COMPLETED))).toEqual(['tell-league-contest-settled', rebuild, 'crown-contest-cups']);
    expect(told(contestChanged([ContestStatus.DRAFT], ContestStatus.ACTIVE))).toEqual([rebuild]);
  });

  it('fails the move of a contest that went live or reopened without the event that moved it, rather than queue an email naming none', () => {
    expect(() => handler('tell-league-contest-started').jobs(contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE, { sportEventId: undefined }), context()))
      .toThrow('without the sport event that moved it');
    expect(() => handler('tell-league-contest-reopened').jobs(contestChanged([ContestStatus.ACTIVE], ContestStatus.OPEN, { sportEventId: undefined, startsAt: START }), context()))
      .toThrow('without the sport event that moved it');
    expect(() => handler('tell-league-contest-reopened').jobs(contestChanged([ContestStatus.ACTIVE], ContestStatus.OPEN), context()))
      .toThrow('without the start its picks close at again');
  });

  it('reads nothing: collecting the moves of many contests at once costs no read per contest', async () => {
    const refuse = () => { throw new Error('A contest status handler read through its context'); };
    const noReads: Omit<DomainEventHandlerContext, 'queue'> = {
      sportEventChanged: { sportEventChangedJobs: refuse, tiebreakerGamesChangedJobs: refuse },
    };
    const { events } = domainEvents(noReads);
    const contestIds = Array.from({ length: 20 }, (_, index) => `contest-${index}`);

    const batch = await events.collectEach(
      contestIds.map((id) => contestChanged([ContestStatus.OPEN], ContestStatus.ACTIVE, { contest: { id } })),
      (event) => event.contest.id,
    );

    expect(typesOf(batch.jobsFor(contestIds))).toEqual(contestIds.flatMap(() => [BackgroundJobType.CONTEST_STARTED_EMAILS, BackgroundJobType.REBUILD_LEADERBOARDS]));
  });
});

describe('DomainEvents.collect', () => {
  it('collects the jobs of each handler whose `when` takes the event, in map order, and wakes the runner only once told the write committed', async () => {
    const { queue, events } = domainEvents();

    const collected = await events.collect(statusChanged(SportEventStatus.SCHEDULED, SportEventStatus.IN_PROGRESS));

    expect(typesOf(collected.jobs)).toEqual([BackgroundJobType.ACTIVATE_EVENT_CONTESTS, BackgroundJobType.REBUILD_LEADERBOARDS]);
    expect(queue.queued).not.toHaveBeenCalled();
    collected.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });

  it('collects nothing and wakes nothing for an event none of its handlers take', async () => {
    const { queue, events } = domainEvents();

    const collected = await events.collect(rescheduled(SportEventStatus.DRAFT));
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

    expect(batch.jobsFor(['event-b'])).toEqual([eventChangedJob('event-b', 'RESCHEDULED'), eventContestsActivationJob('event-b')]);
    batch.queued();
    expect(queue.queued).toHaveBeenCalledTimes(1);
  });

  it('hands no jobs for a moved subject it was given no event about', async () => {
    const { events: domain } = domainEvents({ sportEventChanged: recordingSportEventChangedNotice() });

    const batch = await domain.collectEach(events, (event) => event.sportEvent.id);

    expect(batch.jobsFor(['event-c', 'event-a'])).toEqual([eventChangedJob('event-a', 'RESCHEDULED'), eventContestsActivationJob('event-a')]);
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
    const twice: SportEventRescheduled[] = [events[0], { ...events[0], previousStart: new Date('2026-04-18T20:00:00.000Z') }];

    const batch = await domain.collectEach(twice, (event) => event.sportEvent.id);

    expect(batch.jobsFor(['event-a'])).toHaveLength(4);
  });
});

describe('The generated domain event table in docs/BACKGROUND-JOBS.md', () => {
  it('lists every handler in map order with the job types it queues', () => {
    expect(renderDomainEventTable(DOMAIN_EVENT_HANDLERS)).toBe([
      DOMAIN_EVENT_TABLE_START,
      '| Domain event | Handler | Queues |',
      '|---|---|---|',
      '| `SPORT_EVENT_STATUS_CHANGED` | `activate-event-contests` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `SPORT_EVENT_STATUS_CHANGED` | `tell-leagues-event-cancelled` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `SPORT_EVENT_STATUS_CHANGED` | `rebuild-event-leaderboards` | `REBUILD_LEADERBOARDS` |',
      '| `SPORT_EVENT_STATUS_CHANGED` | `refresh-released-event-status` | `REFRESH_EVENT_STATUS` |',
      '| `SPORT_EVENT_STATUS_CHANGED` | `build-player-tier-sets-on-release` | `BUILD_PLAYER_TIER_SETS` |',
      '| `SPORT_EVENT_RESCHEDULED` | `tell-leagues-event-rescheduled` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `SPORT_EVENT_RESCHEDULED` | `reopen-rescheduled-event-contests` | `REOPEN_EVENT_CONTESTS` |',
      '| `SPORT_EVENT_RESCHEDULED` | `time-rescheduled-event-go-live` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `SPORT_EVENT_RESULTS_CHANGED` | `rebuild-leaderboards-for-changed-results` | `REBUILD_LEADERBOARDS` |',
      '| `SPORT_EVENT_RESULTS_CHANGED` | `tell-live-standings-for-changed-results` | `SPORT_EVENT_LIVE_STANDINGS` |',
      '| `SPORT_EVENT_GAMES_CHANGED` | `refresh-slot-tiebreakers` | `REFRESH_SLOT_TIEBREAKERS` |',
      '| `SPORT_EVENT_GAMES_CHANGED` | `recheck-event-reminders` | `RECHECK_EVENT_REMINDERS` |',
      '| `SPORT_EVENT_GAMES_CHANGED` | `refresh-season-slot-dates` | `REFRESH_SEASON_SLOT_DATES` |',
      '| `SPORT_EVENT_GAMES_CHANGED` | `refresh-games-changed-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `GAME_DECIDED` | `rebuild-leaderboards-for-decided-game` | `REBUILD_LEADERBOARDS` |',
      '| `GAME_DECIDED` | `refresh-slot-tiebreakers-for-decided-game` | `REFRESH_SLOT_TIEBREAKERS` |',
      '| `GAME_DECIDED` | `recheck-event-reminders-for-decided-game` | `RECHECK_EVENT_REMINDERS` |',
      '| `GAME_DECIDED` | `activate-decided-game-contests` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `GAME_DECIDED` | `tell-live-standings-for-decided-game` | `SPORT_EVENT_LIVE_STANDINGS` |',
      '| `MATCH_GAME_DECIDED` | `settle-decided-game-contests` | `SETTLE_GAME_CONTESTS` |',
      '| `GAME_PERIOD_SCORED` | `activate-period-scored-contests` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `CONTEST_ENTRY_SLOT_STATUS_CHANGED` | `rebuild-contest-leaderboards` | `REBUILD_LEADERBOARDS` |',
      '| `CONTEST_STATUS_CHANGED` | `tell-league-contest-started` | `CONTEST_STARTED_EMAILS` |',
      '| `CONTEST_STATUS_CHANGED` | `tell-league-contest-reopened` | `CONTEST_REOPENED_EMAILS` |',
      '| `CONTEST_STATUS_CHANGED` | `tell-league-contest-settled` | `CONTEST_SETTLED_EMAILS` |',
      '| `CONTEST_STATUS_CHANGED` | `rebuild-moved-contest-leaderboards` | `REBUILD_LEADERBOARDS` |',
      '| `CONTEST_STATUS_CHANGED` | `crown-contest-cups` | `CROWN_DUE_CUPS` |',
      '| `CONTEST_STATUS_CHANGED` | `time-opened-contest-go-live` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `SPORT_EVENT_FIELD_SYNCED` | `sync-games-then-tier-field` | `SYNC_EVENT_GAMES_AND_TIERS` |',
      '| `PARTICIPANT_PROVIDER_MAPPED` | `resolve-mapped-participant-findings` | `RESOLVE_MAPPED_PARTICIPANT_FINDINGS` |',
      '| `MATCH_STATUS_CHANGED` | `refresh-slot-status` | `REFRESH_SLOT_STATUS` |',
      '| `MATCH_STATUS_CHANGED` | `refresh-final-champion` | `REFRESH_SEASON_COMPETITION_STATUS` |',
      '| `MATCH_STATUS_CHANGED` | `refresh-status-changed-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `GAMES_POSTPONED_OR_MOVED` | `void-unplayed-game-picks` | `VOID_UNPLAYED_GAME_PICKS` |',
      '| `GAMES_POSTPONED_OR_MOVED` | `time-moved-games-go-live` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `GAMES_POSTPONED_OR_MOVED` | `refresh-postponed-or-moved-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `GAME_PICKS_VOIDED` | `reopen-voided-entry-weeks` | `REOPEN_VOIDED_ENTRY_WEEKS` |',
      '| `SLOT_TIEBREAKER_GAMES_CHANGED` | `tell-tiebreaker-game-changed` | `CONTEST_EVENT_CHANGED_EMAILS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `refresh-event-status` | `REFRESH_EVENT_STATUS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `activate-slot-contests` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `settle-finished-slot-contests` | `SETTLE_SLOT_CONTESTS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `refresh-season-competition-status` | `REFRESH_SEASON_COMPETITION_STATUS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `rate-league-on-slot-completed` | `RATE_LEAGUE_PLAYERS` |',
      '| `SEASON_SLOT_STATUS_CHANGED` | `crown-slot-cups` | `CROWN_DUE_CUPS` |',
      '| `SEASON_COMPETITION_STATUS_CHANGED` | `refresh-season-phase-status` | `REFRESH_SEASON_PHASE_STATUS` |',
      '| `SEASON_SLOTS_RESCHEDULED` | `reopen-rescheduled-slot-contests` | `REOPEN_EVENT_CONTESTS` |',
      '| `SEASON_SLOTS_RESCHEDULED` | `recheck-event-reminders-for-rescheduled-slots` | `RECHECK_EVENT_REMINDERS` |',
      '| `SEASON_SLOTS_RESCHEDULED` | `refresh-slot-tiebreakers-for-rescheduled-slots` | `REFRESH_SLOT_TIEBREAKERS` |',
      '| `SEASON_SLOTS_RESCHEDULED` | `time-rescheduled-slots-go-live` | `ACTIVATE_EVENT_CONTESTS` |',
      '| `SEASON_SLOTS_RESCHEDULED` | `refresh-rescheduled-slot-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `SEASON_SLOT_WINDOW_SET` | `refresh-window-set-locks` | `REFRESH_EVENT_LOCKS` |',
      '| `SEASON_SLOT_FOUND_UNPLAYED` | `refresh-unplayed-slot-competition` | `REFRESH_SEASON_COMPETITION_STATUS` |',
      '| `SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON` | `catch-up-event-status` | `REFRESH_SLOT_STATUS`, `REFRESH_EVENT_STATUS` |',
      '| `GAME_PLAYER_STATS_CHANGED` | `score-changed-game-players` | `SCORE_GAME_PLAYERS` |',
      '| `GAME_PLAYER_SCORES_WRITTEN` | `rate-league-on-scores-written` | `RATE_LEAGUE_PLAYERS` |',
      '| `GAME_PLAYER_SCORES_WRITTEN` | `rebuild-leaderboards-for-scored-games` | `REBUILD_LEADERBOARDS` |',
      '| `PLAYER_FIELD_ROWS_WRITTEN` | `rate-league-on-player-field-rows` | `RATE_LEAGUE_PLAYERS` |',
      '| `PLAYER_RATINGS_WRITTEN` | `score-unscored-rating-games` | `SCORE_GAME_PLAYERS` |',
      '| `PLAYER_RATINGS_WRITTEN` | `backfill-rating-box-scores` | `BACKFILL_RATING_BOX_SCORES` |',
      '| `PLAYER_RATINGS_WRITTEN` | `build-player-tier-sets-on-ratings` | `BUILD_PLAYER_TIER_SETS` |',
      '| `CONTEST_RESULTS_CORRECTED` | `rebuild-corrected-contest-leaderboards` | `REBUILD_LEADERBOARDS` |',
      '| `CONTEST_RESULTS_CORRECTED` | `tell-commissioners-results-corrected` | `CONTEST_RESULTS_CORRECTED_EMAILS` |',
      '| `CONTEST_RESULTS_CORRECTED` | `flag-crowned-cup-correction` | `FLAG_CROWNED_CUP_CORRECTION` |',
      '| `SETTLED_SLOT_CORRECTED` | `resettle-corrected-slot` | `RESETTLE_SLOT_CONTESTS` |',
      '| `SPORT_LEAGUE_SEASON_CREATED` | `sync-created-season` | `SYNC_LEAGUE_EVENTS` |',
      '| `ENTRY_REMINDER_HOURS_CHANGED` | `recheck-all-reminders` | `RECHECK_ALL_REMINDERS` |',
      '| `LEAGUE_CHAMPIONSHIP_YEAR_CLOSED` | `send-year-in-review` | `YEAR_IN_REVIEW_EMAILS` |',
      DOMAIN_EVENT_TABLE_END,
    ].join('\n'));
  });

  it('says so on purpose for an event type nothing follows', () => {
    const nothingFollows: DomainEventHandlerMap = { SPORT_EVENT_STATUS_CHANGED: [], SPORT_EVENT_RESCHEDULED: [], SPORT_EVENT_RESULTS_CHANGED: [], SPORT_EVENT_GAMES_CHANGED: [], GAME_DECIDED: [], MATCH_GAME_DECIDED: [], GAME_PERIOD_SCORED: [], CONTEST_ENTRY_SLOT_STATUS_CHANGED: [], CONTEST_STATUS_CHANGED: [], SPORT_EVENT_FIELD_SYNCED: [], PARTICIPANT_PROVIDER_MAPPED: [], MATCH_STATUS_CHANGED: [], GAMES_POSTPONED_OR_MOVED: [], GAME_PICKS_VOIDED: [], SLOT_TIEBREAKER_GAMES_CHANGED: [], SEASON_SLOT_STATUS_CHANGED: [], SEASON_SLOTS_RESCHEDULED: [], SEASON_SLOT_WINDOW_SET: [], SEASON_SLOT_FOUND_UNPLAYED: [], SEASON_COMPETITION_STATUS_CHANGED: [], SPORT_EVENT_AUTO_LIFECYCLE_SWITCHED_ON: [], GAME_PLAYER_STATS_CHANGED: [], GAME_PLAYER_SCORES_WRITTEN: [], PLAYER_FIELD_ROWS_WRITTEN: [], PLAYER_RATINGS_WRITTEN: [], CONTEST_RESULTS_CORRECTED: [], SETTLED_SLOT_CORRECTED: [], SPORT_LEAGUE_SEASON_CREATED: [], ENTRY_REMINDER_HOURS_CHANGED: [], LEAGUE_CHAMPIONSHIP_YEAR_CLOSED: [] };

    expect(renderDomainEventTable(nothingFollows)).toContain('| `SPORT_EVENT_RESCHEDULED` | none | none |');
  });

  it('replaces only the table between its markers, and refuses a document without them', () => {
    const document = `before\n${DOMAIN_EVENT_TABLE_START}\nstale\n${DOMAIN_EVENT_TABLE_END}\nafter`;

    expect(withDomainEventTable(document, 'TABLE')).toBe('before\nTABLE\nafter');
    expect(() => withDomainEventTable('no markers here', 'TABLE')).toThrow('markers are missing');
  });
});

describe('settleContestJobHandler', () => {
  it.each([
    ['a contest it completed', { slotsSettled: 1, standingsUpserted: 2, completed: true, recheckAt: null }, 2],
    ['a contest still waiting for a slot', { slotsSettled: 1, standingsUpserted: 0, completed: false, recheckAt: null }, 1],
  ])('settles %s at the job\'s settle time and reports each slot it froze, and the contest when it completed', async (_case, settled, changedCount) => {
    const settleContest = jest.fn().mockResolvedValue({ contestId: 'contest-1', ...settled });

    await expect(settleContestJobHandler({ settleContest })({ contestId: 'contest-1', settleAt: '2026-05-31T22:00:00.000Z' })).resolves.toEqual({ changedCount });
    expect(settleContest).toHaveBeenCalledWith('contest-1', { settleAt: new Date('2026-05-31T22:00:00.000Z') });
  });
  it('runs again when a contest picking players waits on its Games\' final box scores, settling nothing until then', async () => {
    const recheckAt = new Date('2026-05-31T22:02:00.000Z');
    const settleContest = jest.fn().mockResolvedValue({ contestId: 'contest-1', slotsSettled: 0, standingsUpserted: 0, completed: false, recheckAt });

    const answer = await settleContestJobHandler({ settleContest })({ contestId: 'contest-1', settleAt: '2026-05-31T22:00:00.000Z' });

    expect(answer).toBeInstanceOf(RunAgainLater);
    expect(answer).toMatchObject({ at: recheckAt });
  });
});

describe('buildPlayerTierSetsJobHandler', () => {
  const RATED = '2027-01-10T12:00:00.000Z';
  const payload = { of: 'RATINGS' as const, sportLeagueId: 'league-1', ratedAsOfSeasonSlotId: 'slot-1', ratedAt: RATED };

  it('[RATINGS] builds as of the payload\'s ratings and reports each set it wrote', async () => {
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: ['es-1'], recheckAt: null, ratedBeforeFinalBoxScores: false });

    await expect(buildPlayerTierSetsJobHandler({ buildDue })(payload)).resolves.toEqual({ changedCount: 1, result: { sportEventSlotIds: ['es-1'] } });
    expect(buildDue).toHaveBeenCalledWith('league-1', 'slot-1', new Date(RATED));
  });
  it('[FIRST_SLOTS] builds the league\'s first slots, with no rated slot and no rating time', async () => {
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: [], recheckAt: null, ratedBeforeFinalBoxScores: false });

    await buildPlayerTierSetsJobHandler({ buildDue })({ of: 'FIRST_SLOTS' as const, sportLeagueId: 'league-1' });

    expect(buildDue).toHaveBeenCalledWith('league-1', null);
  });
  it('runs again when the rated slot\'s Games wait on their final box scores', async () => {
    const recheckAt = new Date('2027-01-10T12:02:00.000Z');
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: [], recheckAt, ratedBeforeFinalBoxScores: false });

    const answer = await buildPlayerTierSetsJobHandler({ buildDue })(payload);

    expect(answer).toBeInstanceOf(RunAgainLater);
    expect(answer).toMatchObject({ at: recheckAt });
  });
  it('discards a build whose ratings were written before the slot\'s last final box score read', async () => {
    const buildDue = jest.fn().mockResolvedValue({ sportEventSlotIds: [], recheckAt: null, ratedBeforeFinalBoxScores: true });

    await expect(buildPlayerTierSetsJobHandler({ buildDue })(payload)).resolves.toBe(DISCARD_BACKGROUND_JOB);
  });
});

describe('recheckEventRemindersJobHandler', () => {
  it('marks the event\'s open and live contests due for the reminder sweep at the job\'s run time and reports no count of its own', async () => {
    const recheckReminders = mockFn<ContestRepository['recheckReminders']>(async () => undefined);
    const now = new Date('2026-12-02T10:00:00.000Z');

    await expect(recheckEventRemindersJobHandler({ recheckReminders }, () => now)({ sportEventId: 'sport-event-1' })).resolves.toEqual({ changedCount: 0 });
    expect(recheckReminders).toHaveBeenCalledWith({ sportEventId: 'sport-event-1' }, now);
  });

  it('marks them due at the clock\'s time when given no clock of its own', async () => {
    const recheckReminders = mockFn<ContestRepository['recheckReminders']>(async () => undefined);
    const before = Date.now();

    await recheckEventRemindersJobHandler({ recheckReminders })({ sportEventId: 'sport-event-1' });

    const at = instanceOf(recheckReminders.mock.calls[0]?.[1], Date);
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
    const recheckReminders = mockFn<ContestRepository['recheckReminders']>(async () => undefined);
    const now = new Date('2026-12-05T10:00:00.000Z');

    await expect(recheckAllRemindersJobHandler({ recheckReminders }, () => now)()).resolves.toEqual({ changedCount: 0 });
    expect(recheckReminders).toHaveBeenCalledWith({ everyOpenContest: true }, now);
  });

  it('marks them due at the clock\'s time when given no clock of its own', async () => {
    const recheckReminders = mockFn<ContestRepository['recheckReminders']>(async () => undefined);
    const before = Date.now();

    await recheckAllRemindersJobHandler({ recheckReminders })();

    const at = instanceOf(recheckReminders.mock.calls[0]?.[1], Date);
    expect(at.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('what follows a Re-settle (18.B)', () => {
  const context = () => ({ queue: watchedQueue(), sportEventChanged: NOBODY_TOLD });

  it('rebuilds a re-settled contest\'s boards, tells its commissioners and checks its crowned cups once per contest job that re-settled it', async () => {
    const event = { type: DomainEventType.CONTEST_RESULTS_CORRECTED, contestId: 'contest-1', seasonSlotId: 'slot-1', resettleJobId: 'job-1' } as const;
    const jobs = await Promise.all(DOMAIN_EVENT_HANDLERS.CONTEST_RESULTS_CORRECTED.map(async (handler) => handler.jobs(event, context())));

    expect(jobs.flat().map((job) => [job.type, job.payload, job.dedupeKey])).toEqual([
      [BackgroundJobType.REBUILD_LEADERBOARDS, { subject: 'CONTEST', id: 'contest-1' }, 'REBUILD_LEADERBOARDS:CONTEST:contest-1'],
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
    const { events } = domainEvents({ queue: new BackgroundJobQueue({ jobs: rows, currentStart: testCurrentJobStart }) });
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
