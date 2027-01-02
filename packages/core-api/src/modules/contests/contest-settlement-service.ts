import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type {
  ContestEntrySlotStandingRepository,
  ContestEntrySlotTotal,
  ContestEntryStandingRepository,
  ContestEntryRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestRepository,
  ContestSquaresRepository,
  SportEventRepository,
  WeekPollReader,
  SettledPicksWrite,
  SettledSlot,
  SettledRosterPicks,
  ContestEntryStandingWrite,
} from '@poolmaster/shared/db';
import {
  ContestStatus,
  MatchStatus,
  type BackgroundJobRequest,
  ContestType,
  SeasonSlotStatus,
  SurvivorWeekOutcome,
  PickOutcome,
  RosterPickResult,
  settledPickResultOf,
  type SettledSurvivorWeekOutcome,
  type ContestEntry,
  type ContestEntryRoundMatchPrediction,
  survivorLivesOf,
  hasEverySquaresScoringMoment,
  squaresScoringMoments,
  squaresWinners,
  type ContestRow,
  type ContestWithCoverage,
  type ContestWithDraw,
  type ContestCoveredSlot,
  type SportEvent,
  entryOnlySlotOf,
  firstCoveredSlotOfEvent,
  isMatchDecided,
  isSlotCounted,
  isSlotStatusSettled,
  markSlotsAfterEnd,
  slotsPlayed,
  rankTallies,
  CONTEST_SETTLES_FROM,
  isContestStillToGoLive,
  CONTEST_STATUS_MOVES,
  isDeclaredStatusMove,
  type GameResult,
} from '@poolmaster/shared/domain';
import type { FinalBoxScoreWait, FinalBoxScoreWaiting } from '../ingestion/stats/final-box-score-wait';
import type { ContestEntryStandingRow } from '../../mappers/contests.mapper';
import { loadPickEmPolls, loadPickEmScoring, loadPickEmWeekStandings, PickEmRulesMissingError } from './pick-em-standings';
import type { PickEmScoring, PickEmStandingsReadDeps } from './pick-em-standings';
import type { EventGamesReads } from '../events/event-games-reader';
import type { GameResultsReads } from '../events/game-results-reader';
import { loadSurvivorSeason, openWeekShapes, type SurvivorRecordsReadDeps } from './survivor-standings';
import { survivorSeasonEnd, type SurvivorRun, type SurvivorSeasonSlot } from '../scoring-families/head-to-head/survivor';
import type { BracketScore } from '../scoring-families/head-to-head/bracket-picks';
import {
  BracketScoringUnavailableError,
  loadBracketStandings,
  type BracketStandings,
  type BracketStandingsReadDeps,
} from './bracket-standings';
import {
  rankContestTotals,
  oneSlotPlaces,
  type ContestEntryTotal,
  resolveContestCountingRule,
  resolveContestScoringDefinition,
  type ParticipantScore,
} from './contest-leaderboard-calculator';
import {
  loadContestScoringConfiguration,
  loadScoringField,
  loadScoredMatches,
  loadEventPicks,
  rankContestEvent,
  scoreContestField,
  submittedLeaderboardEntries,
} from './contest-leaderboard-reads';
import { readEventsOnce, readOncePerKey } from '../events/event-reads';
import type { ChampionshipService } from '../championship/service';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';
import { readFinalPlaces } from './final-standings';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { ContestLifecycle } from './contest-lifecycle';
import { PermanentBackgroundJobError } from '../background-jobs/background-job-runner';

type LifecycleLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn' | 'error' | 'fatal'>;

function createNoopLogger(): LifecycleLogger {
  const noop = () => undefined;
  return {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
  };
}


/**
 * Whether settlement leaves a contest be: one already settled, and a DRAFT, the statuses
 * `CONTEST_STATUS_MOVES` declares no move to COMPLETED from. A draft leaves only by being opened
 * or deleted (#117), so completing one would publish a contest nobody could enter to the league
 * as finished. Its event starting leaves it a draft too.
 */
function isNotSettled(status: ContestStatus): boolean {
  return !isDeclaredStatusMove(CONTEST_STATUS_MOVES, status, ContestStatus.COMPLETED);
}

/*
 * A covered slot settles once it is COMPLETED or CANCELLED (18.A, `isSlotStatusSettled`). A
 * CANCELLED slot counts for nothing (#743, `isSlotCounted`): it writes no standings and adds
 * nothing to any total, so a contest whose slots are each completed or cancelled settles on the
 * completed ones, and one whose every slot is cancelled completes with no standings.
 */

export interface ContestSettlementSummary {
  contestId: string;
  /** The covered slots whose standings this run froze. */
  slotsSettled: number;
  /** The contest's standings written: its totals, once every covered slot is finished. */
  standingsUpserted: number;
  completed: boolean;
  /**
   * What it waits on, for a contest picking players whose every slot is finished but a Game of
   * which waits on its final box score (#2670); null otherwise.
   */
  waiting: FinalBoxScoreWaiting | null;
  /**
   * Whether it settled nothing because the contest has still to go live (#2927): only the settle
   * of a completed slot (`settleContestOnceLive`) answers it. Settling never takes a contest live.
   */
  notLive: boolean;
}

export interface ContestSettlementDeps extends BracketStandingsReadDeps {
  /** The picks a settle reads, and saves the results of (#3969). */
  predictions: BracketStandingsReadDeps['predictions'] & Pick<ContestEntryRoundMatchPredictionRepository, 'saveSettled'>;
  gamePicks: SurvivorRecordsReadDeps['gamePicks'] & PickEmStandingsReadDeps['gamePicks'];
  /** Who won an event's games, for every format scored by wins (#4052): no score. */
  eventGames: Pick<EventGamesReads, 'eventShapes' | 'slotShapes'>;
  /** The scores a settle reads: a pick'em week's, a bracket's final, and a squares contest's one Game. */
  gameResults: Pick<GameResultsReads, 'slotResults' | 'matchResults' | 'gameResult'>;
  /** Its entries, and their teams' key-share locks, taken before a settle reads them (#3547). */
  entries: Pick<ContestEntryRepository, 'findSubmittedOfSlot' | 'findSubmitted' | 'findNamesByContest' | 'countNeverSubmitted' | 'lockLeagueAndEnteredTeams'>;
  sportEvents: Pick<SportEventRepository, 'findContestEvents'>;
  contests: Pick<ContestRepository, 'findCoveringSeasonSlot' | 'findSquaresOnGames' | 'findWithCoverageById' | 'findWithDrawById' | 'moveStatus'>;
  standings: Pick<ContestEntryStandingRepository, 'findByContest' | 'upsertMany'>;
  slotStandings: Pick<ContestEntrySlotStandingRepository, 'findByContest' | 'sumByEntryOfContest' | 'findSettledGameSlots' | 'findSettledSurvivorWeeks' | 'findSlotsSettled' | 'saveSettledSlots' | 'upsertMany'>;
  squares: Pick<ContestSquaresRepository, 'findSquares' | 'findDraw' | 'replaceWinners'>;
  championship: Pick<ChampionshipService, 'recordContestFinishes'>;
  /** A week's stored poll (#2165), which sets a ranked pick'em's slate; read only for a ranked pick'em. */
  polls: Pick<WeekPollReader, 'findForEvents'>;
  /** What a contest picking players waits on before it settles (#2670): its Games' final box scores. */
  finalBoxScores: Pick<FinalBoxScoreWait, 'waitingOn'>;
  /**
   * What follows settlement's writes: a contest's completion queues its final results email job
   * (#845 F1, F2, #1387, #1949, #1973), and a slot's frozen standings tell its event's live
   * standings (CONTEST_EVENT_STANDINGS_FROZEN, #1435, #3113), each written with its write.
   */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
  logger?: LifecycleLogger;
  /** When a settle runs, stamped as its standings' `settledAt` (#2690). */
  now: Clock;
  /** Whether the championship year of the contest's Season takes no change any more (#4017): asked by a Re-settle, never by a first settle. */
  years: ChampionshipYearFrozenRead;
}

/** What a Re-settle of a contest came to: refused because its championship year takes no change any more (#4017), or settled again. */
export type ContestResettlement = { yearClosed: true } | ({ yearClosed: false } & ContestSettlementSummary);

/** A survivor week whose game is decided for the entry: survived, a life lost (#1754), or out. */
function isDecidedSurvivorWeek(outcome: SurvivorWeekOutcome | null): outcome is SettledSurvivorWeekOutcome {
  return outcome === SurvivorWeekOutcome.SURVIVED || outcome === SurvivorWeekOutcome.LIFE_LOST || outcome === SurvivorWeekOutcome.ELIMINATED;
}

/**
 * The reads of one contest's settlement (#1199): its events and their fields, each read once
 * however many of its slots settle.
 */
type SettlementReads = Omit<ContestSettlementDeps, 'sportEvents'> & {
  sportEvents: Pick<SportEventRepository, 'findContestEvents'>;
};

/** When a settle ran, and on a Re-settle (18.B) the corrected Season slot; null on a settlement. */
interface SettleInput {
  settleAt: Date;
  resettleSeasonSlotId: string | null;
}

/** What one contest's settlement works from: its finished slots, and the events they are played in. */
interface ContestSettlementRun {
  contest: ContestWithCoverage;
  reads: SettlementReads;
  eventsById: ReadonlyMap<string, SportEvent>;
  /**
   * The covered slots that count (COMPLETED), are played in an event, and hold no standings yet:
   * each settles now. A slot completed by hand before the feed placed it in an event had no games,
   * so it has nothing to freeze.
   */
  toSettle: readonly PlayedSlot[];
  /**
   * On a Re-settle (18.B), the covered slot a root admin corrects; null on a settlement. A contest
   * whose weeks depend on earlier ones (survivor) settles every frozen week after it again too.
   */
  resettled: PlayedSlot | null;
  /** The covered slots (as their standings are kept) already holding frozen standings. */
  frozen: ReadonlySet<string>;
  /** Every covered slot is finished, so the contest itself settles. */
  allFinished: boolean;
  /** Whether any covered slot counts: one whose every slot was cancelled completes with no standings. */
  anyCounted: boolean;
  /**
   * The event a bracket is scored on: that of its first counted slot played in an event. Null when
   * none was played. A bracket covers slots of one event only, so its first played slot names it.
   */
  scoredEvent: SportEvent | null;
  /** When the slots finished: what the standings are as of, and when a completed contest ends. */
  settleAt: Date;
  /**
   * When this settle ran (#2690): every standing's `settledAt`. The results emails are timed from
   * it, so a settle that runs late still sends them.
   */
  settledAt: Date;
  /** What one event's frozen standings set off, written with the standings of its slot that settles. */
  frozenFollowUpsOf: (sportEventId: string) => readonly BackgroundJobRequest[];
}

/** A covered slot played in an event. */
type PlayedSlot = ContestCoveredSlot & { sportEventId: string };

function isPlayedSlot(slot: ContestCoveredSlot): slot is PlayedSlot {
  return slot.sportEventId !== null;
}

type SlotSettlement = { slotsSettled: number; standingsUpserted: number; completed: boolean; waiting?: FinalBoxScoreWaiting | null };

/**
 * A contest whose stored configuration cannot be scored is never settled under a guessed rule: the
 * settlement fails for good, so its job is FAILED, red on Activity, and offers Retry once the
 * configuration is fixed. The contest stays live meanwhile, with nothing frozen.
 */
function cannotSettle(contest: ContestRow, reason: string, cause?: unknown): PermanentBackgroundJobError {
  return new PermanentBackgroundJobError(`Contest ${contest.id} cannot be settled: ${reason}`, cause === undefined ? undefined : { cause });
}

const NOTHING_SETTLED = { slotsSettled: 0, standingsUpserted: 0, completed: false, waiting: null, notLive: false } as const;

/**
 * Settles contests and writes their entry standings; the one writer of a contest's final standings.
 */
export class ContestSettlementService {
  private readonly logger: LifecycleLogger;
  /** The one writer of a contest's status (#1949). */
  private readonly contestLifecycle: ContestLifecycle;
  private readonly now: Clock;

  constructor(private readonly deps: ContestSettlementDeps) {
    this.logger = deps.logger ?? createNoopLogger();
    this.now = deps.now;
    this.contestLifecycle = new ContestLifecycle(deps.contests, deps.domainEvents);
  }

  /**
   * The contests a finished Season slot settles (18.A), each by id with its name, in one read:
   * every one covering it still to settle, live or still open. The slot's settle job lists them
   * as its items (#4552). Squares settle on their one Game instead (`settleGameContest`).
   */
  async contestsToSettleOnSlot(seasonSlotId: string): Promise<{ id: string; name: string }[]> {
    return this.deps.contests.findCoveringSeasonSlot(seasonSlotId, CONTEST_SETTLES_FROM);
  }

  /**
   * Settles one contest as its covered slots stand (18.A): each COMPLETED slot with no frozen
   * standings yet is settled now, a CANCELLED one counts for nothing (#743), and once every
   * covered slot is finished the contest's totals are ranked and it is COMPLETED. A contest picked
   * slot by slot (pick'em, survivor) settles each week as it finishes; any other waits for its
   * last slot and keeps its standings on its one entry slot. A COMPLETED contest is already
   * settled, a DRAFT never is, and squares settle on their Game, so all three are left alone.
   * Idempotent: a slot settles once, so a retry after a failure part way settles only the rest.
   * It settles a contest still open too, which is right for a cancelled slot and for one no event
   * plays (#3625): nothing could take its contests live.
   * Don't use for: the settle of a slot that completed, whose contests wait to go live (`settleContestOnceLive`).
   */
  async settleContest(contestId: string, input: { settleAt: Date }): Promise<ContestSettlementSummary> {
    return this.settleFound(contestId, input, { waitsToGoLive: false });
  }

  /**
   * `settleContest` for the settle of a slot that completed (#2927): a contest that has still to go
   * live settles nothing and says so (`notLive`), since settling never takes a contest live, so it
   * is told it went live before it is told it finished. The caller waits and asks again.
   */
  async settleContestOnceLive(contestId: string, input: { settleAt: Date }): Promise<ContestSettlementSummary> {
    return this.settleFound(contestId, input, { waitsToGoLive: true });
  }

  private async settleFound(contestId: string, input: { settleAt: Date }, { waitsToGoLive }: { waitsToGoLive: boolean }): Promise<ContestSettlementSummary> {
    const contest = await this.deps.contests.findWithCoverageById(contestId);
    if (!contest || isNotSettled(contest.status)) return { contestId, ...NOTHING_SETTLED };
    if (waitsToGoLive && isContestStillToGoLive(contest.status)) return { contestId, ...NOTHING_SETTLED, notLive: true };
    if (!(await this.lockTeams(contestId))) return { contestId, ...NOTHING_SETTLED };
    return this.settleByType(contest, { settleAt: input.settleAt, resettleSeasonSlotId: null });
  }

  /**
   * Re-settles one contest on a Season slot a root admin corrected (18.B, domain-model-concepts §4 *Not in the model*): the slot's
   * frozen standings are written again from its results as they now stand, through the same path
   * that settled them, and so are the contest's totals and its championship finishes once it has
   * gone final; its other slots keep theirs. A completed contest stays COMPLETED. A squares contest
   * is settled again on its one Game. A DRAFT is never settled. Refused, writing nothing, in a
   * championship year that takes no change any more (#4017): the year is read once the contest's
   * league is held, which the league's close of the year takes `FOR UPDATE` before its own reads,
   * so either the close copies what this wrote, or this sees the year closing.
   */
  async resettleContest(contestId: string, input: { seasonSlotId: string; settleAt: Date }): Promise<ContestResettlement> {
    const nothing = { yearClosed: false, contestId, ...NOTHING_SETTLED } as const;
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest || contest.status === ContestStatus.DRAFT) return nothing;
    // A slot after the one the contest ended early on is none of its weeks (#4625).
    if (contest.coveredSlots.some((slot) => slot.seasonSlotId === input.seasonSlotId && slot.isAfterEnd)) return nothing;
    if (!(await this.lockTeams(contestId))) return nothing;
    if (await this.deps.years.isFrozen({ sportLeagueSeasonId: contest.sportLeagueSeasonId })) return { yearClosed: true };
    const settled = await this.settleByType(contest, { settleAt: input.settleAt, resettleSeasonSlotId: input.seasonSlotId });
    return { yearClosed: false, ...settled };
  }

  /**
   * The key-share locks of the contest's teams, in id order, before anything of the contest is
   * read for the settle or written (#3547). Its finish rows take them anyway; taken last, after the
   * contest's standings, they met a team delete holding the team and waiting for the contest. A
   * team deleted while this waited is gone with its entries, so the settle never sees it.
   * False when the contest went with its league's delete while this waited (#3574): the settle
   * answers nothing settled rather than failing on the rows the delete removed.
   */
  private async lockTeams(contestId: string): Promise<boolean> {
    const present = await this.deps.entries.lockLeagueAndEnteredTeams(contestId);
    if (!present) this.logger.info({ contestId }, 'Skipped settling a contest deleted with its league while the settle waited');
    return present;
  }

  /**
   * A squares contest settled again on its Game (18.B, #2019): its winners and standings as the
   * Game's scores now stand, read by the Game's id, whether or not its slot has finished.
   */
  private async resettleSquares(contest: ContestWithCoverage & Partial<Pick<ContestWithDraw, 'squaresGame'>>, settleAt: Date): Promise<ContestSettlementSummary> {
    const none = { contestId: contest.id, ...NOTHING_SETTLED };
    const gameId = contest.squaresGame?.sportEventRoundMatchGameId;
    const played = gameId === undefined ? null : await this.deps.gameResults.gameResult(gameId);
    if (played === null || !isMatchDecided(played.game.status)) {
      this.logger.info({ contestId: contest.id, sportEventRoundMatchGameId: gameId ?? null, status: played?.game.status ?? null }, 'Skipped re-settling a squares contest because its Game is not decided');
      return none;
    }
    const settled = await this.settleSquaresContest(contest, played, settleAt);
    return { contestId: contest.id, slotsSettled: 1, ...settled, waiting: null, notLive: false };
  }

  /**
   * Settles one contest the way its type settles: one handler per type. Every type but squares by
   * its covered slots (`settleSlots`). Squares settle on their Game, decided in a job of its own
   * (`settleGameContest`), so here only a Re-settle settles one again, on that Game.
   */
  private async settleByType(covering: ContestWithCoverage & Partial<Pick<ContestWithDraw, 'squaresGame'>>, input: SettleInput): Promise<ContestSettlementSummary> {
    // Every settle path works over the slots the contest plays: none after the one it ended early on (#4625).
    const contest = { ...covering, coveredSlots: slotsPlayed(covering.coveredSlots) };
    switch (contest.contestType) {
      case ContestType.PICK_EM:
        return this.settleSlots(contest, input, (run) => this.settlePickEmWeeks(run));
      case ContestType.SURVIVOR:
        return this.settleSlots(contest, input, (run) => this.settleSurvivorWeeks(run));
      case ContestType.BRACKET:
        return this.settleSlots(contest, input, (run) => this.settleWhenAllFinished(run, () => this.settleBracketContest(run)));
      case ContestType.TIERED:
      case ContestType.BUDGET_PICK:
      case ContestType.RANDOM_DRAW:
      case ContestType.CLUTCH_CARD:
        return this.settleSlots(contest, input, (run) => this.settleFieldContest(run));
      case ContestType.SQUARES:
        return input.resettleSeasonSlotId === null ? { contestId: contest.id, ...NOTHING_SETTLED } : this.resettleSquares(contest, input.settleAt);
    }
  }

  /**
   * Settles one contest as its covered slots stand: the finished slots with no frozen standings
   * yet, and on a re-settle the corrected slot whatever it holds (18.B). `settleRun` is its type's
   * own handler.
   */
  private async settleSlots(contest: ContestWithCoverage, input: SettleInput, settleRun: (run: ContestSettlementRun) => Promise<SlotSettlement>): Promise<ContestSettlementSummary> {
    const contestId = contest.id;
    const none = { contestId, ...NOTHING_SETTLED };
    const finished = contest.coveredSlots.filter((slot) => isSlotStatusSettled(slot.status));
    if (finished.length === 0) return none;
    const counted = finished.filter((slot) => isSlotCounted(slot.status));
    // A slot whose standings are already frozen keeps them, but the slot a root admin re-settles:
    // read for all of them at once.
    const frozen = await this.deps.slotStandings.findSlotsSettled(counted.map((slot) => ({ contestId, contestSeasonSlotId: frozenSlotOf(contest, slot) })));
    const toSettle = counted.filter(isPlayedSlot).filter((slot) => slot.seasonSlotId === input.resettleSeasonSlotId || !frozen.has(frozenSlotOf(contest, slot)));
    const eventIds = [...new Set(contest.coveredSlots.filter(isPlayedSlot).map((slot) => slot.sportEventId))];
    const events = await this.deps.sportEvents.findContestEvents(eventIds);
    const reads = this.sharedReads(events);
    // Every standings write carries what its event's frozen standings set off (#1973). Its dedupe
    // key keeps one waiting per event. A settle may freeze an already frozen week again too
    // (survivor, whose weeks depend on the weeks before), so it covers every counted slot; only a
    // slot written queues its own.
    const settledEventIds = [...new Set(counted.filter(isPlayedSlot).map((slot) => slot.sportEventId))];
    // The contest's own fact, not the event's results (#3113): no results version moves and no event lock is taken.
    const frozenFollowUps = await this.deps.domainEvents.collectEach(
      settledEventIds.map((sportEventId) => ({ type: DomainEventType.CONTEST_EVENT_STANDINGS_FROZEN, contestId, sportEventId })),
      (event) => event.sportEventId,
    );
    const run: ContestSettlementRun = {
      contest,
      reads,
      eventsById: new Map(events.map((event) => [event.id, event])),
      toSettle,
      resettled: toSettle.find((slot) => slot.seasonSlotId === input.resettleSeasonSlotId) ?? null,
      frozen,
      allFinished: finished.length === contest.coveredSlots.length,
      anyCounted: counted.length > 0,
      scoredEvent: events.find((event) => event.id === counted.find(isPlayedSlot)?.sportEventId) ?? null,
      settleAt: input.settleAt,
      settledAt: this.now(),
      frozenFollowUpsOf: (sportEventId) => frozenFollowUps.jobsFor([sportEventId]),
    };
    const settled = await settleRun(run);
    // The standings writes have committed: wake the runner for the jobs they carried.
    if (settled.slotsSettled > 0) frozenFollowUps.queued();
    this.logger.info({
      contestId,
      contestType: contest.contestType,
      slotsSettled: settled.slotsSettled,
      standingsUpserted: settled.standingsUpserted,
      completed: settled.completed,
      allFinished: run.allFinished,
    }, 'Settled a contest\'s finished covered slots');
    return { contestId, ...settled, waiting: settled.waiting ?? null, notLive: false };
  }

  /**
   * A bracket, scored once over all its slots, settles when its last covered slot finishes: before
   * then nothing; with every slot cancelled, it completes with no standings and no finishes (#743).
   */
  private async settleWhenAllFinished(run: ContestSettlementRun, settle: () => Promise<SlotSettlement>): Promise<SlotSettlement> {
    if (!run.allFinished) return NOTHING_SETTLED;
    if (!run.anyCounted) {
      const completed = await this.complete(run.contest, run.settleAt);
      this.logger.info({ contestId: run.contest.id, completed }, 'Completed a contest whose every covered slot was cancelled, with no standings');
      return { ...NOTHING_SETTLED, completed };
    }
    return settle();
  }

  /**
   * The squares contests a decided Game settles (#711, #2019, #2691), by id: every one played on it
   * still to settle, each then settled in a SETTLE_GAME_CONTEST job of its own, so a Super Bowl's
   * thousands of boards never run in one job. They settle with their Game, not with its slot or
   * event, which may run on for days or weeks. Two reads, however many contests. The job runs after
   * the write that decided the Game, and the result may have been cleared since: a Game no longer
   * decided settles nothing, and its next result queues a job of its own. Says too whether the Game
   * was cancelled: its contests never go live, so the job waits on no go-live for them (#2927).
   */
  async squaresContestsToSettleOnGame(sportEventRoundMatchGameId: string): Promise<{ contestIds: string[]; gameCancelled: boolean }> {
    const played = await this.deps.gameResults.gameResult(sportEventRoundMatchGameId);
    if (played === null || !isMatchDecided(played.game.status)) {
      this.logger.info({ sportEventRoundMatchGameId, status: played?.game.status ?? null }, 'Skipped settling a Game\'s squares contests because the Game is no longer decided');
      return { contestIds: [], gameCancelled: false };
    }
    const contests = await this.deps.contests.findSquaresOnGames([sportEventRoundMatchGameId], CONTEST_SETTLES_FROM);
    return { contestIds: contests.map((contest) => contest.id), gameCancelled: played.game.status === MatchStatus.CANCELLED };
  }

  /**
   * Settles one squares contest on its decided Game (#2691), reading the Game and the contest as
   * they stand when its job runs. A contest already COMPLETED is left as it is: a later
   * correction raises a finding (18.B) for a root admin's Re-settle. Answers whether it completed;
   * run again, it completes nothing more.
   */
  async settleGameContest(input: { contestId: string; sportEventRoundMatchGameId: string; completedAt: Date }): Promise<boolean> {
    const [played, contest] = await Promise.all([
      this.deps.gameResults.gameResult(input.sportEventRoundMatchGameId),
      this.deps.contests.findWithCoverageById(input.contestId),
    ]);
    if (played === null || !isMatchDecided(played.game.status)) return false;
    if (contest === null || contest.contestType !== ContestType.SQUARES || isNotSettled(contest.status)) return false;
    const settled = await this.settleSquaresContest(contest, played, input.completedAt);
    return settled.completed;
  }

  /**
   * Settles a squares contest (#711): each scoring moment's winning box is frozen (design Q3.7),
   * and each entry holding a box is placed by the moments it won, ties shared. A game not played to
   * a result (cancelled), or a grid whose numbers were never drawn, ends the contest Final with no
   * winners and no standings (#743). A drawn game whose result is in but a quarter's score is not
   * stays as it is, so the contest settles once that score is entered, with all four winners. A
   * drawn, played Game whose slot states no periods cannot be scored, and fails (#3941).
   */
  private async settleSquaresContest(
    contest: ContestWithCoverage,
    { match, game }: GameResult,
    completedAt: Date,
  ): Promise<{ standingsUpserted: number; completed: boolean }> {
    const settledAt = this.now();
    const draw = await this.deps.squares.findDraw(contest.id);
    // The Game's periods are its slot's (#2047).
    const periodCount = match.slot.periods?.count;
    // A played, drawn Game whose slot states no periods is a broken setup, not a game with no
    // result (#3941): the settle fails for good with Retry, as the squares context read refuses it.
    if (game.status === MatchStatus.COMPLETED && draw && periodCount === undefined) throw cannotSettle(contest, 'its slot states no periods');
    let standingsUpserted = 0;
    if (game.status === MatchStatus.COMPLETED && draw && periodCount !== undefined) {
      const moments = squaresScoringMoments(game, periodCount);
      if (!hasEverySquaresScoringMoment(moments, periodCount)) {
        this.logger.info({
          contestId: contest.id,
          sportEventId: match.sportEventId,
          sportEventRoundMatchGameId: game.id,
          scoredPeriods: moments.map((moment) => moment.periodNumber),
        }, 'Squares contest waits for every quarter score before settling');
        return { standingsUpserted: 0, completed: false };
      }
      const boxes = await this.deps.squares.findSquares(contest.id);
      const winners = squaresWinners(draw, moments, boxes);
      await this.deps.squares.replaceWinners(contest.id, winners.map((winner) => ({ ...winner, contestId: contest.id, settledAt })));
      const holders = [...new Set(boxes.map((box) => box.contestEntryId))];
      const won = (entryId: string) => winners.filter((winner) => winner.contestEntryId === entryId).length;
      // More boxes won ranks higher; equal counts share the place (the one ranker, #2632).
      const ranked = rankTallies(holders.map((entryId) => ({ entryId, score: won(entryId) })), (left, right) => right.score - left.score);
      const frozen = ranked.map(({ entryId, score, position, displayPosition }) => {
        const boxCount = boxes.filter((box) => box.contestEntryId === entryId).length;
        return {
          contestId: contest.id,
          contestEntryId: entryId,
          position,
          displayPosition,
          // No pick is scored: the closest meaning of a pick count is the boxes held.
          scoredPickCount: boxCount,
          // A box has no result of its own (#3969).
          correctPickCount: null,
          asOf: completedAt,
          settledAt,
          totalScore: score,
          survivor: null,
        };
      });
      // No follow-up job rides this write (#1973): a squares contest's grid is its board, and
      // boards are computed on read (#3089).
      await this.deps.slotStandings.upsertMany(contest.id, [onlyEntrySlotOf(contest)], frozen.map((standing) => ({ ...standing, contestSeasonSlotId: onlyEntrySlotOf(contest), rosterPicks: null })), []);
      await this.deps.standings.upsertMany(contest.id, frozen.map((standing) => ({ ...standing, bracket: null })));
      standingsUpserted = holders.length;
    }
    const completed = await this.complete(contest, completedAt);
    this.logger.info({
      contestId: contest.id,
      sportEventId: match.sportEventId,
      sportEventRoundMatchGameId: game.id,
      gameStatus: game.status,
      drawn: draw !== null,
      standingsUpserted,
      completed,
    }, 'Settled a squares contest');
    return { standingsUpserted, completed };
  }

  /**
   * Settles a bracket contest (#721), which covers its one knockout event, once its last covered
   * slot finishes: each submitted entry's points and place, frozen on its one entry slot and as its
   * contest standing, then the contest is COMPLETED. A bracket whose scoring rule is not knockout
   * round points is refused, as a field contest without a usable rule is (`cannotSettle`).
   */
  private async settleBracketContest(run: ContestSettlementRun): Promise<SlotSettlement> {
    const { contest, reads, settleAt, settledAt, scoredEvent: sportEvent } = run;
    // Its counted slots were completed by hand before any was played in its event: nothing to score.
    if (sportEvent === null) return { ...NOTHING_SETTLED, completed: await this.complete(contest, settleAt) };
    let standings: BracketStandings<ContestEntry>;
    try {
      standings = await loadBracketStandings(reads, contest, sportEvent, (id, slotId) => this.deps.entries.findSubmittedOfSlot(id, slotId));
    } catch (error) {
      if (!(error instanceof BracketScoringUnavailableError)) throw error;
      this.logger.error({ contestId: contest.id, sportEventId: sportEvent.id, reason: error.reason }, 'Skipped bracket contest settlement because it cannot be scored');
      throw cannotSettle(contest, `its bracket scoring cannot be used (${error.reason})`, error);
    }
    const frozen = standings.entries.map((standing) => ({
      contestId: contest.id,
      contestEntryId: standing.entry.id,
      position: standing.position,
      displayPosition: standing.displayPosition,
      // A bracket counts every pick, each scored once decided.
      scoredPickCount: standing.score.decidedPickCount,
      correctPickCount: standing.score.correctPickCount,
      asOf: settleAt,
      settledAt,
      totalScore: standing.score.points,
      survivor: null,
    }));
    const slotsSettled = await this.freezeOnlyEntrySlot(run, sportEvent, frozen);
    await this.deps.predictions.saveSettled({
      contestId: contest.id,
      sportEventRoundMatchIds: standings.eventMatchIds,
      picks: settledPicksOf(standings.picks, standings.entries, (pick) => standings.pickTeams.get(pick.id) ?? null),
    });
    await this.deps.slotStandings.saveSettledSlots(contest.id, [{ contestSeasonSlotId: onlyEntrySlotOf(contest), tiebreakerActual: standings.tiebreakerActual, countedGameCount: standings.gameCount }]);
    // The champion pick is saved from the bracket's links once, beside the entry's standing.
    const championOf = new Map(standings.entries.map((standing) => [standing.entry.id, standing.championPredictionId]));
    await this.deps.standings.upsertMany(contest.id, frozen.map((standing) => {
      const championPredictionId = championOf.get(standing.contestEntryId) ?? null;
      return { ...standing, bracket: championPredictionId === null ? null : { championPredictionId } };
    }));
    const completed = await this.complete(contest, settleAt);
    this.logger.info({ contestId: contest.id, sportEventId: sportEvent.id, entryCount: standings.entries.length, completed }, 'Settled a bracket contest');
    return { slotsSettled, standingsUpserted: standings.entries.length, completed };
  }

  /**
   * Settles a field contest (tiered, budget, random draw, Clutch Card) event by event (#2971), the
   * one path for every such contest: an event is scored when the last slot the contest covers there
   * finishes, each submitted entry ranked by the one function the live leaderboard ranks an event
   * with (#1435), from the final scores, and frozen on the event's first covered slot, where the
   * board reads a settled event. Once every covered slot is finished the frozen event scores are
   * summed into the contest standings and the contest is COMPLETED: places and winners are decided
   * on the total alone. A contest of one event, as most are, freezes it and completes in the same
   * run. With every slot cancelled it completes with no standings and no finishes (#743). A contest
   * whose scoring rule is missing or unusable is refused (`cannotSettle`).
   */
  private async settleFieldContest(run: ContestSettlementRun): Promise<SlotSettlement> {
    const { contest, reads, settleAt, settledAt } = run;
    if (run.allFinished && !run.anyCounted) {
      const completed = await this.complete(contest, settleAt);
      this.logger.info({ contestId: contest.id, completed }, 'Completed a contest whose every covered slot was cancelled, with no standings');
      return { ...NOTHING_SETTLED, completed };
    }
    // The events to freeze now: each with a slot still to settle, and every slot the contest covers
    // there finished. Its standings are frozen once; a retry after a failure part way keeps them.
    const finishedEventIds = [...new Set(run.toSettle.map((slot) => slot.sportEventId))]
      .filter((sportEventId) => contest.coveredSlots.filter((slot) => slot.sportEventId === sportEventId).every((slot) => isSlotStatusSettled(slot.status)));
    if (finishedEventIds.length === 0 && !run.allFinished) return NOTHING_SETTLED;
    // A contest picking players settles on its Games' final box scores (#2670), never on what the
    // last in-play read caught. A Re-settle corrects a settled contest from its stats as they stand.
    if (contest.typeDefinition.picksPlayers && run.resettled === null) {
      const counted = contest.coveredSlots.filter((slot) => isSlotCounted(slot.status)).map((slot) => slot.seasonSlotId);
      const waiting = await this.deps.finalBoxScores.waitingOn(counted);
      if (waiting !== null) {
        this.logger.info({ contestId: contest.id, gamesWaiting: waiting.games, recheckAt: waiting.recheckAt }, 'A contest picking players waits on its Games\' final box scores');
        return { ...NOTHING_SETTLED, waiting };
      }
    }
    const configuration = await loadContestScoringConfiguration(this.deps, contest);
    const countingRule = resolveContestCountingRule(configuration);
    if (!countingRule) {
      this.logger.error({ contestId: contest.id, sportEventIds: finishedEventIds }, 'Skipped contest settlement because contest has no counting rule');
      throw cannotSettle(contest, 'its rules have no counting rule');
    }
    const scoring = resolveContestScoringDefinition(configuration);
    if (!scoring.ok) {
      // Skip rather than guess a direction or settings. Settling with the wrong direction or
      // under rules the commissioner did not set pays the wrong entries, and a payout is hard
      // to undo; a refused settlement is logged at error, fails its job, and is run again from
      // Activity once the configuration carries a rule naming a known definition with valid settings. The
      // leaderboard read refuses the same cases with 400, because nothing is paid.
      this.logger.error({
        contestId: contest.id,
        sportEventIds: finishedEventIds,
        reason: scoring.reason,
      }, 'Skipped contest settlement because its participant scoring rule is missing, names an unknown scoring definition, or carries invalid settings');
      throw cannotSettle(contest, `its participant scoring cannot be used (${scoring.reason})`);
    }
    if (finishedEventIds.length > 0) {
      // The entries and their picks in the events to freeze are read once, however many events.
      const entrySlotId = onlyEntrySlotOf(contest);
      const entries = await this.deps.entries.findSubmittedOfSlot(contest.id, entrySlotId);
      const picks = await loadEventPicks(this.deps, entries.map((entry) => entry.id), finishedEventIds, scoring.rosterPickPool);
      const frozen: Parameters<ContestEntrySlotStandingRepository['upsertMany']>[2][number][] = [];
      const settledSlots: SettledSlot[] = [];
      for (const sportEventId of finishedEventIds) {
        const sportEvent = eventOf(run, { sportEventId });
        const contestSeasonSlotId = firstCoveredSlotOfEvent(contest, sportEventId) ?? entrySlotId;
        const [field, matches] = await Promise.all([loadScoringField(reads, contest, sportEventId), loadScoredMatches(this.deps, sportEvent, scoring.scoring)]);
        const scores = await scoreContestField(reads, { contestId: contest.id, sportEventId, field, matches, event: sportEvent, scoring: scoring.scoring, coverage: scoring.coverage });
        const { rows: rankedEntries, scores: participants, tiebreakerActual } = rankContestEvent({
          field, scores, countingRule, direction: scoring.definition.direction,
          submitted: submittedLeaderboardEntries(entries, { sportEventId, entrySlotId }, picks.inField),
          tiebreaker: configuration?.tiebreaker ?? null,
        });
        const asOf = resolveContestStandingAsOf(participants, settleAt);
        const inField = picks.inField.get(sportEventId);
        const outsideField = picks.outsideField.get(sportEventId);
        frozen.push(...rankedEntries.map((entry) => ({
          contestId: contest.id,
          contestEntryId: entry.entryId,
          contestSeasonSlotId,
          position: entry.position,
          displayPosition: entry.displayPosition,
          scoredPickCount: entry.scoredPickCount,
          // A roster pick is counted or dropped, never right or wrong: its result is its own row (#3970).
          correctPickCount: null,
          asOf,
          settledAt,
          totalScore: entry.score,
          survivor: null,
          rosterPicks: {
            pool: scoring.rosterPickPool,
            picks: settledRosterPicksOf([...picksHeldBy(entry.entryId, inField), ...picksHeldBy(entry.entryId, outsideField)], entry),
          },
        })));
        // A field contest scores no games, so it counts none.
        settledSlots.push({ contestSeasonSlotId, tiebreakerActual, countedGameCount: null });
      }
      // One all-or-none write for the events frozen in this run, with what each sets off (#1973).
      await this.deps.slotStandings.upsertMany(contest.id, settledSlots.map((slot) => slot.contestSeasonSlotId), frozen, finishedEventIds.flatMap((sportEventId) => run.frozenFollowUpsOf(sportEventId)));
      await this.deps.slotStandings.saveSettledSlots(contest.id, settledSlots);
    }
    const slotsSettled = finishedEventIds.length;
    if (!run.allFinished) return { ...NOTHING_SETTLED, slotsSettled };
    const standingsUpserted = await this.settleContestTotals(contest, scoring.definition.direction, { settleAt, settledAt });
    const completed = await this.complete(contest, settleAt);
    return { slotsSettled, standingsUpserted, completed };
  }

  /**
   * Freezes a contest picked once on its one entry slot, unless its standings there are already
   * frozen (a retry after a failure part way keeps them). The single writer of
   * ContestEntrySlotStanding for it: one all-or-none write. Such a contest picks games, so its
   * rows hold no roster picks. Answers how many slots it froze.
   */
  private async freezeOnlyEntrySlot(
    run: ContestSettlementRun,
    sportEvent: SportEvent,
    frozen: readonly Omit<Parameters<ContestEntrySlotStandingRepository['upsertMany']>[2][number], 'contestSeasonSlotId' | 'rosterPicks'>[],
  ): Promise<number> {
    if (run.toSettle.length === 0) return 0;
    const contestSeasonSlotId = onlyEntrySlotOf(run.contest);
    await this.deps.slotStandings.upsertMany(run.contest.id, [contestSeasonSlotId], frozen.map((standing) => ({ ...standing, contestSeasonSlotId, rosterPicks: null })), run.frozenFollowUpsOf(sportEvent.id));
    return 1;
  }

  /**
   * Settles the finished weeks of a pick'em contest (#717): each covered slot is a week (18.A0),
   * and each submitted entry's points and place for it are frozen on that slot when it COMPLETES,
   * where place 1 is the week's winner. A week settles once: a result corrected after it changes
   * nothing. A cancelled week counts for nothing (#743). Once every week is finished, the season
   * totals are summed and ranked into contest standings and the contest is COMPLETED. A contest
   * whose rules are not pick'em rules is refused (`cannotSettle`).
   */
  private async settlePickEmWeeks(run: ContestSettlementRun): Promise<SlotSettlement> {
    const { contest, reads, settleAt, settledAt } = run;
    let scoring: PickEmScoring;
    try {
      scoring = await loadPickEmScoring(this.deps, contest.id);
    } catch (error) {
      if (!(error instanceof PickEmRulesMissingError)) throw error;
      this.logger.error({ contestId: contest.id }, 'Skipped pick\'em settlement because the contest carries no pick\'em rules');
      throw cannotSettle(contest, 'it carries no pick\'em rules', error);
    }
    const weekMatchIds: string[] = [];
    const picks: SettledPicksWrite['picks'][number][] = [];
    const settledSlots: SettledSlot[] = [];
    const [entries, polls] = run.toSettle.length === 0 ? [[], new Map<string, never>()] : await Promise.all([
      this.deps.entries.findSubmitted(contest.id),
      loadPickEmPolls(this.deps, scoring, [...new Set(run.toSettle.map((slot) => slot.sportEventId))]),
    ]);
    for (const slot of run.toSettle) {
      const week = await loadPickEmWeekStandings(reads, { typeDefinition: contest.typeDefinition, slot, sportEventId: eventOf(run, slot).id, scoring, entries, polls });
      // poolmaster-allow-query-in-loop: each finished week's standings are their own all-or-none write
      await this.deps.slotStandings.upsertMany(contest.id, [slot.contestSeasonSlotId], week.entries.map((standing) => ({
        contestId: contest.id,
        contestEntryId: standing.entry.id,
        contestSeasonSlotId: slot.contestSeasonSlotId,
        position: standing.position,
        displayPosition: standing.displayPosition,
        // Every pick of the week counts, each scored once decided.
        scoredPickCount: standing.score.decidedPickCount,
        correctPickCount: standing.score.correctPickCount,
        asOf: settleAt,
        settledAt,
        totalScore: standing.score.points,
        survivor: null,
        rosterPicks: null,
      })), run.frozenFollowUpsOf(slot.sportEventId));
      weekMatchIds.push(...week.weekMatches.map((match) => match.id));
      // A pick'em pick names its team.
      picks.push(...settledPicksOf(week.picks, week.entries, (pick) => pick.sportEventParticipantId));
      settledSlots.push({ contestSeasonSlotId: slot.contestSeasonSlotId, tiebreakerActual: week.tiebreakerActual, countedGameCount: week.gameCount });
      this.logger.info({ contestId: contest.id, contestSeasonSlotId: slot.contestSeasonSlotId, entryCount: week.entries.length }, 'Settled one week of a pick\'em contest');
    }
    // The weeks' picks and slot values, saved once for every week this run settled (#3969).
    await this.deps.predictions.saveSettled({ contestId: contest.id, sportEventRoundMatchIds: weekMatchIds, picks });
    await this.deps.slotStandings.saveSettledSlots(contest.id, settledSlots);
    const slotsSettled = run.toSettle.length;
    if (!run.allFinished) return { ...NOTHING_SETTLED, slotsSettled };
    const standingsUpserted = await this.settleContestTotals(contest, 'HIGHER_IS_BETTER', { settleAt, settledAt });
    const completed = await this.complete(contest, settleAt);
    this.logger.info({ contestId: contest.id, standingsUpserted, completed }, 'Settled a pick\'em contest\'s season after its last week');
    return { slotsSettled, standingsUpserted, completed };
  }

  /**
   * Settles the finished weeks of a survivor contest (#719): each covered slot is a week (18.A0, a
   * playoff's rounds included, #785), and each entry still in coming into it is frozen on that slot
   * when it COMPLETES, with 1 when it survived the week and 0 when it went out, survivors first.
   * Entries out before the week have no standing for it, and a cancelled week counts for nothing
   * (#743). A week settles once, unless a week before it changes what it saved: one settled or
   * re-settled after it, or one cancelled after it settled (#4052). Once a week leaves one entry in, or none
   * (#4625, `survivorSeasonEnd`), or every week is finished, the contest standings are ranked from
   * the season's run, as the live board ranks it (entries still in first, then lives left (#1754),
   * then weeks survived, entries out in the same week sharing a place), and the contest is
   * COMPLETED, with the week it ended on saved where weeks were left to play. A week settled again
   * after that writes the places again over the weeks played, and never changes the week it ended on.
   */
  private async settleSurvivorWeeks(run: ContestSettlementRun): Promise<SlotSettlement> {
    const { contest, reads, settleAt, settledAt } = run;
    const lives = survivorLivesOf(await reads.configurations.findRulesByContest(contest.id));
    const toSettle = new Set(run.toSettle.map((slot) => slot.contestSeasonSlotId));
    const slotIds = contest.coveredSlots.map((slot) => slot.contestSeasonSlotId);
    const isFrozen = (slotId: string) => run.frozen.has(slotId);
    // A week cancelled before a frozen one may have undone what that one saved.
    const firstCancelled = contest.coveredSlots.findIndex((slot) => slot.status === SeasonSlotStatus.CANCELLED);
    const cancelledBeforeFrozen = firstCancelled >= 0 && slotIds.slice(firstCancelled).some(isFrozen);
    if (toSettle.size === 0 && !run.allFinished && !cancelledBeforeFrozen) return NOTHING_SETTLED;
    // A week's outcome depends on the weeks before it: a corrected week, or a week settled after a
    // later one (a postponed game played late), can put an entry out (or back in) for every later
    // week, so each later frozen week is frozen again too, and its saved rows follow the run. The
    // frozen weeks before the earliest one settled here are read as they were saved (#4052).
    const found = slotIds.findIndex((slotId) => toSettle.has(slotId));
    const earliest = found < 0 ? slotIds.length : found;
    const entries = await this.deps.entries.findSubmitted(contest.id);
    const seasonSettledFrom = (from: number, of: ContestWithCoverage = contest) => loadSurvivorSeason(reads, of, entries, settleAt, lives, openWeekShapes(reads.eventGames), new Set(slotIds.slice(0, from).filter(isFrozen)));
    let settledFrom = earliest;
    let season = await seasonSettledFrom(settledFrom);
    // A week cancelled after a later one settled brings back an entry it had put out, or gives back
    // a life (#4052): the weeks are settled again from the first whose saved result no longer holds.
    const undone = new Set(season.entries.map(({ run: entryRun }) => entryRun.settleAgainFromSlotId));
    const firstUndone = slotIds.findIndex((slotId) => undone.has(slotId));
    if (firstUndone >= 0 && firstUndone < earliest) {
      settledFrom = firstUndone;
      season = await seasonSettledFrom(settledFrom);
    }
    for (const slotId of slotIds.slice(settledFrom).filter(isFrozen)) toSettle.add(slotId);
    if (toSettle.size === 0 && !run.allFinished) return NOTHING_SETTLED;
    const endedEarlyOnSlotId = await this.survivorEndOf(run, toSettle, season, lives);
    if (endedEarlyOnSlotId !== null) {
      // The season is the weeks up to that one: a later week already under way is none of it.
      const played = slotsPlayed(markSlotsAfterEnd(contest.coveredSlots, endedEarlyOnSlotId));
      const playedIds = new Set(played.map((slot) => slot.contestSeasonSlotId));
      for (const slotId of toSettle) if (!playedIds.has(slotId)) toSettle.delete(slotId);
      season = await seasonSettledFrom(settledFrom, { ...contest, coveredSlots: played });
    }
    let slotsSettled = 0;
    const weekMatchIds: string[] = [];
    const picks: SettledPicksWrite['picks'][number][] = [];
    const settledSlots: SettledSlot[] = [];
    for (const [index, week] of season.weeks.entries()) {
      if (!toSettle.has(week.contestSeasonSlotId)) continue;
      const decided = season.entries.flatMap(({ entry, run: entryRun, picks: entryPicks }) => {
        const result = entryRun.weeks[index];
        const outcome = result?.outcome ?? null;
        if (result === undefined || result.cause === null || !isDecidedSurvivorWeek(outcome)) return [];
        return [{
          entry,
          survived: outcome === SurvivorWeekOutcome.SURVIVED ? 1 : 0,
          week: { outcome, cause: result.cause, livesLost: result.livesLost },
          pick: entryPicks.get(week.contestSeasonSlotId) ?? null,
          pickResult: result.pickResult === null ? null : settledPickResultOf(result.pickResult),
        }];
      });
      // Surviving the week ranks above losing it; entries alike share the place (#2632).
      const ranked = rankTallies(decided, (left, right) => right.survived - left.survived);
      // poolmaster-allow-query-in-loop: each finished week's standings are their own all-or-none write
      await this.deps.slotStandings.upsertMany(contest.id, [week.contestSeasonSlotId], ranked.map(({ entry, survived, week: settledWeek, pickResult, position, displayPosition }) => ({
        contestId: contest.id,
        contestEntryId: entry.id,
        contestSeasonSlotId: week.contestSeasonSlotId,
        position,
        displayPosition,
        // One pick a week, decided once its game is played.
        scoredPickCount: 1,
        correctPickCount: pickResult === PickOutcome.CORRECT ? 1 : 0,
        asOf: settleAt,
        settledAt,
        totalScore: survived,
        survivor: settledWeek,
        rosterPicks: null,
      })), run.frozenFollowUpsOf(week.event.id));
      weekMatchIds.push(...week.games.map((game) => game.id));
      // Survivor gives a pick no points: its result alone is saved.
      picks.push(...decided.flatMap(({ pick, pickResult }) => (pick === null || pickResult === null ? [] : [{ predictionId: pick.id, settled: { result: pickResult, points: null, sportEventParticipantId: pick.sportEventParticipantId } }])));
      // Survivor has no tiebreaker; its week counted the games a pick could be made on.
      settledSlots.push({ contestSeasonSlotId: week.contestSeasonSlotId, tiebreakerActual: null, countedGameCount: week.games.filter((game) => game.status !== MatchStatus.CANCELLED).length });
      slotsSettled += 1;
      const survivorCount = decided.filter(({ survived }) => survived === 1).length;
      this.logger.info({ contestId: contest.id, contestSeasonSlotId: week.contestSeasonSlotId, entryCount: decided.length, survivorCount }, 'Settled one week of a survivor contest');
    }
    // The settled weeks' picks and slot values, saved once for every week this run settled (#3969).
    await this.deps.predictions.saveSettled({ contestId: contest.id, sportEventRoundMatchIds: weekMatchIds, picks });
    await this.deps.slotStandings.saveSettledSlots(contest.id, settledSlots);
    if (!run.allFinished && endedEarlyOnSlotId === null) return { ...NOTHING_SETTLED, slotsSettled };
    // Ranked from the season's run, as the live board is, not from the weekly snapshots: a week
    // settled before an earlier week's result was in froze an entry the run later puts out.
    const standingsUpserted = await this.writeContestTotals(contest, season.entries.map(({ entry, run: entryRun, position, displayPosition }) => ({
      entryId: entry.id,
      position,
      displayPosition,
      score: entryRun.weeksSurvived,
      scoredPickCount: entryRun.weeks.filter(({ outcome }) => isDecidedSurvivorWeek(outcome)).length,
      correctPickCount: entryRun.weeks.filter(({ outcome, pickResult }) => isDecidedSurvivorWeek(outcome) && pickResult === PickOutcome.CORRECT).length,
      survivor: { weeksSurvived: entryRun.weeksSurvived, outContestSeasonSlotId: entryRun.eliminatedInSlotId },
      bracket: null,
    })), settleAt, settledAt);
    const completed = await this.complete(contest, settleAt, endedEarlyOnSlotId);
    this.logger.info({ contestId: contest.id, standingsUpserted, completed, endedEarlyOnSlotId }, 'Settled a survivor contest\'s season once it was over');
    return { slotsSettled, standingsUpserted, completed };
  }

  /**
   * The covered slot this settle ends a survivor contest on before its last (#4625,
   * `survivorSeasonEnd`); null when it plays on, when it runs to its last week, and for a contest
   * already completed, whose end never changes. The entries that never submitted a week are counted
   * only where one may still have a life, and only once the season would otherwise be over.
   */
  private async survivorEndOf(
    { contest, frozen }: Pick<ContestSettlementRun, 'contest' | 'frozen'>,
    settling: ReadonlySet<string>,
    season: { entries: readonly { run: SurvivorRun }[] },
    lives: number,
  ): Promise<string | null> {
    if (contest.status === ContestStatus.COMPLETED) return null;
    const slots = contest.coveredSlots.map(({ contestSeasonSlotId, status, sportEventId }): SurvivorSeasonSlot => {
      if (settling.has(contestSeasonSlotId) || (frozen.has(contestSeasonSlotId) && isSlotCounted(status))) return { contestSeasonSlotId, state: 'DECIDED' };
      // A slot completed by hand before the feed placed it in an event had no games, as a cancelled one.
      return { contestSeasonSlotId, state: isSlotStatusSettled(status) && (!isSlotCounted(status) || sportEventId === null) ? 'SKIPPED' : 'OPEN' };
    });
    const settledThroughSlotId = contest.coveredSlots.filter((slot) => frozen.has(slot.contestSeasonSlotId) && isSlotCounted(slot.status)).at(-1)?.contestSeasonSlotId ?? null;
    const runs = season.entries.map(({ run }) => run);
    const endWith = (neverSubmitted: number) => survivorSeasonEnd(slots, runs, { lives, neverSubmitted, settledThroughSlotId });
    const end = endWith(0);
    if (end === null || lives === 1) return end;
    return endWith(await this.deps.entries.countNeverSubmitted(contest.id));
  }

  /**
   * The reads of one settlement, shared by its slots (#1199). Settlement writes standings and
   * contest statuses, never the events or fields these hold.
   */
  private sharedReads(sportEvents: readonly SportEvent[]): SettlementReads {
    return {
      ...this.deps,
      sportEvents: readEventsOnce(this.deps.sportEvents, sportEvents),
      eventField: {
        scoringField: readOncePerKey((id) => this.deps.eventField.scoringField(id)),
        scoringPlayers: readOncePerKey((id) => this.deps.eventField.scoringPlayers(id)),
        bracketTeams: readOncePerKey((id) => this.deps.eventField.bracketTeams(id)),
      },
    };
  }

  /**
   * Completes a contest whose places are frozen. Its league championship finishes (#863) are
   * written first, so a failure there leaves the contest unsettled, to be settled again, rather
   * than final with no finishes.
   */
  /**
   * Completes the contest at the moment its last slot finished: its end and `Contest.settledAt`,
   * which the championship and history order contests by, so a settle that runs late or a
   * Re-settle never reorders them. Its standings carry when the settle ran (#2690).
   * `endedEarlyOnSlotId` is the covered slot it ended on with slots left to play (#4625), saved with
   * the move; null for a contest that ran its whole coverage.
   */
  private async complete(contest: ContestWithCoverage, finishedAt: Date, endedEarlyOnSlotId: string | null = null): Promise<boolean> {
    const places = await readFinalPlaces(this.deps, contest.id);
    const ranked = places.flatMap(({ squadId, position }) => (position === null ? [] : [{ squadId, position }]));
    await this.deps.championship.recordContestFinishes(contest, ranked);
    // Only a re-settle (18.B) reaches a contest already final: its finishes were written again, and
    // it stays COMPLETED, its final results told once.
    if (contest.status === ContestStatus.COMPLETED) return false;
    // Its handler tells the league F1 or F2, the final results, by a job written with the move.
    return this.contestLifecycle.transition(contest.id, {
      from: CONTEST_SETTLES_FROM,
      to: ContestStatus.COMPLETED,
      endsAt: finishedAt,
      settledAt: finishedAt,
      ...(endedEarlyOnSlotId !== null && { endedEarlyOnContestSeasonSlotId: endedEarlyOnSlotId }),
    });
  }

  /**
   * The contest's settled total (#713): each entry's frozen slot results totalled and ranked. Over
   * several slots the total is the one grouped read a running board shows (#4098,
   * `sumByEntryOfContest`), so the final total is the running total of its last settle. In a
   * one-slot contest the total is that slot's standing, ranked by the slot's own places. Answers
   * how many standings it wrote.
   */
  private async settleContestTotals(
    contest: ContestWithCoverage,
    direction: Parameters<typeof rankContestTotals>[2],
    { settleAt, settledAt }: { settleAt: Date; settledAt: Date },
  ): Promise<number> {
    const [entries, { slotTotals, places }] = await Promise.all([
      this.deps.entries.findNamesByContest(contest.id),
      this.readSlotTotals(contest),
    ]);
    const totalsByEntry = new Map(slotTotals.map((total) => [total.contestEntryId, total]));
    const totals = rankContestTotals(
      entries.filter((entry) => totalsByEntry.has(entry.id)),
      slotTotals.map((total) => ({ entryId: total.contestEntryId, score: total.totalScore, scoredPickCount: total.scoredPickCount })),
      direction,
      places,
    );
    const asOf = slotTotals
      .map((total) => total.asOf)
      .filter((value): value is Date => value !== null)
      .sort((left, right) => right.getTime() - left.getTime())
      .at(0) ?? settleAt;
    return this.writeContestTotals(
      contest,
      // An entry's correct picks over the contest are its slots' summed; null where no slot counts any (#3969).
      totals.map((total) => ({ ...total, correctPickCount: totalsByEntry.get(total.entryId)?.correctPickCount ?? null, survivor: null, bracket: null })),
      asOf,
      settledAt,
    );
  }

  /**
   * Each entry's settled slot results as one total, and the places tied totals keep: over several
   * slots the grouped sum, with tied totals sharing their place; over one slot that slot's rows,
   * each already the entry's total, with the slot's places (#368).
   */
  private async readSlotTotals(contest: ContestWithCoverage): Promise<{ slotTotals: readonly ContestEntrySlotTotal[]; places: ReturnType<typeof oneSlotPlaces> }> {
    if (contest.coveredSlots.length > 1) {
      return { slotTotals: await this.deps.slotStandings.sumByEntryOfContest(contest.id, contest.coveredSlots.map((slot) => slot.contestSeasonSlotId)), places: null };
    }
    const slotStandings = await this.deps.slotStandings.findByContest(contest.id);
    return {
      slotTotals: slotStandings.map(({ contestEntryId, totalScore, scoredPickCount, correctPickCount, asOf }) => ({ contestEntryId, totalScore, scoredPickCount, correctPickCount, asOf })),
      places: oneSlotPlaces(contest, slotStandings.map((standing) => ({ entryId: standing.contestEntryId, position: standing.position }))),
    };
  }

  /** Writes the contest's ranked totals: the one writer of ContestEntryStanding. Answers how many it wrote. */
  private async writeContestTotals(
    contest: ContestRow,
    totals: readonly (Pick<ContestEntryTotal, 'entryId' | 'position' | 'displayPosition' | 'score' | 'scoredPickCount'> & Pick<ContestEntryStandingWrite, 'correctPickCount' | 'survivor' | 'bracket'>)[],
    asOf: Date,
    settledAt: Date,
  ): Promise<number> {
    await this.deps.standings.upsertMany(contest.id, totals.map((total) => ({
      contestId: contest.id,
      contestEntryId: total.entryId,
      position: total.position,
      displayPosition: total.displayPosition,
      scoredPickCount: total.scoredPickCount,
      correctPickCount: total.correctPickCount,
      asOf,
      settledAt,
      totalScore: total.score,
      survivor: total.survivor,
      bracket: total.bracket,
    })));
    return totals.length;
  }
}

function resolveContestStandingAsOf(
  participants: ParticipantScore[],
  fallback: Date,
): Date {
  const latest = participants
    .map((participant) => participant.asOf)
    .filter((asOf): asOf is Date => asOf !== null)
    .sort((left, right) => right.getTime() - left.getTime())
    .at(0);
  return latest ?? fallback;
}

/**
 * The covered slot a finished slot's standings are frozen on (#2016, 18.A0): the slot itself in a
 * contest picked slot by slot, else the first slot the contest covers in the slot's event, where
 * an event's standings are kept (#2971). In a contest of one event that is its one entry slot.
 */
function frozenSlotOf(contest: ContestWithCoverage, slot: Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'sportEventId'>): string {
  if (contest.typeDefinition.picksSlotBySlot || slot.sportEventId === null) return slot.contestSeasonSlotId;
  return firstCoveredSlotOfEvent(contest, slot.sportEventId) ?? slot.contestSeasonSlotId;
}

/** The one entry slot of a contest picked once, where its settled standings are kept (#2016). */
function onlyEntrySlotOf(contest: ContestWithCoverage): string {
  const slot = entryOnlySlotOf(contest);
  if (slot === null) throw new Error(`Contest ${contest.id} has no one entry slot to keep its settled standings on`);
  return slot;
}

/**
 * The settled result, points and team of each of the entries' picks their scores decided (#3969):
 * a pick still pending, or one the score left out (voided, or on a game the contest does not
 * count), gets none, and its saved result is cleared. `teamOf` is the team the pick stands for
 * now; a pick standing for no team (a seat never filled) decides nothing.
 */
function settledPicksOf<P extends Pick<ContestEntryRoundMatchPrediction, 'id' | 'contestEntryId' | 'sportEventRoundMatchId'>>(
  predictions: readonly P[],
  standings: readonly { entry: { id: string }; score: Pick<BracketScore, 'picks'> }[],
  teamOf: (prediction: P) => string | null,
): SettledPicksWrite['picks'][number][] {
  const scoreOf = new Map(standings.map((standing) => [standing.entry.id, standing.score]));
  return predictions.flatMap((prediction) => {
    const scored = scoreOf.get(prediction.contestEntryId)?.picks.get(prediction.sportEventRoundMatchId);
    const result = scored === undefined ? null : settledPickResultOf(scored.outcome);
    const team = teamOf(prediction);
    return scored === undefined || result === null || team === null ? [] : [{ predictionId: prediction.id, settled: { result, points: scored.points, sportEventParticipantId: team } }];
  });
}

/**
 * The settled result of each roster pick an entry holds in an event (#3970), from the standing the
 * event was ranked with: COUNTED or DROPPED at the value it was scored at, and NOT_SCORED for a
 * pick with no score there, a Season team with no row in the event's field among them. Every pick
 * held gets one, so a settled event leaves none without a result.
 */
function settledRosterPicksOf(held: readonly { id: string }[], standing: Pick<ContestEntryStandingRow, 'picks'>): SettledRosterPicks['picks'] {
  const scoredById = new Map(standing.picks.map((pick) => [pick.pickId, pick]));
  return held.map(({ id: pickId }) => {
    const scored = scoredById.get(pickId);
    const scoredValue = scored?.participant.score ?? null;
    if (scored === undefined || scoredValue === null) return { pickId, result: RosterPickResult.NOT_SCORED, scoredValue: null };
    return { pickId, result: scored.isCounting ? RosterPickResult.COUNTED : RosterPickResult.DROPPED, scoredValue };
  });
}

/** The picks an entry holds among an event's, by entry; none when it holds none there. */
function picksHeldBy(entryId: string, byEntry: ReadonlyMap<string, readonly { id: string }[]> | undefined): readonly { id: string }[] {
  return byEntry?.get(entryId) ?? [];
}

/** The event a covered slot of the run's contest is played in, read once for the run. */
function eventOf(run: Pick<ContestSettlementRun, 'contest' | 'eventsById'>, slot: Pick<PlayedSlot, 'sportEventId'>): SportEvent {
  const event = run.eventsById.get(slot.sportEventId);
  if (!event) throw new Error(`Contest ${run.contest.id} covers a slot of event ${slot.sportEventId}, which was not found`);
  return event;
}

