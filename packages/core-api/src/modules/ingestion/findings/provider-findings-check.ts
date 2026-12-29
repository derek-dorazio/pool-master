/**
 * The findings the sync tick's clock raises about one provider (#2921), run as the
 * CHECK_PROVIDER_FINDINGS job the tick queues per provider each tick, so a slow or failing findings
 * write never delays the syncs and a failure shows on Activity. The owner of each kind is
 * `ProviderSyncFindingService`; this check only decides which subjects hold one now.
 *
 * - PROVIDER_PLAN_HAS_NO_STATS (#2026): while box score syncs are on, a league offering a contest
 *   that picks players on a provider plan with no player stats; its first box score read that
 *   succeeds resolves it.
 * - NO_PROVIDER_LIVE_SCORES (#2094): while live score syncs are on, an event in play whose scores
 *   have not changed, nor its provider sent a notification, for its provider league's quiet window.
 *   An empty poll inside the window raises nothing: a game between scoring plays is not a problem.
 *   The next scores sync that brings updates resolves it.
 * - GAME_OVERDUE (#2013): a linked Game still scheduled or in progress more than the overdue wait
 *   after its start plus its provider league's typical game length (`gameOverdueExpectedEnd`).
 * - GAME_POSTPONED_NO_DATE (#2013): a linked Game the feed postponed, still POSTPONED more than the
 *   postponed wait after its start (`gamePostponedWaitStart`). Only the feed's POSTPONED postpones
 *   a Game: a silent feed, an open breaker or a rate-limited scores job writes nothing, so the Game
 *   is overdue instead.
 * - SLOT_HAS_NO_GAMES (#2383): a Season slot a contest open or live covers, still scheduled or in
 *   progress, with no Game in it more than the overdue wait after its end. Whether it was played is
 *   a root admin's call.
 * - SLOT_GAMES_NOT_PLACED_AT_START (#3064): the same slot from the start grace after its posted
 *   start until SLOT_HAS_NO_GAMES takes over (`slotGamesNotPlacedHolds`), so picks that locked with
 *   no game to play show at once.
 * - START_TIME_MISSING (#3064): a covered slot with no posted start once its start is due
 *   (`slotStartDueAt`): at its window start, or a day after its contest's other slots completed.
 * - GAME_KICKOFF_MISSING (#3064): a covered Game with no kickoff, or a day with no time (#3068),
 *   that is the next to play of its Match (`isNextGameToPlay`), in a slot starting within the
 *   watch horizon or already started.
 * - GAME_NOT_STARTED_AT_KICKOFF (#3068): a synced Game still scheduled the start grace after a
 *   kickoff the feed sent with its time, until GAME_OVERDUE takes over (`gameNotStartedAtKickoffHolds`).
 * - SLOT_NOT_SETTLED (#3301): a covered slot whose Matches give it a final status it has not taken
 *   (`isSlotPlayedNotSettled`), a whole typical game length of its provider league after its play
 *   ended (`slotSettleDueSince`). Raised here only; the settle itself resolves it in its own
 *   transaction (`moveSeasonSlotStatus`), and this check resolves the rest. A slot whose settle job
 *   failed for good shows once (#3546): the open failure is its Findings row, so the check stands
 *   down for it while that failure is open, resolving a finding it raised before, and speaks again
 *   once the failure is run again, done by a newer settle of the slot, or closed.
 * - NEXT_SEASON_MISSING (#3303): a league whose Seasons still to end all end within the platform's
 *   next-Season lead (`isNextSeasonNeeded`), the same for every league, fed or pushed. Adding its
 *   next Season resolves it in that write, and this check resolves the rest.
 * - SEASON_SCHEDULE_NOT_COMPLETE (#2644): a Season with a real slot an event plays and none of those
 *   still SCHEDULED, whose schedule no source has stated COMPLETE; statuses only, so no wait. Stating
 *   it complete resolves it in that write, and this check resolves the rest.
 * - SLOT_NOT_PLAYED (#2644): a real Season slot no event plays and no active contest covers, still
 *   SCHEDULED past its fed end. A root admin's status move of the slot resolves it in that write,
 *   and this check resolves the rest (an event took the slot).
 * - PROVIDER_LOAD_OVERDUE (#3282): a league with a Season slot in progress, by the slot's own dates
 *   (#3385), whose provider league expects a load of a sync kind every so often
 *   (`ProviderLeagueSettings.loadExpectations`), and no document of the kind loaded, since the slot
 *   started, for longer than the expected gap
 *   (`isQuietFor`). One finding per league and sync kind. The next load of the kind resolves it in
 *   the load's own unit of work, and this check resolves the rest.
 * - EVENT_ROUND_NOT_SCORED (#3523): a completed event, within its provider league's correction
 *   window (`correctionWindowOpensAt`, the rule `eventTakesScores` goes by), with a round of a
 *   FIELD slot the feed neither scored nor called off; one per event and Season slot, counting the
 *   rounds, the count kept current. Every FIELD-playing league alike. Only events inside the window
 *   are read, so the read stays bounded and only their findings resolve here; the round write that
 *   decides the last such round resolves it in its own transaction (`applyResults`), the only
 *   resolve once the event has left its window.
 *
 * The job names the provider by its code; findings are raised under the feed's id its leagues'
 * mappings carry.
 *
 * Each is raised on every run once its wait has passed (deduplicated per subject, so a late or
 * skipped run only delays it, #2621). The Game and slot findings of the provider that no subject
 * holds any more resolve on each run. What holds one is read over every league synced from the
 * provider when the job runs, the same set the resolve covers, so a league that starts syncing
 * after the tick queued the job is judged like the rest. A league that stops syncing is read no
 * more, so its open Game and slot findings resolve on the next run.
 */

import type { Clock } from '../../../core/clock';
import type { BackgroundJobRepository, CompletedFieldEventView, CoveredSlotAwaitingSettleView, CoveredSlotWithoutGamesView, CoveredSlotWithoutStartView, GameNotStartedView, LiveEventView, OverdueGameView, ProviderDocumentRepository, UndatedGameView } from '@poolmaster/shared/db';
import type { SyncDueWorkReads } from '../sync-due-work-reader';
import {
  BackgroundJobSubjectKind,
  BackgroundJobType,
  correctionWindowOpensAt,
  gameNotStartedAtKickoffHolds,
  ProviderSyncFindingReason,
  gameNotStartedWindowOf,
  gameOverdueExpectedEnd,
  gamePostponedWaitStart,
  isNextGameToPlay,
  isNextSeasonNeeded,
  isSlotPlayedNotSettled,
  isQuietFor,
  OVERDUE_AFTER_MS,
  playUnderwaySince,
  POSTPONED_NO_DATE_AFTER_MS,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  slotGamesNotPlacedHolds,
  slotSettleDueSince,
  slotStartDueAt,
  START_GRACE_MS,
  startWatchHorizonEnd,
  type ProviderSyncKind,
  providerRowOf,
  type ProviderRowRef,
  itemAt,
} from '@poolmaster/shared/domain';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { DISCARD_BACKGROUND_JOB } from '../../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError, type JobParts } from '../../background-jobs/background-job-runner';
import type { ProviderRegistry } from '../core/provider-registry';
import { syncedLeagueMappings, type SyncedLeagueMapping } from '../synced-leagues';
import type { CheckProviderFindingsJobPayload } from './provider-findings-job';
import type { ProviderSyncFindingService, SlotFindingKind } from './provider-sync-finding-service';
import type { SportLeagueSyncReads } from '../../sport-catalog/sport-league-sync-reader';

export interface ProviderFindingsCheckOptions {
  sportLeagues: Pick<SportLeagueSyncReads, 'findEventSynced'>;
  dueWork: Pick<SyncDueWorkReads, 'findLiveEvents' | 'findLeaguesWithSlotInProgress' | 'findOverdueGames' | 'findCoveredSlotsWithoutGames' | 'findCoveredSlotsWithoutStart' | 'findCoveredSlotsAwaitingSettle' | 'findUndatedCoveredGames' | 'findGamesPastKickoff' | 'findPlayerPickLeagueIds' | 'findSeasonSpans' | 'findCompletedFieldEvents' | 'findSeasonsWithNoSlotToStart' | 'findSlotsNoEventPlays'>;
  registry: Pick<ProviderRegistry, 'builtCodes'>;
  schedule: { getConfig(): Promise<IngestionScheduleConfig> };
  documents: Pick<ProviderDocumentRepository, 'findNewestLoadTimes'>;
  /** The open failed jobs, as Findings reads them (#3309): a slot whose settle failed for good is that failure's (#3546). */
  failedJobs: Pick<BackgroundJobRepository, 'findSubjectsWithOpenFailure'>;
  findings: Pick<ProviderSyncFindingService, 'raiseOfProviderCounted' | 'resolveGameFindingsNoLongerHeld' | 'resolveSlotFindingsNoLongerHeld' | 'resolveLeagueFindingsNoLongerHeld' | 'resolveSeasonFindingsNoLongerHeld' | 'resolveLoadOverdueNoLongerHeld' | 'resolveEventRoundsNotScoredNoLongerHeld'>;
  now: Clock;
}

/** A league the check reads, with its provider league's settings read with it each run (#3384). */
interface CheckedLeague extends SyncedLeagueMapping {
  /** Its provider league's quiet window (`quietAfterMinutes`). */
  quietAfterMs: number;
  /** How long one of its Games usually takes from its scheduled start (`typicalGameMinutes`). */
  typicalGameMinutes: number;
}

/** The two findings the overdue check raises on a Game. */
type OverdueFindingKind = typeof ProviderSyncFindingKind.GAME_OVERDUE | typeof ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE;

/** The two findings raised on a Game by the overdue check, in the order they resolve. */
const GAME_FINDING_KINDS: readonly OverdueFindingKind[] = [ProviderSyncFindingKind.GAME_OVERDUE, ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE];

/** What one run raised and resolved, for the job's row on Activity. */
interface CheckCounts {
  opened: number;
  resolved: number;
}

/** One check of one feed's leagues, with what its failure logs. */
interface ProviderCheck {
  /** The Provider row its leagues' mappings joined: what findings are raised under (#3406). */
  provider: ProviderRowRef;
  action: string;
  message: string;
  check: () => Promise<CheckCounts>;
}

export class ProviderFindingsCheck {
  private readonly now: Clock;

  constructor(private readonly options: ProviderFindingsCheckOptions) {
    this.now = options.now;
  }

  /**
   * @jobRunner CHECK_PROVIDER_FINDINGS
   *
   * Raises and resolves the provider's findings at the time the job runs, one check per part
   * (#3005): the runner runs each check's reads and its raises and resolves in a unit of work of
   * its own, one after another, so a check that fails is undone alone and the others' findings
   * still commit. A failed check fails the job for good with no runner retry: the next tick, a
   * minute later, queues a fresh one. A run that opened and resolved nothing leaves no row (#1865).
   */
  async parts(payload: CheckProviderFindingsJobPayload): Promise<JobParts> {
    const now = this.now();
    const [config, leagues] = await Promise.all([this.options.schedule.getConfig(), this.leaguesOf(payload)]);
    if (leagues.length === 0) return { parts: [], close: () => Promise.resolve(DISCARD_BACKGROUND_JOB) };
    // A group holds at least one league, and every league in it names the same provider row.
    const checks = [...groupBy(leagues, (league) => league.providerRowId)].flatMap(([, providerLeagues]) => this.checksOf(providerRowOf(itemAt(providerLeagues, 0, 'league of the provider')), providerLeagues, config, now));
    // Each part's counts, kept by its name: the close adds up only the parts that committed.
    const committed = new Map<string, CheckCounts>();
    return {
      parts: checks.map(({ action, provider, message, check }) => {
        const name = `${action}:${provider.id}`;
        return {
          name,
          write: async () => {
            let done: CheckCounts;
            try {
              done = await check();
            } catch (error) {
              // No retry: the next tick's check runs it again.
              throw new PermanentBackgroundJobError(message, { cause: error });
            }
            committed.set(name, done);
          },
        };
      }),
      close: (failed) => {
        const failedNames = new Set(failed.map((part) => part.name));
        const counts = [...committed].reduce<CheckCounts>((sum, [name, done]) => (failedNames.has(name) ? sum : { opened: sum.opened + done.opened, resolved: sum.resolved + done.resolved }), { opened: 0, resolved: 0 });
        const changedCount = counts.opened + counts.resolved;
        if (changedCount === 0) return Promise.resolve(DISCARD_BACKGROUND_JOB);
        return Promise.resolve({ changedCount, result: { providerCode: payload.providerCode, opened: counts.opened, resolved: counts.resolved } });
      },
    };
  }

  /** The checks of one feed's leagues: the Game and slot findings always, the others while their syncs are on. */
  private checksOf(provider: ProviderRowRef, leagues: readonly CheckedLeague[], config: IngestionScheduleConfig, now: Date): ProviderCheck[] {
    const checks: ProviderCheck[] = [
      { provider, action: 'ingestion.syncFinding.overdueGamesFailed', message: 'Could not raise or resolve the overdue and postponed Game findings', check: () => this.checkOverdueGames(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.slotsWithoutGamesFailed', message: 'Could not raise or resolve the covered slots with no Games', check: () => this.checkSlotsWithoutGames(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.slotsWithoutStartFailed', message: 'Could not raise or resolve the covered slots with no start time', check: () => this.checkSlotsWithoutStart(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.gamesWithoutKickoffFailed', message: 'Could not raise or resolve the covered Games with no start time', check: () => this.checkGamesWithoutKickoff(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.gamesNotStartedFailed', message: 'Could not raise or resolve the Games not started at kickoff', check: () => this.checkGamesNotStarted(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.slotsNotSettledFailed', message: 'Could not raise or resolve the covered slots finished and not settled', check: () => this.checkSlotsNotSettled(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.seasonSchedulesFailed', message: 'Could not raise or resolve the Seasons with no slot to start and no stated schedule', check: () => this.checkSeasonSchedules(provider, leagues) },
      { provider, action: 'ingestion.syncFinding.slotsNoEventPlaysFailed', message: 'Could not raise or resolve the slots no event plays past their end', check: () => this.checkSlotsNoEventPlays(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.nextSeasonsFailed', message: 'Could not raise or resolve the leagues needing their next Season', check: () => this.checkNextSeasons(provider, leagues, config, now) },
      { provider, action: 'ingestion.syncFinding.eventRoundsNotScoredFailed', message: 'Could not raise or resolve the completed events with rounds neither scored nor called off', check: () => this.checkEventRoundsNotScored(provider, leagues, now) },
      { provider, action: 'ingestion.syncFinding.overdueLoadsFailed', message: 'Could not raise or resolve the loads overdue while a Season slot is in progress', check: () => this.checkOverdueLoads(provider, leagues, now) },
    ];
    if (config.SCORES.enabled) {
      checks.push({ provider, action: 'ingestion.syncFinding.quietLiveScoresFailed', message: 'Could not raise No live scores for the quiet events in play', check: () => this.raiseQuietLiveScores(provider, leagues, now) });
    }
    if (config.BOX_SCORES.enabled) {
      checks.push({ provider, action: 'ingestion.syncFinding.plansWithoutStatsFailed', message: 'Could not raise the plans with no player stats', check: () => this.raisePlansWithoutStats(provider, leagues) });
    }
    return checks;
  }

  /** Raises the findings under the provider, answering how many opened; raises nothing when there are none. */
  private async raise(provider: ProviderRowRef, raises: Parameters<ProviderFindingsCheckOptions['findings']['raiseOfProviderCounted']>[1]): Promise<number> {
    return raises.length === 0 ? 0 : this.options.findings.raiseOfProviderCounted(provider, raises);
  }

  /** Every league synced here from the job's provider when it runs, each with its provider league's settings. */
  private async leaguesOf(payload: CheckProviderFindingsJobPayload): Promise<CheckedLeague[]> {
    if (!this.options.registry.builtCodes().has(payload.providerCode)) return [];
    // Synced from the job's provider alone, while it is switched on: a league another provider syncs is not this job's.
    return syncedLeagueMappings(await this.options.sportLeagues.findEventSynced(), new Set([payload.providerCode]))
      .map((league) => ({
        ...league,
        quietAfterMs: league.pace.quietAfterMinutes * 60_000,
        typicalGameMinutes: league.pace.typicalGameMinutes,
      }));
  }

  /** A league offering a contest that picks players must be on a plan with player stats (#2026). */
  private async raisePlansWithoutStats(provider: ProviderRowRef, leagues: readonly CheckedLeague[]): Promise<CheckCounts> {
    const withoutStats = leagues.filter((league) => !league.pace.provider.hasPlayerStats);
    if (withoutStats.length === 0) return { opened: 0, resolved: 0 };
    const offering = await this.options.dueWork.findPlayerPickLeagueIds({ leagues: withoutStats });
    const opened = await this.raise(provider, withoutStats.filter((league) => offering.has(league.sportLeagueId)).map((league) => ({
      kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerValue: null,
      providerValueName: null,
    })));
    return { opened, resolved: 0 };
  }

  /**
   * The events in play whose live scores have been quiet for their provider league's window
   * (#2094): nothing changed by a scores sync and no notification since play got under way, or
   * since the last of either.
   */
  private async raiseQuietLiveScores(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const live = await this.options.dueWork.findLiveEvents({ leagues, now });
    const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
    const quiet = live.filter((event) => isQuietEvent(event, leaguesById.get(event.sportLeagueId), now));
    const opened = await this.raise(provider, quiet.map((event) => ({
      kind: ProviderSyncFindingKind.NO_PROVIDER_LIVE_SCORES,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: event.sportLeagueId,
      sportEventId: event.sportEventId,
      providerValue: null,
      providerValueName: null,
    })));
    return { opened, resolved: 0 };
  }

  /**
   * The Games overdue, or postponed with no new date, at `now` (#2013), from one read. A Game is
   * judged by its own league's typical length (or the postponed wait) and named by its id at the
   * league's provider; one that provider does not map is skipped. The provider's other findings of
   * each kind resolve, since their Games no longer hold them.
   */
  private async checkOverdueGames(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const games = await this.options.dueWork.findOverdueGames({ leagues, now });
    const { heldGameIds, raises } = gameFindingsOf(leagues, games, now);
    const opened = await this.raise(provider, raises.map((raise) => ({
      kind: raise.kind,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: raise.sportLeagueId,
      sportEventId: raise.sportEventId,
      providerValue: raise.providerValue,
      providerValueName: null,
    })));
    let resolved = 0;
    for (const kind of GAME_FINDING_KINDS) {
      resolved += await this.options.findings.resolveGameFindingsNoLongerHeld(kind, provider, heldGameIds[kind]);
    }
    return { opened, resolved };
  }

  /**
   * The slots among these whose settle job failed for good and is still open (#3546), judged open
   * as Findings judges it, by the job's typed slot subject. None read for no slots.
   */
  private async slotsWithOpenSettleFailure(slots: readonly CoveredSlotAwaitingSettleView[]): Promise<ReadonlySet<string>> {
    if (slots.length === 0) return new Set();
    return this.options.failedJobs.findSubjectsWithOpenFailure(BackgroundJobType.SETTLE_SLOT_CONTESTS, { kind: BackgroundJobSubjectKind.SEASON_SLOT, ids: slots.map((slot) => slot.seasonSlotId) });
  }

  /**
   * The covered Season slots started with no Game (#2383, #3064), from one read: past their end,
   * SLOT_HAS_NO_GAMES; started and not yet handed over, SLOT_GAMES_NOT_PLACED_AT_START. The
   * provider's others of each kind resolve. A slot is named by its own id.
   */
  private async checkSlotsWithoutGames(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const slots = await this.options.dueWork.findCoveredSlotsWithoutGames({ leagues, now });
    const ended = slotsWithoutGamesOf(slots.filter((slot) => slot.endsAt.getTime() < now.getTime()), now);
    const started = slotsStartedWithoutGamesOf(slots, now);
    const opened = await this.raiseSlotFindings(provider, [
      ...ended.raises.map((slot) => ({ kind: ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, slot })),
      ...started.raises.map((slot) => ({ kind: ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START, slot })),
    ]);
    const resolved = await this.options.findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.SLOT_HAS_NO_GAMES, provider, ended.heldSeasonSlotIds)
      + await this.options.findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START, provider, started.heldSeasonSlotIds);
    return { opened, resolved };
  }

  /** The covered Season slots with no posted start once it is due (#3064), and the provider's others resolved. */
  private async checkSlotsWithoutStart(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const slots = await this.options.dueWork.findCoveredSlotsWithoutStart({ leagues });
    const { heldSeasonSlotIds, raises } = slotsWithoutStartOf(slots, now);
    const opened = await this.raiseSlotFindings(provider, raises.map((slot) => ({ kind: ProviderSyncFindingKind.START_TIME_MISSING, slot })));
    const resolved = await this.options.findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.START_TIME_MISSING, provider, heldSeasonSlotIds);
    return { opened, resolved };
  }

  /**
   * The covered Games with no kickoff that are next to play, in a slot starting within the watch
   * horizon or started (#3064), named by their id at the league's provider; one it does not map is
   * skipped. The provider's others resolve.
   */
  private async checkGamesWithoutKickoff(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const games = await this.options.dueWork.findUndatedCoveredGames({ leagues, horizonEnd: startWatchHorizonEnd(now) });
    const { heldGameIds, raises } = gamesWithoutKickoffOf(leagues, games);
    const opened = await this.raise(provider, raises.map((raise) => ({
      kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: raise.sportLeagueId,
      sportEventId: raise.sportEventId,
      providerValue: raise.providerValue,
      providerValueName: null,
    })));
    const resolved = await this.options.findings.resolveGameFindingsNoLongerHeld(ProviderSyncFindingKind.GAME_KICKOFF_MISSING, provider, heldGameIds);
    return { opened, resolved };
  }

  /**
   * The synced Games still scheduled past a kickoff the feed sent with its time (#3068), each
   * judged by its own league's typical length so GAME_OVERDUE takes over, named by its id at the
   * league's provider; one it does not map is skipped. The provider's others resolve: the feed
   * moved the status or the kickoff, or GAME_OVERDUE holds it now.
   */
  private async checkGamesNotStarted(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const games = await this.options.dueWork.findGamesPastKickoff({ leagues, ...gameNotStartedWindowOf(now) });
    const { heldGameIds, raises } = gamesNotStartedOf(leagues, games, now);
    const opened = await this.raise(provider, raises.map((raise) => ({
      kind: ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: raise.sportLeagueId,
      sportEventId: raise.sportEventId,
      providerValue: raise.providerValue,
      providerValueName: null,
    })));
    const resolved = await this.options.findings.resolveGameFindingsNoLongerHeld(ProviderSyncFindingKind.GAME_NOT_STARTED_AT_KICKOFF, provider, heldGameIds);
    return { opened, resolved };
  }

  /**
   * The covered slots whose play is over and which nothing settled (#3301), from one read: held
   * while their Matches give them a final status they have not taken, raised once a typical game
   * length of their provider league has passed since their play ended. Each names the event playing
   * it, whose Complete move is its fix. The provider's others resolve.
   */
  private async checkSlotsNotSettled(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const awaiting = await this.options.dueWork.findCoveredSlotsAwaitingSettle({ leagues });
    const settleFailed = await this.slotsWithOpenSettleFailure(awaiting);
    const slots = awaiting.filter((slot) => !settleFailed.has(slot.seasonSlotId));
    const { heldSeasonSlotIds, raises } = slotsNotSettledOf(leagues, slots, now);
    const opened = await this.raiseSlotFindings(provider, raises.map((slot) => ({ kind: ProviderSyncFindingKind.SLOT_NOT_SETTLED, slot })));
    const resolved = await this.options.findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.SLOT_NOT_SETTLED, provider, heldSeasonSlotIds);
    return { opened, resolved };
  }

  /**
   * The leagues needing their next Season (#3303), from one read of their Seasons still to end: held
   * and raised alike once every one of them ends within the platform's next-Season lead, which is
   * itself the wait. The provider's others resolve.
   */
  private async checkNextSeasons(provider: ProviderRowRef, leagues: readonly CheckedLeague[], config: IngestionScheduleConfig, now: Date): Promise<CheckCounts> {
    const spans = groupBy(await this.options.dueWork.findSeasonSpans({ leagues, now }), (span) => span.sportLeagueId);
    const held = leagues.filter((league) => isNextSeasonNeeded(spans.get(league.sportLeagueId) ?? [], now, config.nextSeasonLeadDays));
    const opened = await this.raise(provider, held.map((league) => ({
      kind: ProviderSyncFindingKind.NEXT_SEASON_MISSING,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: league.sportLeagueId,
      sportEventId: null,
      providerValue: null,
      providerValueName: null,
    })));
    const resolved = await this.options.findings.resolveLeagueFindingsNoLongerHeld(ProviderSyncFindingKind.NEXT_SEASON_MISSING, provider, held.map((league) => league.sportLeagueId));
    return { opened, resolved };
  }

  /**
   * The Seasons with no slot an event plays still to start and no stated schedule (#2644), from one
   * read: statuses only, so no wait. An all-slots cup waits for the statement, so each is raised.
   * Stating the schedule complete resolves it in that write; the provider's others resolve here.
   */
  private async checkSeasonSchedules(provider: ProviderRowRef, leagues: readonly CheckedLeague[]): Promise<CheckCounts> {
    const held = await this.options.dueWork.findSeasonsWithNoSlotToStart({ leagues });
    const opened = await this.raise(provider, held.map((season) => ({
      kind: ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: season.sportLeagueId,
      sportEventId: null,
      sportLeagueSeasonId: season.sportLeagueSeasonId,
      providerValue: null,
      providerValueName: null,
    })));
    const resolved = await this.options.findings.resolveSeasonFindingsNoLongerHeld(ProviderSyncFindingKind.SEASON_SCHEDULE_NOT_COMPLETE, provider, held.map((season) => season.sportLeagueSeasonId));
    return { opened, resolved };
  }

  /**
   * The real slots no event plays, still scheduled past their fed end (#2644), from one read: nothing
   * moves their status, so every cup covering one waits until a root admin completes or cancels it.
   * The move resolves it in its write; the provider's others resolve here, such as once an event
   * takes the slot.
   */
  private async checkSlotsNoEventPlays(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const held = await this.options.dueWork.findSlotsNoEventPlays({ leagues, now });
    const opened = await this.raiseSlotFindings(provider, held.map((slot) => ({ kind: ProviderSyncFindingKind.SLOT_NOT_PLAYED, slot })));
    const resolved = await this.options.findings.resolveSlotFindingsNoLongerHeld(ProviderSyncFindingKind.SLOT_NOT_PLAYED, provider, held.map((slot) => slot.seasonSlotId));
    return { opened, resolved };
  }

  /**
   * The loads overdue at `now` (#3282, #3385): for each league whose provider league expects loads
   * and which has a Season slot in progress (judged by the slot's own dates, so a league whose
   * Games carry no start time counts too, and a day-only start from its day's local midnight in the
   * league's zone, #3097), each sync kind with no document loaded for longer than its gap since the
   * earliest of those slots was due. Leagues with no expectation read nothing.
   * The provider's other PROVIDER_LOAD_OVERDUE findings resolve: no slot of the league is in
   * progress, the expectation is gone, or the document was loaded.
   */
  private async checkOverdueLoads(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const expecting = leagues.flatMap((league) => {
      const expectations = league.pace.loadExpectations;
      return expectations.length === 0 ? [] : [{ league, expectations }];
    });
    const held: { sportLeagueId: string; syncKind: ProviderSyncKind }[] = [];
    if (expecting.length > 0) {
      const [inProgress, loads] = await Promise.all([
        this.options.dueWork.findLeaguesWithSlotInProgress({ leagues: expecting.map(({ league }) => league), now }),
        this.options.documents.findNewestLoadTimes([...new Set(expecting.map(({ league }) => league.providerLeagueId))]),
      ]);
      const inProgressSince = new Map(inProgress.map((slot) => [slot.sportLeagueId, slot.inProgressSince]));
      const loadsByProviderLeague = groupBy(loads, (load) => load.providerLeagueId);
      for (const { league, expectations } of expecting) {
        // Since when a slot of the league has been in progress: the earliest time one of them was due.
        const underwaySince = inProgressSince.get(league.sportLeagueId);
        if (underwaySince === undefined) continue;
        const loadedAt = new Map((loadsByProviderLeague.get(league.providerLeagueId) ?? []).map((load) => [load.syncKind, load.loadedAt]));
        for (const { syncKind, expectedGapMinutes } of expectations) {
          if (isQuietFor({ playUnderwaySince: underwaySince, lastHeardAt: loadedAt.get(syncKind) ?? null, quietAfterMs: expectedGapMinutes * 60_000, now })) {
            held.push({ sportLeagueId: league.sportLeagueId, syncKind });
          }
        }
      }
    }
    const opened = await this.raise(provider, held.map(({ sportLeagueId, syncKind }) => ({
      kind: ProviderSyncFindingKind.PROVIDER_LOAD_OVERDUE,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId,
      sportEventId: null,
      providerValue: null,
      providerValueName: null,
      syncKind,
    })));
    const resolved = await this.options.findings.resolveLoadOverdueNoLongerHeld(provider, held);
    return { opened, resolved };
  }

  /**
   * The completed events with a round of a FIELD slot nothing decided (#3523), from one read of the
   * leagues' events still within their correction window: one finding per event and Season slot,
   * its count the rounds, raised again with the count each run so it stays current. The findings of
   * the events read that no longer hold one resolve; an event past its window is not read, and its
   * finding waits for the round write that decides it.
   */
  private async checkEventRoundsNotScored(provider: ProviderRowRef, leagues: readonly CheckedLeague[], now: Date): Promise<CheckCounts> {
    const events = await this.options.dueWork.findCompletedFieldEvents({
      leagues: leagues.map((league) => ({ sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, endedSince: correctionWindowOpensAt(league.pace.statCorrectionHours, now) })),
    });
    const held = eventRoundsNotScoredOf(events);
    const opened = await this.raise(provider, held.map((slot) => ({
      kind: ProviderSyncFindingKind.EVENT_ROUND_NOT_SCORED,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: slot.sportLeagueId,
      sportEventId: slot.sportEventId,
      seasonSlotId: slot.seasonSlotId,
      providerValue: null,
      providerValueName: null,
      reason: ProviderSyncFindingReason.ROUNDS_NOT_SCORED,
      reasonCount: slot.roundCount,
    })));
    const resolved = await this.options.findings.resolveEventRoundsNotScoredNoLongerHeld(provider, {
      sportEventIds: events.map((event) => event.sportEventId),
      held: held.map(({ sportEventId, seasonSlotId }) => ({ sportEventId, seasonSlotId })),
    });
    return { opened, resolved };
  }

  /** Raises slot findings, each a WARNING naming its Season slot, and the event playing it where the kind names one. */
  private async raiseSlotFindings(provider: ProviderRowRef, raises: ReadonlyArray<{ kind: SlotFindingKind; slot: { sportLeagueId: string; seasonSlotId: string; sportEventId?: string } }>): Promise<number> {
    return this.raise(provider, raises.map(({ kind, slot }) => ({
      kind,
      severity: ProviderSyncFindingSeverity.WARNING,
      sportLeagueId: slot.sportLeagueId,
      sportEventId: slot.sportEventId ?? null,
      seasonSlotId: slot.seasonSlotId,
      providerValue: null,
      providerValueName: null,
    })));
  }
}

/** Whether an event in play has been quiet past its league's window: no scores change and no notification since play got under way, or the last of either. */
function isQuietEvent(event: LiveEventView, league: CheckedLeague | undefined, now: Date): boolean {
  const since = playUnderwaySince(event.games, event.timeZone);
  if (league === undefined || since === null) return false;
  return isQuietFor({ playUnderwaySince: since, lastHeardAt: latestOf(event.lastHeardAt, event.lastScoresChangedAt), quietAfterMs: league.quietAfterMs, now });
}

/**
 * Whether a Game holds a Game finding at `now`, and since when its wait runs: overdue from its
 * expected end, judged by its league's typical length; postponed with no new
 * date from its scheduled start.
 */
function gameFindingOf(game: OverdueGameView, typicalGameMinutes: number, now: Date): { kind: OverdueFindingKind; since: Date; waitMs: number } | null {
  const postponedSince = gamePostponedWaitStart(game, now);
  if (postponedSince !== null) return { kind: ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE, since: postponedSince, waitMs: POSTPONED_NO_DATE_AFTER_MS };
  const expectedEnd = gameOverdueExpectedEnd(game, typicalGameMinutes, now);
  return expectedEnd === null ? null : { kind: ProviderSyncFindingKind.GAME_OVERDUE, since: expectedEnd, waitMs: OVERDUE_AFTER_MS };
}

/** The provider's Games holding a Game finding (each kind's findings to keep open, by the Game's id at the provider), and those to raise: a whole wait of its kind has passed. */
function gameFindingsOf(leagues: readonly CheckedLeague[], games: readonly OverdueGameView[], now: Date) {
  const heldGameIds: Record<OverdueFindingKind, string[]> = { [ProviderSyncFindingKind.GAME_OVERDUE]: [], [ProviderSyncFindingKind.GAME_POSTPONED_NO_DATE]: [] };
  const raises: Array<{ kind: OverdueFindingKind; sportLeagueId: string; sportEventId: string; providerValue: string }> = [];
  const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
  for (const game of games) {
    const league = leaguesById.get(game.sportLeagueId);
    const externalId = game.providerGameIds.find((id) => id.providerCode === league?.providerCode)?.externalId;
    if (league === undefined || externalId === undefined) continue;
    const finding = gameFindingOf(game, league.typicalGameMinutes, now);
    if (finding === null) continue;
    heldGameIds[finding.kind].push(externalId);
    if (isQuietFor({ playUnderwaySince: finding.since, lastHeardAt: null, quietAfterMs: finding.waitMs, now })) {
      raises.push({ kind: finding.kind, sportLeagueId: game.sportLeagueId, sportEventId: game.sportEventId, providerValue: externalId });
    }
  }
  return { heldGameIds, raises };
}

/** The provider's covered slots with no Games (the findings to keep open), and those to raise: a whole overdue wait has passed since the slot's end. */
function slotsWithoutGamesOf(slots: readonly CoveredSlotWithoutGamesView[], now: Date) {
  return {
    heldSeasonSlotIds: slots.map((slot) => slot.seasonSlotId),
    raises: slots.filter((slot) => isQuietFor({ playUnderwaySince: slot.endsAt, lastHeardAt: null, quietAfterMs: OVERDUE_AFTER_MS, now })),
  };
}

/** The started covered slots with no Game not yet handed to SLOT_HAS_NO_GAMES (to keep open), and those to raise: the start grace has passed. */
function slotsStartedWithoutGamesOf(slots: readonly CoveredSlotWithoutGamesView[], now: Date) {
  const held = slots.filter((slot) => slotGamesNotPlacedHolds(slot, now));
  return {
    heldSeasonSlotIds: held.map((slot) => slot.seasonSlotId),
    raises: held.filter((slot) => isQuietFor({ playUnderwaySince: slot.startsAt, lastHeardAt: null, quietAfterMs: START_GRACE_MS, now })),
  };
}

/** The covered slots with no posted start whose start is due (held and raised alike: the due moment is itself the wait). */
function slotsWithoutStartOf(slots: readonly CoveredSlotWithoutStartView[], now: Date) {
  const due = slots.filter((slot) => {
    const dueAt = slotStartDueAt(slot);
    return dueAt !== null && dueAt.getTime() <= now.getTime();
  });
  return { heldSeasonSlotIds: due.map((slot) => slot.seasonSlotId), raises: due };
}

/** The Games with no kickoff that are next to play (to keep open and to raise), by their id at their league's provider. */
function gamesWithoutKickoffOf(leagues: readonly CheckedLeague[], games: readonly UndatedGameView[]) {
  const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
  const raises = games.flatMap((game) => {
    const league = leaguesById.get(game.sportLeagueId);
    const externalId = game.providerGameIds.find((id) => id.providerCode === league?.providerCode)?.externalId;
    if (externalId === undefined || !isNextGameToPlay(game, game.match)) return [];
    return [{ sportLeagueId: game.sportLeagueId, sportEventId: game.sportEventId, providerValue: externalId }];
  });
  return { heldGameIds: raises.map((raise) => raise.providerValue), raises };
}

/**
 * The provider's covered slots played and not settled (to keep open), and those to raise: their
 * provider league's typical game length has passed since their play ended (`slotSettleDueSince`).
 * A slot of a league with no typical length is held but never raised.
 */
function slotsNotSettledOf(leagues: readonly CheckedLeague[], slots: readonly CoveredSlotAwaitingSettleView[], now: Date) {
  const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
  const held = slots.filter((slot) => isSlotPlayedNotSettled(slot.scoringFamily, { current: slot.status, matchStatuses: slot.matchStatuses, feedFinal: slot.feedFinalAt !== null }));
  return {
    heldSeasonSlotIds: held.map((slot) => slot.seasonSlotId),
    raises: held.filter((slot) => slotSettleDueSince(slot, leaguesById.get(slot.sportLeagueId)?.typicalGameMinutes, now) !== null),
  };
}

/** Each event and Season slot with rounds nothing decided, and how many: the EVENT_ROUND_NOT_SCORED findings held. */
function eventRoundsNotScoredOf(events: readonly CompletedFieldEventView[]) {
  return events.flatMap((event) => [...groupBy(event.undecidedRounds, (round) => round.seasonSlotId)].map(([seasonSlotId, rounds]) => ({
    sportLeagueId: event.sportLeagueId,
    sportEventId: event.sportEventId,
    seasonSlotId,
    roundCount: rounds.length,
  })));
}

/** The items by a key, each group in the items' order. */
function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

function latestOf(left: Date | null, right: Date | null): Date | null {
  if (left === null) return right;
  if (right === null) return left;
  return left > right ? left : right;
}

/** The provider's Games not started at kickoff (to keep open, and to raise: the grace is in the rule), by the Game's id at the provider. */
function gamesNotStartedOf(leagues: readonly CheckedLeague[], games: readonly GameNotStartedView[], now: Date) {
  const leaguesById = new Map(leagues.map((league) => [league.sportLeagueId, league]));
  const raises = games.flatMap((game) => {
    const league = leaguesById.get(game.sportLeagueId);
    const externalId = game.providerGameIds.find((id) => id.providerCode === league?.providerCode)?.externalId;
    if (league === undefined || externalId === undefined || !gameNotStartedAtKickoffHolds(game, league.typicalGameMinutes, now)) return [];
    return [{ sportLeagueId: game.sportLeagueId, sportEventId: game.sportEventId, providerValue: externalId }];
  });
  return { heldGameIds: raises.map((raise) => raise.providerValue), raises };
}
