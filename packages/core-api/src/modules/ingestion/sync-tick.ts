/**
 * The sync tick (#2009): the one scheduler of provider syncs. Every server task starts it, and each
 * minute the task holding its lock reads what is due and queues it as jobs, in one write; the job
 * runner makes every provider call and every findings write. Nothing is remembered between ticks: each sync is paced by its
 * subject's latest job, read from the jobs table.
 *
 * - EVENTS: each active synced league's events sync (`SYNC_LEAGUE_EVENTS`), on the EVENTS interval
 *   while that schedule is on.
 * - FIELD: the field of each event in its league's next slot (`fieldWindowEventIds`), judged by the
 *   slot's start, never by status, on the FIELD interval. It has no switch (#2086).
 * - SCORES: the scores of each linked event with a Game due or in play (`gameInPlayWhere`), on the
 *   SCORES interval while that schedule is on, or, for a provider that sends webhooks, at its
 *   safety-net pace (#1499). The tick warns when such an event in play has gone quiet.
 * - ROSTER (#2025): each active synced league with a roster, one whose provider mapping names the
 *   provider's codes for its positions, its current Season's roster (`SYNC_LEAGUE_ROSTER`), on the
 *   ROSTER interval. It has no switch.
 * - BOX_SCORES (#2026): in each league offering a contest that picks players, the box scores of
 *   each event with a Game in a slot such a contest covers, in play, or final until it settles and
 *   for the BOX_SCORES row's provider league's `statCorrectionHours` after (`findBoxScoreGames`, #3288), on the BOX_SCORES
 *   interval while that schedule is on. A league offering one on a provider plan with no player
 *   stats queues nothing.
 * - FINDINGS (#2921): one CHECK_PROVIDER_FINDINGS job per provider with a synced league, each
 *   tick, which raises and resolves that provider's clock-driven findings (no stats on the plan,
 *   quiet live scores, Games overdue or postponed with no date, covered slots with no Games:
 *   `ProviderFindingsCheck`). The tick itself writes no finding.
 *
 * Each kind's interval is the one for its league's Season state (`syncSeasonStateOf`): in season
 * from the schedule's `seasonLeadDays` before one of the league's Seasons starts until it ends,
 * off season otherwise (#2259).
 *
 * A league is synced while it is active and its selected mapping names a provider running here.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository, EventSyncedLeague, LiveEventView, UnitOfWork } from '@poolmaster/shared/db';
import type { SyncDueWorkReads } from './sync-due-work-reader';
import {
  BackgroundJobType,
  fieldWindowEventIds,
  isQuietWarningDue,
  isSyncDue,
  playUnderwaySince,
  ProviderSyncKind,
  syncsOnSchedule,
  ProviderWebhookEventSet,
  SYNC_TICK_MS,
  syncSeasonStateOf,
  syncProviderOf,
  type BackgroundJobRequest,
  type ProviderCode,
  type SyncSeasonState,
} from '@poolmaster/shared/domain';
import type { IngestionAlwaysOnSchedulePolicy, IngestionFeedSchedulePolicy, IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { JobLockKey, type JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import { schedulePolicyDelayMs } from '../../core/schedule-policy-delay';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { SyncLeagueEventsOf, syncLeagueEventsJob } from '../events/league-events-sync-job';
import { syncLeagueRosterJob } from './roster/league-roster-sync-job';
import { syncEventBoxScoresJob } from './stats/event-box-score-sync-job';
import { EVENT_SYNC_JOB_TYPES, eventSyncJob, EventSyncOf } from './event-sync-job-requests';
import { checkProviderFindingsJob } from './findings/provider-findings-job';
import { syncedLeagueMappings, type SyncedLeagueMapping } from './synced-leagues';
import type { EventSyncKind } from './core/sync-orchestrator';
import type { ProviderRegistry } from './core/provider-registry';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/**
 * How the tick paces the scores of one provider that sends webhook notifications (#1499). Each
 * notification syncs its event within a minute, so the tick is only its safety net: it syncs each
 * such event every `pollIntervalMs`, one played as a FIELD (a golf round) every
 * `roundPollIntervalMs`, and warns when play has gone on for its provider league's quiet window
 * with no notification. Other providers' events keep the SCORES interval.
 */
export interface NotifiedProviderPace {
  pollIntervalMs: number;
  roundPollIntervalMs: number;
}

/** Each provider sending notifications, by its code, with its own pace from its row. */
export type NotifiedProviderCadence = ReadonlyMap<ProviderCode, NotifiedProviderPace>;

/** One hour, for the stat correction window's hours. */
const HOUR_MS = 60 * 60_000;

export interface SyncTickOptions {
  sportLeagues: Pick<SportLeagueSyncReads, 'findEventSynced'>;
  dueWork: SyncDueWorkReads;
  jobHistory: Pick<BackgroundJobRepository, 'findLatestRunAt'>;
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  registry: Pick<ProviderRegistry, 'builtCodes'>;
  schedule: { getConfig(): Promise<IngestionScheduleConfig> };
  /** How soon a sync whose policy names no interval is looked at again. */
  recheckMs: number;
  /** Read each tick, so a change to a Provider row takes effect (#1997); empty while no provider sends webhooks. */
  notifiedProviderCadence: () => Promise<NotifiedProviderCadence>;
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/**
 * A synced league the tick queues for, with what its jobs name and its pace, read with the league
 * each tick (#3384), so a change to a Provider row takes effect on the next tick.
 */
interface TickLeague extends SyncedLeagueMapping {
  /**
   * How long one of its events may be in play with nothing from its provider before the tick
   * says so: its provider league's `quietAfterMinutes`.
   */
  quietAfterMs: number;
  /**
   * Whether its provider league is notified at all: a league that subscribes to no webhook events
   * (its set is NONE, #2045) keeps the SCORES interval and is never warned quiet for want of a
   * notification, however its provider's other leagues are paced.
   */
  sendsNotifications: boolean;
  /** Which of its kind's intervals each sync takes. */
  seasonState: SyncSeasonState;
}

/** How long a league waits between runs of one sync kind: its policy's interval for the league's Season state. */
type LeagueInterval = (league: TickLeague) => number;

function intervalFor(policy: IngestionFeedSchedulePolicy | IngestionAlwaysOnSchedulePolicy, recheckMs: number): LeagueInterval {
  return (league) => schedulePolicyDelayMs(policy, league.seasonState, recheckMs);
}

/** The one scheduler of provider syncs: each minute it queues what `sync-due-work` says is due. */
export class SyncTick {
  private readonly sweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: SyncTickOptions) {
    this.now = options.now;
    this.sweep = options.sweeps({
      lockKey: JobLockKey.SYNC_TICK,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: SYNC_TICK_MS,
      label: 'sync tick',
      logger: options.logger,
    }, () => this.tick().then(() => undefined));
  }

  /**
   * Starts this server task's minute-by-minute check for provider syncs that are due. Called at
   * server start.
   */
  start(): void {
    this.sweep.start();
    this.options.logger?.info('Sync tick started');
  }

  /** Ends the check for due syncs on this server task, for shutdown. */
  stop(): void {
    this.sweep.stop();
  }


  /** What one tick queues, written in one write; answers how many jobs were written. */
  async tick(): Promise<number> {
    const now = this.now();
    const config = await this.options.schedule.getConfig();
    const { recheckMs } = this.options;
    const synced = this.syncedLeagues(await this.options.sportLeagues.findEventSynced());
    if (synced.length === 0) return 0;
    const everyLeague = await this.withSeasonStates(synced, now, config.seasonLeadDays);
    // Only a provider the clock starts (its `syncStart` is SCHEDULED) has syncs due by it (#3282); every synced
    // league's findings are still checked. Sync now and a load start an ON_LOAD provider's syncs.
    const leagues = everyLeague.filter((league) => syncsOnSchedule(league.pace.provider.syncStart));
    const [events, field, scores, rosters, boxScores] = await Promise.all([
      config.EVENTS.enabled ? this.eventsJobs(leagues, intervalFor(config.EVENTS, recheckMs), now) : [],
      this.fieldJobs(leagues, intervalFor(config.FIELD, recheckMs), now),
      config.SCORES.enabled ? this.scoresJobs(leagues, intervalFor(config.SCORES, recheckMs), now) : [],
      this.rosterJobs(leagues, intervalFor(config.ROSTER, recheckMs), now),
      config.BOX_SCORES.enabled ? this.boxScoreJobs(leagues, intervalFor(config.BOX_SCORES, recheckMs), now) : [],
    ]);
    const findings = this.findingsJobs(everyLeague);
    // The sync tick queues every due provider sync and each provider's findings check (a sweep holds the job starter, #3152).
    const queued = await this.options.jobs.enqueueAll([...events, ...field, ...scores, ...rosters, ...boxScores, ...findings]);
    this.options.logger?.info({
      action: 'ingestion.syncTick.queued',
      data: { leagues: leagues.length, events: events.length, field: field.length, scores: scores.length, rosters: rosters.length, boxScores: boxScores.length, findings: findings.length, queued },
    }, 'Queued the provider syncs due this tick');
    return queued;
  }

  /** Each league with its Season state, from one read of the Seasons not yet ended, under the schedule's Season lead. */
  private async withSeasonStates(leagues: ReadonlyArray<Omit<TickLeague, 'seasonState'>>, now: Date, leadDays: number): Promise<TickLeague[]> {
    const spans = await this.options.dueWork.findSeasonSpans({ leagues, now });
    return leagues.map((league) => ({
      ...league,
      seasonState: syncSeasonStateOf(spans.filter((span) => span.sportLeagueId === league.sportLeagueId), now, leadDays),
    }));
  }

  /** Each active league synced from a provider running here (#2073), with its provider league's settings. */
  private syncedLeagues(leagues: readonly EventSyncedLeague[]): Array<Omit<TickLeague, 'seasonState'>> {
    return syncedLeagueMappings(leagues, this.options.registry.builtCodes()).map((league) => ({
      ...league,
      quietAfterMs: league.pace.quietAfterMinutes * 60_000,
      sendsNotifications: league.pace.webhookEventSet !== ProviderWebhookEventSet.NONE,
    }));
  }

  /**
   * One findings check per provider with a synced league (#2921): every such provider, even with
   * nothing to raise, so its findings no subject holds any more resolve. The job reads the
   * provider's leagues itself when it runs.
   */
  private findingsJobs(leagues: readonly TickLeague[]): BackgroundJobRequest[] {
    const providerCodes = new Set(leagues.map((league) => league.providerCode));
    return [...providerCodes].map((providerCode) => checkProviderFindingsJob(this.options.jobs, { providerCode }, {}));
  }

  private async eventsJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const lastRunAt = await this.options.jobHistory.findLatestRunAt({
      type: BackgroundJobType.SYNC_LEAGUE_EVENTS,
      by: 'sportLeagueId',
      ids: leagues.map((league) => league.sportLeagueId),
      dueBy: now,
    });
    return leagues
      .filter((league) => isSyncDue(lastRunAt.get(league.sportLeagueId), intervalMs(league), now))
      .map((league) => syncLeagueEventsJob(this.options.jobs, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.sportLeagueId }, {}));
  }

  /**
   * Each league with a roster sync row (#3288) whose mapping names a position code, and whose roster
   * sync is due: the leagues are read for positions once, under their ROSTER row's mapping.
   */
  private async rosterJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const rosterRefs = leagues.flatMap((league) => {
      const roster = syncProviderOf(league, ProviderSyncKind.ROSTER);
      return roster === null ? [] : [{ sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: roster.id }];
    });
    const rostered = await this.options.dueWork.findRosteredLeagueIds({ leagues: rosterRefs });
    const withRosters = leagues.filter((league) => rostered.has(league.sportLeagueId));
    if (withRosters.length === 0) return [];
    const lastRunAt = await this.options.jobHistory.findLatestRunAt({
      type: BackgroundJobType.SYNC_LEAGUE_ROSTER,
      by: 'sportLeagueId',
      ids: withRosters.map((league) => league.sportLeagueId),
      dueBy: now,
    });
    return withRosters
      .filter((league) => isSyncDue(lastRunAt.get(league.sportLeagueId), intervalMs(league), now))
      .map((league) => syncLeagueRosterJob(this.options.jobs, { sportLeagueId: league.sportLeagueId }, {}));
  }

  /**
   * Each event with a Game whose box score is due, in the leagues with a box scores sync row
   * (#3288) whose provider's plan has stats and offering a contest that picks players; the others
   * queue none (their finding is the provider findings check's, #2921).
   * The leagues are read for such templates once and the due Games once, however many there are.
   */
  private async boxScoreJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const withStatsRows = leagues.flatMap((league) => {
      const boxScores = syncProviderOf(league, ProviderSyncKind.BOX_SCORES);
      return boxScores?.providerHasPlayerStats === true ? [{ league, boxScores }] : [];
    });
    if (withStatsRows.length === 0) return [];
    const offering = await this.options.dueWork.findPlayerPickLeagueIds({ leagues: withStatsRows.map(({ league }) => league) });
    const withStats = withStatsRows.filter(({ league }) => offering.has(league.sportLeagueId));
    if (withStats.length === 0) return [];
    const games = await this.options.dueWork.findBoxScoreGames({
      leagues: withStats.map(({ league, boxScores }) => ({
        sportLeagueId: league.sportLeagueId,
        sportLeagueProviderMappingId: boxScores.id,
        correctionsSince: new Date(now.getTime() - boxScores.providerLeagueStatCorrectionHours * HOUR_MS),
      })),
      now,
    });
    const gameIdsByEvent = new Map<string, { sportLeagueId: string; gameIds: string[] }>();
    for (const game of games) {
      const event = gameIdsByEvent.get(game.sportEventId) ?? { sportLeagueId: game.sportLeagueId, gameIds: [] };
      event.gameIds.push(game.sportEventRoundMatchGameId);
      gameIdsByEvent.set(game.sportEventId, event);
    }
    const lastRunAt = await this.options.jobHistory.findLatestRunAt({ type: BackgroundJobType.SYNC_EVENT_BOX_SCORES, by: 'sportEventId', ids: [...gameIdsByEvent.keys()], dueBy: now });
    const leaguesById = new Map(withStats.map(({ league }) => [league.sportLeagueId, league]));
    return [...gameIdsByEvent].flatMap(([sportEventId, event]) => {
      const league = leaguesById.get(event.sportLeagueId);
      if (league === undefined || !isSyncDue(lastRunAt.get(sportEventId), intervalMs(league), now)) return [];
      return [syncEventBoxScoresJob(this.options.jobs, { sportLeagueId: league.sportLeagueId, sportEventId, sportEventRoundMatchGameIds: event.gameIds }, {})];
    });
  }

  private async fieldJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const slots = await this.options.dueWork.findNextSlots({ leagues, now });
    const eventIds = fieldWindowEventIds(slots, now);
    const leagueOfEvent = new Map(slots.map((slot) => [slot.sportEventId, slot.sportLeagueId]));
    const lastRunAt = await this.latestEventJobs(ProviderSyncKind.FIELD, eventIds, now);
    const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
    return eventIds.flatMap((sportEventId) => {
      const league = leaguesById.get(leagueOfEvent.get(sportEventId) ?? '');
      if (league === undefined || !isSyncDue(lastRunAt.get(sportEventId), intervalMs(league), now)) return [];
      return [eventSyncJob(this.options.jobs, ProviderSyncKind.FIELD, { of: EventSyncOf.OWN_RUN, sportEventId }, {})];
    });
  }

  private async scoresJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const live = await this.options.dueWork.findLiveEvents({ leagues, now });
    const lastRunAt = await this.latestEventJobs(ProviderSyncKind.SCORES, live.map((event) => event.sportEventId), now);
    const cadence = await this.options.notifiedProviderCadence();
    const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
    return live.flatMap((event) => {
      const league = leaguesById.get(event.sportLeagueId);
      if (league === undefined) return [];
      const pace = league.sendsNotifications ? cadence.get(league.providerCode) : undefined;
      if (pace !== undefined) this.warnIfQuiet(event, league, now);
      const eventIntervalMs = pace === undefined
        ? intervalMs(league)
        : event.games.some((game) => game.playedAsField) ? pace.roundPollIntervalMs : pace.pollIntervalMs;
      if (!isSyncDue(lastRunAt.get(event.sportEventId), eventIntervalMs, now)) return [];
      return [eventSyncJob(this.options.jobs, ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.sportEventId }, {})];
    });
  }

  private latestEventJobs(kind: EventSyncKind, sportEventIds: readonly string[], now: Date): Promise<Map<string, Date>> {
    return this.options.jobHistory.findLatestRunAt({ type: EVENT_SYNC_JOB_TYPES[kind], by: 'sportEventId', ids: sportEventIds, dueBy: now });
  }

  /**
   * Warns, once per quiet stretch of its league's `quietAfterMs`, that a notified provider's event
   * has been in play that long with no notification about it: its webhook may have stopped, and
   * until it is fixed its scores move only at the safety-net pace. The warning's action is what
   * the log alarm counts (infrastructure/terraform).
   */
  private warnIfQuiet(event: LiveEventView, league: TickLeague, now: Date): void {
    const since = playUnderwaySince(event.games, event.timeZone);
    if (since === null) return;
    if (!isQuietWarningDue({ playUnderwaySince: since, lastHeardAt: event.lastHeardAt, quietAfterMs: league.quietAfterMs, now, tickMs: SYNC_TICK_MS })) return;
    const heardFrom = Math.max(since.getTime(), event.lastHeardAt?.getTime() ?? 0);
    this.options.logger?.warn({
      action: 'ingestion.providerNotifications.quiet',
      data: {
        sportEventId: event.sportEventId,
        providerCode: league.providerCode,
        playUnderwaySince: since.toISOString(),
        lastProviderNotificationAt: event.lastHeardAt?.toISOString() ?? null,
        quietMinutes: Math.floor((now.getTime() - heardFrom) / 60_000),
      },
    }, 'An event in play has had no webhook notification from its provider for a while; its webhook may have stopped');
  }
}
