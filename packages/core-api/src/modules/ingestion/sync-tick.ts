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
 *   for its provider league's `statCorrectionHours` after (`findBoxScoreGames`), on the BOX_SCORES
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
import type { BackgroundJobRepository, LiveEventView, SportLeagueRepository, SyncDueWorkReader, UnitOfWork } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  fieldWindowEventIds,
  isQuietWarningDue,
  isSyncDue,
  playUnderwaySince,
  ProviderSyncKind,
  SYNC_TICK_MS,
  syncSeasonStateOf,
  type BackgroundJobRequest,
  type ProviderCode,
  type SportLeague,
  type SyncSeasonState,
} from '@poolmaster/shared/domain';
import type { IngestionAlwaysOnSchedulePolicy, IngestionFeedSchedulePolicy, IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import type { JobLock } from '../../core/job-lock';
import { SCHEDULE_START } from '../../core/job-start';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import { schedulePolicyDelayMs } from '../../core/schedule-policy-delay';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { SyncLeagueEventsOf, syncLeagueEventsJob } from '../events/league-events-sync-job';
import { syncLeagueRosterJob } from './roster/league-roster-sync-job';
import { syncEventBoxScoresJob } from './stats/event-box-score-sync-job';
import { EVENT_SYNC_JOB_TYPES, eventSyncJob, EventSyncOf } from './event-sync-job-requests';
import { checkProviderFindingsJob } from './findings/provider-findings-job';
import { syncedLeagueMappings, type SyncedLeagueMapping } from './synced-leagues';
import type { EventSyncKind } from './core/sync-orchestrator';
import type { ProviderRegistry } from './core/provider-registry';

/**
 * How the tick paces the scores of providers that send webhook notifications (#1499). Each
 * notification syncs its event within a minute, so the tick is only their safety net: it syncs each
 * such event every `pollIntervalMs`, one played as a FIELD (a golf round) every
 * `roundPollIntervalMs`, and warns when play has gone on for its provider league's quiet window
 * with no notification. Other providers' events keep the SCORES interval.
 */
export interface NotifiedProviderCadence {
  /** The providers sending notifications, by the id their feeds carry. */
  providerIds: readonly string[];
  pollIntervalMs: number;
  roundPollIntervalMs: number;
}

const LOCK_KEY = 'sync-tick';
/** One hour, for the stat correction window's hours. */
const HOUR_MS = 60 * 60_000;

export interface SyncTickOptions {
  sportLeagues: Pick<SportLeagueRepository, 'findEventSynced'>;
  dueWork: SyncDueWorkReader;
  jobHistory: Pick<BackgroundJobRepository, 'findLatestRunAt'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  registry: Pick<ProviderRegistry, 'all'>;
  schedule: { getConfig(): Promise<IngestionScheduleConfig> };
  /** Read each tick, so a change to a Provider row takes effect (#1997); undefined while no provider sends webhooks. */
  notifiedProviderCadence: () => NotifiedProviderCadence | undefined;
  /**
   * How long an event of a provider league (`providerLeagues.id`) may be in play with nothing
   * from its provider before the tick says so: its Provider row's `quietAfterMinutes`, read each
   * tick. Zero says never.
   */
  quietAfterMs: (providerLeagueId: string) => number;
  /**
   * Whether a provider league (`providerLeagues.id`) is notified at all: a league that subscribes
   * to no webhook events (its set is NONE, #2045) keeps the SCORES interval and is never warned
   * quiet for want of a notification, however its provider's other leagues are paced.
   */
  leagueSendsNotifications: (providerLeagueId: string) => boolean;
  /**
   * How long after a contest picking players settles a provider league's (`providerLeagues.id`)
   * box scores are still read, in hours: its Provider row's `statCorrectionHours`, read each tick
   * (#2026). Undefined for a league no Provider row has, whose box scores stop at settlement.
   */
  statCorrectionHours: (providerLeagueId: string) => number | undefined;
  /** Whether a provider's plan includes player stats: its Provider row's `hasPlayerStats`, read each tick (#2026). */
  providerHasPlayerStats: (providerCode: ProviderCode) => boolean;
  /**
   * Whether the clock starts a provider's syncs: its Provider row's `syncStart` is SCHEDULED, read
   * each tick (#3282). A provider whose syncs start when a document is loaded is queued nothing
   * here but its findings check; Sync now and a load start its syncs.
   */
  providerSyncsOnSchedule: (providerCode: ProviderCode) => boolean;
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** A synced league the tick queues for, with what its jobs name. */
interface TickLeague extends SyncedLeagueMapping {
  /** The provider league's quiet window, read once per tick. */
  quietAfterMs: number;
  /** Whether the provider league subscribes to webhook events. */
  sendsNotifications: boolean;
  /** The provider league's stat correction window in hours, read once per tick; undefined when no Provider row has the league. */
  statCorrectionHours: number | undefined;
  /** Which of its kind's intervals each sync takes. */
  seasonState: SyncSeasonState;
}

/** How long a league waits between runs of one sync kind: its policy's interval for the league's Season state. */
type LeagueInterval = (league: TickLeague) => number;

function intervalFor(policy: IngestionFeedSchedulePolicy | IngestionAlwaysOnSchedulePolicy): LeagueInterval {
  return (league) => schedulePolicyDelayMs(policy, league.seasonState);
}

/** The one scheduler of provider syncs: each minute it queues what `sync-due-work` says is due. */
export class SyncTick {
  private readonly sweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: SyncTickOptions) {
    this.now = options.now;
    this.sweep = options.sweeps({
      lockKey: LOCK_KEY,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: SYNC_TICK_MS,
      label: 'sync tick',
      logger: options.logger,
    }, () => this.tick().then(() => undefined));
  }

  start(): void {
    this.sweep.start();
    this.options.logger?.info('Sync tick started');
  }

  stop(): void {
    this.sweep.stop();
  }


  /** What one tick queues, written in one write; answers how many jobs were written. */
  async tick(): Promise<number> {
    const now = this.now();
    const config = await this.options.schedule.getConfig();
    const synced = this.syncedLeagues(await this.options.sportLeagues.findEventSynced());
    if (synced.length === 0) return 0;
    const everyLeague = await this.withSeasonStates(synced, now, config.seasonLeadDays);
    // Only a provider the clock starts has syncs due by it (#3282); every synced league's findings are still checked.
    const leagues = everyLeague.filter((league) => this.options.providerSyncsOnSchedule(league.providerCode));
    const [events, field, scores, rosters, boxScores] = await Promise.all([
      config.EVENTS.enabled ? this.eventsJobs(leagues, intervalFor(config.EVENTS), now) : [],
      this.fieldJobs(leagues, intervalFor(config.FIELD), now),
      config.SCORES.enabled ? this.scoresJobs(leagues, intervalFor(config.SCORES), now) : [],
      this.rosterJobs(leagues, intervalFor(config.ROSTER), now),
      config.BOX_SCORES.enabled ? this.boxScoreJobs(leagues, intervalFor(config.BOX_SCORES), now) : [],
    ]);
    const findings = this.findingsJobs(everyLeague);
    // poolmaster-allow-direct-job: the sync tick queues every due provider sync and each provider's findings check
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
  private syncedLeagues(leagues: readonly SportLeague[]): Array<Omit<TickLeague, 'seasonState'>> {
    const running = new Set(this.options.registry.all().map((provider) => provider.providerCode));
    return syncedLeagueMappings(leagues, running).map((league) => ({
      ...league,
      quietAfterMs: this.options.quietAfterMs(league.providerLeagueId),
      sendsNotifications: this.options.leagueSendsNotifications(league.providerLeagueId),
      statCorrectionHours: this.options.statCorrectionHours(league.providerLeagueId),
    }));
  }

  /**
   * One findings check per provider with a synced league (#2921): every such provider, even with
   * nothing to raise, so its findings no subject holds any more resolve. The job reads the
   * provider's leagues itself when it runs.
   */
  private findingsJobs(leagues: readonly TickLeague[]): BackgroundJobRequest[] {
    const providerCodes = new Set(leagues.map((league) => league.providerCode));
    return [...providerCodes].map((providerCode) => checkProviderFindingsJob(this.options.jobs, { providerCode }, { start: SCHEDULE_START, providerCode }));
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
      .map((league) => syncLeagueEventsJob(this.options.jobs, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.sportLeagueId }, { start: SCHEDULE_START, providerCode: league.providerCode }));
  }

  /** Each league with a roster whose roster sync is due: the leagues are read for positions once. */
  private async rosterJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const rostered = await this.options.dueWork.findRosteredLeagueIds({ leagues });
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
      .map((league) => syncLeagueRosterJob(this.options.jobs, { sportLeagueId: league.sportLeagueId }, { start: SCHEDULE_START, providerCode: league.providerCode }));
  }

  /**
   * Each event with a Game whose box score is due, in the leagues offering a contest that picks
   * players whose provider's plan has stats; the others queue none (their finding is the provider
   * findings check's, #2921).
   * The leagues are read for such templates once and the due Games once, however many there are.
   */
  private async boxScoreJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const offering = await this.options.dueWork.findPlayerPickLeagueIds({ leagues });
    if (offering.size === 0) return [];
    const withStats = leagues.filter((league) => offering.has(league.sportLeagueId) && this.options.providerHasPlayerStats(league.providerCode));
    if (withStats.length === 0) return [];
    const games = await this.options.dueWork.findBoxScoreGames({
      leagues: withStats.map((league) => ({
        sportLeagueId: league.sportLeagueId,
        sportLeagueProviderMappingId: league.sportLeagueProviderMappingId,
        correctionsSince: new Date(now.getTime() - (league.statCorrectionHours ?? 0) * HOUR_MS),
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
    const leaguesById = new Map(withStats.map((league) => [league.sportLeagueId, league]));
    return [...gameIdsByEvent].flatMap(([sportEventId, event]) => {
      const league = leaguesById.get(event.sportLeagueId);
      if (league === undefined || !isSyncDue(lastRunAt.get(sportEventId), intervalMs(league), now)) return [];
      return [syncEventBoxScoresJob(this.options.jobs, { sportLeagueId: league.sportLeagueId, sportEventId, sportEventRoundMatchGameIds: event.gameIds }, { start: SCHEDULE_START, providerCode: league.providerCode })];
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
      return [eventSyncJob(this.options.jobs, ProviderSyncKind.FIELD, { of: EventSyncOf.OWN_RUN, sportEventId }, { start: SCHEDULE_START, providerCode: league.providerCode })];
    });
  }

  private async scoresJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const live = await this.options.dueWork.findLiveEvents({ leagues, now });
    const lastRunAt = await this.latestEventJobs(ProviderSyncKind.SCORES, live.map((event) => event.sportEventId), now);
    const cadence = this.options.notifiedProviderCadence();
    const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
    return live.flatMap((event) => {
      const league = leaguesById.get(event.sportLeagueId);
      if (league === undefined) return [];
      const notified = league.sendsNotifications && cadence !== undefined && cadence.providerIds.includes(league.providerId);
      if (notified) this.warnIfQuiet(event, league, now);
      const eventIntervalMs = !notified
        ? intervalMs(league)
        : event.games.some((game) => game.playedAsField) ? cadence.roundPollIntervalMs : cadence.pollIntervalMs;
      if (!isSyncDue(lastRunAt.get(event.sportEventId), eventIntervalMs, now)) return [];
      return [eventSyncJob(this.options.jobs, ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: event.sportEventId }, { start: SCHEDULE_START, providerCode: league.providerCode })];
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
    const since = playUnderwaySince(event.games);
    if (since === null) return;
    if (!isQuietWarningDue({ playUnderwaySince: since, lastHeardAt: event.lastHeardAt, quietAfterMs: league.quietAfterMs, now, tickMs: SYNC_TICK_MS })) return;
    const heardFrom = Math.max(since.getTime(), event.lastHeardAt?.getTime() ?? 0);
    this.options.logger?.warn({
      action: 'ingestion.providerNotifications.quiet',
      data: {
        sportEventId: event.sportEventId,
        providerId: league.providerId,
        playUnderwaySince: since.toISOString(),
        lastProviderNotificationAt: event.lastHeardAt?.toISOString() ?? null,
        quietMinutes: Math.floor((now.getTime() - heardFrom) / 60_000),
      },
    }, 'An event in play has had no webhook notification from its provider for a while; its webhook may have stopped');
  }
}
