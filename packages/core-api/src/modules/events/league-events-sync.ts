/**
 * A sport league's events sync (#1819), the EVENTS kind of the one sync framework: every trigger
 * (the schedule, an admin's Sync now) queues the same SYNC_LEAGUE_EVENTS job, and the job does the
 * work in the background, so no request waits on the provider.
 *
 * For each Season it reads (the league's current Season and every later one, or the one an admin
 * named, #2003), the events of the provider league the mapping the league's events sync reads names (#3288),
 * asked for by the provider's own id for that Season (`ProviderSeasonScheduleReader.listSeasonEvents`,
 * #1997), become its events in that Season (`SportEventService.importProviderSeason`, the one
 * creation path: rounds and default tiers seeded alike, and a re-run skips what is there),
 * and the events already linked keep their provider's name, venue and dates
 * (`SportEventService.keepProviderEventsCurrent`, domain-model-concepts §1 *The sync owns events*). Nothing works out a season from
 * today's date: when the league's last Season mapped to its provider has ended and no later one is
 * mapped, the job raises one SEASON_MISSING ERROR finding, which resolves once a root admin (#1995)
 * or a migration adds the next Season.
 *
 * Each try records one EVENTS sync run: IN_PROGRESS with its progress while it runs, then
 * COMPLETED with the events it created, updated and skipped, or FAILED with why. A league the
 * provider's plan refuses, or one that is no longer synced, fails the job at once, since a retry
 * would fail alike; anything else (the provider unreachable) is tried again by the runner. A try
 * that stopped mid-run leaves its run IN_PROGRESS; the next try marks it FAILED as interrupted.
 *
 * An event, game or team the provider sent that could not be read is a FAILED row of the run, and
 * the rest of its Season is synced (#4602): the run then ends COMPLETED_WITH_ITEM_ERRORS. A slate
 * missing one says nothing of what it does not list, so no finding is raised or resolved by absence
 * from it; what a slot's dates and event may take from it is `slotWaitsOnUnread`'s. A list of which
 * nothing read fails its Season.
 */

import {
  CodedError, providerRowOf,
  type ProviderCode,
  type ProviderRowRef,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncKind,
  syncProviderOf,
  syncsOnSchedule,
  isSeasonMissing,
  lastProviderMappedSeason,
  seasonsToSync,
  playsOutsideSeason,
  ProviderSyncRunOutcomeCode,
  SyncWriteDisposition,
  SyncWriteSubject,
  ItemsEnd,
  type BackgroundJobItemError,
  type BackgroundJobItemsAnswer,
  type BackgroundJobOutcomeWithItems,
  type BackgroundJobRequest,
  type ProviderSyncRunOutcome,
  type SportLeagueSyncProviders,
  type SportLeagueProviderMapping,
  findingSubjectOfPlace,
  samePlace,
  type ProviderPlace,
  type ProviderTimedStart,
  type SeasonScheduleState,
  isCodedError,
} from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ApiErrorDefinitionReader, SportLeagueSeasonRepository, SyncableSportLeagueSeason } from '@poolmaster/shared/db';
import { enumLabel } from '@poolmaster/shared/display-strings';
import { errorMessage } from '../../core/error-message';
import type { JobRequests, OwnRequestJobs } from '../background-jobs/background-job-queue';
import { PermanentBackgroundJobError, QueuesJobs, type BackgroundJobAnswer, type BackgroundJobContext, type FailedJobPart, type JobPart, type JobParts } from '../background-jobs/background-job-runner';
import { itemErrorOf } from '../background-jobs/job-item-errors';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';
import { SyncLeagueEventsOf, syncLeagueEventsJob, type SyncLeagueEventsJobPayload } from './league-events-sync-job';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { eventSyncJob, EventSyncOf } from '../ingestion/event-sync-job-requests';
import type { IngestionPersistence } from '../ingestion/persistence/ingestion-persistence';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';
import type { FetchingJobRunMarks, ProviderSyncRunLedger, StartedRun } from '../ingestion/persistence/provider-sync-run-ledger';
import { OVERRIDE_DISPOSITIONS, summarizeSyncWriteRows, syncChangedRows, syncWriteStats, type FailedSyncRow, type FeedRows, type SyncWriteDetailRow, type SyncWriteDiagnostics } from '../ingestion/core/sync-write-diagnostics';
import type { ProviderParticipant, ProviderRegularSeasonGame } from '../ingestion/core/provider-interface';
import type { PlayerRatingService } from '../player-ratings/player-rating-service';
import type { RatingWeekSlot } from '../player-ratings/rating-facts-reader';
import { seasonTeamIdsOfGames } from '../ingestion/persistence/season-teams';
import { regularSeasonPlays, withRegularSeasonPlays } from './rating-window-weeks';
import type { FirstGameRead, SeasonFirstGameRead } from './season-first-game-read';
import type { SlotStatusService } from './slot-status-service';
import type { SeasonScheduleStateService } from '../sport-catalog/season-schedule-state-service';
import type { CoveredEventUnlisted, ProviderEventsKeptCurrent, ProviderSeasonImport, SlotCheck, SportEventService } from './service';
import { tellSettledEventStartJob } from './settled-start-job';
import type { WeekPollRead, WeekPollSync } from './week-poll-sync';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/** The finding a tournament its name placed nowhere raises, by why (#2011). */
const UNPLACED_NAME_KIND: Record<ProviderSeasonImport['unplacedNames'][number]['reason'], ProviderSyncFindingKind> = {
  UNMATCHED: ProviderSyncFindingKind.SLOT_NAME_UNMATCHED,
  AMBIGUOUS: ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS,
  SEASON_COMPETITION_MISSING: ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING,
};

export interface LeagueEventsSyncOptions {
  /** Whether a provider read's refusal is tried again: its code's `retryable` (#4434). */
  errorDefinitions: Pick<ApiErrorDefinitionReader, 'definitionOf'>;
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findForSync' | 'findSeasonForSync'>;
  seasonSchedule: Pick<ProviderSeasonScheduleReader, 'listSeasonEvents' | 'listLeagueTeams' | 'listRegularSeasonGames' | 'listTimedStarts' | 'readSeasonScheduleState'>;
  /** Whether each read Season's schedule is complete, as its feed states it (#2644), against a root admin's fill. */
  seasonScheduleStates: Pick<SeasonScheduleStateService, 'fromFeed'>;
  /** The first games its calendar-week competitions date their weeks from (#2142), read before its Seasons. */
  firstGames: Pick<SeasonFirstGameRead, 'read' | 'write'>;
  /** The calendar-week slots a short player rating window still needs Games from (#2030, 26.4): each gets an unreleased event. */
  ratingWindow: Pick<PlayerRatingService, 'windowSlotsNeeded'>;
  /** A rating window's week the feed lists no game in is cancelled as unplayed (26.4c). */
  slotStatuses: Pick<SlotStatusService, 'cancelUnplayedWeek'>;
  /** Each read Season's team list, from the league's teams that its games name (#2182, 10h.2c.3, #2907). */
  seasonTeams: Pick<IngestionPersistence, 'persistSeasonTeams' | 'hasSeasonTeams'>;
  /**
   * The Season's lock, the first a Season's events unit takes (#3005, architecture-rules §5):
   * before its slots, its events and its schedule state, whichever of them the write reaches.
   */
  seasonRows: Pick<SportLeagueSeasonRepository, 'lockForWrite'>;
  /** Whether a Season's championship year takes no change any more (#4017): read by each unit that writes the Season, before it writes. */
  years: ChampionshipYearFrozenRead;
  sportEvents: Pick<SportEventService, 'importProviderSeason' | 'keepProviderEventsCurrent' | 'findCoveredEventsUnlisted' | 'timedStartCodesOf'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseOfProvider' | 'resolveOfLeagueOfProvider' | 'resolveOfLeagueOfProviderNotSeenSince' | 'resolveValuesOfProvider' | 'resolveValuesWithoutEventOfProvider' | 'resolveSlotsOfProvider' | 'resolveSeasonValueOfProviderExceptSlots' | 'resolveSeasonEventsOfProviderExceptValues' | 'escalateOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /**
   * Starts the job's run (#2617), first failing the run an earlier try left IN_PROGRESS (#1828): the
   * run's own mark, committed at once so Activity shows the run while the provider is read.
   */
  runMarks: Pick<FetchingJobRunMarks, 'start'>;
  /** The run's progress, written with each part, and its outcome, written by the closing part. */
  runLedger: Pick<ProviderSyncRunLedger, 'recordProgress' | 'completeRun' | 'endRunWithItemErrors'>;
  /** Each read Season's weekly polls (#2165): read with the Season, written in its events unit of work. */
  weekPolls: Pick<WeekPollSync, 'read' | 'write'>;
  /** Builds the jobs the run answers with its outcome, and a root admin's Sync now, which its route starts (#3152). */
  jobs: JobRequests;
  /** The door for a root admin's Sync now (#4529): a failed one is theirs to press again. */
  syncNowJobs: OwnRequestJobs;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What one Season of a league's events sync did. */
interface SeasonSync {
  sportLeagueSeasonId: string;
  seasonName: string;
  skipped: ProviderSeasonImport['skipped'];
  /** What the Season's sync wrote, a change row for each event and Season team it read (#3283). */
  rows: SyncWriteDetailRow[];
  /** Whether every event and game of its slate was read (#4602): a finding settles by absence only from such a slate. */
  slateWhole: boolean;
  /** The events whose held-back start the feed left where it was (#1735): each is told in a job of its own (#3150). */
  settledStartEventIds: ProviderEventsKeptCurrent['settledStartEventIds'];
}

/**
 * Runs a sport league's events sync job: the league's Seasons' events from its selected provider.
 */
export class LeagueEventsSync {
  private readonly now: Clock;

  constructor(private readonly options: LeagueEventsSyncOptions) {
    this.now = options.now;
  }

  /**
   * A provider read whose refusal a retry cannot fix fails the job for good (#1819): a code whose
   * definition is not `retryable` (the league is unknown to the provider, not synced from it, out
   * of its plan, or its provider is not running). The source error is its cause. Anything else,
   * such as the provider being unreachable, is thrown as it is and tried again.
   */
  private async permanentWhereFinal<T>(read: Promise<T>): Promise<T> {
    try {
      return await read;
    } catch (error) {
      if (error instanceof CodedError && !this.options.errorDefinitions.definitionOf(error.code).retryable) {
        throw new PermanentBackgroundJobError(`${error.code}: ${error.message}`, { cause: error });
      }
      throw error;
    }
  }

  /**
   * The league's events sync of one of its Seasons, as a removed correction of an event's own name
   * or venue brings the feed's value back (#3285): the provider its events sync reads, and the job,
   * null where that provider has no id for the Season, so no run would read it. Null where no
   * provider syncs the league's events, or the Season is not the league's. The same checks as
   * `syncNowJob`, answered rather than refused.
   */
  async seasonSyncOf(sportLeagueId: string, sportLeagueSeasonId: string): Promise<{ providerCode: ProviderCode; job: BackgroundJobRequest | null } | null> {
    const sportLeague = await this.options.sportLeagues.findSyncProvidersOf(sportLeagueId);
    const eventsMapping = sportLeague === null ? null : syncProviderOf(sportLeague, ProviderSyncKind.EVENTS);
    if (sportLeague === null || eventsMapping === null) return null;
    const season = await this.options.seasons.findSeasonForSync({ sportLeagueId: sportLeague.id, sportLeagueSeasonId }, eventsMapping.id);
    if (season === null) return null;
    const job = season.providerSeasonId === null ? null : syncLeagueEventsJob(this.options.jobs, { of: SyncLeagueEventsOf.SEASON, sportLeagueId: sportLeague.id, sportLeagueSeasonId }, {});
    return { providerCode: eventsMapping.providerCode, job };
  }

  /**
   * An admin's Sync now on a league's events (#1819): the league's sync job, checked, for its route
   * to start (#3152). 404 SPORT_LEAGUE_NOT_FOUND; 409 SPORT_LEAGUE_NOT_SYNCED when no
   * provider creates the league's events; 404 SPORT_LEAGUE_SEASON_NOT_FOUND for a Season that is not
   * the league's; 409 SPORT_LEAGUE_SEASON_NOT_MAPPED for one the provider has no id for.
   */
  async syncNowJob(input: { sportLeagueId: string; sportLeagueSeasonId?: string }): Promise<BackgroundJobRequest> {
    const sportLeague = await this.options.sportLeagues.findSyncProvidersOf(input.sportLeagueId);
    if (!sportLeague) {
      throw new CodedError('SPORT_LEAGUE_NOT_FOUND', `Sport league ${input.sportLeagueId} was not found.`);
    }
    const eventsMapping = syncProviderOf(sportLeague, ProviderSyncKind.EVENTS);
    if (eventsMapping === null) {
      throw new CodedError('SPORT_LEAGUE_NOT_SYNCED', `No provider syncs ${sportLeague.name}'s events.`);
    }
    if (input.sportLeagueSeasonId !== undefined) {
      const season = await this.options.seasons.findSeasonForSync({ sportLeagueId: sportLeague.id, sportLeagueSeasonId: input.sportLeagueSeasonId }, eventsMapping.id);
      if (season === null) {
        throw new CodedError('SPORT_LEAGUE_SEASON_NOT_FOUND', `Season ${input.sportLeagueSeasonId} is not one of ${sportLeague.name}'s.`);
      }
      if (season.providerSeasonId === null) {
        throw new CodedError('SPORT_LEAGUE_SEASON_NOT_MAPPED', `${eventsMapping.providerName} has no id for ${sportLeague.name}'s ${season.name} Season.`);
      }
    }
    // Its start is the request's: ADMIN, with the root admin who asked, and it is their own request.
    return syncLeagueEventsJob(this.options.syncNowJobs, {
      ...(input.sportLeagueSeasonId === undefined
        ? { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: sportLeague.id }
        : { of: SyncLeagueEventsOf.SEASON, sportLeagueId: sportLeague.id, sportLeagueSeasonId: input.sportLeagueSeasonId }),
    }, {});
  }

  /**
   * The SYNC_LEAGUE_EVENTS job, in parts (#3005, `InParts`): it reads our rows only to know what to
   * ask, starts its run (a mark committed at once, `FetchingJobRunMarks`), and answers its parts in
   * order. The runner runs each part's provider reads with no unit of work open, then its writes in
   * a unit of their own, and renews the lease between parts:
   * - the Season-missing check (no provider read);
   * - the first games its calendar-week competitions date their weeks from (#2142);
   * - each Season it reads, current first: its teams, slate, timed starts and schedule state are
   *   read, then its events, teams, findings and schedule state written in one unit;
   * - a short rating window's week of a Season it reads no slate of (#2030).
   * A part that fails is undone alone and the parts after it still run: no Season depends on an
   * earlier one. With none failed, the closing write resolves the league's findings a whole run
   * settles and completes the run. With any failed (#4476) it answers them as item errors: a Season
   * is one item, done when both its parts committed, and each other part is an item of its own. The
   * run and the job then end by the one rule: completed with item errors when a Season was done,
   * FAILED when none was. Either way it answers the jobs the Seasons that were done queue.
   */
  async parts(payload: SyncLeagueEventsJobPayload, context: BackgroundJobContext): Promise<JobParts<BackgroundJobOutcomeWithItems>> {
    const sportLeague = await this.options.sportLeagues.findSyncProvidersOf(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = syncProviderOf(sportLeague, ProviderSyncKind.EVENTS);
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name}'s events any more`);
    const leagueSeasons = await this.options.seasons.findForSync(sportLeague.id, selected.id);
    const seasons = this.seasonsToRead(sportLeague, leagueSeasons, payload.of === SyncLeagueEventsOf.SEASON ? payload.sportLeagueSeasonId : undefined);
    const providerCode = selected.providerCode;
    const providerRow = providerRowOf(selected);
    const provider = { providerCode, providerRowId: selected.providerRowId, sportLeagueProviderMappingId: selected.id };
    // The weeks a short rating window still needs Games from (#2030, 26.4), newest first: the
    // newest with no event has it made now, one a run, and the next run names the next week while
    // a window is still short.
    const current = seasons.find((season) => season.id === sportLeague.currentSeasonId);
    const ratingWeeks = current !== undefined ? await this.options.ratingWindow.windowSlotsNeeded(sportLeague.id) : [];
    const ratingWeek = ratingWeeks.find((week) => week.event === null);
    // A week of a Season the run reads no slate of (the previous one): that week's games alone.
    const ratingSeason = ratingWeek === undefined || seasons.some((season) => season.id === ratingWeek.sportLeagueSeasonId)
      ? undefined
      : leagueSeasons.find((season) => season.id === ratingWeek.sportLeagueSeasonId);

    const marked = await this.options.runMarks.start({
      providerCode,
      kind: ProviderSyncKind.EVENTS,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: null,
    }, { jobId: context.jobId, attempt: context.attempt, startedAt: this.now() }, progressOutcome([], seasons.length));
    const { run, startedAt } = marked;

    // What each part wrote, by its name: a part whose unit then failed to commit is a failed part,
    // and the closing write leaves it out.
    const syncedByPart = new Map<string, SeasonSync>();
    const syncedSoFar = () => [...syncedByPart.values()];
    // Each Season in two parts, each its own unit of work, so a unit takes its locks in the lock
    // order (architecture-rules §5): its teams first (their participant rows), then its events (the
    // Season, then each event). The teams part reads the provider for both.
    const teamsWritten = new Map<string, { read: SeasonRead; seasonTeams: SyncWriteDiagnostics }>();
    // The item each part belongs to, by the part's name: a Season's two parts are one item, the Season.
    const itemOfPart = new Map<string, Pick<BackgroundJobItemError, 'name' | 'subjectId'>>();
    const seasonParts = seasons.flatMap((season): JobPart[] => {
      const seasonRatingWeek = ratingWeek?.sportLeagueSeasonId === season.id ? ratingWeek : undefined;
      itemOfPart.set(`season-teams:${season.id}`, { name: SEASON_ITEM, subjectId: season.id });
      itemOfPart.set(`season:${season.id}`, { name: SEASON_ITEM, subjectId: season.id });
      return [{
        name: `season-teams:${season.id}`,
        fetch: async () => {
          const read = await this.permanentWhereFinal(this.readSeason(sportLeague, provider, season, season.id === sportLeague.currentSeasonId, seasonRatingWeek));
          return async () => { teamsWritten.set(season.id, { read, seasonTeams: await this.writeSeasonTeams(sportLeague.id, provider, season, read) }); };
        },
      }, {
        name: `season:${season.id}`,
        write: async () => {
          const written = teamsWritten.get(season.id);
          if (written === undefined) throw new Error(`Season ${season.id}'s teams part failed, so its events are not written`);
          const done = await this.syncSeason(sportLeague.id, provider, season, written.read, written.seasonTeams, seasonRatingWeek);
          await this.options.runLedger.recordProgress(run, progressOutcome([...syncedSoFar(), done], seasons.length));
          syncedByPart.set(`season:${season.id}`, done);
        },
      }];
    });
    let firstGames: readonly FirstGameRead[] = [];
    const parts: JobPart[] = [
      { name: 'season-missing', write: () => this.checkSeasonMissing(sportLeague, providerRow, leagueSeasons) },
      // Each calendar-week competition's first game, once it is played: each Season's slot read dates
      // its weeks from it (#2142).
      {
        name: FIRST_GAMES_PART,
        fetch: async () => {
          const reads = await this.permanentWhereFinal(this.options.firstGames.read(sportLeague.id, selected.id));
          return async () => {
            await this.options.firstGames.write(sportLeague.id, reads);
            firstGames = reads;
          };
        },
      },
      ...seasonParts,
      ...(ratingWeek !== undefined && ratingSeason !== undefined && ratingSeason.providerSeasonId !== null ? [((week: RatingWeekSlot, season: SyncableSportLeagueSeason & { providerSeasonId: string }): JobPart => ({
        name: ratingWeekPart(week),
        fetch: async () => {
          const games = await this.permanentWhereFinal(this.options.seasonSchedule.listRegularSeasonGames(sportLeague.id, season.providerSeasonId, week.week));
          return async () => { syncedByPart.set(ratingWeekPart(week), await this.syncRatingWeek(sportLeague.id, provider, season, week, games)); };
        },
      }))(ratingWeek, { ...ratingSeason, providerSeasonId: ratingSeason.providerSeasonId })] : []),
    ];

    if (ratingWeek !== undefined) itemOfPart.set(ratingWeekPart(ratingWeek), { name: 'rating-week', subjectId: ratingWeek.seasonSlotId });

    return {
      parts,
      close: async (failed) => {
        const failedNames = new Set(failed.map(({ name }) => name));
        const synced = [...syncedByPart].filter(([name]) => !failedNames.has(name)).map(([, done]) => done);
        if (failed.length === 0) return this.completeRun(sportLeague, selected, payload, { run, startedAt }, seasons, synced, firstGames, ratingWeeks, context.trigger);
        // One item per Season or other part that failed, of the first error it failed of.
        const failedItems = new Map<string, BackgroundJobItemError>();
        for (const part of failed) {
          const item = itemOfPart.get(part.name) ?? { name: part.name };
          const key = item.subjectId ?? item.name;
          if (!failedItems.has(key)) failedItems.set(key, itemErrorOf(item, sourceErrorOf(part.error)));
        }
        const items = { done: seasons.filter((season) => !failedItems.has(season.id)).length, failed: [...failedItems.values()] };
        return this.endRunWithItemErrors(sportLeague, selected, marked, synced, failedNames.has(FIRST_GAMES_PART) ? [] : firstGames, ratingWeeks, failed, items);
      },
    };
  }

  /**
   * The closing write of a run a part of failed (#4476): the run ended by the one rule, through its
   * ledger, with what the parts that did run wrote and each failed item. COMPLETED_WITH_ITEM_ERRORS
   * when a Season was done; FAILED, of the first failure, only when none was. The findings a whole
   * run settles are left as they are: a Season it did not read may still hold them. A league whose
   * provider league code the provider does not read raises its finding. The job answers the same
   * items, so the runner ends it as the run ended, and the jobs the Seasons that were done queue.
   */
  private async endRunWithItemErrors(
    sportLeague: SportLeagueSyncProviders,
    selected: SportLeagueProviderMapping & { providerCode: ProviderCode; providerRowId: string },
    marked: StartedRun,
    synced: readonly SeasonSync[],
    firstGames: readonly FirstGameRead[],
    ratingWeeks: readonly RatingWeekSlot[],
    failed: readonly FailedJobPart[],
    items: BackgroundJobItemsAnswer,
  ): Promise<BackgroundJobAnswer<BackgroundJobOutcomeWithItems>> {
    const errors = failed.map(({ error }) => sourceErrorOf(error));
    const [first] = errors;
    const counts = countsOf(synced);
    const writeDiagnostics = writtenOf(synced, firstGames);
    const end = await this.options.runLedger.endRunWithItemErrors(marked.run, marked.startedAt, {
      stats: counts,
      writeDiagnostics,
      details: { seasons: synced.map(seasonDetails) },
      items,
      cause: first,
      ...(isCodedError(first) && { errorCode: first.code }),
    });
    const logged = { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, providerCode: selected.providerCode, syncRunId: marked.run.id, itemsDone: items.done, itemErrorCount: items.failed.length, error: errorMessage(first) };
    if (end === ItemsEnd.FAILED) this.options.logger?.error({ action: 'events.leagueSync.failed', data: logged }, 'A sport league\'s events sync failed: not one item was done');
    else this.options.logger?.warn({ action: 'events.leagueSync.itemErrors', data: logged }, 'A sport league\'s events sync completed with item errors');
    if (errors.some((error) => error instanceof CodedError && error.code === 'PROVIDER_LEAGUE_UNKNOWN')) {
      await this.raiseProviderLeagueUnknown(sportLeague, providerRowOf(selected), selected);
    }
    const outcome: BackgroundJobOutcomeWithItems = {
      changedCount: syncChangedRows(writeDiagnostics),
      result: { syncRunId: marked.run.id, ...counts, written: writeDiagnostics.summary },
      itemErrors: items,
    };
    // Not one Season was done: the job is FAILED, and a failed job queues nothing.
    if (end === ItemsEnd.FAILED) return outcome;
    return new QueuesJobs(this.jobsOfSynced(selected, synced, ratingWeeks), () => outcome);
  }

  /**
   * The closing write of a run every part of which wrote: the findings a whole run settles, and the run
   * ended by its rows (`endOfItems`): COMPLETED, or with item errors where a row could not be read.
   */
  private async completeRun(
    sportLeague: SportLeagueSyncProviders,
    selected: SportLeagueProviderMapping & { providerCode: ProviderCode; providerRowId: string },
    payload: SyncLeagueEventsJobPayload,
    { run, startedAt }: StartedRun,
    seasons: ReadonlyArray<{ id: string }>,
    synced: readonly SeasonSync[],
    firstGames: readonly FirstGameRead[],
    ratingWeeks: readonly RatingWeekSlot[],
    trigger: BackgroundJobContext['trigger'],
  ): Promise<BackgroundJobAnswer<BackgroundJobOutcomeWithItems>> {
    const providerCode = selected.providerCode;
    // The league's provider league code is read again: an earlier unknown-code finding resolves.
    await this.options.findings.resolveOfLeagueOfProvider(providerRowOf(selected), { kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN, sportLeagueId: sportLeague.id });
    // A completed run of every Season it syncs raised again each place still outside its Season
    // (#2537): the rest resolve, those about a past Season it no longer reads too. A run of one named
    // Season resolves none, since another Season may still hold the place, nor does a run a slate of
    // which could not be read whole (#4602).
    if (payload.of === SyncLeagueEventsOf.ALL_SEASONS && synced.every((season) => season.slateWhole)) {
      await this.options.findings.resolveOfLeagueOfProviderNotSeenSince(providerRowOf(selected), { kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, sportLeagueId: sportLeague.id, lastSeenBefore: startedAt });
      // Each event whose start this run did not move again within the gap stops flapping (#1735).
      await this.options.findings.resolveOfLeagueOfProviderNotSeenSince(providerRowOf(selected), { kind: ProviderSyncFindingKind.EVENT_START_FLAPPING, sportLeagueId: sportLeague.id, lastSeenBefore: startedAt });
      // A tournament no Season's slate sends with an unscored format any more (#2683).
      await this.options.findings.resolveOfLeagueOfProviderNotSeenSince(providerRowOf(selected), { kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED, sportLeagueId: sportLeague.id, lastSeenBefore: startedAt });
      // A provider event whose round count no Season's feed mismatches any more, or that is gone (#3653).
      await this.options.findings.resolveOfLeagueOfProviderNotSeenSince(providerRowOf(selected), { kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH, sportLeagueId: sportLeague.id, lastSeenBefore: startedAt });
    }
    const counts = countsOf(synced);
    const writeDiagnostics = writtenOf(synced, firstGames);
    const feedRows = await this.options.runLedger.completeRun(run, startedAt, {
      // No Season mapped to the provider from the current one on: it read nothing (#2095).
      outcomeCode: seasons.length === 0 ? ProviderSyncRunOutcomeCode.NOTHING_MAPPED : null,
      stats: counts,
      writeDiagnostics,
      // What it used is its Seasons and the competitions it asked a first game for: each was read, and
      // a Season's part with nothing it could read fails.
      usedRows: seasons.length + firstGames.length,
      details: { seasons: synced.map(seasonDetails) },
    });
    this.options.logger?.info({
      action: 'events.leagueSync.completed',
      data: { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, providerCode, syncRunId: run.id, trigger, seasons: seasons.map((season) => season.id), ...counts, written: writeDiagnostics.summary },
    }, 'A sport league\'s events sync finished');
    // The run's own work spread into jobs, written with its outcome (#3152): each rating window week's
    // next sync, and each event whose held-back start settled, told in a job of its own (#3150). The
    // run reads them all at once and tells none itself. Only a provider the clock starts has the app
    // queue its week syncs: one that starts on load syncs a week's field and scores when their
    // documents are loaded (#3393).
    return new QueuesJobs(this.jobsOfSynced(selected, synced, ratingWeeks), () => ({
      feedRows,
      changedCount: syncChangedRows(writeDiagnostics),
      result: { syncRunId: run.id, sportLeagueSeasonIds: seasons.map((season) => season.id), ...counts, written: writeDiagnostics.summary },
    }));
  }

  /** The jobs a run's done Seasons queue: each rating window week's next sync, and each event whose held-back start settled. */
  private jobsOfSynced(selected: SportLeagueProviderMapping, synced: readonly SeasonSync[], ratingWeeks: readonly RatingWeekSlot[]): BackgroundJobRequest[] {
    const ratingWeekJobs = syncsOnSchedule(selected.providerSyncStart) ? this.ratingWeekJobs(ratingWeeks) : [];
    const settledStartJobs = synced.flatMap((season) => season.settledStartEventIds)
      .map((sportEventId) => tellSettledEventStartJob(this.options.jobs, sportEventId));
    return [...ratingWeekJobs, ...settledStartJobs];
  }

  /**
   * The Seasons the job reads: the one it names, or the league's current Season and every later
   * one; only those the provider has an id for.
   */
  private seasonsToRead(
    sportLeague: SportLeagueSyncProviders,
    seasons: readonly SyncableSportLeagueSeason[],
    sportLeagueSeasonId: string | undefined,
  ): Array<SyncableSportLeagueSeason & { providerSeasonId: string }> {
    const chosen = sportLeagueSeasonId === undefined
      ? seasonsToSync(seasons, sportLeague.currentSeasonId)
      : seasons.filter((season) => season.id === sportLeagueSeasonId);
    return chosen.filter((season): season is SyncableSportLeagueSeason & { providerSeasonId: string } => season.providerSeasonId !== null);
  }

  /**
   * One PROVIDER_LEAGUE_UNKNOWN ERROR per league and Provider when the league's selected mapping
   * names a provider league code the Provider does not read (#2005): nothing was read, and the
   * job fails for good until the mapping or the league row is fixed.
   */
  private async raiseProviderLeagueUnknown(sportLeague: SportLeagueSyncProviders, providerRow: ProviderRowRef, mapping: SportLeagueProviderMapping): Promise<void> {
    await this.options.findings.raiseOfProvider(providerRow, [{
      kind: ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: sportLeague.id,
      sportEventId: null,
      providerValue: mapping.providerLeagueCode,
      providerValueName: mapping.providerLeagueName,
    }]);
  }

  /**
   * One SEASON_MISSING ERROR per league and Provider when the last of its Seasons the provider has
   * an id for has ended: nothing of the next Season syncs until a root admin adds it (#1995) or a
   * migration does. Once a mapped Season runs past now again, the league's open one resolves.
   */
  private async checkSeasonMissing(sportLeague: SportLeagueSyncProviders, providerRow: ProviderRowRef, seasons: readonly SyncableSportLeagueSeason[]): Promise<void> {
    if (!isSeasonMissing(seasons, this.now())) {
      await this.options.findings.resolveOfLeagueOfProvider(providerRow, { kind: ProviderSyncFindingKind.SEASON_MISSING, sportLeagueId: sportLeague.id });
      return;
    }
    this.options.logger?.warn({
      action: 'events.leagueSync.seasonMissing',
      data: { sportLeagueId: sportLeague.id, sportLeague: sportLeague.name, providerRowId: providerRow.id, lastMappedSeasonId: lastProviderMappedSeason(seasons)?.id ?? null },
    }, 'A sport league has no Season left to sync from its provider');
    await this.options.findings.raiseOfProvider(providerRow, [{
      kind: ProviderSyncFindingKind.SEASON_MISSING,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: sportLeague.id,
      sportEventId: null,
      providerValue: null,
      providerValueName: null,
    }]);
  }

  /**
   * One Season's provider reads (#3005), with no unit of work open: its slate, a rating window
   * week's regular-season games, its schedule state, the league's teams for the current Season,
   * the regular-season games its teams are read from where the slate names none (`seasonTeamsPlaying`),
   * and the timed starts of the slots due next (#2781). Our rows are read only to know what to ask.
   */
  private async readSeason(
    { id: sportLeagueId, timeZone }: Pick<SportLeagueSyncProviders, 'id' | 'timeZone'>,
    provider: { providerCode: ProviderCode; providerRowId: string; sportLeagueProviderMappingId: string },
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    isCurrent: boolean,
    ratingWeek: RatingWeekSlot | undefined,
  ): Promise<SeasonRead> {
    // The league's teams as the provider lists them today, with no Season of their own: the
    // current Season's team list alone, never a past or next Season's.
    const [slate, weekGames, scheduleState, teams, codes] = await Promise.all([
      this.options.seasonSchedule.listSeasonEvents(sportLeagueId, season.providerSeasonId),
      ratingWeek === undefined ? null : this.options.seasonSchedule.listRegularSeasonGames(sportLeagueId, season.providerSeasonId, ratingWeek.week),
      this.options.seasonSchedule.readSeasonScheduleState(sportLeagueId, season.providerSeasonId),
      isCurrent ? this.options.seasonSchedule.listLeagueTeams(sportLeagueId, season.providerSeasonId) : NOTHING_READ,
      this.options.sportEvents.timedStartCodesOf({ timeZone, sportLeagueSeasonId: season.id, sportLeagueProviderMappingId: provider.sportLeagueProviderMappingId }),
    ]);
    const [regularSeason, timedStarts, weekPolls] = await Promise.all([
      this.regularSeasonForTeams(sportLeagueId, provider.providerRowId, season, teams.rows, seasonGamesOf(slate, weekGames)),
      codes.length === 0 ? [] : this.options.seasonSchedule.listTimedStarts(sportLeagueId, provider.providerCode, season.providerSeasonId, codes),
      this.options.weekPolls.read(sportLeagueId, provider, season),
    ]);
    return { slate, weekGames, scheduleState, teams, regularSeason, timedStarts, weekPolls };
  }

  /**
   * The Season's row lock, taken first in a unit that writes its slots or events (#3005): its slot
   * starts and schedule state lock it too (their facts' scope), and an admin's entry of either
   * holds it before an event, so the sync never holds an event while it waits for the Season.
   */
  private lockSeason(sportLeagueSeasonId: string): Promise<void> {
    return this.options.seasonRows.lockForWrite(sportLeagueSeasonId);
  }

  /**
   * The Season's teams, before its events (#2907): its seats are set from them and its conference
   * slots place by them. Only the listed teams its games name get a row. Its own unit of work: it
   * locks the teams' participant rows, which come after the Season and its events in the lock order.
   * A Season whose championship year is closing or settled has none written (#4017).
   */
  private async writeSeasonTeams(
    sportLeagueId: string,
    provider: { providerCode: ProviderCode; providerRowId: string },
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    { slate, weekGames, teams: { rows: teams, failedRows: unreadTeams }, regularSeason }: SeasonRead,
  ): Promise<SyncWriteDiagnostics> {
    if (await this.options.years.isFrozen({ sportLeagueSeasonId: season.id })) {
      return summarizeSyncWriteRows(teams.map((team) => ({ entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM, disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode: provider.providerCode, externalId: team.externalId, name: team.name })));
    }
    // A team or game that could not be read may be the one that names a team of the Season (#4602).
    const readWhole = slateReadWhole(slate) && unreadTeams.length === 0 && (regularSeason?.failedRows.length ?? 0) === 0;
    const playing = await this.seasonTeamsPlaying(sportLeagueId, providerRowOf(provider), season, teams, seasonGamesOf(slate, weekGames), regularSeason?.rows ?? null, readWhole);
    return this.options.seasonTeams.persistSeasonTeams(teams, { sportLeagueSeasonId: season.id, providerCode: provider.providerCode, providerRowId: provider.providerRowId, playing });
  }

  /**
   * One Season: its slate is imported and its linked events kept current, and each place of the
   * slate no slot mapping includes raises one INFO SLOT_VALUE_UNMAPPED finding per league, Provider
   * and place (#2005, #2442); a tournament its name places nowhere raises SLOT_NAME_UNMATCHED (INFO),
   * SLOT_NAME_AMBIGUOUS or SLOT_SEASON_COMPETITION_MISSING (ERROR) per league, Provider and normalized name (#2011).
   * Games with no place that no slot's window holds, inside the Season's span, raise one INFO
   * GAMES_UNPLACED per league, Provider and Season, placed games dated outside the Season a WARNING, and date-window slots still needing
   * dates a WARNING per Season (#2012). The findings' subjects dedupe them across syncs, and a
   * waived one stays waived. It writes what `readSeason` read, in the Season's events unit of work, after its teams' own.
   * A Season whose championship year is closing or settled has nothing written and nothing raised (#4017):
   * each event the provider listed is a YEAR_CLOSED row of the run.
   */
  private async syncSeason(
    sportLeagueId: string,
    provider: { providerCode: ProviderCode; providerRowId: string; sportLeagueProviderMappingId: string },
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    read: SeasonRead,
    seasonTeams: SyncWriteDiagnostics,
    ratingWeek: RatingWeekSlot | undefined,
  ): Promise<SeasonSync> {
    const { slate, weekGames, scheduleState, timedStarts, weekPolls } = read;
    const { providerCode, sportLeagueProviderMappingId } = provider;
    const providerRow = providerRowOf(provider);
    await this.lockSeason(season.id);
    if (await this.options.years.isFrozen({ sportLeagueSeasonId: season.id })) {
      return unwrittenOfClosedYear(season, [...seasonTeams.rows, ...slate.rows.map((event) => yearClosedEventRow(providerCode, event.externalId, event.name))]);
    }
    const slateWhole = slateReadWhole(slate);
    const providerEvents = withRegularSeasonPlays(slate.rows, season.providerSeasonId, ratingWeekPlays(weekGames));
    const imported = await this.options.sportEvents.importProviderSeason({
      sportLeagueId, sportLeagueSeasonId: season.id, providerCode, sportLeagueProviderMappingId, providerEvents,
      timedStarts,
      unreadPlaces: slate.unreadGames.map(({ place }) => place),
      ...(ratingWeek !== undefined && { ratingSlotIds: new Set([ratingWeek.seasonSlotId]) }),
    });
    if (imported.unmatched.length > 0) await this.options.findings.raiseOfProvider(providerRow, imported.unmatched.map((value) => ({
      kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
      severity: ProviderSyncFindingSeverity.INFO,
      sportLeagueId,
      sportEventId: null,
      ...findingSubjectOfPlace(value.place),
      providerValueName: value.eventName,
    })));
    // A tournament its name places nowhere (#2011): one finding per league, Provider and normalized name.
    if (imported.unplacedNames.length > 0) await this.options.findings.raiseOfProvider(providerRow, imported.unplacedNames.map((value) => ({
      kind: UNPLACED_NAME_KIND[value.reason],
      severity: value.reason === 'UNMATCHED' ? ProviderSyncFindingSeverity.INFO : ProviderSyncFindingSeverity.ERROR,
      sportLeagueId,
      sportEventId: null,
      providerValue: value.normalizedName,
      providerValueName: value.name,
    })));
    await this.raiseSlotsOutsideSeason(sportLeagueId, providerRow, season, imported.placed);
    await this.raiseGamesUnplaced(sportLeagueId, providerRow, season, imported.unplaced, slateWhole);
    // A confirmed game a seat would also take stays where it was confirmed (#2349): one finding a game.
    const conflictedGames = imported.conflicted.flatMap((game) => (game.gameIds ?? []).map((gameId) => ({ gameId, eventName: game.eventName })));
    if (conflictedGames.length > 0) await this.options.findings.raiseOfProvider(providerRow, conflictedGames.map(({ gameId, eventName }) => ({
      kind: ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerValue: gameId,
      providerValueName: eventName,
    })));
    // A COMPLETED slot the feed still places a late game in keeps its dates (#2351): one finding per
    // slot, with its event, the subject the slot status path raises it on (#2347), so the two never
    // open two. Unlike that path it is raised whatever the event's automatic lifecycle: the import
    // dates slots from the feed either way, so a game the feed moved out of a finished slot is news
    // to the root admin who keeps that event's slots by hand too.
    if (imported.changedAfterCompleted.length > 0) await this.options.findings.raise(imported.changedAfterCompleted.map(({ sportEventId, seasonSlotId }) => ({
      kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId,
      providerId: null,
      providerValue: null,
      providerValueName: null,
      seasonSlotId,
    })));
    await this.checkRoundsListed(sportLeagueId, providerRow, providerEvents, imported.skipped);
    await this.checkEventsNamed(sportLeagueId, providerRow, season, imported.unnamedSlots, slateWhole);
    await this.checkFinishedSlotsListed(sportLeagueId, providerRow, season, imported.finishedSlotsListed, slateWhole);
    // Only a feed that names formats has them judged (#2430); any other league reads nothing more.
    await this.checkFormatsScored(sportLeagueId, providerRow, providerEvents, imported.unscoredFormats);
    await this.checkSlotDates(sportLeagueId, providerRow, season, imported.slotsNeedingDates, slateWhole);
    await this.checkConferenceTeams(sportLeagueId, providerRow, season, imported.slotsWithoutConferenceTeams, unreadRowsOf(read).length === 0);
    const { changes: updated, unchanged, settledStartEventIds, roundCounts } = await this.options.sportEvents.keepProviderEventsCurrent({ sportLeagueId, providerCode, providerEvents, eventNames: imported.eventNames, slateEvents: imported.slateEvents });
    await this.checkRoundCounts(sportLeagueId, providerRow, imported.roundCountMismatches, roundCounts);
    // A start the feed moved again so soon after members were told that it sent no email (#1735):
    // the root admin sees the feed keep moving it. A full run that moves it no more resolves it.
    const flapping = updated.filter((change) => change.membersToldRecently);
    if (flapping.length > 0) await this.options.findings.raiseOfProvider(providerRow, flapping.map((change) => ({
      kind: ProviderSyncFindingKind.EVENT_START_FLAPPING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: change.sportEventId,
      providerValue: change.externalId,
      providerValueName: null,
    })));
    // An event a slate missing a row does not list may be that row's.
    if (slateWhole) await this.checkCoveredEventsListed(sportLeagueId, providerRow, season, providerEvents.length === 0, await this.options.sportEvents.findCoveredEventsUnlisted({ sportLeagueSeasonId: season.id, sportLeagueProviderMappingId, providerEvents }));
    // Whether the Season's schedule is whole, as the feed states it (#2644), written after its events
    // are, so a document's new events have their slots before its COMPLETE can crown a cup.
    const scheduleRows = await this.writeScheduleState(sportLeagueId, season, providerCode, scheduleState);
    const startFillRows = await this.closeSlotStartFills(sportLeagueId, providerCode, imported.slotStartFills);
    // Each waiting week's poll the provider published, once and whole (#2165), under the Season's lock.
    const polls = await this.options.weekPolls.write(sportLeagueId, providerRow, weekPolls);
    await this.cancelWeekWithoutGames(ratingWeek, weekGames);
    const rows = [
      ...unreadRowsOf(read),
      ...seasonTeams.rows,
      ...scheduleRows,
      ...startFillRows,
      ...polls.rows,
      ...createdEventRows(providerCode, imported.created),
      ...updated.map((change): SyncWriteDetailRow => ({
        ...eventRow(providerCode, change.sportEventId, change.name),
        externalId: change.externalId,
        disposition: SyncWriteDisposition.UPDATED,
        before: change.before,
        after: change.after,
      })),
      ...unchanged.map((event): SyncWriteDetailRow => ({ ...eventRow(providerCode, event.sportEventId, event.name), externalId: event.externalId, disposition: SyncWriteDisposition.UNCHANGED })),
      // A place no slot mapping includes: the provider's games there are left out, as SLOT_VALUE_UNMAPPED says (#2005).
      ...imported.unmatched.map(({ place, eventName }): SyncWriteDetailRow => ({
        entityType: SyncWriteSubject.SPORT_EVENT,
        disposition: SyncWriteDisposition.NOT_MATCHED,
        providerCode,
        ...(eventName !== null && { name: eventName }),
        after: { place },
      })),
    ];
    return { sportLeagueSeasonId: season.id, seasonName: season.name, skipped: imported.skipped, rows, slateWhole, settledStartEventIds };
  }

  /**
   * The Season's schedule state as the feed states it (#2644), through its one owner: a root admin's
   * fill it agrees with or replaces closes, and a replaced one is flagged. Answers the change row of
   * the override it met; none where no override stood or the feed did not say.
   */
  private async writeScheduleState(sportLeagueId: string, season: SyncableSportLeagueSeason & { providerSeasonId: string }, providerCode: ProviderCode, incoming: SeasonScheduleState | null): Promise<SyncWriteDetailRow[]> {
    const written = await this.options.seasonScheduleStates.fromFeed({ sportLeagueId, sportLeagueSeasonId: season.id }, incoming, { kind: 'FEED', providerCode });
    if (written?.override == null) return [];
    const { id, outcome } = written.override;
    if (outcome.flag !== null) await this.options.findings.raiseOverrideFlags({ sportLeagueId, sportEventId: null, flags: [{ overrideId: id, flag: outcome.flag }] });
    if (outcome.effect?.effect === 'CLOSE') await this.options.findings.resolveOfClosedOverrides([id]);
    return [{
      adminOverrideId: id,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE,
      providerCode,
      externalId: season.providerSeasonId,
      internalId: season.id,
      name: season.name,
      before: { scheduleState: written.from },
      after: { scheduleState: incoming },
      disposition: OVERRIDE_DISPOSITIONS[outcome.decision],
    }];
  }

  /**
   * What the feed's starts did to the root admins' start fills of the Season's slots (#3498), already
   * written with the slots: a replaced fill is flagged and a closed one's findings resolve. Answers a
   * change row for each fill met.
   */
  private async closeSlotStartFills(sportLeagueId: string, providerCode: ProviderCode, fills: ProviderSeasonImport['slotStartFills']): Promise<SyncWriteDetailRow[]> {
    if (fills.flags.length > 0) await this.options.findings.raiseOverrideFlags({ sportLeagueId, sportEventId: null, flags: fills.flags });
    if (fills.closedOverrideIds.length > 0) await this.options.findings.resolveOfClosedOverrides(fills.closedOverrideIds);
    return fills.met.map((met): SyncWriteDetailRow => ({
      adminOverrideId: met.overrideId,
      entityType: SyncWriteSubject.ADMIN_OVERRIDE,
      providerCode,
      internalId: met.seasonSlotId,
      before: { start: met.stored },
      after: { start: met.fed },
      disposition: OVERRIDE_DISPOSITIONS[met.decision],
    }));
  }

  /**
   * The regular-season games a Season's teams are read from (#2907), asked before the Season's unit
   * of work opens (#3005) by the same rule `seasonTeamsPlaying` then decides by: only where the
   * slate names none of the league's listed teams while the Season has no team rows yet, or before
   * it starts. Null where none is asked for.
   */
  private async regularSeasonForTeams(
    sportLeagueId: string,
    providerRowId: string,
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    teams: readonly ProviderParticipant[],
    games: ReadonlyArray<{ teams: readonly string[] }>,
  ): Promise<FeedRows<ProviderRegularSeasonGame> | null> {
    if (teams.length === 0) return null;
    const playing = seasonTeamIdsOfGames(games);
    if (teams.some((team) => playing.has(team.externalId))) return null;
    if (await this.options.seasonTeams.hasSeasonTeams(season.id) && this.now() >= season.startsAt) return null;
    const regularSeason = await this.options.seasonSchedule.listRegularSeasonGames(sportLeagueId, season.providerSeasonId, { startsAt: season.startsAt, endsAt: season.endsAt });
    this.options.logger?.info({
      action: 'events.leagueSync.seasonTeamsRead',
      data: { sportLeagueId, providerRowId, sportLeagueSeasonId: season.id, games: regularSeason.rows.length, unreadGames: regularSeason.failedRows.length },
    }, 'Read a Season\'s regular-season games for its teams');
    return regularSeason;
  }

  /**
   * Who plays the Season (#2907): the teams the games this sync read name (`seasonTeamIdsOfGames`).
   * Where those name none of the league's listed teams while the Season has no team rows yet, or
   * before the Season starts (an early, partial schedule must not settle it), the Season's
   * regular-season games over its own dates are read once more: a series league's slate is its
   * postseason, which has no game before its playoffs, while its seats need the Season's teams.
   * Nothing to read, or nothing read, leaves the Season with no rows and raises one
   * SEASON_TEAMS_UNSOURCED warning per league, Provider and Season, never a guess from the teams
   * list; it resolves once the Season has rows. A Season the run lists no teams for writes no rows.
   *
   * The regular season gives a Season its first rows only from a read that read every row
   * (`readWhole`, #4602): a started Season with rows is not read so again, so a team left out of
   * its first ones would stay out. Until then it has none, nothing is raised, and the next run reads again.
   */
  private async seasonTeamsPlaying(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    teams: readonly ProviderParticipant[],
    games: ReadonlyArray<{ teams: readonly string[] }>,
    regularSeason: readonly ProviderRegularSeasonGame[] | null,
    readWhole: boolean,
  ): Promise<Set<string>> {
    const playing = seasonTeamIdsOfGames(games);
    if (teams.length === 0) return playing;
    const namesListed = () => teams.some((team) => playing.has(team.externalId));
    const hasRows = await this.options.seasonTeams.hasSeasonTeams(season.id);
    const unresolved = { kind: ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED, sportLeagueId, providerValues: [season.providerSeasonId] };
    if (namesListed() || (hasRows && this.now() >= season.startsAt)) {
      await this.options.findings.resolveValuesOfProvider(providerRow, unresolved);
      return playing;
    }
    if (!hasRows && !readWhole) return playing;
    // The regular season `regularSeasonForTeams` read before the unit opened; none read (the rows
    // it decided on have changed since) is a read that found nothing.
    for (const team of seasonTeamIdsOfGames(regularSeason ?? [])) playing.add(team);
    if (hasRows || namesListed()) {
      await this.options.findings.resolveValuesOfProvider(providerRow, unresolved);
      return playing;
    }
    // Before the Season starts its schedule may not be posted yet: that is expected, so it is
    // logged, and only a started Season with no source is raised (#2907 review).
    if (this.now() < season.startsAt) {
      this.options.logger?.info({
        action: 'events.leagueSync.seasonTeamsNotYetSourced',
        data: { sportLeagueId, providerRowId: providerRow.id, sportLeagueSeasonId: season.id },
      }, 'No game names a team of a Season that has not started yet');
      return playing;
    }
    await this.options.findings.raiseOfProvider(providerRow, [{
      kind: ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerValue: season.providerSeasonId,
      providerValueName: season.name,
    }]);
    return playing;
  }

  /**
   * Every week a short rating window names whose event has not completed its slot yet (26.4d):
   * each event's field sync is queued while it has no Game, which reads the week's games into it,
   * and its scores sync once it has, which completes them. A slot is named until it is COMPLETED,
   * so a run that finds a week again queues the step it is on. Every such week is followed, not
   * only the newest, so a week the feed never finishes (a postponed game), which stays named until
   * a root admin completes or cancels its slot, holds up no other week. Their games started long
   * ago, so no scheduled sync reads them: the sync tick reads the next slot's field and the scores
   * of Games due now. The field sync's load says it placed Games past the scores window
   * (GAMES_PLACED_PAST_SCORES_WINDOW, #3278), which reads the week's scores at once; the scores
   * sync queued here is the read for a week whose Games are already placed, or a retry after one
   * that left the week unfinished, and joins one waiting.
   */
  private ratingWeekJobs(ratingWeeks: readonly RatingWeekSlot[]): BackgroundJobRequest[] {
    return ratingWeeks.flatMap((week) => (week.event === null ? [] : [eventSyncJob(
      this.options.jobs,
      week.event.hasGames ? ProviderSyncKind.SCORES : ProviderSyncKind.FIELD,
      { of: EventSyncOf.OWN_RUN, sportEventId: week.event.sportEventId },
      {},
    )]));
  }

  /**
   * Cancels a rating window's week the feed lists no game in, read before the unit of work opened
   * (#3005). The window names only weeks that have ended, so such a week was not played (a week
   * after the regular season ends, a break): the next run names the next week rather than this one
   * again. After the import, which may still put an event on the slot from the slate: a slot an
   * event plays is not cancelled, and neither is a week with a game that could not be read (#4602).
   */
  private async cancelWeekWithoutGames(ratingWeek: RatingWeekSlot | undefined, games: FeedRows<ProviderRegularSeasonGame> | null): Promise<void> {
    if (ratingWeek === undefined || games === null || games.rows.length + games.failedRows.length > 0) return;
    await this.options.slotStatuses.cancelUnplayedWeek(ratingWeek.seasonSlotId);
  }

  /**
   * A rating window's week of a Season whose slate the run does not read (the previous Season,
   * #2030, 26.4): that week's regular-season games alone, read before the unit of work opened, are
   * imported, so its slot gets its unreleased event. Nothing else of the Season is read, kept
   * current or judged for findings. A Season whose championship year is closing or settled gets no event (#4017).
   */
  private async syncRatingWeek(
    sportLeagueId: string,
    provider: { providerCode: ProviderCode; sportLeagueProviderMappingId: string },
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    ratingWeek: RatingWeekSlot,
    games: FeedRows<ProviderRegularSeasonGame>,
  ): Promise<SeasonSync> {
    await this.lockSeason(season.id);
    if (await this.options.years.isFrozen({ sportLeagueSeasonId: season.id })) {
      return unwrittenOfClosedYear(season, games.rows.map((game) => yearClosedEventRow(provider.providerCode, game.providerGameId, null)));
    }
    const providerEvents = withRegularSeasonPlays([], season.providerSeasonId, ratingWeekPlays(games));
    const imported = await this.options.sportEvents.importProviderSeason({
      sportLeagueId, sportLeagueSeasonId: season.id, providerCode: provider.providerCode, sportLeagueProviderMappingId: provider.sportLeagueProviderMappingId, providerEvents, ratingSlotIds: new Set([ratingWeek.seasonSlotId]),
    });
    await this.cancelWeekWithoutGames(ratingWeek, games);
    // `slateWhole`: the Season's slate is not read here, so none of it went unread.
    return { sportLeagueSeasonId: season.id, seasonName: season.name, skipped: imported.skipped, rows: [...games.failedRows, ...createdEventRows(provider.providerCode, imported.created)], slateWhole: true, settledStartEventIds: [] };
  }

  /**
   * One WARNING EVENT_ROUNDS_MISMATCH per league, Provider and provider event whose feed states a
   * round count our event cannot take (#3653): one not made, across several head-to-head slots
   * whose count it is not, by the provider's id alone as EVENT_ROUNDS_UNLISTED keys it; one made,
   * whose count fell or changed after it started, on our event too. Each carries the count stated
   * (`reasonCount`); ours is the event's own rounds, or the slots it would play. One whose count
   * agrees again, or whose rounds were added, resolves here; one no full run sends any more
   * resolves with that run (`resolveOfLeagueOfProviderNotSeenSince`).
   */
  private async checkRoundCounts(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    notMade: ProviderSeasonImport['roundCountMismatches'],
    made: ProviderEventsKeptCurrent['roundCounts'],
  ): Promise<void> {
    const mismatched = made.filter((row) => row.outcome === 'MISMATCH');
    if (notMade.length + mismatched.length > 0) await this.options.findings.raiseOfProvider(providerRow, [
      ...notMade.map((row) => ({ externalId: row.externalId, name: row.name, stated: row.stated, sportEventId: null })),
      ...mismatched.map((row) => ({ externalId: row.externalId, name: row.name, stated: row.stated, sportEventId: row.sportEventId })),
    ].map((row) => ({
      kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: row.sportEventId,
      providerValue: row.externalId,
      providerValueName: row.name,
      reasonCount: row.stated,
    })));
    const agreeing = made.filter((row) => row.outcome !== 'MISMATCH').map((row) => row.externalId);
    if (agreeing.length > 0) await this.options.findings.resolveValuesOfProvider(providerRow, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_MISMATCH, sportLeagueId, providerValues: agreeing });
  }

  /**
   * One INFO EVENT_ROUNDS_UNLISTED per league, Provider and provider event a field plays whose feed
   * lists no rounds yet (#2355): it is made once the feed lists them. The finding resolves only once
   * its event is made, or was already: one whose event started while it waited is missed and never
   * made, so its open finding stays open as a WARNING for a root admin.
   */
  private async checkRoundsListed(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    providerEvents: ReadonlyArray<{ externalId: string }>,
    skipped: ProviderSeasonImport['skipped'],
  ): Promise<void> {
    const waiting = skipped.filter((row) => row.reason === 'NO_ROUNDS_LISTED');
    if (waiting.length > 0) await this.options.findings.raiseOfProvider(providerRow, waiting.map((row) => ({
      kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED,
      severity: ProviderSyncFindingSeverity.INFO,
      sportLeagueId,
      sportEventId: null,
      providerValue: row.externalId,
      providerValueName: row.name,
    })));
    const skippedIds = new Set(skipped.map((row) => row.externalId));
    const made = [
      ...providerEvents.map((event) => event.externalId).filter((externalId) => !skippedIds.has(externalId)),
      ...skipped.filter((row) => row.reason === 'ALREADY_LINKED').map((row) => row.externalId),
    ];
    if (made.length > 0) await this.options.findings.resolveValuesOfProvider(providerRow, { kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED, sportLeagueId, providerValues: made });
    const missed = skipped.filter((row) => row.reason === 'ALREADY_STARTED').map((row) => row.externalId);
    if (missed.length > 0) await this.options.findings.escalateOfProvider(providerRow, {
      kind: ProviderSyncFindingKind.EVENT_ROUNDS_UNLISTED,
      sportLeagueId,
      providerValues: missed,
      severity: ProviderSyncFindingSeverity.WARNING,
    });
  }

  /**
   * One WARNING EVENT_NAME_MISSING per Season slot a slate's games reached whose event the model
   * cannot name (#2442): its competition has no name and the feed names none of its games' places,
   * so no event was made. Each of the Season's resolves once its slot is named or no longer reached.
   */
  private async checkEventsNamed(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: { providerSeasonId: string },
    unnamed: ProviderSeasonImport['unnamedSlots'],
    slateWhole: boolean,
  ): Promise<void> {
    if (unnamed.length > 0) await this.options.findings.raiseOfProvider(providerRow, unnamed.map(({ seasonSlotId, externalId }) => ({
      kind: ProviderSyncFindingKind.EVENT_NAME_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerValue: externalId,
      providerValueName: null,
      seasonSlotId,
    })));
    if (slateWhole) await this.options.findings.resolveSeasonValueOfProviderExceptSlots(providerRow, {
      kind: ProviderSyncFindingKind.EVENT_NAME_MISSING,
      sportLeagueId,
      providerValue: season.providerSeasonId,
      exceptSeasonSlotIds: unnamed.map(({ seasonSlotId }) => seasonSlotId),
    });
  }

  /**
   * One WARNING EVENT_LISTED_FOR_FINISHED_SLOT per finished Season slot no event plays that a
   * provider event would have taken (#3505): the slot is final, so no event was made on it. It names
   * the Season by its provider id, so a slot is raised once however many of the feed's events list
   * it, and the provider event in the value's name. Each of the Season's resolves once the feed no
   * longer lists an event there.
   */
  private async checkFinishedSlotsListed(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: { providerSeasonId: string },
    listed: ProviderSeasonImport['finishedSlotsListed'],
    slateWhole: boolean,
  ): Promise<void> {
    if (listed.length > 0) await this.options.findings.raiseOfProvider(providerRow, listed.map(({ seasonSlotId, externalId }) => ({
      kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerValue: season.providerSeasonId,
      providerValueName: externalId,
      seasonSlotId,
    })));
    if (slateWhole) await this.options.findings.resolveSeasonValueOfProviderExceptSlots(providerRow, {
      kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT,
      sportLeagueId,
      providerValue: season.providerSeasonId,
      exceptSeasonSlotIds: listed.map(({ seasonSlotId }) => seasonSlotId),
    });
  }

  /**
   * One EVENT_FORMAT_NOT_SCORED per provider event of a format its provider does not score
   * (#2430): INFO for one the import left alone, ERROR for one already made whose feed now names
   * such a format, since it may be released with contests on it.
   * The others of this Season's slate resolve in one statement, a slate that names no format
   * included: those the feed now sends with a scored format or none. Another Season's are left to
   * its own slate (#2683), and a tournament the feed no longer sends at all resolves at the end of a
   * full run, not raised again by any of its Seasons. Each names
   * the event and the format it was sent with, so an admin tells a team event from one the
   * provider sends with no format or one we do not read (both `OTHER`).
   */
  private async checkFormatsScored(sportLeagueId: string, providerRow: ProviderRowRef, slate: readonly { externalId: string }[], unscored: ProviderSeasonImport['unscoredFormats']): Promise<void> {
    if (unscored.length > 0) await this.options.findings.raiseOfProvider(providerRow, unscored.map((row) => ({
      kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED,
      // One of our events already (it may be released, with contests on it) is a root admin's to act on now.
      severity: row.linked ? ProviderSyncFindingSeverity.ERROR : ProviderSyncFindingSeverity.INFO,
      sportLeagueId,
      sportEventId: null,
      providerValue: row.externalId,
      providerValueName: row.name === null ? enumLabel('CompetitionFormat', row.format) : `${row.name}: ${enumLabel('CompetitionFormat', row.format)}`,
    })));
    const unscoredIds = new Set(unscored.map((row) => row.externalId));
    await this.options.findings.resolveValuesOfProvider(providerRow, {
      kind: ProviderSyncFindingKind.EVENT_FORMAT_NOT_SCORED,
      sportLeagueId,
      providerValues: slate.flatMap((event) => (unscoredIds.has(event.externalId) ? [] : [event.externalId])),
    });
  }

  /**
   * One ERROR COVERED_EVENT_UNLISTED per event an open or live contest covers that the feed no
   * longer lists, before it starts (#2431), for root admins only: no commissioner or member is
   * told. A listing with no event at all raises one for the Season instead, named by its provider
   * id, so an outage that empties the feed pages once rather than once per event; it resolves once
   * the feed lists events again or nothing unstarted is left unlisted. The Season's event findings
   * resolve in one statement: listed again, no longer covered, completed or cancelled. One still
   * unlisted once its event has started stays open, but none is raised for an event already under way.
   */
  private async checkCoveredEventsListed(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: SyncableSportLeagueSeason & { providerSeasonId: string },
    feedListsNothing: boolean,
    unlisted: readonly CoveredEventUnlisted[],
  ): Promise<void> {
    const unstarted = unlisted.filter((event) => !event.started);
    const seasonDropped = feedListsNothing && unstarted.length > 0;
    if (seasonDropped) {
      await this.options.findings.raiseOfProvider(providerRow, [{
        kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED,
        severity: ProviderSyncFindingSeverity.ERROR,
        sportLeagueId,
        sportEventId: null,
        providerValue: season.providerSeasonId,
        providerValueName: null,
      }]);
    } else {
      if (unstarted.length > 0) await this.options.findings.raiseOfProvider(providerRow, unstarted.map((event) => ({
        kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED,
        severity: ProviderSyncFindingSeverity.ERROR,
        sportLeagueId,
        sportEventId: event.sportEventId,
        providerValue: event.externalId,
        // The event is named through its own row, never copied here (it would go stale on a rename).
        providerValueName: null,
      })));
      await this.options.findings.resolveValuesWithoutEventOfProvider(providerRow, {
        kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED,
        sportLeagueId,
        providerValues: [season.providerSeasonId],
      });
    }
    await this.options.findings.resolveSeasonEventsOfProviderExceptValues(providerRow, {
      kind: ProviderSyncFindingKind.COVERED_EVENT_UNLISTED,
      sportLeagueId,
      sportLeagueSeasonId: season.id,
      exceptProviderValues: unlisted.map((event) => event.externalId),
    });
  }

  /**
   * One WARNING SLOT_OUTSIDE_SEASON per league, Provider and place whose placed games are dated
   * outside the Season's span (#2012), before it or after it. The games are still written; the
   * finding's subject dedupes it across syncs. A place found by date window is no feed place, so its
   * finding names none.
   */
  private async raiseSlotsOutsideSeason(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: { startsAt: Date; endsAt: Date },
    placed: ProviderSeasonImport['placed'],
  ): Promise<void> {
    const outside: Array<{ place: ProviderPlace | null; eventName: string | null }> = [];
    for (const play of playsOutsideSeason(placed, season)) {
      const seen = outside.some(({ place }) => (place === null || play.place === null ? place === play.place : samePlace(place, play.place)));
      if (!seen) outside.push({ place: play.place, eventName: play.eventName });
    }
    if (outside.length === 0) return;
    await this.options.findings.raiseOfProvider(providerRow, outside.map(({ place, eventName }) => ({
      kind: ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      ...(place === null ? { providerValue: null } : findingSubjectOfPlace(place)),
      providerValueName: eventName,
    })));
  }

  /**
   * One INFO GAMES_UNPLACED per league, Provider and Season for the games with no code that no
   * slot's window holds and that are dated inside the Season's span (#2012). A game outside the
   * span is not this Season's, so waiving the finding covers one Season's known games, never a
   * later Season's gap. The finding names the events the games are in. A run that places every
   * game of the Season resolves it (#2241): a tournament's first run, before its event has a field,
   * places no group game on its matchday, and the next run, with the field loaded, places them all.
   */
  private async raiseGamesUnplaced(
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: { startsAt: Date; endsAt: Date; providerSeasonId: string },
    unplaced: ProviderSeasonImport['unplaced'],
    slateWhole: boolean,
  ): Promise<void> {
    const outside = new Set(playsOutsideSeason(unplaced, season));
    const inSeason = unplaced.filter((game) => !outside.has(game));
    if (inSeason.length === 0) {
      if (slateWhole) await this.options.findings.resolveValuesOfProvider(providerRow, { kind: ProviderSyncFindingKind.GAMES_UNPLACED, sportLeagueId, providerValues: [season.providerSeasonId] });
      return;
    }
    await this.options.findings.raiseOfProvider(providerRow, [{
      kind: ProviderSyncFindingKind.GAMES_UNPLACED,
      severity: ProviderSyncFindingSeverity.INFO,
      sportLeagueId,
      sportEventId: null,
      providerValue: season.providerSeasonId,
      // A slate's games carry no event name (#2442): the finding then names none.
      providerValueName: [...new Set(inSeason.flatMap((game) => (game.eventName === null ? [] : [game.eventName])))].join(', ') || null,
    }]);
  }

  /**
   * One WARNING SLOT_DATES_NEEDED per Season slot its provider places by date window while it has
   * no window or only a tentative one (#2012, #1924), about that slot (#2909); a slot's finding
   * resolves once its window is confirmed. A Season with no slot placed by date window has nothing
   * to check. The Seasons the sync reads are the open and upcoming ones, so an ended Season raises none.
   */
  private async checkSlotDates(sportLeagueId: string, providerRow: ProviderRowRef, season: { providerSeasonId: string }, slots: readonly SlotCheck[] | null, readWhole: boolean): Promise<void> {
    await this.checkSlots(ProviderSyncFindingKind.SLOT_DATES_NEEDED, sportLeagueId, providerRow, season, slots, readWhole);
  }

  /**
   * One WARNING CONFERENCE_TEAMS_MISSING per Season slot whose competition names a conference with
   * no team in it for the Season (#2052), about that slot (#2909): such a slot places no game. A
   * slot's finding resolves once its conference has teams. A Season with no conference slot has
   * nothing to check.
   */
  private async checkConferenceTeams(sportLeagueId: string, providerRow: ProviderRowRef, season: { providerSeasonId: string }, slots: readonly SlotCheck[] | null, readWhole: boolean): Promise<void> {
    await this.checkSlots(ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING, sportLeagueId, providerRow, season, slots, readWhole);
  }

  /**
   * A per-slot check's findings: each failing slot's raised, where every row the check reads was read
   * (#4602), and each passing slot's resolved.
   */
  private async checkSlots(
    kind: typeof ProviderSyncFindingKind.SLOT_DATES_NEEDED | typeof ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING,
    sportLeagueId: string,
    providerRow: ProviderRowRef,
    season: { providerSeasonId: string },
    slots: readonly SlotCheck[] | null,
    readWhole: boolean,
  ): Promise<void> {
    if (slots === null) return;
    const failing = readWhole ? slots.filter((slot) => slot.failing) : [];
    if (failing.length > 0) {
      await this.options.findings.raiseOfProvider(providerRow, failing.map((slot) => ({
        kind,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId,
        sportEventId: null,
        seasonSlotId: slot.seasonSlotId,
        providerValue: null,
        providerValueName: null,
      })));
    }
    const passing = slots.filter((slot) => !slot.failing).map((slot) => slot.seasonSlotId);
    if (passing.length > 0) await this.options.findings.resolveSlotsOfProvider(providerRow, { kind, sportLeagueId, seasonSlotIds: passing });
    // A finding of the kind's earlier shape, one per Season naming no slot, resolves on the Season's first sync since (#2909).
    // It matches nothing once every synced Season has synced since #2909 landed, or after the next QA rebuild's history squash: remove it then.
    await this.options.findings.resolveValuesOfProvider(providerRow, { kind, sportLeagueId, providerValues: [season.providerSeasonId] });
  }
}

/** What a run's Seasons wrote, together (#3283), and what it could not read of them and of its first-game reads. */
function writtenOf(seasons: readonly SeasonSync[], firstGames: readonly FirstGameRead[] = []): SyncWriteDiagnostics {
  return summarizeSyncWriteRows(eachUnreadOnce([...seasons.flatMap((season) => season.rows), ...firstGames.flatMap((read) => read.failedRows)]));
}

/** The rows, with a provider row two reads could not read counted once (#4602): a game both a slate and a week's games list. One that names no id is its own. */
function eachUnreadOnce(rows: readonly SyncWriteDetailRow[]): SyncWriteDetailRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (row.disposition !== SyncWriteDisposition.FAILED || row.externalId === undefined) return true;
    const key = `${row.entityType}:${row.externalId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Whether every event and game of a Season's slate was read (#4602). */
function slateReadWhole(slate: SeasonRead['slate']): boolean {
  return slate.failedRows.length + slate.unreadGames.length === 0;
}

/** Every row of a Season's reads that could not be read (#4602). */
function unreadRowsOf({ slate, weekGames, teams, regularSeason }: SeasonRead): FailedSyncRow[] {
  return [
    ...slate.failedRows,
    ...slate.unreadGames.map(({ failedRow }) => failedRow),
    ...weekGames?.failedRows ?? [],
    ...teams.failedRows,
    ...regularSeason?.failedRows ?? [],
  ];
}

/** A rating window week's plays: none while one of its games could not be read (#4602), so its event waits for the whole week. */
function ratingWeekPlays(games: SeasonRead['weekGames']): ReturnType<typeof regularSeasonPlays> {
  return games === null || games.failedRows.length > 0 ? [] : regularSeasonPlays(games.rows);
}

/** An event's change row, its disposition and values aside. */
function eventRow(providerCode: ProviderCode, sportEventId: string, name: string | null) {
  return { entityType: SyncWriteSubject.SPORT_EVENT, providerCode, internalId: sportEventId, ...(name !== null && { name }) };
}

/** An event or game the provider listed for a Season whose championship year is over, as the change row that says it was not written (#4017). */
function yearClosedEventRow(providerCode: ProviderCode, externalId: string, name: string | null): SyncWriteDetailRow {
  return { entityType: SyncWriteSubject.SPORT_EVENT, disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode, externalId, ...(name !== null && { name }) };
}

/** What the events sync of a Season whose championship year is over answers (#4017): its rows, each saying so, and nothing to follow. */
function unwrittenOfClosedYear(season: Pick<SyncableSportLeagueSeason, 'id' | 'name'>, rows: SyncWriteDetailRow[]): SeasonSync {
  return { sportLeagueSeasonId: season.id, seasonName: season.name, skipped: [], rows, slateWhole: true, settledStartEventIds: [] };
}

/** The events an import created, as change rows. */
function createdEventRows(providerCode: ProviderCode, created: ProviderSeasonImport['created']): SyncWriteDetailRow[] {
  return created.map(({ event }) => ({ ...eventRow(providerCode, event.id, event.name), disposition: SyncWriteDisposition.CREATED }));
}

/** What a run's Seasons left out, and why: its counts that are not row changes. */
function countsOf(seasons: readonly SeasonSync[]): { skipped: number; alreadyStarted: number } {
  return {
    skipped: seasons.reduce((sum, season) => sum + season.skipped.length, 0),
    alreadyStarted: seasons.reduce((sum, season) => sum + season.skipped.filter((row) => row.reason === 'ALREADY_STARTED').length, 0),
  };
}

/** A running sync's outcome so far: how far it has got. */
function progressOutcome(seasons: readonly SeasonSync[], seasonCount: number): ProviderSyncRunOutcome {
  return {
    outcomeCode: null,
    errorMessage: null,
    stats: { ...countsOf(seasons), ...syncWriteStats(writtenOf(seasons)), seasonsDone: seasons.length, seasonCount },
    changedCount: null,
    errorCount: 0,
  };
}

/** One Season's events left alone, as the run's details keep them; what it wrote is the run's change rows (#3283). */
function seasonDetails(season: SeasonSync): Record<string, unknown> {
  return {
    sportLeagueSeasonId: season.sportLeagueSeasonId,
    season: season.seasonName,
    skipped: season.skipped,
  };
}


/** What one Season's provider reads answered (#3005), handed to its write. */
interface SeasonRead {
  slate: Awaited<ReturnType<ProviderSeasonScheduleReader['listSeasonEvents']>>;
  /** A rating window's week's regular-season games, null with no week. */
  weekGames: FeedRows<ProviderRegularSeasonGame> | null;
  scheduleState: SeasonScheduleState | null;
  /** The league's teams as the provider lists them, for the current Season only. */
  teams: FeedRows<ProviderParticipant>;
  /** The regular season its teams are read from, null where none was asked for. */
  regularSeason: FeedRows<ProviderRegularSeasonGame> | null;
  timedStarts: readonly ProviderTimedStart[];
  /** The Season's weeks waiting for a poll and the provider's answers (#2165). */
  weekPolls: WeekPollRead;
}

/** A read not asked for. */
const NOTHING_READ = { rows: [], failedRows: [] };

/** The name of a Season's item in the job's item errors: its Season is the item's subject. */
const SEASON_ITEM = 'season';

/** The name of the part that reads the first games of the league's calendar-week competitions. */
const FIRST_GAMES_PART = 'first-games';

/** The name of the part that syncs a short rating window's week. */
function ratingWeekPart(week: RatingWeekSlot): string {
  return `rating-week:${week.seasonSlotId}`;
}

/** The provider's own error behind a part's failure: the cause of one made permanent. */
function sourceErrorOf(error: unknown): unknown {
  return error instanceof PermanentBackgroundJobError && error.cause !== undefined ? error.cause : error;
}

/** The teams of each game a Season's read names: its slate's, and a rating window week's regular-season plays (#2907). */
function seasonGamesOf(slate: SeasonRead['slate'], weekGames: SeasonRead['weekGames']): Array<{ teams: readonly string[] }> {
  const weekPlays = weekGames === null ? [] : regularSeasonPlays(weekGames.rows);
  return [...slate.rows.map((event) => ({ teams: event.teams ?? [] })), ...weekPlays.map((play) => ({ teams: play.teams ?? [] }))];
}
