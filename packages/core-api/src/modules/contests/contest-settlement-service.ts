import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestEntrySlotStandingRepository,
  ContestEntryStandingRepository,
  ContestRepository,
  ContestSquaresRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import {
  ContestStatus,
  MatchStatus,
  type BackgroundJobRequest,
  ContestType,
  SportEventStatus,
  SurvivorWeekOutcome,
  survivorLivesOf,
  hasEverySquaresScoringMoment,
  squaresScoringMoments,
  squaresWinners,
  type Contest,
  type SportEvent,
  isSportEventStatusFinished,
  firstCoveredSlotOfEvent,
  picksSlotBySlot,
} from '@poolmaster/shared/domain';
import { loadPickEmScoring, loadPickEmWeekStandings, PickEmRulesMissingError } from './pick-em-standings';
import type { GamePickScoring } from '../scoring-families/head-to-head/game-picks';
import { loadSurvivorSeason, type SurvivorStandingsReadDeps } from './survivor-standings';
import {
  BracketScoringUnavailableError,
  loadBracketStandings,
  type BracketStandingsReadDeps,
} from './bracket-standings';
import {
  rankContestTotals,
  type ContestEntryTotal,
  resolveContestCountingRule,
  resolveContestScoringDefinition,
  type ParticipantScore,
} from './contest-leaderboard-calculator';
import {
  loadContestLeaderboardEntries,
  loadContestScoringConfiguration,
  loadEventField,
  rankContestEvent,
} from './contest-leaderboard-reads';
import { readEventMatchesOnce, readEventsOnce, readOncePerKey } from '../events/event-reads';
import type { ChampionshipService } from '../championship/service';
import { readFinalStandings } from './final-standings';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { ContestLifecycle } from './contest-lifecycle';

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
 * What settlement never touches: a contest already settled, and a DRAFT. A draft
 * leaves only by being opened or deleted (#117), so completing one would publish a contest
 * nobody could enter to the league as finished. Its event starting leaves it a draft too.
 */
const NOT_SETTLED: readonly ContestStatus[] = [ContestStatus.COMPLETED, ContestStatus.DRAFT];

/** Every status settlement may complete a contest from. */
const SETTLEABLE = Object.values(ContestStatus).filter((status) => !NOT_SETTLED.includes(status));

/*
 * A CANCELLED event counts as settled with no result for anyone (#743): it writes no standings
 * and adds nothing to any total, so a contest whose events are each completed or cancelled
 * (`isSportEventStatusFinished`) settles on the completed ones. A contest whose every event is
 * cancelled completes with no standings.
 */

export interface ContestSettlementSummary {
  sportEventId: string;
  contestsSettled: number;
  contestsCompleted: number;
  standingsUpserted: number;
}

export interface ContestSettlementDeps extends BracketStandingsReadDeps {
  predictions: BracketStandingsReadDeps['predictions'] & SurvivorStandingsReadDeps['predictions'];
  matches: BracketStandingsReadDeps['matches'] & SurvivorStandingsReadDeps['matches'];
  sportEvents: SportEventRepository;
  contests: ContestRepository;
  standings: ContestEntryStandingRepository;
  slotStandings: ContestEntrySlotStandingRepository;
  squares: Pick<ContestSquaresRepository, 'findSquares' | 'findDraw' | 'replaceWinners'>;
  championship: Pick<ChampionshipService, 'recordContest'>;
  /**
   * What follows settlement's writes: a contest's completion queues its final results email job
   * and its boards' rebuild (#845 F1, F2, #1387, #1949, #1973), and an event's frozen standings
   * the rebuild of its boards (#1435, #1973), each written with its write.
   */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
  logger?: LifecycleLogger;
}

/**
 * The reads a settlement fan-out shares across its contests (#1199): the events, their matches
 * and fields, each read once however many contests are on the event.
 */
/** A survivor week whose game is decided for the entry: survived, a life lost (#1754), or out. */
function isDecidedSurvivorWeek(outcome: SurvivorWeekOutcome | null): boolean {
  return outcome === SurvivorWeekOutcome.SURVIVED || outcome === SurvivorWeekOutcome.LIFE_LOST || outcome === SurvivorWeekOutcome.ELIMINATED;
}

type SettlementReads = Omit<ContestSettlementDeps, 'sportEvents'> & {
  sportEvents: Pick<SportEventRepository, 'findByIds'>;
};

/**
 * Settles contests and writes their entry standings; the one writer of a contest's final standings.
 */
export class ContestSettlementService {
  private readonly logger: LifecycleLogger;
  /** The one writer of a contest's status (#1949). */
  private readonly contestLifecycle: ContestLifecycle;

  constructor(private readonly deps: ContestSettlementDeps) {
    this.logger = deps.logger ?? createNoopLogger();
    this.contestLifecycle = new ContestLifecycle(deps.contests, deps.domainEvents);
  }

  /**
   * Settles the contests of a finished event: one that completed, or one that was cancelled.
   * `sportEvent` is the event as the caller has just written it, when it has, so it is not read again.
   */
  async settleFinishedSportEvent(
    sportEventId: string,
    input?: { completedAt?: Date; sportEvent?: SportEvent },
  ): Promise<ContestSettlementSummary> {
    const sportEvent = input?.sportEvent?.id === sportEventId ? input.sportEvent : await this.deps.sportEvents.findById(sportEventId);
    if (!sportEvent || !isSportEventStatusFinished(sportEvent.status)) {
      return {
        sportEventId,
        contestsSettled: 0,
        contestsCompleted: 0,
        standingsUpserted: 0,
      };
    }

    const completedAt = input?.completedAt ?? sportEvent.endDate ?? sportEvent.startDate;
    const cancelled = sportEvent.status === SportEventStatus.CANCELLED;
    const reads = this.sharedReads(sportEvent);
    // A COMPLETED contest is already settled: its standing is the frozen result, and re-running
    // settlement (the event re-sent as COMPLETED, or a late score correction) must not rewrite
    // it. Only a contest moved back out of COMPLETED would be settled again, and no route does
    // that today: the reopen endpoint, which nothing called, was deleted. In a contest of several
    // events (#713) each event's standings freeze the same way when that event settles, and the
    // contest itself settles when its last event does.
    const contests = await this.deps.contests.findBySportEvent(sportEventId, {
      excludeStatuses: NOT_SETTLED,
    });

    // A contest picked slot by slot keeps each week's standings on its own covered slot (18.A0);
    // any other keeps the event's on the event's first covered slot, until settlement works slot
    // by slot (18.A). A slot whose standings are already frozen keeps them: read for all at once.
    const settledSlots = await this.deps.slotStandings.findSlotsSettled(contests.flatMap((contest) => standingSlotsOf(contest, sportEventId)
      .map((contestSeasonSlotId) => ({ contestId: contest.id, contestSeasonSlotId }))));
    const settledForEvent = new Set(contests.filter((contest) => settledSlots.has(standingSlotOf(contest, sportEventId))).map((contest) => contest.id));

    // The event's frozen standings are what its contests' boards show, so every standings write
    // carries the boards' rebuild (#1973). Its dedupe key keeps one waiting, however many contests
    // settle; the next write after the runner claims it queues one more.
    const rebuild = await this.deps.domainEvents.collect({ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId });

    let standingsUpserted = 0;
    let contestsCompleted = 0;
    let contestsSettled = 0;
    for (const contest of contests) {
      if (contest.contestType === ContestType.BRACKET) {
        const settled = await this.settleBracketContest(reads, contest, sportEvent, completedAt, rebuild.jobs);
        if (settled) {
          contestsSettled++;
          standingsUpserted += settled.standingsUpserted;
          if (settled.completed) contestsCompleted++;
        }
        continue;
      }
      if (contest.contestType === ContestType.SURVIVOR) {
        const settled = await this.settleSurvivorWeek(reads, contest, sportEvent, completedAt, settledSlots, rebuild.jobs);
        contestsSettled++;
        standingsUpserted += settled.standingsUpserted;
        if (settled.completed) contestsCompleted++;
        continue;
      }
      if (contest.contestType === ContestType.SQUARES) {
        // Its game normally settles it first (`settleFinishedGame`); an event finished without
        // that game's result leaves it Final with no scores.
        const settled = await this.settleSquaresContest(reads, contest, sportEvent, completedAt);
        contestsSettled++;
        standingsUpserted += settled.standingsUpserted;
        if (settled.completed) contestsCompleted++;
        continue;
      }
      if (contest.contestType === ContestType.PICK_EM) {
        const settled = await this.settlePickEmWeek(reads, contest, sportEvent, completedAt, settledSlots, rebuild.jobs);
        if (settled) {
          contestsSettled++;
          standingsUpserted += settled.standingsUpserted;
          if (settled.completed) contestsCompleted++;
        }
        continue;
      }
      const configuration = await loadContestScoringConfiguration(this.deps, contest);
      const countingRule = resolveContestCountingRule(configuration);
      if (!countingRule) {
        this.logger.error({
          contestId: contest.id,
          sportEventId,
        }, 'Skipped contest settlement because contest has no counting rule');
        continue;
      }
      const scoring = resolveContestScoringDefinition(configuration);
      if (!scoring.ok) {
        // Skip rather than guess a direction or settings. Settling with the wrong direction or
        // under rules the commissioner did not set pays the wrong entries, and a payout is hard
        // to undo; a skipped settlement is logged at error and can be run again once the
        // configuration carries a rule naming a known definition with valid settings. The
        // leaderboard read refuses the same cases with 400, because nothing is paid.
        this.logger.error({
          contestId: contest.id,
          sportEventId,
          reason: scoring.reason,
        }, 'Skipped contest settlement because its participant scoring rule is missing, names an unknown scoring definition, or carries invalid settings');
        continue;
      }
      const scoringDefinition = scoring.definition;
      // The field is the event's, read once however many contests score it (the shared reads
      // remember it), and only when one does: a bracket, survivor, squares or pick'em contest
      // never reads it. A cancelled event is never scored, whatever scores it holds.
      const field = cancelled ? [] : await loadEventField(reads, sportEventId);
      if (!cancelled && !settledForEvent.has(contest.id)) {
        const entries = await loadContestLeaderboardEntries(this.deps, contest, sportEventId);
        // Ranked by the one function the live leaderboard ranks an event with (#1435), from the
        // final scores: the standings frozen here are the board members saw as the event ended.
        const { rows: rankedEntries, scores: participants } = rankContestEvent({
          field, event: sportEvent, scoring: scoring.scoring, coverage: scoring.coverage, countingRule, direction: scoringDefinition.direction, submitted: entries,
        });
        const asOf = resolveContestStandingAsOf(participants, completedAt);
        // The single writer of ContestEntrySlotStanding: one transaction per contest settled.
        // poolmaster-allow-query-in-loop: one write per contest on the event, each its own all-or-none standings (#1172)
        await this.deps.slotStandings.upsertMany(contest.id, rankedEntries.map((entry) => ({
          contestId: contest.id,
          contestEntryId: entry.entryId,
          contestSeasonSlotId: standingSlotOf(contest, sportEventId),
          position: entry.position,
          displayPosition: entry.displayPosition,
          scoredPickCount: entry.scoredPickCount,
          asOf,
          settledAt: completedAt,
          totalScore: entry.score,
        })), rebuild.jobs);
      }
      contestsSettled++;

      if (!(await this.allEventsFinished(reads, contest))) {
        this.logger.info({
          contestId: contest.id,
          sportEventId,
        }, 'Settled one event of a contest whose other events are still to finish');
        continue;
      }
      standingsUpserted += await this.settleContestTotals(contest, scoringDefinition.direction, completedAt);

      const completed = await this.complete(contest, completedAt);
      if (completed) {
        contestsCompleted++;
      }
    }

    // The standings writes have committed: wake the runner for the rebuild they carried.
    if (contestsSettled > 0) rebuild.queued();

    this.logger.info({
      sportEventId,
      sportEventName: sportEvent.name,
      contestsSettled,
      contestsCompleted,
      standingsUpserted,
      cancelled,
    }, 'Contest settlement completed from finished sport event');

    return {
      sportEventId,
      contestsSettled,
      contestsCompleted,
      standingsUpserted,
    };
  }

  /**
   * Settles the squares contests played on one game (#711) once the game is decided: its result is
   * in, or it was cancelled. They settle with their game, not with its event, which may run on for
   * weeks (the Super Bowl is the last game of the NFL playoffs). It runs in the SETTLE_GAME_CONTESTS
   * job, which reads the game as it stands then. Answers how many it completed.
   */
  async settleFinishedGame(sportEventId: string, sportEventRoundMatchId: string, input?: { completedAt?: Date }): Promise<number> {
    const sportEvent = await this.deps.sportEvents.findById(sportEventId);
    if (!sportEvent) return 0;
    const reads = this.sharedReads(sportEvent);
    // The job runs after the write that decided the game, and the result may have been cleared
    // since: a game no longer decided settles nothing, and its next result queues a job of its own.
    const game = (await reads.matches.findBySportEvent(sportEventId)).find((candidate) => candidate.id === sportEventRoundMatchId);
    if (game?.status !== MatchStatus.COMPLETED && game?.status !== MatchStatus.CANCELLED) {
      this.logger.info({ sportEventId, sportEventRoundMatchId, status: game?.status ?? null }, 'Skipped settling a game\'s squares contests because the game is no longer decided');
      return 0;
    }
    const contests = (await this.deps.contests.findBySportEvent(sportEventId, { excludeStatuses: NOT_SETTLED }))
      .filter((contest) => contest.contestType === ContestType.SQUARES && contest.squaresGame?.sportEventRoundMatchId === sportEventRoundMatchId);
    let completed = 0;
    for (const contest of contests) {
      const settled = await this.settleSquaresContest(reads, contest, sportEvent, input?.completedAt ?? new Date(), { waitForEveryPeriod: true });
      if (settled.completed) completed++;
    }
    return completed;
  }

  /**
   * Settles a squares contest (#711): each scoring moment's winning box is frozen (design Q3.7),
   * and each entry holding a box is placed by the moments it won, ties shared. A game not played to
   * a result (cancelled, or its event finished without it), or a grid whose numbers were never
   * drawn, ends the contest Final with no winners and no standings (#743). With
   * `waitForEveryPeriod`, a drawn game whose result is in but a quarter's score is not stays as it
   * is, so the contest settles once that score is entered, with all four winners.
   */
  private async settleSquaresContest(
    reads: SettlementReads,
    contest: Contest,
    sportEvent: SportEvent,
    completedAt: Date,
    options?: { waitForEveryPeriod?: boolean },
  ): Promise<{ standingsUpserted: number; completed: boolean }> {
    const [games, draw] = await Promise.all([
      reads.matches.findBySportEvent(sportEvent.id),
      this.deps.squares.findDraw(contest.id),
    ]);
    const game = games.find((candidate) => candidate.id === contest.squaresGame?.sportEventRoundMatchId);
    // The game's periods are its slot's (#2047).
    const periodCount = game?.slot.periods?.count;
    let standingsUpserted = 0;
    if (game?.status === MatchStatus.COMPLETED && draw && periodCount !== undefined) {
      const moments = squaresScoringMoments(game, periodCount);
      if (options?.waitForEveryPeriod === true && !hasEverySquaresScoringMoment(moments, periodCount)) {
        this.logger.info({
          contestId: contest.id,
          sportEventId: sportEvent.id,
          sportEventRoundMatchId: contest.squaresGame?.sportEventRoundMatchId,
          scoredPeriods: moments.map((moment) => moment.periodNumber),
        }, 'Squares contest waits for every quarter score before settling');
        return { standingsUpserted: 0, completed: false };
      }
      const boxes = await this.deps.squares.findSquares(contest.id);
      const winners = squaresWinners(draw, moments, boxes);
      await this.deps.squares.replaceWinners(contest.id, winners.map((winner) => ({ ...winner, contestId: contest.id, settledAt: completedAt })));
      const holders = [...new Set(boxes.map((box) => box.contestEntryId))];
      const won = (entryId: string) => winners.filter((winner) => winner.contestEntryId === entryId).length;
      const frozen = holders.map((entryId) => {
        const score = won(entryId);
        const position = 1 + holders.filter((other) => won(other) > score).length;
        const sharing = holders.filter((other) => won(other) === score).length;
        const boxCount = boxes.filter((box) => box.contestEntryId === entryId).length;
        return {
          contestId: contest.id,
          contestEntryId: entryId,
          position,
          displayPosition: sharing > 1 ? `T${position}` : String(position),
          // No pick is scored: the closest meaning of a pick count is the boxes held.
          scoredPickCount: boxCount,
          asOf: completedAt,
          settledAt: completedAt,
          totalScore: score,
        };
      });
      // No board rebuild rides this write (#1973): a squares contest stores no board (its grid is
      // its board), and its game's decision already rebuilt the event's (`GAME_DECIDED`).
      await this.deps.slotStandings.upsertMany(contest.id, frozen.map((standing) => ({ ...standing, contestSeasonSlotId: standingSlotOf(contest, sportEvent.id) })), []);
      await this.deps.standings.upsertMany(contest.id, frozen);
      standingsUpserted = holders.length;
    }
    const completed = await this.complete(contest, completedAt);
    this.logger.info({
      contestId: contest.id,
      sportEventId: sportEvent.id,
      sportEventRoundMatchId: contest.squaresGame?.sportEventRoundMatchId,
      gameStatus: game?.status,
      drawn: draw !== null,
      standingsUpserted,
      completed,
    }, 'Settled a squares contest');
    return { standingsUpserted, completed };
  }

  /**
   * Settles a bracket contest (#721), which covers its one knockout event: each submitted entry's
   * points and place, frozen as both its event standing and its contest standing, then the contest
   * is COMPLETED. Answers what it wrote, or null when a bracket whose scoring rule is not knockout
   * round points is skipped and logged, as a roster contest without a usable rule is. A cancelled
   * event is its only event, so the bracket completes with no standings (#743).
   */
  private async settleBracketContest(
    reads: SettlementReads,
    contest: Contest,
    sportEvent: SportEvent,
    completedAt: Date,
    /** The event's board rebuild, written with its event standings. */
    rebuild: readonly BackgroundJobRequest[],
  ): Promise<{ standingsUpserted: number; completed: boolean } | null> {
    const sportEventId = sportEvent.id;
    if (sportEvent.status === SportEventStatus.CANCELLED) {
      const completed = await this.complete(contest, completedAt);
      this.logger.info({ contestId: contest.id, sportEventId, completed }, 'Completed a bracket contest whose event was cancelled, with no standings');
      return { standingsUpserted: 0, completed };
    }
    let standings: Awaited<ReturnType<typeof loadBracketStandings>>;
    try {
      standings = await loadBracketStandings(reads, contest, sportEvent);
    } catch (error) {
      if (!(error instanceof BracketScoringUnavailableError)) throw error;
      this.logger.error({ contestId: contest.id, sportEventId, reason: error.reason }, 'Skipped bracket contest settlement because it cannot be scored');
      return null;
    }
    const frozen = standings.entries.map((standing) => ({
      contestId: contest.id,
      contestEntryId: standing.entry.id,
      position: standing.position,
      displayPosition: standing.displayPosition,
      // A bracket counts every pick, each scored once decided.
      scoredPickCount: standing.score.decidedPickCount,
      asOf: completedAt,
      settledAt: completedAt,
      totalScore: standing.score.points,
    }));
    await this.deps.slotStandings.upsertMany(contest.id, frozen.map((standing) => ({ ...standing, contestSeasonSlotId: standingSlotOf(contest, sportEventId) })), rebuild);
    await this.deps.standings.upsertMany(contest.id, frozen);
    const completed = await this.complete(contest, completedAt);
    this.logger.info({ contestId: contest.id, sportEventId, entryCount: standings.entries.length, completed }, 'Settled a bracket contest');
    return { standingsUpserted: standings.entries.length, completed };
  }

  /**
   * Settles the weeks of a pick'em contest the event plays (#717): each covered slot of the event
   * is a week (18.A0), and each submitted entry's points and place for it are frozen on that slot,
   * where place 1 is the week's winner. A week settles once:
   * a result corrected after it changes nothing. When the contest's last week settles, the season
   * totals are summed and ranked into contest standings and the contest is COMPLETED. A cancelled
   * week counts for nothing (#743). Answers what it wrote, or null when the contest's rules are not
   * pick'em rules, which is skipped and logged.
   */
  private async settlePickEmWeek(
    reads: SettlementReads,
    contest: Contest,
    sportEvent: SportEvent,
    completedAt: Date,
    /** The covered slots whose standings are already frozen: a week settles once. */
    settledSlots: ReadonlySet<string>,
    /** The event's board rebuild, written with the week's standings. */
    rebuild: readonly BackgroundJobRequest[],
  ): Promise<{ standingsUpserted: number; completed: boolean } | null> {
    const sportEventId = sportEvent.id;
    let scoring: GamePickScoring;
    try {
      scoring = await loadPickEmScoring(this.deps, contest.id);
    } catch (error) {
      if (!(error instanceof PickEmRulesMissingError)) throw error;
      this.logger.error({ contestId: contest.id, sportEventId }, 'Skipped pick\'em settlement because the contest carries no pick\'em rules');
      return null;
    }
    const weeks = sportEvent.status === SportEventStatus.CANCELLED ? [] : contest.coveredSlots
      .filter((slot) => slot.sportEventId === sportEventId && !settledSlots.has(slot.contestSeasonSlotId));
    for (const slot of weeks) {
      const week = await loadPickEmWeekStandings(reads, contest, slot, sportEvent, scoring);
      // poolmaster-allow-query-in-loop: each week's standings are their own all-or-none write
      await this.deps.slotStandings.upsertMany(contest.id, week.entries.map((standing) => ({
        contestId: contest.id,
        contestEntryId: standing.entry.id,
        contestSeasonSlotId: slot.contestSeasonSlotId,
        position: standing.position,
        displayPosition: standing.displayPosition,
        // Every pick of the week counts, each scored once decided.
        scoredPickCount: standing.score.decidedPickCount,
        asOf: completedAt,
        settledAt: completedAt,
        totalScore: standing.score.points,
      })), rebuild);
      this.logger.info({ contestId: contest.id, sportEventId, contestSeasonSlotId: slot.contestSeasonSlotId, entryCount: week.entries.length }, 'Settled one week of a pick\'em contest');
    }
    if (!(await this.allEventsFinished(reads, contest))) {
      return { standingsUpserted: 0, completed: false };
    }
    const standingsUpserted = await this.settleContestTotals(contest, 'HIGHER_IS_BETTER', completedAt);
    const completed = await this.complete(contest, completedAt);
    this.logger.info({ contestId: contest.id, sportEventId, standingsUpserted, completed }, 'Settled a pick\'em contest\'s season after its last week');
    return { standingsUpserted, completed };
  }

  /**
   * Settles the weeks of a survivor contest the event plays (#719): each covered slot of the event
   * is a week (18.A0, a playoff's rounds included, #785), and each entry still in coming into it is
   * frozen on that slot with 1 when it survived the week and 0 when it went out, survivors first.
   * Entries out before the week have no standing for it, and a cancelled week counts for nothing
   * (#743). A week settles once. When the contest's last week settles, the contest standings are
   * ranked from the season's run, as the live board ranks it (entries still in first, then lives
   * left (#1754), then weeks survived, entries out in the same week sharing a place), and the
   * contest is COMPLETED.
   */
  private async settleSurvivorWeek(
    reads: SettlementReads,
    contest: Contest,
    sportEvent: SportEvent,
    completedAt: Date,
    /** The covered slots whose standings are already frozen: a week settles once. */
    settledSlots: ReadonlySet<string>,
    /** The event's board rebuild, written with the week's standings. */
    rebuild: readonly BackgroundJobRequest[],
  ): Promise<{ standingsUpserted: number; completed: boolean }> {
    const sportEventId = sportEvent.id;
    const lives = survivorLivesOf((await reads.configurations.findByContest(contest.id))?.configJson);
    if (sportEvent.status !== SportEventStatus.CANCELLED) {
      const season = await loadSurvivorSeason(reads, contest, completedAt, lives);
      for (const [index, week] of season.weeks.entries()) {
        if (week.event.id !== sportEventId || settledSlots.has(week.contestSeasonSlotId)) continue;
        const decided = season.entries.flatMap(({ entry, run }) => {
          const outcome = run.weeks[index]?.outcome ?? null;
          return isDecidedSurvivorWeek(outcome) ? [{ entry, survived: outcome === SurvivorWeekOutcome.SURVIVED ? 1 : 0 }] : [];
        });
        const placeOf = (survived: number) => {
          const position = 1 + decided.filter((other) => other.survived > survived).length;
          const sharing = decided.filter((other) => other.survived === survived).length;
          return { position, displayPosition: sharing > 1 ? `T${position}` : String(position) };
        };
        // poolmaster-allow-query-in-loop: each week's standings are their own all-or-none write (18.A settles one slot at a time)
        await this.deps.slotStandings.upsertMany(contest.id, decided.map(({ entry, survived }) => ({
          contestId: contest.id,
          contestEntryId: entry.id,
          contestSeasonSlotId: week.contestSeasonSlotId,
          ...placeOf(survived),
          // One pick a week, decided once its game is played.
          scoredPickCount: 1,
          asOf: completedAt,
          settledAt: completedAt,
          totalScore: survived,
        })), rebuild);
        const survivorCount = decided.filter(({ survived }) => survived === 1).length;
        this.logger.info({ contestId: contest.id, sportEventId, contestSeasonSlotId: week.contestSeasonSlotId, entryCount: decided.length, survivorCount }, 'Settled one week of a survivor contest');
      }
    }
    if (!(await this.allEventsFinished(reads, contest))) {
      return { standingsUpserted: 0, completed: false };
    }
    // Ranked from the season's run, as the live board is, not from the weekly snapshots: a week
    // settled before an earlier week's result was in froze an entry the run later puts out.
    const season = await loadSurvivorSeason(reads, contest, completedAt, lives);
    const standingsUpserted = await this.writeContestTotals(contest, season.entries.map(({ entry, run, position, displayPosition }) => ({
      entryId: entry.id,
      position,
      displayPosition,
      score: run.weeksSurvived,
      scoredPickCount: run.weeks.filter(({ outcome }) => isDecidedSurvivorWeek(outcome)).length,
    })), completedAt, completedAt);
    const completed = await this.complete(contest, completedAt);
    this.logger.info({ contestId: contest.id, sportEventId, standingsUpserted, completed }, 'Settled a survivor contest\'s season after its last week');
    return { standingsUpserted, completed };
  }

  /**
   * The reads of one event's settlement, shared by its contests (#1199). Settlement writes
   * standings and contest statuses, never the events, matches or fields these hold.
   */
  private sharedReads(sportEvent: SportEvent): SettlementReads {
    return {
      ...this.deps,
      sportEvents: readEventsOnce(this.deps.sportEvents, [sportEvent]),
      matches: readEventMatchesOnce(this.deps.matches),
      eventParticipants: { listEventParticipants: readOncePerKey((id) => this.deps.eventParticipants.listEventParticipants(id)) },
    };
  }

  /**
   * Completes a contest whose places are frozen. Its league championship finishes (#863) are
   * written first, so a failure there leaves the contest unsettled, to be settled again, rather
   * than final with no finishes.
   */
  private async complete(contest: Contest, completedAt: Date): Promise<boolean> {
    const final = await readFinalStandings(this.deps, contest);
    const ranked = final.entries.flatMap(({ squadId, position }) => (position === null ? [] : [{ squadId, position }]));
    await this.deps.championship.recordContest(contest, completedAt, ranked);
    // Its handler tells the league F1 or F2, the final results, by a job written with the move.
    return this.contestLifecycle.transition(contest.id, {
      from: SETTLEABLE,
      to: ContestStatus.COMPLETED,
      endsAt: completedAt,
    });
  }

  /** Whether every event the contest covers has completed or been cancelled: then the contest itself settles. */
  private async allEventsFinished(reads: SettlementReads, contest: Contest): Promise<boolean> {
    const events = await reads.sportEvents.findByIds(contest.sportEventIds);
    return events.length === contest.sportEventIds.length
      && events.every((event) => isSportEventStatusFinished(event.status));
  }

  /**
   * The contest's settled total (#713): each entry's frozen event scores summed and ranked. In a one-event
   * contest the total is that event's standing. Answers how many standings it wrote.
   */
  private async settleContestTotals(
    contest: Contest,
    direction: Parameters<typeof rankContestTotals>[2],
    completedAt: Date,
  ): Promise<number> {
    const [entries, slotStandings] = await Promise.all([
      this.deps.entries.findByContestWithSquad(contest.id),
      this.deps.slotStandings.findByContest(contest.id),
    ]);
    const settledEntryIds = new Set(slotStandings.map((standing) => standing.contestEntryId));
    const totals = rankContestTotals(
      entries.filter((entry) => settledEntryIds.has(entry.id)),
      slotStandings.map((standing) => ({
        entryId: standing.contestEntryId,
        score: standing.totalScore,
        scoredPickCount: standing.scoredPickCount,
      })),
      direction,
    );
    const asOf = slotStandings
      .map((standing) => standing.asOf)
      .filter((value): value is Date => value !== null)
      .sort((left, right) => right.getTime() - left.getTime())
      .at(0) ?? completedAt;
    return this.writeContestTotals(contest, totals, asOf, completedAt);
  }

  /** Writes the contest's ranked totals: the one writer of ContestEntryStanding. Answers how many it wrote. */
  private async writeContestTotals(
    contest: Contest,
    totals: readonly Pick<ContestEntryTotal, 'entryId' | 'position' | 'displayPosition' | 'score' | 'scoredPickCount'>[],
    asOf: Date,
    completedAt: Date,
  ): Promise<number> {
    await this.deps.standings.upsertMany(contest.id, totals.map((total) => ({
      contestId: contest.id,
      contestEntryId: total.entryId,
      position: total.position,
      displayPosition: total.displayPosition,
      scoredPickCount: total.scoredPickCount,
      asOf,
      settledAt: completedAt,
      totalScore: total.score,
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
 * The covered slots a contest keeps an event's settled standings on: each covered slot of the
 * event in a contest picked slot by slot (18.A0), else the event's first (`standingSlotOf`).
 */
function standingSlotsOf(contest: Contest, sportEventId: string): string[] {
  if (!picksSlotBySlot(contest)) return [standingSlotOf(contest, sportEventId)];
  return contest.coveredSlots.filter((slot) => slot.sportEventId === sportEventId).map((slot) => slot.contestSeasonSlotId);
}

/**
 * The covered slot a contest picked once keeps an event's settled standings on (#2016): the
 * event's first covered slot, until settlement works slot by slot (18.A). Settlement reads the
 * contests on the event, so each covers a slot of it.
 */
function standingSlotOf(contest: Contest, sportEventId: string): string {
  const slot = firstCoveredSlotOfEvent(contest, sportEventId);
  if (slot === null) throw new Error(`Contest ${contest.id} covers no slot of event ${sportEventId}, so its standings there have no home`);
  return slot;
}
