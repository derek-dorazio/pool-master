/**
 * The sync tick (#2009): the one scheduler of provider syncs. Every server task starts it, and each
 * minute the task holding its lock reads what is due and queues it as jobs, in one write; the job
 * runner makes every provider call. Nothing is remembered between ticks: each sync is paced by its
 * subject's latest job, read from the jobs table.
 *
 * - EVENTS: each active synced league's events sync (`SYNC_LEAGUE_EVENTS`), on the EVENTS interval
 *   while that schedule is on.
 * - FIELD: the field of each event in its league's next slot (`fieldWindowEventIds`), judged by the
 *   slot's start, never by status, on the FIELD interval. It has no switch (#2086).
 * - SCORES: the scores of each linked event with a Game due or in play (`isGameScoresDue`), on the
 *   SCORES interval while that schedule is on, or, for a provider that sends webhooks, at its
 *   safety-net pace (#1499). The tick warns when such an event in play has gone quiet.
 * - ROSTER (#2025): each active synced league with a roster, one whose provider mapping names the
 *   provider's codes for its positions, its current Season's roster (`SYNC_LEAGUE_ROSTER`), on the
 *   ROSTER interval. It has no switch.
 * - BOX_SCORES (#2026): in each league offering a contest that picks players, the box scores of
 *   each event with a Game in a slot such a contest covers, in play, or final until it settles and
 *   for its provider league's `statCorrectionHours` after (`findBoxScoreGames`), on the BOX_SCORES interval while that schedule is on. A league offering
 *   one on a provider plan with no player stats queues nothing and raises PROVIDER_PLAN_HAS_NO_STATS
 *   each tick, which its first box score read that succeeds resolves.
 * - NO_PROVIDER_LIVE_SCORES (#2094): an event in play whose scores have not changed, nor its
 *   provider sent a notification, for its provider league's quiet window raises the finding, once
 *   per quiet stretch. An empty poll inside the window raises nothing: a game between scoring
 *   plays is not a problem. The next scores sync that brings updates resolves it.
 * - GAME_OVERDUE (#2013): a linked Game still scheduled or in progress more than the overdue wait
 *   after its start plus its provider league's typical game length (`gameOverdueExpectedEnd`)
 *   raises the finding, once per overdue wait it stays so. Each tick resolves the Provider's
 *   others, whose Games are no longer overdue.
 * - GAME_POSTPONED_NO_DATE (#2013): a linked Game the feed postponed, still POSTPONED more than
 *   the postponed wait after its start (`gamePostponedWaitStart`), raises the finding, once per
 *   postponed wait it stays so. Each tick resolves the Provider's others, whose Games have a new
 *   date or are no longer postponed. Only the feed's POSTPONED postpones a Game: a silent feed, an
 *   open breaker or a rate-limited scores job writes nothing, so the Game is overdue instead.
 * - SLOT_HAS_NO_GAMES (#2383): a Season slot a contest open or live covers, still scheduled or in
 *   progress, with no Game in it more than the overdue wait after its end, raises the finding,
 *   once per overdue wait it stays so. Each tick resolves the Provider's others, whose slots now
 *   have a Game or were completed or cancelled. Whether it was played is a root admin's call.
 *
 * The Game and slot findings resolve per Provider of the leagues the tick names, so a league that
 * stops syncing keeps its open ones until it syncs again; that is by design, not a leak.
 *
 * Each kind's interval is the one for its league's Season state (`syncSeasonStateOf`): in season
 * from the schedule's `seasonLeadDays` before one of the league's Seasons starts until it ends,
 * off season otherwise (#2259).
 *
 * A league is synced while it is active and its selected mapping names a provider running here.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { BackgroundJobRepository, CoveredSlotWithoutGamesView, LiveEventView, OverdueGameView, SportLeagueRepository, SyncDueWorkReader, SyncedLeagueRef } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  fieldWindowEventIds,
  gameOverdueExpectedEnd,
  gamePostponedWaitStart,
  OVERDUE_AFTER_MS,
  POSTPONED_NO_DATE_AFTER_MS,
  isQuietWarningDue,
  isSyncDue,
  playUnderwaySince,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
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
import type { GameFindingKind, ProviderSyncFindingService } from './findings/provider-sync-finding-service';
import { SCHEDULE_START } from '../../core/job-start';
import { LockedSweep } from '../../core/locked-sweep';
import { schedulePolicyDelayMs } from '../../core/schedule-policy-delay';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { syncLeagueEventsJob } from '../events/league-events-sync-job';
import { syncLeagueRosterJob } from './roster/league-roster-sync-job';
import { syncEventBoxScoresJob } from './stats/event-box-score-sync-job';
import { EVENT_SYNC_JOB_TYPES, eventSyncJob } from './event-sync-job-requests';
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
   * How long one game of a provider league (`providerLeagues.id`) usually takes, in minutes: its
   * Provider row's `typicalGameMinutes`, read each tick. Undefined for a league no Provider row
   * has, whose Games are never judged overdue.
   */
  typicalGameMinutes: (providerLeagueId: string) => number | undefined;
  /**
   * How long after a contest picking players settles a provider league's (`providerLeagues.id`)
   * box scores are still read, in hours: its Provider row's `statCorrectionHours`, read each tick
   * (#2026). Undefined for a league no Provider row has, whose box scores stop at settlement.
   */
  statCorrectionHours: (providerLeagueId: string) => number | undefined;
  /** Whether a provider's plan includes player stats: its Provider row's `hasPlayerStats`, read each tick (#2026). */
  providerHasPlayerStats: (providerCode: ProviderCode) => boolean;
  /** The quiet live scores finding (#2094), the two Game findings (#2013) and the slot with no Games (#2383) are raised and resolved here. */
  findings: Pick<ProviderSyncFindingService, 'raiseOfSource' | 'resolveGameFindingsNoLongerHeld' | 'resolveSlotsWithoutGamesNoLongerHeld'>;
  jobLock: JobLock;
  now?: () => Date;
  logger?: FastifyBaseLogger;
}

/** A synced league the tick queues for, with what its jobs name. */
interface TickLeague extends SyncedLeagueRef {
  providerCode: ProviderCode;
  providerId: string;
  /** The provider league's quiet window, read once per tick. */
  quietAfterMs: number;
  /** Whether the provider league subscribes to webhook events. */
  sendsNotifications: boolean;
  /** The provider league's typical game length, read once per tick; undefined when no Provider row has the league. */
  typicalGameMinutes: number | undefined;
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
  private readonly sweep: LockedSweep;
  private readonly now: () => Date;

  constructor(private readonly options: SyncTickOptions) {
    this.now = options.now ?? (() => new Date());
    this.sweep = new LockedSweep({
      lockKey: LOCK_KEY,
      jobLock: options.jobLock,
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

  /** One tick, when this task holds the lock and no tick is still running here. Exposed so tests need not wait on the timer. */
  runTick(): Promise<void> {
    return this.sweep.run();
  }

  /** What one tick queues, written in one write; answers how many jobs were written. */
  async tick(): Promise<number> {
    const now = this.now();
    const config = await this.options.schedule.getConfig();
    const synced = this.syncedLeagues(await this.options.sportLeagues.findEventSynced());
    if (synced.length === 0) return 0;
    const leagues = await this.withSeasonStates(synced, now, config.seasonLeadDays);
    const [events, field, scores, rosters, boxScores] = await Promise.all([
      config.EVENTS.enabled ? this.eventsJobs(leagues, intervalFor(config.EVENTS), now) : [],
      this.fieldJobs(leagues, intervalFor(config.FIELD), now),
      config.SCORES.enabled ? this.scoresJobs(leagues, intervalFor(config.SCORES), now) : [],
      this.rosterJobs(leagues, intervalFor(config.ROSTER), now),
      config.BOX_SCORES.enabled ? this.boxScoreJobs(leagues, intervalFor(config.BOX_SCORES), now) : [],
      this.checkOverdueGames(leagues, now),
      this.checkSlotsWithoutGames(leagues, now),
    ]);
    // poolmaster-allow-direct-job: the sync tick queues every due provider sync
    const queued = await this.options.jobs.enqueueAll([...events, ...field, ...scores, ...rosters, ...boxScores]);
    this.options.logger?.info({
      action: 'ingestion.syncTick.queued',
      data: { leagues: leagues.length, events: events.length, field: field.length, scores: scores.length, rosters: rosters.length, boxScores: boxScores.length, queued },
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

  /** Each active league synced from a provider running here (#2073). */
  private syncedLeagues(leagues: readonly SportLeague[]): Array<Omit<TickLeague, 'seasonState'>> {
    const running = new Set(this.options.registry.all().map((provider) => provider.providerCode));
    return leagues.flatMap((league) => {
      const mapping = league.selectedProviderMapping;
      if (!league.isActive || mapping === null || !running.has(mapping.providerCode)) return [];
      return [{
        sportLeagueId: league.id,
        sportLeagueProviderMappingId: mapping.id,
        providerCode: mapping.providerCode,
        providerId: mapping.providerId,
        quietAfterMs: this.options.quietAfterMs(mapping.providerLeagueId),
        sendsNotifications: this.options.leagueSendsNotifications(mapping.providerLeagueId),
        typicalGameMinutes: this.options.typicalGameMinutes(mapping.providerLeagueId),
        statCorrectionHours: this.options.statCorrectionHours(mapping.providerLeagueId),
      }];
    });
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
      .map((league) => syncLeagueEventsJob(this.options.jobs, { sportLeagueId: league.sportLeagueId }, { start: SCHEDULE_START, providerCode: league.providerCode }));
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
   * players whose provider's plan has stats; the others raise PROVIDER_PLAN_HAS_NO_STATS instead.
   * The leagues are read for such templates once and the due Games once, however many there are.
   */
  private async boxScoreJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const offering = await this.options.dueWork.findPlayerPickLeagueIds({ leagues });
    if (offering.size === 0) return [];
    const [withStats, withoutStats] = partition(leagues.filter((league) => offering.has(league.sportLeagueId)), (league) => this.options.providerHasPlayerStats(league.providerCode));
    await this.raisePlansWithoutStats(withoutStats);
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

  /** A league offering a contest that picks players must be on a plan with player stats (#2026): each that is not raises the finding, by Provider. */
  private async raisePlansWithoutStats(leagues: readonly TickLeague[]): Promise<void> {
    const byProvider = new Map<string, TickLeague[]>();
    for (const league of leagues) byProvider.set(league.providerId, [...(byProvider.get(league.providerId) ?? []), league]);
    for (const [providerId, providerLeagues] of byProvider) {
      await this.options.findings.raiseOfSource(providerId, providerLeagues.map((league) => ({
        kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS,
        severity: ProviderSyncFindingSeverity.ERROR,
        sportLeagueId: league.sportLeagueId,
        sportEventId: null,
        providerValue: null,
        providerValueName: null,
      })));
    }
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
      return [eventSyncJob(this.options.jobs, ProviderSyncKind.FIELD, { sportEventId }, { start: SCHEDULE_START, providerCode: league.providerCode })];
    });
  }

  private async scoresJobs(leagues: readonly TickLeague[], intervalMs: LeagueInterval, now: Date): Promise<BackgroundJobRequest[]> {
    const live = await this.options.dueWork.findLiveEvents({ leagues, now });
    const lastRunAt = await this.latestEventJobs(ProviderSyncKind.SCORES, live.map((event) => event.sportEventId), now);
    const cadence = this.options.notifiedProviderCadence();
    const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
    await this.raiseQuietLiveScores(live, leaguesById, now);
    return live.flatMap((event) => {
      const league = leaguesById.get(event.sportLeagueId);
      if (league === undefined) return [];
      const notified = league.sendsNotifications && cadence !== undefined && cadence.providerIds.includes(league.providerId);
      if (notified) this.warnIfQuiet(event, league, now);
      const eventIntervalMs = !notified
        ? intervalMs(league)
        : event.games.some((game) => game.playedAsField) ? cadence.roundPollIntervalMs : cadence.pollIntervalMs;
      if (!isSyncDue(lastRunAt.get(event.sportEventId), eventIntervalMs, now)) return [];
      return [eventSyncJob(this.options.jobs, ProviderSyncKind.SCORES, { sportEventId: event.sportEventId }, { start: SCHEDULE_START, providerCode: league.providerCode })];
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
    const since = playUnderwaySince(event.games, now);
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

  /**
   * The Games overdue, or postponed with no new date, at `now` (#2013), from one read: each raises
   * its finding on the tick that crosses each whole wait, so a Game long overdue counts its
   * sightings without a raise every tick; and each Provider's other findings of each kind resolve,
   * since their Games no longer hold them. A Game is judged by its own league's typical length (or
   * the postponed wait) and named by its id at that league's Provider; one that Provider does not
   * map is skipped. A findings write that fails is logged and never stops the tick.
   */
  private async checkOverdueGames(leagues: readonly TickLeague[], now: Date): Promise<void> {
    try {
      const games = await this.options.dueWork.findOverdueGames({ leagues, now });
      for (const provider of gameFindingsByProvider(leagues, games, now)) {
        if (provider.raises.length > 0) {
          await this.options.findings.raiseOfSource(provider.providerSourceId, provider.raises.map((raise) => ({
            kind: raise.kind,
            severity: ProviderSyncFindingSeverity.WARNING,
            sportLeagueId: raise.sportLeagueId,
            sportEventId: raise.sportEventId,
            providerValue: raise.providerValue,
            providerValueName: null,
          })));
        }
        for (const kind of GAME_FINDING_KINDS) {
          await this.options.findings.resolveGameFindingsNoLongerHeld(kind, provider.providerSourceId, provider.heldGameIds[kind]);
        }
      }
    } catch (error) {
      this.options.logger?.error({ action: 'ingestion.syncFinding.overdueGamesFailed', err: error }, 'Could not raise or resolve the overdue and postponed Game findings');
    }
  }

  /**
   * The covered Season slots past their end with no Game (#2383), raised on the tick that crosses
   * each whole overdue wait after the slot's end, and the Provider's others resolved. A slot is
   * named by its own id. A findings write that fails is logged and never stops the tick.
   */
  private async checkSlotsWithoutGames(leagues: readonly TickLeague[], now: Date): Promise<void> {
    try {
      const slots = await this.options.dueWork.findCoveredSlotsWithoutGames({ leagues, now });
      for (const provider of slotsWithoutGamesByProvider(leagues, slots, now)) {
        if (provider.raises.length > 0) {
          await this.options.findings.raiseOfSource(provider.providerSourceId, provider.raises.map((slot) => ({
            kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES,
            severity: ProviderSyncFindingSeverity.WARNING,
            sportLeagueId: slot.sportLeagueId,
            sportEventId: null,
            seasonSlotId: slot.seasonSlotId,
            providerValue: null,
            providerValueName: null,
          })));
        }
        await this.options.findings.resolveSlotsWithoutGamesNoLongerHeld(provider.providerSourceId, provider.heldSeasonSlotIds);
      }
    } catch (error) {
      this.options.logger?.error({ action: 'ingestion.syncFinding.slotsWithoutGamesFailed', err: error }, 'Could not raise or resolve the covered slots with no Games');
    }
  }

  /**
   * The events in play whose live scores have been quiet for their provider league's window
   * (#2094): nothing changed by a scores sync and no notification since play got under way, or
   * since the last of either. Raised on the tick that crosses each whole window, so a long quiet
   * stretch counts its sightings without a raise every tick. One raise per provider. A findings
   * write that fails is logged and never stops the tick scheduling live scores.
   */
  private async raiseQuietLiveScores(live: readonly LiveEventView[], leaguesById: ReadonlyMap<string, TickLeague>, now: Date): Promise<void> {
    const bySource = new Map<string, { sportLeagueId: string; sportEventId: string }[]>();
    for (const event of live) {
      const league = leaguesById.get(event.sportLeagueId);
      const since = playUnderwaySince(event.games, now);
      if (league === undefined || since === null) continue;
      const lastHeardAt = latestOf(event.lastHeardAt, event.lastScoresChangedAt);
      if (!isQuietWarningDue({ playUnderwaySince: since, lastHeardAt, quietAfterMs: league.quietAfterMs, now, tickMs: SYNC_TICK_MS })) continue;
      const events = bySource.get(league.providerId) ?? [];
      events.push({ sportLeagueId: league.sportLeagueId, sportEventId: event.sportEventId });
      bySource.set(league.providerId, events);
    }
    for (const [providerId, events] of bySource) {
      try {
        await this.options.findings.raiseOfSource(providerId, events.map((event) => ({
          kind: ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES,
          severity: ProviderSyncFindingSeverity.WARNING,
          sportLeagueId: event.sportLeagueId,
          sportEventId: event.sportEventId,
          providerValue: null,
          providerValueName: null,
        })));
      } catch (error) {
        this.options.logger?.error(
          { action: 'ingestion.syncFinding.quietLiveScoresFailed', data: { providerId, sportEventIds: events.map((event) => event.sportEventId) }, err: error },
          'Could not raise No live scores for the quiet events in play',
        );
      }
    }
  }
}

/** The two findings the tick raises on a Game, in the order it resolves them. */
const GAME_FINDING_KINDS: readonly GameFindingKind[] = [ProviderSyncFindingKind.GAME_OVERDUE, ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE];

/** The Games found holding a Game finding at a tick against one Provider, with those this tick raises. */
interface ProviderGameFindings {
  providerSourceId: string;
  /** Each kind's Games, by their id at this Provider: the findings to keep open. */
  heldGameIds: Record<GameFindingKind, string[]>;
  raises: Array<{ kind: GameFindingKind; sportLeagueId: string; sportEventId: string; providerValue: string }>;
}

/**
 * Whether a Game holds a Game finding at `now`, and since when its wait runs: overdue from its
 * expected end, judged by its league's typical length (none, never overdue); postponed with no new
 * date from its scheduled start.
 */
function gameFindingOf(game: OverdueGameView, typicalGameMinutes: number | undefined, now: Date): { kind: GameFindingKind; since: Date; waitMs: number } | null {
  const postponedSince = gamePostponedWaitStart(game, now);
  if (postponedSince !== null) return { kind: ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, since: postponedSince, waitMs: POSTPONED_NO_DATE_AFTER_MS };
  const expectedEnd = typicalGameMinutes === undefined ? null : gameOverdueExpectedEnd(game, typicalGameMinutes, now);
  return expectedEnd === null ? null : { kind: ProviderSyncFindingKind.GAME_OVERDUE, since: expectedEnd, waitMs: OVERDUE_AFTER_MS };
}

/**
 * The Games holding a Game finding, grouped by the Provider their league syncs from: every synced
 * league's Provider appears, even with none, so its stale findings resolve. A Game raises on the
 * tick that crosses a whole wait of its kind.
 */
function gameFindingsByProvider(leagues: readonly TickLeague[], games: readonly OverdueGameView[], now: Date): ProviderGameFindings[] {
  const byProvider = new Map<string, ProviderGameFindings>();
  for (const league of leagues) {
    if (!byProvider.has(league.providerId)) {
      byProvider.set(league.providerId, {
        providerSourceId: league.providerId,
        heldGameIds: { [ProviderSyncFindingKind.GAME_OVERDUE]: [], [ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE]: [] },
        raises: [],
      });
    }
  }
  const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
  for (const game of games) {
    const league = leaguesById.get(game.sportLeagueId);
    const provider = league === undefined ? undefined : byProvider.get(league.providerId);
    const externalId = game.providerGameIds.find((id) => id.providerCode === league?.providerCode)?.externalId;
    if (league === undefined || provider === undefined || externalId === undefined) continue;
    const finding = gameFindingOf(game, league.typicalGameMinutes, now);
    if (finding === null) continue;
    provider.heldGameIds[finding.kind].push(externalId);
    const crossesWait = isQuietWarningDue({ playUnderwaySince: finding.since, lastHeardAt: null, quietAfterMs: finding.waitMs, now, tickMs: SYNC_TICK_MS });
    if (crossesWait) provider.raises.push({ kind: finding.kind, sportLeagueId: game.sportLeagueId, sportEventId: game.sportEventId, providerValue: externalId });
  }
  return [...byProvider.values()];
}

/** The covered slots with no Games against one Provider, with those this tick raises. */
interface ProviderSlotsWithoutGames {
  providerSourceId: string;
  /** The findings to keep open. */
  heldSeasonSlotIds: string[];
  raises: CoveredSlotWithoutGamesView[];
}

/**
 * The covered slots with no Games, grouped by the Provider their league syncs from: every synced
 * league's Provider appears, even with none, so its stale findings resolve. A slot raises on the
 * tick that crosses a whole overdue wait after its end.
 */
function slotsWithoutGamesByProvider(leagues: readonly TickLeague[], slots: readonly CoveredSlotWithoutGamesView[], now: Date): ProviderSlotsWithoutGames[] {
  const byProvider = new Map<string, ProviderSlotsWithoutGames>();
  for (const league of leagues) {
    if (!byProvider.has(league.providerId)) byProvider.set(league.providerId, { providerSourceId: league.providerId, heldSeasonSlotIds: [], raises: [] });
  }
  const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
  for (const slot of slots) {
    const league = leaguesById.get(slot.sportLeagueId);
    const provider = league === undefined ? undefined : byProvider.get(league.providerId);
    if (provider === undefined) continue;
    provider.heldSeasonSlotIds.push(slot.seasonSlotId);
    const crossesWait = isQuietWarningDue({ playUnderwaySince: slot.endsAt, lastHeardAt: null, quietAfterMs: OVERDUE_AFTER_MS, now, tickMs: SYNC_TICK_MS });
    if (crossesWait) provider.raises.push(slot);
  }
  return [...byProvider.values()];
}

function latestOf(left: Date | null, right: Date | null): Date | null {
  if (left === null) return right;
  if (right === null) return left;
  return left > right ? left : right;
}

/** The items a test holds for, then the rest, each in their order. */
function partition<T>(items: readonly T[], holds: (item: T) => boolean): [T[], T[]] {
  return [items.filter(holds), items.filter((item) => !holds(item))];
}
