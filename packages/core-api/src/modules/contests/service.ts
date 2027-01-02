/**
 * ContestService — contest creation, retrieval, update, and deletion.
 *
 * Implements the multi-step contest wizard: sport/event, draft config,
 * scoring rules, payout structure, and scheduling.
 */

import type { EventBracketSeatsReads } from '../events/event-bracket-seats-reader';
import type { Clock } from '../../core/clock';
import { tierLabel } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type {
  EventSeasonSlot,
  GameLock,
  GameTimes,
  ContestConfigurationRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryPickWithParticipant,
  ContestEntrySlotStandingRepository,
  ContestEntrySlotStandingResult,
  ContestEntryStandingRepository,
  ContestRepository,
  ContestEntryRepository,
  ListedContestEntryRow,
  ContestEntryEdit,
  ContestEntryWithSquad,
  SportEventParticipantRepository,
  SportEventParticipantView,
  LeagueMembershipRepository,
  LeagueRepository,
  SportLeagueParticipantRepository,
  SportEventRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
  ContestExpansionRepository,
  FieldGameRepository,
  WeekPollReader,
  ContestTypeDefinitionReader,
} from '@poolmaster/shared/db';
import type { EntryWithSquadReads } from '../contest-entries';
import {
  type Contest,
  type ContestRow,
  type ContestWithCoverage,
  type ContestWithDraw,
  type ContestWithSport,
  type ListedContest,
  type ContestEntryWindow,
  type ContestPickSetup,
  type ContestEntry,
  type LeagueMembership,
  type RankedContestEntry,
  type SportEvent,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchStructure,
  type SquadMembership,
  type ContestCoveredSlot,
  type CheckTimes,
  type ContestScoringResolutionFailure,
  PickWindow,
  LineupValue,
  ContestEntryMethod,
  EntryReceiptKind,
} from '@poolmaster/shared/domain';
import {
  CodedError, SlotPicksRefusal,
  LeaderboardKind,
  isActiveSquadMembership,
  isActiveMembership,
  EmailSubjectKind,
  formatPersonName,
  contestRoundCoverage,
  isActiveAccount,
  isMatchDecided,
  EnteredBy,
  hasEntered,
  isRosterContestType,
  isSportEventStatusFinished,
  contestSetChoice,
  ContestFormat,
  ContestStatus,
  ContestType,
  TemplateCoverageMode,
  ContestEntryRefusal,
  isEntrySubmittedOn,
  contestEntrySlotSubmittedAt,
  entryStatusOnCoveredSlot,
  contestEntrySlotTiebreaker,
  entryOnlySlotOf,
  entrySlotIdsOf,
  eventOfCoveredSlot,
  firstCoveredSlotOfEvent,
  SeasonSlotStatus,
  SportEventStatus,
  SurvivorWeekOutcome,
  sideOfParticipant,
  opposingSideOf,
  matchHomeAwayOf,
  matchScoreOf,
  currentCoveredSlot,
  slotsPlayed,
  tiebreakerGuessIssue,
  formatTiebreakerGuess,
  GamePickBasis,
  scoreRankOf,
  contestEntryRefusal,
  teamEntryRefusal,
  contestHasEntryRoom,
  doesBoardStandLevel,
  hasContestBegun,
  isContestInSetUp,
  isContestVisibleToMembers,
  startingSlotOf,
  PickWindowScope,
  eventNameOf,
  managesLeague,
  areContestResultsShown,
  canDeleteContest,
  canOpenContest,
  contestPodiumPlace,
  finalSlotOf,
  countedForContest,
  boardCheckTimesOf,
  soonestAfter,
  listCheckTimesOf,
  splitLeadingContests,
  topStandingsOf,
  enteredContestCheckFactsOf,
} from '@poolmaster/shared/domain';
import { type EventName } from '@poolmaster/contract';
import { CONTEST_EVENT_NOT_IN_CONTEST, type BracketLeaderboardResponse, type ContestEntryDetailDto, type ContestEntryStandingSummaryDto, type MyContestEntrySummaryDto, type OpenContestUsageDto } from '@poolmaster/shared/dto';
import { toLiveSurvivorPick } from '../../mappers/contest-entry-standing.mapper';
import {
  toContestEntryDetail,
  type ContestEntryListView,
  type EntrySlotsShown,
  type ContestEntryEventResultRow,
  type ContestEntryStandingRow,
  type ContestLeaderboardEntryRow,
  type ContestLeaderboardModel,
  type ContestLeaderboardEventRow,
} from '../../mappers/contests.mapper';
import { toLineupBoard, toLiveLineups, type LineupBoard } from '../../mappers/lineup-leaderboard.mapper';
import { toBracketBoard, type BracketBoard, type BracketLeaderboardEntryRow, type BracketLeaderboardModel } from '../../mappers/bracket-leaderboard.mapper';
import { toPickEmBoard, type PickEmBoard, type PickEmLeaderboardEntryRow, type PickEmLeaderboardModel } from '../../mappers/pick-em-leaderboard.mapper';
import { type EntryNameField } from './entry-operation-error';
import type { BoardDetails, LiveBracket, LivePickEmPick, LivePickEmWeek } from './board-detail';
import type { ShownBracketPick } from './bracket-sheet';
import { requireSavedStandings, requireSettledWeeks, savedSurvivorSeasons, toSettledStanding } from './settled-contest-checks';
import {
  BracketScoringUnavailableError,
  loadBracketStandings,
  loadSettledBracket,
  type BracketEntryStanding,
  type BracketStandings,
} from './bracket-standings';
import {
  DEFAULT_BOARD,
  leaderboardKindOf,
} from './leaderboard-kinds';
import { LeaderboardCache, narrowedEtag, viewerEtag, type BoardSubject, type LeaderboardStore } from './leaderboard-cache';
import { leaderboardKeysOf, type ContestBoardKey } from './leaderboard-keys';
import type { SettledBoardParts } from './settled-board-parts';
import { contestStatusCheckOf, contestStatusFactsOf, type ContestStatusCache, type ContestStatusCheck, type ContestStatusFacts } from './contest-status-check';
import { boardWeekGames, gamePickTeamOf, scoredWeekGameSidesOf, teamByFieldRow, weekGameFieldRowIds } from '../selections/week-games';
import { loadPickEmPolls, loadPickEmScoring, loadPickEmWeekStandings, type PickEmWeekStandings } from './pick-em-standings';
import { bestPlacedEntryId, narrowedEntries, type LeaderboardNarrowing, type LeaderboardRow } from './leaderboard-narrowing';
import { boardCurrentWeek, boardCurrentWeekLive, boardWeekStatus, contestWeeksOf } from './contest-weeks';
import { isPickWinningNow, slotTiebreakerGame, type GamePickScoring } from '../scoring-families/head-to-head/game-picks';
import { currentRoundOfField } from '../scoring-families/stroke-play/scored-rounds';
import { unplayedRoundToParOf } from '../scoring-families/stroke-play/unplayed-rounds';
import { knockoutStandingWithNoFieldRow } from '../scoring-families/head-to-head/score-team';
import { entryPageSlot, entryResultSlots, entrySlotRefusals } from './entry-slot-edits';
import { openPickSlots } from './open-pick-slots';
import { slotsTakingPicks } from './slots-taking-picks';
import { loadSurvivorSeason, type OpenWeekGamesRead, type SurvivorRecordsReadDeps, type SurvivorSeasonPick } from './survivor-standings';
import {
  toSurvivorBoard,
  type SurvivorBoard,
  type SurvivorLeaderboardModel,
  type SurvivorLeaderboardPickGameRow,
} from '../../mappers/survivor-leaderboard.mapper';
import {
  applySettledContestTotals,
  rankContestTotals,
  oneSlotPlaces,
  resolveContestCountingRule,
  hasUpsetBonus,
  resolveLineupSize,
  resolveContestScoringDefinition,
  type ContestEntryEventScore,
} from './contest-leaderboard-calculator';
import {
  loadContestScoringConfiguration,
  loadLeaderboardField,
  loadScoredMatches,
  loadScoringField,
  loadEventPicks,
  rankContestEvent,
  scoreContestField,
  submittedLeaderboardEntries,
  toLeaderboardEntryInput,
  type LeaderboardEntryOf,
} from './contest-leaderboard-reads';
import {
  areContestEntriesOpen,
  areEventPicksRevealed,
  picksRevealOf,
  areMatchPicksRevealed,
  contestCutoff,
  slotWindowNeedsMatchups,
  cutoffFirstStart,
  cutoffLock,
  cutoffTiming,
  type ContestCutoff,
  type EventTiming,
  isContestPickingOver,
  slotPicksClosed,
  slotPickWindow,
  type SlotPickWindow,
} from './entry-window';
import { cutoffGameIds, readCutoffLocks } from './cutoff-locks';
import { inCurrentContestOrder } from './current-contest-order';
import type { EventGamesReads, LeaderboardGamesReads } from '../events/event-games-reader';
import type { GameResultsReads, LeaderboardResultsReads } from '../events/game-results-reader';
import type { LeaderboardFieldReads } from '../events/event-field-reader';
import { batchedLeaderboardDeps } from './batched-leaderboard-reads';
import type { EventPickValues, ParticipantValuationView, SportEventTierService } from '../events/sport-event-tier-service';
import { entryLineups, shownPriceRosterSize } from './entry-lineup';
import { currentPickOf, currentPicksOf } from './entry-current-pick';
import { currentSlotStatusOf } from './entry-current-slot-status';
import { contestEntriesCap, type PlanEntitlements, type PlanEntitlementsService } from '../plans/plan-entitlements-service';
import {
  emailRecipientOf,
  buildEmailEventHeader,
  buildEntryUrl,
  type ContestEntryCompletedEmailData,
  type ContestEntryCompletedTierSelection,
  type EmailSendInput,
  type EmailService,
} from '../email';
import { errorMessage } from '../../core/error-message';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import type { CompositeTotalsReads } from '../player-scores/composite-totals-reader';
import type { GamePickReads } from '../contest-entry-picks/game-picks';
import type { RosterPickReads } from '../contest-entry-picks/roster-picks';

/** Who is reading contests, for what they may see: DRAFT contests are commissioner-only (#117). */
export interface ContestViewer {
  userId: string;
  isRootAdmin: boolean;
}

/**
 * What the selection room already holds when it sends entry receipts (#1196), so the receipt
 * reads none of it again.
 */
export interface EntrySubmittedReceiptInput {
  contest: ContestWithDraw;
  /** The event the picks are in: the receipt reads what heads its email (`findNoticeEvents`). */
  sportEventId: string;
  /** The rules its lineup is worded and closed by, and the tiebreaker its entry guessed. */
  configuration: Pick<ContestPickSetup, 'rules' | 'tiebreaker'> | null;
  /** The contest's salary cap, as the room read it with its set (#2050); null unless priced. */
  salaryCap: number | null;
  /** The picks' rows' tier number and price on the set (at least every pick's): each pick's tier label and price. */
  valuations: readonly Pick<ParticipantValuationView, 'sportEventParticipantId' | 'tierNumber' | 'price'>[];
  /** The active memberships of the entries' squads, in join order: who gets each receipt. */
  squadMemberships: readonly SquadMembership[];
  /**
   * The submitted entries as the caller holds them, its own submit included, each sent its own
   * receipt: the receipt reads none of them again (#2600).
   */
  entries: readonly ContestEntryWithSquad[];
  /** The covered slot submitted (`entrySlotId`): its row's `submittedAt` is the submission's time. */
  contestSeasonSlotId: string;
  /** The entries' picks in the event, as the submission already read them (#1254). */
  picks: readonly ContestEntryPickWithParticipant[];
}

/** What a member changes of an entry beside its picks: its name, and a roster entry's tiebreaker guess. A member left out stays as it is. */
export type EntryDetailsChange = Pick<ContestEntryEdit, 'name'> & { tiebreakerValue?: number | null };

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
 * Everything ContestService reads and writes, all through ports (#247). It replaced a
 * ten-parameter positional constructor whose optional repositories and raw PrismaClient were
 * checked at run time; every repository here is required.
 */
export interface ContestServiceDeps {
  /** What a contest type is, for a caller's contests that come with their type alone (`livePositionsOfMany`, #4419). */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'definitionOf'>;
  contests: Pick<ContestRepository, 'delete' | 'hasAnyInLeague' | 'findCurrentByLeague' | 'findCurrentEnteredBySquad' | 'findLeaderboardInputVersions' | 'findOpenWindowsByLeague' | 'findRowById' | 'findStatusSourceById' | 'findWithCoverageById' | 'findWithDrawById' | 'findWithDrawByIds' | 'findWithSportById'>;
  configurations: Pick<ContestConfigurationRepository, 'findBracketScoringByContest' | 'findBracketScoringByContests' | 'findEntryLimitByContest' | 'findEntryLimitsByContests' | 'findRosterScoringByContest' | 'findRosterScoringByContests' | 'findRulesByContest' | 'findRulesByContests' | 'findScoringSetupByContest' | 'findScoringSetupByContests' | 'findTiebreakerByContest' | 'findTiebreakersByContests'>;
  entries: Pick<ContestEntryRepository, 'countAllOfContest' | 'countByContests' | 'create' | 'delete' | 'edit' | 'holdsABox' | 'isEntryOfSquad' | 'findBySquadAndContests' | 'findIdsByContestAndSquad'>;
  /** The contest's entries with their teams' names (#3995). */
  entriesWithSquads: EntryWithSquadReads;
  picks: Pick<RosterPickReads, 'findByEntriesAndEvents' | 'findByEntriesWithParticipant'>;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent'>;
  gamePicks: GamePickReads;
  /** A bracket's seats and play-in links (10h.2f.2): its play-in-fed sides. */
  seats: Pick<EventBracketSeatsReads, 'findForEvent'>;
  /** A week's stored poll (#2165), which sets a ranked pick'em's slate; read only for a ranked pick'em. */
  polls: Pick<WeekPollReader, 'findForEvents'>;
  /** The covered slots' matchups and a squares contest's Game's lock and kickoff, for the pick windows and times (#3964), the boards' games with no score (#4052), which slots have their matchups known (#4103) and which still have a game to lock (#4110). */
  eventGames: LeaderboardGamesReads & Pick<EventGamesReads, 'gameLocks' | 'gameTimes' | 'slotsStillToLock' | 'slotsWithMatchupsKnown' | 'batchedForLeaderboards'>;
  /** One slot's results, for a board's week being played and a bracket's final (#4052). */
  gameResults: LeaderboardResultsReads & Pick<GameResultsReads, 'batchedForLeaderboards'>;
  /** A survivor leaderboard's picked teams' and their opponents' names (#719, #1757). */
  participants: Pick<SportLeagueParticipantRepository, 'findByIds'>;
  /** A survivor leaderboard's opponents' field rows, for their teams (#1757). */
  fieldRows: Pick<SportEventParticipantRepository, 'findByIds'>;
  standings: Pick<ContestEntryStandingRepository, 'findByContest' | 'findPlacesOfEntries' | 'findSettledChampions' | 'findSettledSurvivorStandings'>;
  slotStandings: Pick<ContestEntrySlotStandingRepository, 'findByContest' | 'findByContests' | 'findOfContestInSlots' | 'findSettledGameSlots' | 'findSettledSurvivorWeeks' | 'sumByEntryOfContest'>;
  memberships: Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
  squads: Pick<SquadRepository, 'findById' | 'countActiveByLeague'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUser'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  users: Pick<UserRepository, 'findByIds'>;
  sportEvents: Pick<SportEventRepository, 'countParticipants' | 'findContestEvents' | 'findNoticeEvents' | 'findRowsByIds'>;
  eventField: LeaderboardFieldReads;
  /** The players' stored Game scores summed, which a Clutch Card ranks by (#2030). */
  compositeTotals: CompositeTotalsReads;
  /** The rounds the feed called off, which stroke play scores for nobody (#3359). */
  fieldGames: Pick<FieldGameRepository, 'findFieldRounds'>;
  /** The set each event of a tiered or budget contest picks from (#2044), its picks' tiers and prices in it (#3140), and how many tiers it has (#4159). */
  tiers: Pick<SportEventTierService, 'countTiersOfSet' | 'countTiersOfSets' | 'tierSetSlots' | 'pickValuesForSportEvents'>;
  /** The league's plan caps (#947): how many entries a contest may hold. */
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  /** Each contest's expansion (#987), for the cap a contest read shows. */
  expansions: Pick<ContestExpansionRepository, 'findHighestBands'>;
  logger?: LifecycleLogger;
  email?: EmailService;
  appBaseUrl?: string;
  now: Clock;
  /** The task's one store of computed leaderboards (#3114), which every viewer's poll reads through the cache. */
  leaderboardStore: LeaderboardStore<ComputedLeaderboard>;
  /** The settled part of the boards of contests over several weeks, kept apart from their live part (#4098). */
  settledBoardParts: SettledBoardParts;
  /** How long a kept board may last have been current and still be sent while its successor computes (#3114). */
  leaderboardCacheMaxStaleMs: number;
  /** The task's kept status checks (#4095): one read a contest while it lasts, however many viewers ask. */
  contestStatusCache: ContestStatusCache;
}

/** A board as the cache keeps it (#3114): the board, and when time alone changes it. */
export interface ComputedLeaderboard {
  stored: StoredLeaderboard;
  validUntil: Date | null;
}

/** A computed board, tagged with the leaderboard it is (#1435): a contest has one kind of board. */
interface StoredBoards {
  [LeaderboardKind.ROSTER]: LineupBoard;
  [LeaderboardKind.BRACKET]: BracketBoard;
  [LeaderboardKind.PICK_EM]: PickEmBoard;
  [LeaderboardKind.SURVIVOR]: SurvivorBoard;
}

/** The board of one kind. */
export type StoredBoardOf<Kind extends LeaderboardKind> = StoredBoards[Kind];

/** One kind's board, with what it keeps beside the rows it answers (#4096). */
export interface KeptBoard<Kind extends LeaderboardKind> {
  kind: Kind;
  board: StoredBoards[Kind];
  detail: BoardDetails[Kind];
}

export type StoredLeaderboard = { [Kind in LeaderboardKind]: KeptBoard<Kind> }[LeaderboardKind];

/** The refusal of a board for an event, or a slot, the contest does not cover. */
function eventNotInContest(): CodedError {
  return new CodedError(CONTEST_EVENT_NOT_IN_CONTEST, 'That event is not one this contest covers.');
}

/** A contest's board with the ETag that names it (#1436, #3114): the hash of its inputs' key. */
export interface LeaderboardRead<Board> {
  etag: string;
  board: Board;
}

/**
 * Owns a contest's creation, reads, updates and deletion, and its entries; status moves go through
 * `ContestLifecycle`.
 */
export class ContestService {
  private readonly logger: LifecycleLogger;
  private readonly appBaseUrl: string;
  private readonly now: Clock;
  /** Every leaderboard read's one way to a board (#3114): kept per task under its inputs' key. */
  private readonly leaderboards: LeaderboardCache<BoardSubject, ComputedLeaderboard, ContestService, ContestBoardKey>;

  constructor(private readonly deps: ContestServiceDeps) {
    this.logger = deps.logger ?? createNoopLogger();
    this.appBaseUrl = deps.appBaseUrl ?? 'http://localhost:5173';
    this.now = deps.now;
    this.leaderboards = new LeaderboardCache({
      store: deps.leaderboardStore,
      readKeys: leaderboardKeysOf(deps.contests),
      // Boards one getMany computes share reads batched across them (#1315), as a cup's projection does; a get reads its own.
      compute: (subject, batch, key) => (batch ?? this).computeBoardOf(subject, key.settled),
      newBatch: () => new ContestService({ ...batchedLeaderboardDeps(this.deps), logger: this.logger, now: this.now }),
      validUntilOf: (computed) => computed.validUntil,
      sizeOf: (computed) => computed.stored.board.entries.length,
      maxStaleMs: deps.leaderboardCacheMaxStaleMs,
      now: this.now,
      logger: this.logger,
    });
  }

  /**
   * Reads a contest. With a `viewer`, a DRAFT contest answers as missing unless the viewer can
   * see drafts in its league (#117): only its commissioners and root admins can.
   */
  async getContest(
    contestId: string,
    viewer?: ContestViewer,
  ): Promise<ContestWithSport | null> {
    this.logger.debug({ contestId }, 'contest get start');
    const contest = await this.deps.contests.findWithSportById(contestId);
    if (!contest) {
      this.logger.warn({ contestId }, 'contest get missing contest');
      return null;
    }
    if (viewer && await this.hidesDraftFrom(contest, viewer)) {
      this.logger.warn({ contestId, userId: viewer.userId }, 'contest get hid a draft contest from a member');
      return null;
    }
    this.logger.info({ contestId }, 'contest get completed');
    return contest;
  }

  /** Whether the contest is a DRAFT the viewer may not see (#117): only its commissioners and root admins may. */
  private async hidesDraftFrom(contest: Pick<ContestRow, 'status' | 'leagueId'>, viewer: ContestViewer): Promise<boolean> {
    return !isContestVisibleToMembers(contest) && !(await this.canManageContests(contest.leagueId, viewer));
  }

  /**
   * Whether a contest has changed since an open page read it, and when to ask again (#4095): the
   * contest page's status check. A DRAFT answers as missing, as `getContest` has it, judged on the
   * contest's row before anything kept is used. Its status and last change are that row's, so a
   * contest that has gone live is answered as live at once. Its times are kept for every viewer;
   * those worked out from now are not.
   * Don't use for: loading the page (`getContest`).
   * Returns: the contest's status, lock, first start, draw and last change; no event, slot or entry.
   */
  async getContestStatus(contestId: string, viewer: ContestViewer): Promise<ContestStatusCheck | null> {
    const contest = await this.deps.contests.findRowById(contestId);
    if (!contest || await this.hidesDraftFrom(contest, viewer)) {
      this.logger.warn({ contestId, userId: viewer.userId }, 'contest status check missing contest');
      return null;
    }
    const facts = await this.deps.contestStatusCache.get(contestId, this.now(), () => this.readStatusFacts(contestId));
    if (facts === null) return null;
    return contestStatusCheckOf(contest, facts, this.now());
  }

  /** What the status check keeps of a contest: one read, and one more for a squares contest's Game. */
  private async readStatusFacts(contestId: string): Promise<ContestStatusFacts | null> {
    const source = await this.deps.contests.findStatusSourceById(contestId);
    if (source === null) return null;
    const gameTimes = source.squaresGame === undefined ? [] : await this.deps.eventGames.gameTimes([source.squaresGame.sportEventRoundMatchGameId]);
    return contestStatusFactsOf(source, gameTimes);
  }

  /**
   * One contest whole, as the `getContest` route answers it (#3980): its events and
   * covered slots with each slot's pick window, its cap and whether it is full, and what this viewer
   * may do in it, each judged by the rule its write applies. Null for a contest that is not there,
   * or one in Set up for a viewer who does not manage its league.
   * Don't use for: a list of contests (`listCurrentContests`), which reads none of this, or a
   * contest the same request made (`getCreatedContestDetail`).
   */
  async getContestDetail(contestId: string, viewer: ContestViewer): Promise<ContestDetail | null> {
    return this.findContestDetail(contestId, viewer, async (contest, squadId) => {
      // Every entry, drafts included, is counted only for the cap rule: `isFull` and `entryRefusal`.
      const [entryCaps, allEntryCount, myEntryIds] = await Promise.all([
        this.findEntryCaps([contest]),
        this.deps.entries.countAllOfContest(contest.id),
        squadId === null ? [] : this.deps.entries.findIdsByContestAndSquad(contest.id, squadId),
      ]);
      // Saved by the contest's settlement, so read only once it is final.
      const myFinishes = contest.status === ContestStatus.COMPLETED && myEntryIds.length > 0 ? await this.deps.standings.findPlacesOfEntries(myEntryIds) : [];
      return { entriesPerContest: entryCaps.get(contest.id) ?? null, allEntryCount, myEntryIds, myFinishes };
    });
  }

  /**
   * A contest this request has just made, whole, as the `createContest` route answers it (#4044):
   * the same answer as `getContestDetail`, with none of the reads whose answer is known. Made in
   * this unit of work, it has no entry and no expansion, so its cap is its league's plan's.
   * Don't use for: any other contest. Use `getContestDetail`, which reads its entries and expansions.
   */
  async getCreatedContestDetail(contestId: string, viewer: ContestViewer): Promise<ContestDetail | null> {
    return this.findContestDetail(contestId, viewer, async (contest) => ({
      entriesPerContest: contestEntriesCap(await this.deps.planEntitlements.forLeague(contest.leagueId), null),
      allEntryCount: 0,
      myEntryIds: [],
      myFinishes: [],
    }));
  }

  /** The one build of a contest's detail; `findEntryFacts` answers what its entries and cap come to for the viewer's squad. */
  private async findContestDetail(
    contestId: string,
    viewer: ContestViewer,
    findEntryFacts: (contest: ContestRow, squadId: string | null) => Promise<ContestDetailEntryFacts>,
  ): Promise<ContestDetail | null> {
    const contest = await this.getContest(contestId, viewer);
    if (!contest) return null;
    const squadId = await this.findActiveSquadId(contest.leagueId, viewer.userId);
    const [eventsById, { entriesPerContest, allEntryCount, myEntryIds, myFinishes }, tierSetSeasonSlots, canManage] = await Promise.all([
      this.findEventsForContests([contest]),
      findEntryFacts(contest, squadId),
      this.findTierSetSeasonSlots(contest),
      this.canManageContests(contest.leagueId, viewer),
    ]);
    // The lock and first start are read from the slots and Games, never stored on the contest (#2015, #3079).
    const [times, picking, open] = await Promise.all([
      this.findContestTimes([contest], eventsById),
      this.findSlotPickWindows(contest, eventsById),
      this.filterEntriesOpen([contest], eventsById),
    ]);
    const entriesOpen = open.length > 0;
    const entryRefusal = await this.findEntryRefusal(contest, squadId, { entriesOpen, allEntryCount, entriesPerContest, myEntryCount: myEntryIds.length });
    // The team's own entries change and leave by the rule the writes apply (#2673, #2873): while entries are open.
    const ownEntriesOpen = myEntryIds.length > 0 && entriesOpen;
    return {
      contest,
      eventsById,
      tierSetSeasonSlots,
      currentSlotId: this.findCurrentSlotIds([contest]).get(contest.id) ?? null,
      times: times.get(contest.id) ?? { locksAt: null, startsAt: null },
      eventName: contestEventName(contest, eventsById),
      pickWindows: picking.pickWindows,
      isBeingSetUp: isContestInSetUp(contest),
      isPickingOver: picking.isPickingOver,
      resultsShown: areContestResultsShown(contest),
      myEntryIds,
      myFinishes,
      entriesPerContest,
      isFull: !contestHasEntryRoom(allEntryCount, entriesPerContest),
      entriesOpen,
      canOpen: canOpenContest(contest),
      canDelete: canDeleteContest(contest),
      entryRefusal,
      canWithdraw: ownEntriesOpen,
      canManage,
    };
  }

  /**
   * The league's current contests the viewer can see (#1161). DRAFT contests only for its
   * commissioners (#117). A finished contest is the history module's, a championship year at a time.
   */
  async listByLeague(leagueId: string, viewer: ContestViewer): Promise<ListedContest[]> {
    const contests = await this.deps.contests.findCurrentByLeague(leagueId, this.now());
    if (await this.canManageContests(leagueId, viewer)) {
      return contests;
    }
    return contests.filter(isContestVisibleToMembers);
  }

  /**
   * The league's current contests as its lists show them (`listCurrentContests`, #3980), in the
   * one order every screen keeps (`inCurrentContestOrder`): each with when it closes and starts and
   * whether it takes entries now, judged by `areContestEntriesOpen` as the one-contest read judges it,
   * and beside them when to read the list again (`listCheckTimesOf`), from those same times.
   * Returns: the contest's own row with its sport, its two times and that one answer. No entry is
   * counted and no cap, progress, pick window or viewer fact is read.
   * Loads: the starting event's own row of every listed contest and every event's of an OPEN one (which
   * `areContestEntriesOpen` judges), and the times of the Game a squares contest is played on: two reads
   * however many contests, and neither is added by `entriesOpen`. With no contest to list, whether
   * the league has any at all, in one exists read; with one listed that is known, and not asked. That
   * counts a contest still being set up for every viewer, also a member whose list leaves it out.
   * Don't use for: one contest whole (`getContestDetail`), or the viewer's entries (`listMyLeagueEntries`).
   */
  async listCurrentContests(leagueId: string, viewer: ContestViewer): Promise<CurrentContestListView> {
    const current = await this.currentContestsOf(leagueId, viewer);
    return { ...current, noneInAnyView: current.contests.length === 0 && !(await this.deps.contests.hasAnyInLeague(leagueId)) };
  }

  /**
   * The league's current contests as League Home shows them (`getLeagueHomeContests`, #4267): the few
   * that lead it, and every other (`splitLeadingContests`), with when to read them again.
   * Returns: the rows of `listCurrentContests`, from the same read and in its order.
   * Loads: what `currentContestsOf` loads and nothing more: splitting them reads nothing, and no
   * standing of a live one is read (`getTopStandings`).
   * Don't use for: a list of every current contest (`listCurrentContests`).
   */
  async getLeagueHomeContests(leagueId: string, viewer: ContestViewer): Promise<LeagueHomeContestsView> {
    const { contests, times } = await this.currentContestsOf(leagueId, viewer);
    return { ...splitLeadingContests(contests), times };
  }

  /** The league's current contests in their one order, each with its two times and whether it takes entries, and when they are read again: what its list and League Home are both made from. */
  private async currentContestsOf(leagueId: string, viewer: ContestViewer): Promise<Pick<CurrentContestListView, 'contests' | 'times'>> {
    const contests = await this.listByLeague(leagueId, viewer);
    if (contests.length === 0) return { contests: [], times: listCheckTimesOf([], this.now()) };
    // Its two times read the event a contest starts on; whether it takes entries reads every event of an
    // OPEN one, and is no on status alone for any other, so their later events are not read.
    const eventIds = [...new Set(contests.flatMap((contest) => (contest.status === ContestStatus.OPEN ? contest.sportEventIds : startingSlotOf(contest)?.sportEventId ?? [])))];
    const events = eventIds.length === 0 ? [] : await this.deps.sportEvents.findRowsByIds(eventIds);
    const eventsById = new Map(events.map((event) => [event.id, event]));
    const gameIds = cutoffGameIds(contests.map(contestCutoff));
    const gameTimes = gameIds.length === 0 ? [] : await this.deps.eventGames.gameTimes(gameIds);
    const now = this.now();
    const listed = contests.map((contest): CurrentContest => {
      const ofContest = contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []);
      const cutoff = contestCutoff(contest);
      return {
        contest,
        ...contestTimesOf(contest, cutoff, eventsById, gameTimes),
        eventName: contestEventName(contest, eventsById),
        entriesOpen: areContestEntriesOpen(contest, eventWindows(ofContest, cutoff, gameTimes).map(({ window }) => window), now),
        canOpen: canOpenContest(contest),
        canDelete: canDeleteContest(contest),
      };
    });
    const timesById = new Map(listed.map((each) => [each.contest.id, each]));
    return {
      contests: inCurrentContestOrder(listed.map((each) => each.contest), timesById).flatMap((contest) => timesById.get(contest.id) ?? []),
      times: listCheckTimesOf(listed.map(({ contest, locksAt, startsAt }) => ({ contestStatus: contest.status, closesAt: locksAt, changeTimes: [startsAt], changesUnseen: false })), now),
    };
  }

  /**
   * The league's contests still taking entries (#972), newest first, each with every entry it
   * holds, drafts included, as the plan's entry cap counts them (#947): what the commissioner
   * Plan page warns a lower plan would stop.
   * Returns: each contest's name and its entry count; no event, slot or entry.
   */
  async listOpenContestUsage(leagueId: string): Promise<OpenContestUsageDto[]> {
    this.logger.debug({ leagueId }, 'contest open usage list start');
    const contests = await this.deps.contests.findOpenWindowsByLeague(leagueId);
    const open = await this.filterEntriesOpen(contests, await this.findEventTimings(contests));
    const counts = await this.deps.entries.countByContests(open.map((contest) => contest.id));
    return open.map((contest) => ({ contestId: contest.id, name: contest.name, entryCount: counts.get(contest.id) ?? 0 }));
  }

  /**
   * Whether the viewer manages the league's contests (#2873): `managesLeague` (#2894), the rule
   * the contest-management routes' `COMMISSIONER` access applies. Only they see a contest
   * in Set up (#117), and the single-contest read answers `canManage` from it, so a client
   * offers its manage page on this answer alone.
   */
  async canManageContests(leagueId: string, viewer: ContestViewer): Promise<boolean> {
    const membership = viewer.isRootAdmin ? null : await this.deps.memberships.findByLeagueAndUser(leagueId, viewer.userId);
    return managesLeague(viewer, membership);
  }

  /** The contests' sport events, by id, read once each (#577); every event of each contest (#713). */
  async findEventsForContests(contests: readonly ContestWithCoverage[]): Promise<Map<string, SportEvent>> {
    const eventIds = [...new Set(contests.flatMap((contest) => contest.sportEventIds))];
    const events = await this.deps.sportEvents.findContestEvents(eventIds);
    return new Map(events.map((event) => [event.id, event]));
  }

  /**
   * The Season slot of each of a tiered or budget contest's events whose set its picks come from
   * (#2044, `contestTierSetSlot`): the first slot the contest covers holding a set. Empty for a
   * contest of another contest type, which picks from no set.
   */
  async findTierSetSeasonSlots(contest: ContestWithCoverage): Promise<Map<string, string>> {
    if (contest.typeDefinition.tierSetKind === null) return new Map();
    const slots = await this.deps.tiers.tierSetSlots(contest.sportEventIds, contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds));
    return new Map([...slots].map(([sportEventId, slot]) => [sportEventId, slot.seasonSlotId]));
  }

  /**
   * The tiers and prices of shown picks in the sets their events' picks come from
   * (`findTierSetSeasonSlots`'s), by event, for `entryLineups` (#3140). One read of the sets however
   * many entries the picks belong to; none for a contest whose picks show neither.
   */
  private async lineupValuesOf(contest: ContestWithCoverage, picks: readonly ContestEntryPickWithParticipant[]): Promise<Map<string, EventPickValues>> {
    const sportEventIds = [...new Set(picks.map((pick) => pick.sportEventId))];
    return contest.typeDefinition.lineupValueShown === null || sportEventIds.length === 0
      ? new Map<string, EventPickValues>()
      : this.deps.tiers.pickValuesForSportEvents(sportEventIds, contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds), await shownPriceRosterSize(this.deps.configurations, contest));
  }

  /** The contest's events, in its sequence order. */
  private async findContestEvents(contest: ContestWithCoverage): Promise<SportEvent[]> {
    const eventsById = await this.findEventsForContests([contest]);
    return contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []);
  }

  /**
   * Each event's timing as the contest's window runs on it (#721): its first covered Game's
   * (#2013), or for squares its Game's lock (#711), the one Game read.
   */
  private async findContestWindows<Event extends SportEvent>(contest: ContestWithDraw, events: readonly Event[]): Promise<Array<EventWindow<Event>>> {
    const cutoff = contestCutoff(contest);
    const locks = events.length === 0 ? [] : await readCutoffLocks(this.deps.eventGames, [cutoff]);
    return eventWindows(events, cutoff, locks);
  }

  /**
   * `findContestWindows` for several contests, by contest id, in the same few reads however many
   * there are (#1248): their Games' locks in one read. `eventsOf`
   * gives each contest's events, already read.
   */
  private async findWindowsOfContests<Event extends EventTiming & { id: string }, C extends ContestEntryWindow>(
    contests: readonly C[],
    eventsOf: (contest: C) => readonly Event[],
  ): Promise<Map<string, Array<EventWindow<Event>>>> {
    const cutoffs = contests.map((contest) => ({ contest, cutoff: contestCutoff(contest) }));
    const locks = await readCutoffLocks(this.deps.eventGames, cutoffs.map(({ cutoff }) => cutoff));
    return new Map(cutoffs.map(({ contest, cutoff }) => [contest.id, eventWindows(eventsOf(contest), cutoff, locks)]));
  }

  /** The ids of the contest's events whose picks everyone may see as of now (#713). */
  private async findRevealedEventIds(contest: ContestWithDraw, events: readonly SportEvent[]): Promise<Set<string>> {
    const now = this.now();
    const windows = await this.findContestWindows(contest, events);
    return new Set(windows.filter(({ window }) => areEventPicksRevealed(contest, window, now)).map(({ event }) => event.id));
  }

  /**
   * Each contest's entry cap (#987): its league plan's, raised by its expansion. Read for showing;
   * an entry is checked against the cap under the contest's lock (`createEntry`).
   */
  async findEntryCaps(contests: readonly ContestRow[]): Promise<Map<string, number | null>> {
    // Each league's entitlements read once, however many of its contests are named.
    const ofLeague = new Map<string, Promise<PlanEntitlements>>();
    const entitlementsOf = (leagueId: string): Promise<PlanEntitlements> => {
      const read = ofLeague.get(leagueId) ?? this.deps.planEntitlements.forLeague(leagueId);
      ofLeague.set(leagueId, read);
      return read;
    };
    const [bands, caps] = await Promise.all([
      this.deps.expansions.findHighestBands(contests.map((contest) => contest.id)),
      Promise.all(contests.map(async (contest) => [contest.id, await entitlementsOf(contest.leagueId)] as const)),
    ]);
    return new Map(caps.map(([contestId, entitlements]) => [contestId, contestEntriesCap(entitlements, bands.get(contestId) ?? null)]));
  }

  /**
   * When each contest closes and starts, by contest id (#2015, #3079), on the event it starts on
   * (`startingSlotOf`): `locksAt`, its lock (the earliest lock of its covered slots there, or a squares grid's
   * own Game's lock), when entries close and the lifecycle takes it live; `startsAt`, the real first
   * start it covers there, from the feed. Each null until set. Read from the slots and Games, never
   * stored on the contest; do not add a column. The same few reads however many contests: a squares
   * contest's Game's times.
   *
   * Don't use for: when a contest closes alone (`filterEntriesOpen`, `findWindowsOfContests`), which reads
   * no kickoff.
   */
  async findContestTimes(contests: readonly ContestWithDraw[], eventsById: ReadonlyMap<string, SportEvent>): Promise<Map<string, ContestTimes>> {
    const gameIds = cutoffGameIds(contests.map(contestCutoff));
    const gameTimes = gameIds.length === 0 ? [] : await this.deps.eventGames.gameTimes(gameIds);
    return new Map(contests.map((contest) => [contest.id, contestTimesOf(contest, contestCutoff(contest), eventsById, gameTimes)]));
  }

  /**
   * Each contest's current covered slot (#2014), by contest id: the one its pages open on, by
   * `currentCoveredSlot` at this service's clock, by the covered slots' locks; a contest covering
   * no slot is left out.
   */
  findCurrentSlotIds(contests: readonly ContestWithCoverage[]): Map<string, string> {
    const now = this.now();
    return new Map(contests.flatMap((contest) => {
      const current = currentCoveredSlot(slotsPlayed(contest.coveredSlots), now);
      return current ? [[contest.id, current.seasonSlotId] as const] : [];
    }));
  }

  /**
   * The pick window of each slot the contest covers (#2016), by `contestSeasonSlotId`, at this
   * service's clock (`slotPickWindow`), and whether its picking is over (`isContestPickingOver`):
   * its cutoff, plus the lock of its one Game for a contest that closes at a Game, and one ask of
   * which matchups are known, of the slots whose windows still wait on them (`slotWindowNeedsMatchups`): of a
   * contest picked slot by slot, the covered slots not closed yet; of any other, its first, while
   * its one window is open. `eventsById` holds the
   * contest's events, already read.
   */
  async findSlotPickWindows(contest: ContestWithDraw, eventsById: ReadonlyMap<string, SportEvent>): Promise<{ pickWindows: Map<string, SlotPickWindow>; isPickingOver: boolean }> {
    const now = this.now();
    // A contest picked once (a bracket, a field contest) has one window, its first slot's under the
    // whole contest's cutoff, which every slot shares; a weekly one gives each slot its own.
    const first = startingSlotOf(contest);
    const cutoff = contestCutoff(contest);
    const locks = await readCutoffLocks(this.deps.eventGames, [cutoff]);
    const matchupsKnown = await this.findMatchupsKnown(contest.typeDefinition.picksSlotBySlot
      ? this.slotsNeedingMatchups(contest, cutoff, contest.coveredSlots, eventsById, locks, now, PickWindowScope.SLOT)
      : this.slotsNeedingMatchups(contest, cutoff, first === undefined ? [] : [first], eventsById, locks, now, PickWindowScope.CONTEST));
    const windowOf = (slot: ContestCoveredSlot, scope: PickWindowScope) => {
      const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
      return slotPickWindow(contest, cutoff, slot, sportEvent, matchupsKnown, locks, now, scope);
    };
    const contestWindow = contest.typeDefinition.picksSlotBySlot || first === undefined ? null : windowOf(first, PickWindowScope.CONTEST);
    const pickWindows = new Map(contest.coveredSlots.map((slot) => [slot.contestSeasonSlotId, contestWindow ?? windowOf(slot, PickWindowScope.SLOT)] as const));
    return { pickWindows, isPickingOver: isContestPickingOver(contest, await this.findLockedSlots(contest, pickWindows, eventsById, now)) };
  }

  /**
   * Whether each covered slot's picks have all locked (`slotPicksClosed`). Where games lock one by
   * one, a slot past its first lock is asked whether it still takes a pick (`slotsTakingPicks`); any other slot, and
   * one whose event has finished, needs none.
   */
  private async findLockedSlots(
    contest: ContestWithDraw,
    pickWindows: ReadonlyMap<string, SlotPickWindow>,
    eventsById: ReadonlyMap<string, SportEvent>,
    now: Date,
  ): Promise<{ allLocked: boolean }[]> {
    const gameByGame = contest.typeDefinition.pickWindow === PickWindow.UNTIL_MATCH_START;
    const slots = contest.coveredSlots.map((slot) => ({
      slot,
      sportEvent: slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId),
      window: pickWindows.get(slot.contestSeasonSlotId),
    }));
    const underWay = !gameByGame ? [] : slots.flatMap(({ slot, sportEvent, window }) => (
      window?.hasClosed === true && sportEvent !== undefined && !isSportEventStatusFinished(sportEvent.status) ? [{ sportEventId: sportEvent.id, seasonSlotId: slot.seasonSlotId }] : []));
    const toLock = (await slotsTakingPicks(this.deps, [{ contest, slots: underWay }], now)).get(contest.id) ?? new Set<string>();
    return slots.map(({ slot, sportEvent, window }) => ({
      allLocked: window?.hasClosed === true && (!gameByGame || sportEvent === undefined || slotPicksClosed(
        { status: sportEvent.status, startDate: window.closesAt },
        { pickWindow: PickWindow.UNTIL_MATCH_START, gameToLock: toLock.has(slot.seasonSlotId) },
        now,
      ) === SlotPicksRefusal.LOCKED),
    }));
  }

  /** Which of a contest's covered slots have a window that waits on their matchups now (`slotWindowNeedsMatchups`), each with its event. */
  private slotsNeedingMatchups(
    contest: ContestWithDraw,
    cutoff: ContestCutoff,
    slots: readonly ContestCoveredSlot[],
    eventsById: ReadonlyMap<string, SportEvent>,
    locks: readonly GameLock[],
    now: Date,
    scope: PickWindowScope,
  ): EventSeasonSlot[] {
    return slots.flatMap((slot) => {
      const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
      return sportEvent !== undefined && slotWindowNeedsMatchups(contest, cutoff, slot, sportEvent, locks, now, scope)
        ? [{ sportEventId: sportEvent.id, seasonSlotId: slot.seasonSlotId }] : [];
    });
  }

  /** Which of these slots have their matchups known, in one read (`EventGamesReads.slotsWithMatchupsKnown`); none asked about, nothing read. */
  private async findMatchupsKnown(slots: readonly EventSeasonSlot[]): Promise<ReadonlySet<string>> {
    if (slots.length === 0) return new Set();
    return this.deps.eventGames.slotsWithMatchupsKnown([...new Set(slots.map((slot) => slot.sportEventId))], [...new Set(slots.map((slot) => slot.seasonSlotId))]);
  }

  /** Deletes a contest. Only allowed when status is DRAFT. */
  async deleteContest(contestId: string): Promise<void> {
    this.logger.debug({ contestId }, 'contest delete start');
    const contest = await this.deps.contests.findRowById(contestId);
    if (!contest) {
      this.logger.warn({ contestId }, 'contest delete missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', `Contest not found: ${contestId}`);
    }
    if (!canDeleteContest(contest)) {
      this.logger.warn({ contestId, status: contest.status }, 'contest delete invalid status');
      throw new CodedError('CONTEST_DELETE_STATUS_INVALID', 'Contest can only be deleted in DRAFT status');
    }
    await this.deps.contests.delete(contestId);
    this.logger.info({ contestId }, 'contest delete completed');
  }

  /**
   * Who has entered the contest, for its page before the leaderboard shows: the requester's own
   * squad's entries first, then entry-number order (`findListedEntries` says which are listed).
   * Returns: each entry's list row, its id and name and its team's id and name; how many teams have
   * entered, counted from those rows; and how many active teams the league has (#4108). In a contest
   * whose entries have one pick a slot, the viewer's own entries' pick on the slot its pages open on
   * (`currentPicksOf`, #4380); and for the viewer's own entries, their status on that slot (#4593),
   * from one read of the team's entries however many. No other slot, pick or pick count (#4084).
   * Don't use for: one entry's slots or picks. Use `getEntryDetail`. Standings are the leaderboards.
   */
  async listEntries(
    contestId: string,
    userId: string,
  ): Promise<ContestEntryListView> {
    const { contest, squadMembership } = await this.getEntryContext(contestId, userId, 'read');
    const squadId = squadMembership?.squadId ?? null;
    const [rows, leagueTeamCount] = await Promise.all([
      this.findListedEntries(contest, squadId),
      this.deps.squads.countActiveByLeague(contest.leagueId),
    ]);
    const mine = rows.filter((row) => row.squadId === squadId);
    const now = this.now();
    const [picks, own] = await Promise.all([
      currentPicksOf(this.deps, contest, mine.map((row) => row.id), now),
      squadId === null || mine.length === 0 ? [] : this.deps.entries.findBySquadAndContests(squadId, [contest.id]),
    ]);
    const statuses = new Map(own.map((entry) => [entry.id, currentSlotStatusOf(contest, entry, now)]));
    return {
      entries: [
        ...mine.map((row) => ({ ...row, currentPick: picks.get(row.id) ?? null, currentSlotStatus: statuses.get(row.id) ?? null })),
        ...rows.filter((row) => row.squadId !== squadId).map((row) => ({ ...row, currentPick: null, currentSlotStatus: null })),
      ],
      enteredTeamCount: new Set(rows.filter((row) => row.hasEntered).map((row) => row.squadId)).size,
      leagueTeamCount,
    };
  }

  /**
   * The entries the contest's page lists to a viewer's squad, and whether each has entered, by
   * what enters a contest of its type (`ContestTypeDefinition.enteredBy`): another squad's entry is listed once it has
   * entered, so a draft shows only to its own squad (#1739).
   */
  private async findListedEntries(contest: ContestRow, viewerSquadId: string | null): Promise<ListedContestEntryRow[]> {
    switch (contest.typeDefinition.enteredBy) {
      case EnteredBy.SUBMITTING:
        return this.deps.entriesWithSquads.findSummariesListedTo(contest.id, viewerSquadId);
      case EnteredBy.HOLDING_A_BOX:
        return this.deps.entriesWithSquads.findSummariesOnGrid(contest.id, viewerSquadId);
      case EnteredBy.JOINING:
        return (await this.deps.entriesWithSquads.findSummariesOfAll(contest.id)).map((row) => ({ ...row, hasEntered: true }));
    }
  }

  /**
   * The viewer's own squad's entries, drafts included, in each of the league's OPEN and ACTIVE
   * contests (#1197), without their picks: what league home, the Contests page's "My entries"
   * and My team show, in a fixed number of reads however many contests are current.
   * Returns: each entry's id, name and contest, whether its picks are in on the slot its contest's
   * pages open on, and the slot of a live contest picked slot by slot that waits for its picks now;
   * contests newest first, then entry-number order; and beside them when to read the list again
   * (`listCheckTimesOf`), from the covered slots read with those contests. No picks, no place, and
   * nothing else of the contest.
   * Loads: for the live contests among them picked slot by slot, their events and what
   * `openPickSlots` reads of the slots still taking picks; for the open ones, what
   * `findAddEntryRefusals` reads.
   * No leaderboard, kept or not (#4166). Each is bounded by the contests the viewer's team is in,
   * never the league's whole list (#3980).
   * Don't use for: a contest's rows on a list (`listCurrentContests`), one entry's picks
   * (`getEntryDetail`), or its place (the contest's own leaderboard).
   */
  async listMyLeagueEntries(leagueId: string, userId: string): Promise<MyLeagueEntryList> {
    const squadId = await this.findActiveSquadId(leagueId, userId);
    if (!squadId) {
      return { entries: [], times: listCheckTimesOf([], this.now()) };
    }
    const contests = await this.deps.contests.findCurrentEnteredBySquad(squadId);
    const rows = await this.deps.entries.findBySquadAndContests(squadId, contests.map((contest) => contest.id));
    const weekly = contests.filter((contest) => contest.status === ContestStatus.ACTIVE && contest.typeDefinition.picksSlotBySlot);
    const entryCountOf = (contestId: string) => rows.filter((row) => row.contestId === contestId).length;
    const [eventsById, addEntryRefusalOf] = await Promise.all([
      weekly.length === 0 ? new Map<string, SportEvent>() : this.findEventsForContests(weekly),
      this.findAddEntryRefusals(contests, entryCountOf),
    ]);
    const now = this.now();
    const openSlotOf = await openPickSlots(
      this.deps, weekly.map((contest) => ({ contest, entries: rows.filter((row) => row.contestId === contest.id) })), eventsById, now,
    );
    const entries = contests.flatMap((contest) => {
      const mine = rows.filter((row) => row.contestId === contest.id);
      return mine.map((row): MyLeagueEntry => {
        const open = openSlotOf.get(row.id);
        return {
          id: row.id,
          name: row.name,
          contestId: contest.id,
          status: currentSlotStatusOf(contest, row, now),
          openPickSlot: open === undefined ? null : { contestSeasonSlotId: open.contestSeasonSlotId, weekNumber: open.weekNumber, status: entryStatusOnCoveredSlot(contest, row, open.contestSeasonSlotId) },
          addEntryRefusal: addEntryRefusalOf(contest.id),
        };
      });
    });
    const openSlots = [...openSlotOf.values()];
    return { entries, times: listCheckTimesOf(contests.map((contest) => enteredContestCheckFactsOf(contest, openSlots, now)), now) };
  }

  /**
   * Why the viewer's team cannot add another entry to each of the contests it has entered (#4445),
   * by contest id: `teamEntryRefusal`, the create's own rule but for whether the contest is full,
   * which takes a count of everyone's entries. Reads only for the contests taking entries, in the
   * same few statements however many: their events, a squares grid's Game, and their
   * entry limits.
   * Don't use for: a contest's own page, or a viewer with no team (`findEntryRefusal`).
   */
  private async findAddEntryRefusals(contests: readonly ContestWithDraw[], entryCountOf: (contestId: string) => number): Promise<(contestId: string) => ContestEntryRefusal | null> {
    const entriesOpen = await this.filterEntriesOpen(contests, await this.findEventTimings(contests));
    if (entriesOpen.length === 0) return () => ContestEntryRefusal.ENTRIES_CLOSED;
    const limits = await this.deps.configurations.findEntryLimitsByContests(entriesOpen.map((contest) => contest.id));
    const openIds = new Set(entriesOpen.map((contest) => contest.id));
    return (contestId) => teamEntryRefusal({
      entriesOpen: openIds.has(contestId),
      hasTeam: true,
      teamEntryCount: entryCountOf(contestId),
      maxEntriesPerSquad: limits.get(contestId)?.maxEntriesPerSquad ?? null,
    });
  }

  /**
   * Why the viewer cannot start an entry in the contest now (#2633, #3980): `contestEntryRefusal`,
   * the rule `createEntry` refuses by. Null when they can. Reads the contest's entry limit, and only
   * for an open contest and a viewer with a team.
   */
  private async findEntryRefusal(
    contest: ContestRow,
    squadId: string | null,
    facts: { entriesOpen: boolean; allEntryCount: number; entriesPerContest: number | null; myEntryCount: number },
  ): Promise<ContestEntryRefusal | null> {
    const hasTeam = squadId !== null;
    const maxEntriesPerSquad = facts.entriesOpen && hasTeam
      ? (await this.deps.configurations.findEntryLimitsByContests([contest.id])).get(contest.id)?.maxEntriesPerSquad ?? null
      : null;
    return contestEntryRefusal({
      entriesOpen: facts.entriesOpen, hasTeam, teamEntryCount: facts.myEntryCount, maxEntriesPerSquad, allEntryCount: facts.allEntryCount, entriesPerContest: facts.entriesPerContest,
    });
  }

  /**
   * The viewer's squad in the league, while their squad membership is active; null when they have
   * none. It answers whose entries are "mine", never whether the viewer may read: every caller's
   * route has already admitted them as an active league member or a root admin, and a root admin
   * outside the league has no squad here. Leaving a league ends the squad membership with it.
   */
  private async findActiveSquadId(leagueId: string, userId: string): Promise<string | null> {
    const squadMembership = await this.deps.squadMemberships.findByLeagueAndUser(leagueId, userId);
    return isActiveSquadMembership(squadMembership) ? squadMembership.squadId : null;
  }

  /**
   * One entry whole, for the page of that entry and for each of the viewer's own entries on the
   * contest page: all its picks and its tiebreaker guess for its own squad, for anyone else only
   * the revealed events' picks, and the guess once its event is one of them (none before any is
   * revealed). 404 when the entry is not in the contest, and for anyone but its own squad while it
   * has not entered (`hasEntered`), as the entry list leaves it out (#1739, #4263). Once one of
   * the contest's events has its picks revealed, a lineup is answered whatever its status, as the
   * selection room lists it.
   * Returns: the entry's detail: its list row, slots, tiebreaker, pick count and lineups.
   * Don't use for: a contest's entries together. Use `listEntries`.
   */
  async getEntryDetail(
    contestId: string,
    entryId: string,
    requesterUserId: string,
  ): Promise<{ entry: ContestEntryDetailDto }> {
    const context = await this.getEntryContext(contestId, requesterUserId, 'read');
    const requesterSquadId = context.squadMembership?.squadId ?? null;

    const found = await this.deps.entriesWithSquads.findByIdWithSquad(entryId);
    const row = found?.contestId === contestId ? found : null;
    if (!row) {
      throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contestId} and squad ${entryId}`);
    }

    // pool-master-dxd.13 — non-owning squad members see an entry's picks only in the events
    // whose picks are revealed (#713), so none before any is; owning squad members see all of
    // their own picks regardless of contest status. A tiebreaker guess is hidden with the picks of the
    // event it is made for (#4226). With nothing to hide, no reveal is asked.
    const isOwner = requesterSquadId !== null && row.squadId === requesterSquadId;
    const picks = await this.rosterPicksOf(row.id, context.contest);
    const events = await this.findEntryEvents(context.contest, isOwner);
    const ordered = withContestSlotOrder(row, context.contest);
    const entered = isOwner || await this.hasEntryEntered(context.contest, row);
    const nothingToHide = isOwner || (entered && picks.length === 0 && ordered.tiebreakerValue === null);
    const revealedEventIds = nothingToHide ? null : await this.findRevealedEventIds(context.contest, events);
    const isRevealedLineup = isRosterContestType(context.contest.typeDefinition) && revealedEventIds !== null && revealedEventIds.size > 0;
    if (!entered && !isRevealedLineup) {
      throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contestId} and squad ${entryId}`);
    }
    const visiblePicks = revealedEventIds === null ? picks : picks.filter((pick) => revealedEventIds.has(pick.sportEventId));
    const guessedEventId = entryOnlyEventOf(context.contest);
    const isTiebreakerShown = revealedEventIds === null || (guessedEventId !== null && revealedEventIds.has(guessedEventId));

    const entry = toContestEntryDetail(
      { ...ordered, currentPick: await currentPickOf(this.deps, context.contest, isOwner ? row.id : null, this.now()), currentSlotStatus: isOwner ? currentSlotStatusOf(context.contest, row, this.now()) : null, tiebreakerValue: isTiebreakerShown ? ordered.tiebreakerValue : null, picksCount: picks.length },
      entryLineups(context.contest, visiblePicks, await this.lineupValuesOf(context.contest, visiblePicks)),
      await this.entrySlotsShown(context.contest, events, row, isOwner),
    );

    return { entry };
  }

  /** Whether the entry has entered (`hasEntered`); only a contest entered by holding a box asks whether it holds one. */
  private async hasEntryEntered(contest: ContestWithDraw, entry: ContestEntry): Promise<boolean> {
    const holdsABox = contest.typeDefinition.enteredBy === EnteredBy.HOLDING_A_BOX && await this.deps.entries.holdsABox(entry.id);
    return hasEntered(contest.typeDefinition, { slots: entry.slots, holdsABox });
  }

  /**
   * The leaderboard of a contest that picks a lineup (#713): every entry's place and total in the
   * contest, and the round its shown event is on: `sportEventId`, else the latest event whose picks
   * are revealed. A settled event counts as its settlement saved it, and a COMPLETED contest's
   * totals are the ones saved at its own. Every viewer polls it, so it is answered from the kept
   * board (#1435, #3114); the reader is checked each time.
   * Don't use for: an entry's picks and how each scored (`ContestEntryStandingService`).
   */
  async getLeaderboard(
    contestId: string,
    requesterUserId: string,
    requestedSportEventId?: string,
    narrowing: { mine?: boolean; search?: string } = {},
  ): Promise<LeaderboardRead<LineupBoard> & { times: CheckTimes }> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    const read = await this.narrowedRead(head, requesterUserId, await this.rosterBoardOf(head, requestedSportEventId), narrowing);
    return { ...read, times: boardCheckTimesOf(read.board.contestStatus, this.now()) };
  }

  /**
   * The top of the contest's leaderboard and the viewer's own entries below it (#4267), for a live
   * contest League Home leads with: whatever its board is, cut from the kept board the leaderboard
   * reads answer from, so no place or total is worked out for it.
   * Returns: the board's own rows, each marked as the viewer's or not; `ranksEntries` false for a
   * contest whose board ranks no entries (squares), which reads nothing more and is not asked again.
   * Loads: beside the kept board, one membership row for the viewer's team, read on each call.
   * Don't use for: a leaderboard (`getLeaderboard` and its siblings), or one entry's row
   * (`ContestEntryStandingService`).
   */
  async getTopStandings(contestId: string, requesterUserId: string): Promise<ContestTopStandingsView> {
    const contest = await this.leaderboardContest(contestId, requesterUserId);
    const kind = leaderboardKindOf(contest);
    if (kind === null) return { contestId, ranksEntries: false, standings: [], times: { answeredAt: this.now(), checkAgainAt: null } };
    const [{ board }, mySquadId] = await Promise.all([
      this.keptBoardOf(contestId, kind, DEFAULT_BOARD),
      this.findActiveSquadId(contest.leagueId, requesterUserId),
    ]);
    return { contestId, ranksEntries: true, standings: topStandingsOf(board.entries, mySquadId), times: boardCheckTimesOf(board.contestStatus, this.now()) };
  }

  /**
   * A board read narrowed to My entries and a search (#3173), the one step every leaderboard read
   * takes after its board is found or computed: the kept board stays whole for every reader, and
   * the viewer's team is read only when My entries is asked.
   */
  private async narrowedRead<Board extends { entries: LeaderboardRow[] }>(
    head: ContestRow,
    requesterUserId: string,
    read: LeaderboardRead<Board>,
    narrowing: { mine?: boolean; search?: string },
  ): Promise<LeaderboardRead<Board>> {
    if (!narrowing.mine && (narrowing.search ?? '').trim() === '') return read;
    const mineOf = narrowing.mine ? await this.findActiveSquadId(head.leagueId, requesterUserId) : undefined;
    return narrowedBoard(read, { mineOf, search: narrowing.search });
  }

  /** The roster board of the shown event: `sportEventId`, else the default board of the latest revealed one. */
  private async rosterBoardOf(head: ContestRow, requestedSportEventId: string | undefined): Promise<LeaderboardRead<LineupBoard>> {
    if (requestedSportEventId === undefined) return this.cachedLeaderboardOf(head, LeaderboardKind.ROSTER, DEFAULT_BOARD);
    // An event's board is kept on its first covered slot (#2016), until slots are shown by id (#2016 part C).
    const shownSlot = firstCoveredSlotOfEvent(await this.coverageOfHead(head), requestedSportEventId);
    if (shownSlot === null) throw eventNotInContest();
    return this.cachedLeaderboardOf(head, LeaderboardKind.ROSTER, shownSlot);
  }

  /**
   * The contest's board of `kind` for the shown slot, through the cache (#3114): kept while its
   * inputs' key is unchanged and no start has revealed picks since, else computed now. A contest
   * whose board is not of `kind` computes, which refuses it as that leaderboard's read does.
   */
  private async cachedLeaderboardOf<Kind extends LeaderboardKind>(head: ContestRow, kind: Kind, shownSlot: string | null): Promise<LeaderboardRead<StoredBoardOf<Kind>>> {
    const read = await this.leaderboards.get({ contestId: head.id, kind, shownSlot });
    return { etag: read.etag, board: boardOfKind(head.id, read.board.stored, kind).board };
  }

  /**
   * The contest's kept board of `kind` for the shown slot, whole, with what it holds beside its rows
   * (#4096): what one entry's opened row is sliced from. The same cache the leaderboard reads answer
   * from, so it is worked out only when they would.
   * Don't use for: a settled slot's or contest's result, which is a saved row (`ContestEntryStandingService`
   * reads it), or a route's answer to a leaderboard (`getLeaderboard` and its siblings).
   */
  async keptBoardOf<Kind extends LeaderboardKind>(contestId: string, kind: Kind, shownSlot: string | null): Promise<KeptBoard<Kind>> {
    return boardOfKind(contestId, (await this.leaderboards.get({ contestId, kind, shownSlot })).board.stored, kind);
  }

  /** One board as the cache computes it: the contest read afresh, after the key (#3114). */
  private async computeBoardOf(subject: BoardSubject, settledVersion: string): Promise<ComputedLeaderboard> {
    const contest = await this.deps.contests.findWithDrawById(subject.contestId);
    if (!contest) throw new CodedError('CONTEST_NOT_FOUND', `Contest not found: ${subject.contestId}`);
    const { board, validUntil } = await this.computeStoredLeaderboard(contest, subject.kind, subject.shownSlot, settledVersion);
    return { stored: board, validUntil };
  }

  /**
   * The contest's board of `kind` as the API answers it, with the moment it must be computed again
   * to show something time alone reveals: a lineup board's next event to start, a pick'em or
   * survivor board's next event or game to start, whose picks it reveals. A bracket reveals every
   * pick when it starts, so only a result changes its board after.
   */
  private async computeStoredLeaderboard(contest: ContestWithDraw, kind: LeaderboardKind, shownSlot: string | null, settledVersion: string): Promise<{ board: StoredLeaderboard; validUntil: Date | null }> {
    switch (kind) {
      case LeaderboardKind.ROSTER: {
        const shownEvent = shownSlot === DEFAULT_BOARD ? undefined : eventOfCoveredSlot(contest, shownSlot);
        // A slot no longer covered has no board.
        if (shownEvent === null) throw eventNotInContest();
        const { leaderboard, live, validUntil } = await this.boardOf(contest, shownEvent);
        return { board: { kind, board: toLineupBoard(leaderboard), detail: live ? toLiveLineups(leaderboard) : null }, validUntil };
      }
      case LeaderboardKind.BRACKET: {
        // Every pick of a bracket is revealed at once, when it starts; only results change it after.
        const { leaderboard, live } = await this.bracketStandingsOf(contest);
        return { board: { kind, board: toBracketBoard(leaderboard), detail: live }, validUntil: null };
      }
      case LeaderboardKind.PICK_EM: {
        const { leaderboard, liveWeeks, validUntil } = await this.pickEmBoardOf(contest, new Set(), settledVersion);
        return { board: { kind, board: toPickEmBoard(leaderboard), detail: liveWeeks }, validUntil };
      }
      case LeaderboardKind.SURVIVOR: {
        const { leaderboard, liveWeeks, validUntil } = await this.survivorBoardOf(contest, new Set(), settledVersion);
        return { board: { kind, board: toSurvivorBoard(leaderboard), detail: liveWeeks }, validUntil };
      }
    }
  }

  /**
   * The same leaderboard for a contest already in hand, with no reader to check: what the live
   * standings emails read (#877), computed afresh from fields read now, so an email never
   * reports a board older than the scores that queued it.
   */
  async leaderboardOf(contest: ContestWithDraw, requestedSportEventId?: string): Promise<ContestLeaderboardModel> {
    return (await this.boardOf(contest, requestedSportEventId)).leaderboard;
  }

  /**
   * A lineup contest's board. `live` says whether the shown event was scored from its field; false
   * once its results are saved (#4159), when the board reads no field, pick or score of it and lists
   * no lineups: an opened row reads its own saved picks (`ContestEntryStandingService`).
   */
  private async boardOf(
    contest: ContestWithDraw,
    requestedSportEventId: string | undefined,
  ): Promise<{ leaderboard: ContestLeaderboardModel; live: boolean; validUntil: Date | null }> {
    const contestId = contest.id;
    const now = this.now();
    // No event's picks are revealed while the contest takes entries, unless a draw dealt them.
    if (contest.drawnAt === undefined && !hasContestBegun(contest)) {
      throw new CodedError('CONTEST_LEADERBOARD_PICKS_HIDDEN', 'The leaderboard is not available until contest picks are revealed.');
    }
    const events = await this.findContestEvents(contest);
    // A contest is created on its events (#2014), and an event with contests cannot be deleted
    // (EVENT_HAS_CONTESTS), so a contest past its picks being hidden always covers one.
    if (events.length === 0) {
      throw new Error(`Contest ${contestId} covers no event.`);
    }
    if (requestedSportEventId !== undefined && !events.some((event) => event.id === requestedSportEventId)) {
      throw eventNotInContest();
    }
    // Each event's picks are revealed at the contest's window on it: the lock of the slots it covers there (#3706).
    const reveals = (await this.findContestWindows(contest, events)).map(({ event, window }) => ({ event, reveal: picksRevealOf(contest, window, now) }));
    const revealed = reveals.filter(({ reveal }) => reveal.revealed).map(({ event }) => event);
    const shownEvent = requestedSportEventId === undefined
      ? revealed.at(-1)
      : revealed.find((event) => event.id === requestedSportEventId);
    if (!shownEvent) {
      throw new CodedError('CONTEST_LEADERBOARD_PICKS_HIDDEN', 'The leaderboard is not available until contest picks are revealed.');
    }

    const contestFormat = contest.typeDefinition.contestFormat;
    if (contestFormat !== ContestFormat.ROSTER) {
      throw new CodedError('CONTEST_FORMAT_MISMATCH', contestFormat === ContestFormat.SQUARES
          ? 'A squares contest\'s entries claim boxes, not a lineup: its grid is its leaderboard.'
          : 'A prediction contest\'s entries pick games, not a lineup: a bracket and a pick\'em pool each have their own leaderboard.');
    }
    const shownSlotId = firstCoveredSlotOfEvent(contest, shownEvent.id);
    if (shownSlotId === null) throw new Error(`Contest ${contestId} covers no slot of its event ${shownEvent.id}.`);
    const configuration = await loadContestScoringConfiguration(this.deps, contest);
    const countingRule = resolveContestCountingRule(configuration);
    // Every roster contest's rules carry countedScores (`contest-rules.ts`), so none is a broken row.
    if (!countingRule) {
      throw new Error(`Roster contest ${contestId} has no counting rule.`);
    }
    const scoring = resolveContestScoringDefinition(configuration);
    if (!scoring.ok) throw leaderboardScoringRefusal(contestId, scoring.reason);
    const { id: scoringDefinitionId, definition: scoringDefinition } = scoring;
    const { direction } = scoringDefinition;
    // Each event's standings are kept on its first covered slot (#2016) until slice 18.
    const settledByEvent = new Map<string, ContestEntrySlotStandingResult[]>();
    for (const standing of await this.deps.slotStandings.findByContest(contestId)) {
      const sportEventId = eventOfCoveredSlot(contest, standing.contestSeasonSlotId);
      if (sportEventId === null) continue;
      const settled = settledByEvent.get(sportEventId) ?? [];
      settled.push(standing);
      settledByEvent.set(sportEventId, settled);
    }

    // The contest's entries and their picks are read once for every event (#1162), and picks
    // only in the events scored live here: each one not settled, and not cancelled unless it is
    // shown. A settled event answers from its frozen standings alone, and a completed contest scores
    // none live: an event of it with nothing saved counted for nothing (#4052).
    const completed = contest.status === ContestStatus.COMPLETED;
    const contestEntries = await this.deps.entriesWithSquads.findOnRosterBoard(contestId);
    const scoredLive = completed ? [] : revealed.filter((event) => !settledByEvent.has(event.id)
      && (event.id === shownEvent.id || event.status !== SportEventStatus.CANCELLED));
    const live = scoredLive.includes(shownEvent);
    const picks = await loadEventPicks(this.deps, contestEntries.map((entry) => entry.id), scoredLive.map((event) => event.id), scoring.rosterPickPool);

    // Each revealed event's standings: frozen once it settled, else computed from its field.
    const eventScores: ContestEntryEventScore[] = [];
    // Each event's places, for a one-slot contest's totals to keep its tiebreaker order (#368).
    const eventPlaces: Array<{ entryId: string; position: number | null }> = [];
    const resultsByEntry = new Map<string, ContestEntryEventResultRow[]>();
    const entriesById = new Map<string, LeaderboardEntryOf<ContestEntryWithSquad>>();
    // The shown event's field, scored, while it is live.
    let shown: { field: SportEventParticipantView[]; matches: SportEventRoundMatchStructure[]; rows: ContestEntryStandingRow[] } = { field: [], matches: [], rows: [] };
    for (const event of revealed) {
      const entries = submittedLeaderboardEntries(contestEntries, { sportEventId: event.id, entrySlotId: entryOnlySlotOf(contest) }, picks.inField);
      for (const entry of entries) entriesById.set(entry.id, entry);
      const settled = settledByEvent.get(event.id) ?? [];
      if (completed && countedForContest(contest, event.id)) requireSavedStandings(contestId, entries.map((entry) => entry.id), settled);
      const uncounted = event.status === SportEventStatus.CANCELLED || (completed && settled.length === 0);
      const isShown = event.id === shownEvent.id;
      let rows: ContestEntryStandingRow[] = [];
      if (scoredLive.includes(event)) {
        // The board lists the shown event's rows; any other event is scored alone.
        const shownField = isShown ? loadLeaderboardField(this.deps, contest, event.id) : null;
        const [field, matches] = await Promise.all([shownField ?? loadScoringField(this.deps, contest, event.id), loadScoredMatches(this.deps, event, scoring.scoring)]);
        const fieldScores = await scoreContestField(this.deps, { contestId, sportEventId: event.id, field, matches, event, scoring: scoring.scoring, coverage: scoring.coverage });
        rows = rankContestEvent({ field, scores: fieldScores, countingRule, direction, submitted: entries, tiebreaker: configuration?.tiebreaker ?? null }).rows;
        if (shownField !== null) shown = { field: await shownField, matches, rows };
      }
      // A cancelled event counts for nothing (#743): its picks still show, but no result of it
      // reaches an entry's events or its total.
      if (uncounted) continue;
      // A settled event answers from its frozen standings, which also hold the entries that
      // missed it (#714); a live one from the rows computed above.
      const results = settled.length === 0
        ? rows.map((row) => ({ entryId: row.entryId, score: row.score, position: row.position, displayPosition: row.displayPosition, scoredPickCount: row.scoredPickCount }))
        : settled.map((standing) => ({
          entryId: standing.contestEntryId,
          score: standing.totalScore,
          position: standing.position,
          displayPosition: standing.displayPosition,
          scoredPickCount: standing.scoredPickCount,
        }));
      eventPlaces.push(...results.map((result) => ({ entryId: result.entryId, position: result.position })));
      for (const result of results) {
        eventScores.push({ entryId: result.entryId, score: result.score, scoredPickCount: result.scoredPickCount });
        // Pushed in the contest's event order, so each entry's results read in that order.
        const entryResults = resultsByEntry.get(result.entryId) ?? [];
        entryResults.push({ sportEventId: event.id, score: result.score, position: result.position, displayPosition: result.displayPosition });
        resultsByEntry.set(result.entryId, entryResults);
      }
    }
    // An entry that missed every revealed event it has a standing for (#714) is on the board by
    // that standing alone, with no picks.
    for (const entry of contestEntries) {
      if (!entriesById.has(entry.id) && resultsByEntry.has(entry.id)) {
        entriesById.set(entry.id, toLeaderboardEntryInput(entry, [], entryOnlySlotOf(contest)));
      }
    }
    const shownRows = new Map(shown.rows.map((row) => [row.entryId, row]));

    let totals = rankContestTotals([...entriesById.values()], eventScores, direction, oneSlotPlaces(contest, eventPlaces));
    // A settled contest answers from its frozen totals (#246); a live one sums its events. Both
    // count picks under the contest's counting rule as configured (#2016).
    if (completed) {
      const standings = await this.deps.standings.findByContest(contestId);
      // An entry with no result in any event that counted (#743) has no standing, and shows unscored.
      requireSavedStandings(contestId, resultsByEntry.keys(), standings);
      totals = applySettledContestTotals(totals, standings.map(toSettledStanding));
    }

    // Live before the first score (#1768, #2632), every entry holds 1st together; a final board
    // with nothing scored (every event cancelled) keeps its entries unplaced, never crowning all.
    const standsLevel = doesBoardStandLevel(contest, totals, (total) => total.score !== null);
    const levelPlace = scoreRankOf(1, totals.length > 1);
    // A whole-Season entry's teams with no row in the shown event's field (#2971): listed beside
    // its picks, scoring nothing there, and out once that field is known to be whole.
    const outsideShownField = picks.outsideField.get(shownEvent.id);
    const standingWithNoRow = knockoutStandingWithNoFieldRow(shown.field.some((row) => row.holdsSeat !== null), shown.matches, shownEvent);
    const leaderboardEntries: ContestLeaderboardEntryRow[] = totals.map((total) => {
      const shownRow = shownRows.get(total.entryId);
      return {
        entryId: total.entryId,
        entryName: total.entryName,
        entryNumber: total.entryNumber,
        squadId: total.entry.squadId,
        squadName: total.entry.contestEntry.squadName,
        score: total.score,
        position: standsLevel ? levelPlace.position : total.position,
        displayPosition: standsLevel ? levelPlace.displayPosition : total.displayPosition,
        podiumPlace: contestPodiumPlace(contest, total.position),
        tiebreakerValue: total.entry.tiebreakerValue,
        scoredPickCount: shownRow?.scoredPickCount ?? 0,
        picks: shownRow?.picks ?? [],
        picksOutsideField: (outsideShownField?.get(total.entryId) ?? []).map((pick) => ({
          pickId: pick.id,
          participantId: pick.seasonTeam.participantId,
          participantName: pick.seasonTeam.participantName,
          pickedAt: pick.pickedAt,
          standing: standingWithNoRow,
        })),
        events: resultsByEntry.get(total.entryId) ?? [],
      };
    });

    // The board shows only the events revealed now: the next window to lock reveals another (#3706).
    const nextReveal = reveals
      .flatMap(({ reveal }) => (reveal.revealsAt === null ? [] : [reveal.revealsAt]))
      .reduce<Date | null>((soonest, revealsAt) => (soonest === null || revealsAt < soonest ? revealsAt : soonest), null);
    const leaderboard: ContestLeaderboardModel = {
      contestId,
      contestStatus: contest.status,
      // Right for as long as the board is kept: a status move gives its event a new results
      // version, and the board is not sent from the next reveal on (`validUntil`).
      events: reveals.map(({ event, reveal }) => boardEventOf(event, reveal.revealed)),
      sportEventId: shownEvent.id,
      contestSeasonSlotId: shownSlotId,
      sport: shownEvent.sport,
      participantType: shownEvent.participantType,
      scoringFamily: shownEvent.scoringFamily,
      scoringDefinitionId,
      // #1740 — M of "best N of M": the picks a full entry holds, said once in the header.
      countingRule: { ...countingRule, pickCount: resolveLineupSize(configuration?.rules, await this.pickedTierCount(contest, shownEvent.id)) },
      // #1748 — whether the board has an Upset column, which members cannot read from the settings.
      upsetBonus: hasUpsetBonus(scoring.scoring),
      unplayedRoundToPar: unplayedRoundToParOf(scoring.scoring),
      // A settled event is on no round.
      currentRound: currentRoundOfField(shown.field),
      participants: shown.field,
      entries: leaderboardEntries,
      standsLevel,
    };
    return { leaderboard, live, validUntil: nextReveal };
  }

  /** How many tiers the set the contest picks an event's lineups from has (#4159, #4176), live or settled, asked without its field; 0 for a contest that picks by no tier. */
  private async pickedTierCount(contest: ContestWithDraw, sportEventId: string): Promise<number> {
    return contest.typeDefinition.picksBy === LineupValue.TIER
      ? this.deps.tiers.countTiersOfSet(sportEventId, contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds))
      : 0;
  }

  /**
   * A bracket contest's leaderboard (#721): every submitted entry's points, the most it can still
   * reach, and its place, once the event has started and picks are revealed. A COMPLETED contest
   * answers from what its settle saved (`loadSettledBracket`), so a later result correction
   * changes nothing on it. The kept board is every reader's; the viewer's own best entry is added
   * to the answer, whose tag then names their team.
   */
  async getBracketLeaderboard(contestId: string, requesterUserId: string, narrowing: { mine?: boolean } = {}): Promise<LeaderboardRead<OwnBracketBoard> & { times: CheckTimes }> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    const [kept, squadId] = await Promise.all([this.cachedLeaderboardOf(head, LeaderboardKind.BRACKET, DEFAULT_BOARD), this.findActiveSquadId(head.leagueId, requesterUserId)]);
    const own = { etag: viewerEtag(kept.etag, squadId), board: { ...kept.board, myBestEntryId: bestPlacedEntryId(kept.board.entries, squadId) } };
    const read = narrowedBoard(own, { mineOf: narrowing.mine ? squadId : undefined });
    return { ...read, times: boardCheckTimesOf(read.board.contestStatus, this.now()) };
  }

  /**
   * The same bracket leaderboard for a contest already in hand, with no reader to check: what the
   * bracket round emails read (#877), each entry's champion pick among them.
   */
  async bracketStandingsOf(contest: ContestWithDraw): Promise<{ leaderboard: BracketLeaderboardModel; live: LiveBracket | null }> {
    const contestId = contest.id;
    if (contest.contestType !== ContestType.BRACKET) {
      throw new CodedError('CONTEST_FORMAT_MISMATCH', 'Only a bracket contest has a bracket leaderboard.');
    }
    const now = this.now();
    const event = (await this.findContestEvents(contest)).at(0);
    const window = event ? (await this.findContestWindows(contest, [event])).at(0)?.window : undefined;
    if (!event || !window || !areEventPicksRevealed(contest, window, now)) {
      throw new CodedError('CONTEST_LEADERBOARD_PICKS_HIDDEN', 'The leaderboard is not available until contest picks are revealed.');
    }
    const boardOf = (finalTotalPoints: number | null, entries: BracketLeaderboardEntryRow[], standsLevel: boolean, live: LiveBracket | null) => ({
      live,
      leaderboard: {
        contestId,
        contestStatus: contest.status,
        // The board is refused until its event's picks are revealed.
        events: [boardEventOf(event, true)],
        standsLevel,
        eventCancelled: event.status === SportEventStatus.CANCELLED,
        finalTotalPoints,
        tiebreakerSeriesFormat: finalSlotOf(contest.coveredSlots)?.seriesFormat ?? null,
        entries: entries.sort((left, right) => left.position - right.position || left.entryNumber - right.entryNumber || left.entryName.localeCompare(right.entryName)),
      },
    });
    // What every row says of its entry, live or settled.
    const rowOf = ({ entry, position, displayPosition, champion }: Pick<BracketEntryStanding<ContestEntryWithSquad>, 'entry' | 'position' | 'displayPosition' | 'champion'>) => ({
      entryId: entry.id,
      entryName: entry.name,
      entryNumber: entry.entryNumber,
      squadId: entry.squadId,
      squadName: entry.squadName,
      position,
      displayPosition,
      podiumPlace: contestPodiumPlace(contest, position),
      champion,
    });
    if (contest.status === ContestStatus.COMPLETED) {
      const settled = await loadSettledBracket(this.deps, contest);
      return boardOf(settled.tiebreakerActual, settled.entries.map((standing) => ({
        ...rowOf(standing), points: standing.points, maxPossiblePoints: standing.points,
      })), false, null);
    }
    let standings: BracketStandings<ContestEntryWithSquad>;
    try {
      standings = await loadBracketStandings(this.deps, contest, event, (id, slotId) => this.deps.entriesWithSquads.findSubmittedForSlot(id, slotId));
    } catch (error) {
      if (!(error instanceof BracketScoringUnavailableError)) throw error;
      this.logger.error({ contestId, reason: error.reason }, 'bracket leaderboard refused: the contest cannot be scored');
      // A contest scored by another definition than knockout round points is one a bracket does not rank.
      throw leaderboardScoringRefusal(contestId, error.reason === 'NOT_KNOCKOUT_ROUND_POINTS' ? 'NOT_PARTICIPANT_SCORED' : error.reason);
    }
    // Level until a pick comes true: a pick on a round worth no points is right too.
    const standsLevel = doesBoardStandLevel(contest, standings.entries, ({ score }) => score.points !== 0 || score.correctPickCount !== 0);
    return boardOf(standings.tiebreakerActual, standings.entries.map((standing) => ({
      ...rowOf(standing), points: standing.score.points, maxPossiblePoints: standing.score.maxPossiblePoints,
    })), standsLevel, liveBracketOf(standings));
  }

  /**
   * Each ranked entry's place in each contest as it stands, by squad and contest id: what a cup's
   * "if it ended now" projection reads (#841), off the same leaderboard the contest page shows.
   * Before any picks are revealed nothing is ranked yet, so a contest's is empty, as it is for
   * squares, whose grid has no places until the contest settles. An entry with nothing scored has
   * no place and is left out. In the same statements however many contests (#1315): their keys
   * are read together, and the boards not kept are built side by side on reads batched across them
   * (#3114). A board that cannot be shown for another reason is logged and ranks nobody, so one
   * broken contest leaves the rest answered; any other failure fails the read. Takes
   * contests the caller has read, so none is read again.
   */
  async livePositionsOfMany(contests: readonly Pick<Contest, 'id' | 'contestType'>[]): Promise<Map<string, RankedContestEntry[]>> {
    const subjects = contests.flatMap((contest): BoardSubject[] => {
      // A cup's contests come with their type alone, so what the type is is asked here.
      const kind = leaderboardKindOf({ typeDefinition: this.deps.contestTypeDefinitions.definitionOf(contest.contestType) });
      return kind === null ? [] : [{ contestId: contest.id, kind, shownSlot: DEFAULT_BOARD }];
    });
    const outcomes = await this.leaderboards.getMany(subjects);
    return new Map(contests.map(({ id: contestId }): [string, RankedContestEntry[]] => {
      const subject = subjects.find((each) => each.contestId === contestId);
      const outcome = subject === undefined ? undefined : outcomes.get(subject);
      if (outcome === undefined) return [contestId, []];
      if (outcome.status === 'fulfilled') return [contestId, positionsOn(outcome.value.board.stored.board)];
      const error: unknown = outcome.reason;
      if (!(error instanceof CodedError) || error.code === 'CONTEST_NOT_FOUND') throw error;
      if (error.code === 'CONTEST_LEADERBOARD_PICKS_HIDDEN') {
        this.logger.debug({ contestId }, 'live board: picks are not revealed yet, so nothing is ranked');
      } else {
        this.logger.warn({ contestId, code: error.code }, 'live board: the leaderboard cannot be shown, so its entries have no place');
      }
      return [contestId, []];
    }));
  }

  /**
   * A pick'em contest's season leaderboard (#717): each entry that submitted a week, with its
   * season total and place, its picks right so far, and how many are winning in games being played
   * (#4097). A settled week counts as its settle saved it, with no score read; a week under way is
   * scored live, from its own games. A COMPLETED contest's totals and places are the frozen ones.
   */
  async getPickEmLeaderboard(contestId: string, requesterUserId: string, narrowing: { mine?: boolean; search?: string } = {}): Promise<LeaderboardRead<PickEmBoard> & { times: CheckTimes }> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    const read = await this.narrowedRead(head, requesterUserId, await this.cachedLeaderboardOf(head, LeaderboardKind.PICK_EM, DEFAULT_BOARD), narrowing);
    return { ...read, times: boardCheckTimesOf(read.board.contestStatus, this.now()) };
  }

  /** The same pick'em leaderboard for a contest already in hand, with no reader to check: what the week results emails read (#877). */
  async pickEmLeaderboardOf(contest: ContestWithDraw, toldWeekIds: ReadonlySet<string>): Promise<PickEmLeaderboardModel> {
    return (await this.pickEmBoardOf(contest, toldWeekIds, null)).leaderboard;
  }

  /** The pick'em leaderboard, with the next week to start or game to kick off, whose picks it reveals (#1435). */
  private async pickEmBoardOf(contest: ContestWithDraw, namedWeekIds: ReadonlySet<string>, settledVersion: string | null): Promise<{ leaderboard: PickEmLeaderboardModel; liveWeeks: ReadonlyMap<string, LivePickEmWeek>; validUntil: Date | null }> {
    const contestId = contest.id;
    if (contest.contestType !== ContestType.PICK_EM) {
      throw new CodedError('CONTEST_FORMAT_MISMATCH', 'Only a pick\'em contest has a pick\'em leaderboard.');
    }
    const scoring = await loadPickEmScoring(this.deps, contestId);
    const now = this.now();
    // Over several weeks the settled ones arrive totalled, in one read of their saved standings
    // (#4098): no settled week's own rows are read but those of a week named, and of the one week
    // of a contest covering one, whose total keeps that week's places. The totals are the board's
    // settled part: kept under the settled version, so a live score reads them again from no row.
    // A completed contest reads neither: its totals are the final standings its settle saved.
    const severalWeeks = contest.coveredSlots.length > 1;
    const completed = contest.status === ContestStatus.COMPLETED;
    const [events, counted] = await Promise.all([
      this.findContestEvents(contest),
      this.deps.entriesWithSquads.findSubmittedWithSquad(contestId),
    ]);

    // A pick'em week is a covered slot (18.A0): a weekly league's event plays one, a ONE_EVENT
    // season's event every week. Each week opens and is revealed on its own slot's window. A
    // cancelled week counts for nothing (#743), so it is settled as it stands.
    const eventsById = new Map(events.map((event) => [event.id, event]));
    const contestWeeks = contestWeeksOf(contest, eventsById).map((week) => {
      const window = cutoffTiming(contestCutoff({ typeDefinition: contest.typeDefinition, squaresGame: undefined, coveredSlots: [week.slot] }), week.event, []);
      const weekId = week.slot.contestSeasonSlotId;
      const cancelled = week.slot.status === SeasonSlotStatus.CANCELLED;
      return { ...week, weekId, cancelled, settled: cancelled || week.slot.gamesSettled, started: areEventPicksRevealed(contest, window, now) };
    });
    if (completed) requireSettledWeeks(contest, contestWeeks.map(({ weekId, settled, cancelled }) => ({ contestSeasonSlotId: weekId, settled, cancelled })));
    const isLive = (week: (typeof contestWeeks)[number]) => week.started && !week.settled;
    // A ranked pick'em's polls in one read for every week being played (#2165).
    const polls = await loadPickEmPolls(this.deps, scoring, [...new Set(contestWeeks.filter(isLive).map((week) => week.event.id))]);

    // The contest as read decides both sides: a week it calls settled is in the saved total and is
    // not scored live, and no other week is in it. The total is kept under those weeks too, so a
    // part kept before a week settled is never used after it.
    const settledWeekIds = contestWeeks.filter((week) => week.settled).map((week) => week.weekId).sort();
    const settledTotals = severalWeeks && !completed
      ? await this.deps.settledBoardParts.of(
        { contestId, kind: LeaderboardKind.PICK_EM },
        settledVersion === null ? null : JSON.stringify([settledVersion, settledWeekIds]),
        () => this.deps.slotStandings.sumByEntryOfContest(contestId, settledWeekIds),
      )
      : [];
    // The settled weeks whose own rows are read: each one named, and the one week of a contest covering one.
    const frozenRows = await this.deps.slotStandings.findOfContestInSlots(contestId, contestWeeks.filter((week) => week.settled && (!severalWeeks || namedWeekIds.has(week.weekId))).map((week) => week.weekId));
    const weeks = await Promise.all(contestWeeks.map(async (week) => {
      const { weekId, slot, event, settled } = week;
      const frozen = frozenRows.filter((standing) => standing.contestSeasonSlotId === weekId);
      // Only a week under way is scored live, from its own slot's results (#4052): a settled week
      // answers from its frozen standings, and one not started shows no points (#762).
      const live = isLive(week) ? await loadPickEmWeekStandings(this.deps, { typeDefinition: contest.typeDefinition, slot, sportEventId: event.id, scoring, entries: counted, polls }) : null;
      const cells = new Map<string, PickEmWeekCell>(live === null
        ? frozen.map((standing) => [standing.contestEntryId, {
          points: standing.totalScore,
          position: standing.position,
          displayPosition: standing.displayPosition,
          correctPickCount: standing.correctPickCount,
        }])
        : live.entries.map((standing) => [standing.entry.id, {
          points: standing.score.points,
          position: standing.position,
          displayPosition: standing.displayPosition,
          correctPickCount: standing.score.correctPickCount,
        }]));
      return {
        ...week,
        live,
        ownRows: live !== null || !severalWeeks || namedWeekIds.has(weekId),
        cells,
        winnerEntryIds: settled ? frozen.filter((standing) => standing.position === 1).map((standing) => standing.contestEntryId) : [],
      };
    }));

    // #4096 — a week being played keeps its games (`boardWeekGames`: postponed ones kept for their
    // chip) and picks beside the board, each side with its team and score, for an entry's opened row.
    const playedWeeks = weeks.flatMap(({ weekId, slot, event, live }) => (live === null ? [] : [{ weekId, event, live, games: boardWeekGames(live.weekMatches, slot.seasonSlotId, event.startDate) }]));
    const gameRowIds = weekGameFieldRowIds(playedWeeks.flatMap(({ games }) => games.map(({ match }) => match)));
    const gameRows = gameRowIds.length === 0 ? [] : await this.deps.fieldRows.findByIds(gameRowIds);
    const participantById = new Map((await this.deps.participants.findByIds([...new Set(gameRows.map((row) => row.participantId))])).map((participant) => [participant.id, participant]));
    const teamOf = teamByFieldRow(new Map(gameRows.map((row) => [row.id, gamePickTeamOf(row, participantById.get(row.participantId))])));
    const liveWeeks = new Map(playedWeeks.map(({ weekId, event, live, games }): [string, LivePickEmWeek] => {
      const isRevealed = (game: SportEventRoundMatchSchedule) => areMatchPicksRevealed(contest.typeDefinition.pickWindow, contest, event, game, now);
      const tiebreakerGame = slotTiebreakerGame(live.weekMatches);
      return [weekId, {
        games: new Map(games.map(({ match, kickoff, kickoffScheduled }) => [match.id, {
          sportEventRoundMatchId: match.id, kickoff, kickoffScheduled, status: match.status, ...scoredWeekGameSidesOf(match)(teamOf),
        }])),
        picksByEntry: livePickEmPicksOf(live, scoring, isRevealed),
        resultByEntry: new Map(live.entries.map(({ entry, displayPosition, score }) => [entry.id, { displayPosition, totalText: String(score.points) }])),
        tiebreakerRevealed: tiebreakerGame !== null && isRevealed(tiebreakerGame),
      }];
    }));

    // The running total: the settled weeks' saved totals and each week being played, ranked once.
    // A contest of one week is that week's own cells.
    const totals = new Map(rankContestTotals(
      counted,
      [
        ...settledTotals.map(({ contestEntryId, totalScore }) => ({ entryId: contestEntryId, score: totalScore, scoredPickCount: 0 })),
        ...weeks.flatMap(({ live, cells }) => (severalWeeks && live === null ? [] : [...cells].map(([entryId, cell]) => ({ entryId, score: cell.points, scoredPickCount: 0 })))),
      ],
      'HIGHER_IS_BETTER',
      // A one-week contest's total keeps the week's tiebreaker order (#368).
      oneSlotPlaces(contest, weeks.flatMap(({ cells }) => [...cells].map(([entryId, { position }]) => ({ entryId, position })))),
    ).map((total) => [total.entryId, total]));
    // A completed contest's totals are the saved ones: an entry with no week that counted has none, and stays unranked.
    const settledCorrect = new Map(settledTotals.map(({ contestEntryId, correctPickCount }) => [contestEntryId, correctPickCount ?? 0]));
    if (completed) {
      const standings = await this.deps.standings.findByContest(contestId);
      // Its settle ranked each entry that submitted a week that counted: each has a saved standing.
      const countedWeekIds = weeks.filter((week) => week.settled && !week.cancelled).map((week) => week.weekId);
      const ranked = counted.filter((entry) => countedWeekIds.some((weekId) => isEntrySubmittedOn(entry, weekId))).map((entry) => entry.id);
      requireSavedStandings(contestId, [...ranked, ...weeks.flatMap(({ cells }) => [...cells.keys()])], standings);
      for (const { contestEntryId, position, displayPosition, totalScore, correctPickCount } of standings) {
        const total = totals.get(contestEntryId);
        if (total !== undefined) totals.set(contestEntryId, { ...total, position, displayPosition, score: totalScore });
        if (severalWeeks) settledCorrect.set(contestEntryId, correctPickCount ?? 0);
      }
    }

    // Between games no pick can be winning, so there is no count to show.
    const gameInPlay = playedWeeks.some(({ live }) => live.gameInPlay);
    const rows = counted.map((entry): PickEmLeaderboardEntryRow => {
      const total = totals.get(entry.id);
      // The weeks whose own rows were read: each being played, each named, and a one-week contest's.
      const ownWeeks = weeks.flatMap(({ weekId, live, ownRows, cells }) => {
        if (!ownRows) return [];
        const cell = cells.get(entry.id);
        return [{ contestSeasonSlotId: weekId, live: live !== null, points: cell?.points ?? null, position: cell?.position ?? null, displayPosition: cell?.displayPosition ?? null, correctPickCount: cell?.correctPickCount ?? null }];
      });
      return {
        entryId: entry.id,
        entryName: entry.name,
        entryNumber: entry.entryNumber,
        squadId: entry.squadId,
        squadName: entry.squadName,
        // Unranked until the entry has a started week.
        position: total?.position ?? null,
        displayPosition: total?.displayPosition ?? null,
        podiumPlace: contestPodiumPlace(contest, total?.position ?? null),
        totalPoints: total?.score ?? 0,
        correctPickCount: (settledCorrect.get(entry.id) ?? 0) + ownWeeks.filter((week) => !severalWeeks || week.live).reduce((sum, week) => sum + (week.correctPickCount ?? 0), 0),
        winningInPlayPickCount: !gameInPlay ? null : [...liveWeeks.values()].reduce((sum, { picksByEntry }) => sum + (picksByEntry.get(entry.id) ?? []).filter((pick) => pick.winningNow).length, 0),
        weeks: ownWeeks.map(({ live: _live, ...week }) => week),
      };
    }).sort((left, right) =>
      (left.position ?? Number.MAX_SAFE_INTEGER) - (right.position ?? Number.MAX_SAFE_INTEGER)
      || left.entryNumber - right.entryNumber
      || left.entryName.localeCompare(right.entryName));

    const leaderboard: PickEmLeaderboardModel = {
      contestId,
      contestStatus: contest.status,
      // Level until a pick comes true.
      standsLevel: doesBoardStandLevel(contest, rows, (row) => row.correctPickCount !== 0),
      currentWeekId: boardCurrentWeek(contestWeeks)?.weekId ?? null,
      mode: scoring.mode,
      againstTheSpread: scoring.pickBasis === GamePickBasis.AGAINST_THE_SPREAD,
      rankedTopN: scoring.rankedTopN,
      weeks: weeks.map((week) => ({ contestSeasonSlotId: week.weekId, name: week.name, status: boardWeekStatus(week), started: week.started, winnerEntryIds: week.winnerEntryIds })),
      entries: rows,
    };
    const liveGames = playedWeeks.flatMap(({ live }) => live.weekMatches);
    return { leaderboard, liveWeeks, validUntil: soonestAfter(now, [...events.map((event) => event.startDate), ...contestWeeks.map((week) => week.slot.locksAt), ...liveGames.map((game) => game.scheduledDate)]) };
  }

  /**
   * A survivor contest's leaderboard (#719): each entry that submitted a week, whether it is still
   * in or the week that put it out, its weeks survived and its pick in the week being played from
   * that game's kickoff, entries still in first. A settled week is what its settle saved, with no
   * game read; an open week is read live from its own games. A
   * COMPLETED contest's places, weeks survived and weeks out are the ones frozen at settlement.
   */
  async getSurvivorLeaderboard(contestId: string, requesterUserId: string, narrowing: { mine?: boolean; search?: string } = {}): Promise<LeaderboardRead<SurvivorBoard> & { times: CheckTimes }> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    const read = await this.narrowedRead(head, requesterUserId, await this.cachedLeaderboardOf(head, LeaderboardKind.SURVIVOR, DEFAULT_BOARD), narrowing);
    return { ...read, times: boardCheckTimesOf(read.board.contestStatus, this.now()) };
  }

  /**
   * The same survivor standings for a contest already in hand, with no reader to check, and the teams
   * picked in the settled weeks named: what the week results emails read (#877).
   */
  async survivorLeaderboardOf(contest: ContestWithDraw, toldWeekIds: ReadonlySet<string>): Promise<SurvivorLeaderboardModel> {
    return (await this.survivorBoardOf(contest, toldWeekIds, null)).leaderboard;
  }

  /**
   * The survivor leaderboard, with the next kickoff of the season's games, whose picks it reveals (#1435).
   * A settled week's picks are left out, but for the weeks named, whose teams alone are read.
   */
  private async survivorBoardOf(contest: ContestWithDraw, namedWeekIds: ReadonlySet<string>, settledVersion: string | null): Promise<{ leaderboard: SurvivorLeaderboardModel; liveWeeks: BoardDetails[typeof LeaderboardKind.SURVIVOR]; validUntil: Date | null }> {
    const contestId = contest.id;
    if (contest.contestType !== ContestType.SURVIVOR) {
      throw new CodedError('CONTEST_FORMAT_MISMATCH', 'Only a survivor contest has a survivor leaderboard.');
    }
    const now = this.now();
    // The contest's own rules: the season is worked out by them and the board carries them (#3162).
    const rules = await this.deps.configurations.findRulesByContest(contestId);
    if (rules?.contestType !== ContestType.SURVIVOR) throw new Error(`Survivor contest ${contestId} has no survivor rules.`);
    // The weeks being played show their games' scores, so their results are read, each week's own (#4052).
    const readOpenGames: OpenWeekGamesRead<SportEventRoundMatchResults> = async (open) =>
      (await Promise.all(open.map(({ sportEventId, seasonSlotId }) => this.deps.gameResults.slotResults(sportEventId, seasonSlotId)))).flat();
    const counted = await this.deps.entriesWithSquads.findSubmittedWithSquad(contestId);
    // What the settled weeks saved is the board's settled part (#4098): every entry's saved weeks in
    // one statement, kept under the settled version, so a live score reads them again from no row.
    // The season reads which weeks are settled first, then what they saved: the saved rows are kept
    // under those weeks too, so rows kept before a week settled are never used after it.
    let settledWeekIds: string[] = [];
    const settledSlots: SurvivorRecordsReadDeps['slotStandings'] = {
      findSettledGameSlots: async (contestIds) => {
        const slots = await this.deps.slotStandings.findSettledGameSlots(contestIds);
        settledWeekIds = slots.map((slot) => slot.contestSeasonSlotId).sort();
        return slots;
      },
      findSettledSurvivorWeeks: (entryIds) => this.deps.settledBoardParts.of(
        { contestId, kind: LeaderboardKind.SURVIVOR },
        settledVersion === null ? null : JSON.stringify([settledVersion, settledWeekIds]),
        () => this.deps.slotStandings.findSettledSurvivorWeeks(entryIds),
      ),
    };
    const season = await loadSurvivorSeason({ ...this.deps, slotStandings: settledSlots }, contest, counted, now, rules.lives, readOpenGames);
    if (contest.status === ContestStatus.COMPLETED) requireSettledWeeks(contest, season.weeks);
    // A settled week's games are not read: an opened row reads its own picks from what its settle saved.
    const gameById = new Map(season.weeks.flatMap((week) => week.games.map((game) => [game.id, { week, game }] as const)));
    const isRevealed = (sportEventRoundMatchId: string) => {
      const found = gameById.get(sportEventRoundMatchId);
      return found !== undefined && areMatchPicksRevealed(contest.typeDefinition.pickWindow, contest, found.week.event, found.game, now);
    };
    // Only a submitted week's pick is shown, from its game's kickoff: a draft one never counted,
    // and the entry is out for not submitting.
    // Each week is submitted on its own slot (18.A0).
    const shownPick = (entry: ContestEntryWithSquad, contestSeasonSlotId: string, pick: SurvivorSeasonPick | undefined) =>
      pick !== undefined && isEntrySubmittedOn(entry, contestSeasonSlotId) && (namedWeekIds.has(contestSeasonSlotId) || isRevealed(pick.sportEventRoundMatchId))
        ? pick
        : undefined;
    const shown = season.entries.flatMap(({ entry, picks }) =>
      [...picks].flatMap(([contestSeasonSlotId, pick]) => shownPick(entry, contestSeasonSlotId, pick) ?? []));
    // Each shown pick's opponent (#1757): the other side of its game, by its field row.
    const opponentRowOf = (pick: SurvivorSeasonPick) => {
      const game = gameById.get(pick.sportEventRoundMatchId)?.game;
      if (!game) return null;
      const side = sideOfParticipant(game, pick.sportEventParticipantId);
      return side === null ? null : opposingSideOf(game, side.sideNumber).sportEventParticipantId;
    };
    const opponentRowIds = [...new Set(shown.flatMap((pick) => opponentRowOf(pick) ?? []))];
    const participantOfRow = new Map((opponentRowIds.length === 0 ? [] : await this.deps.fieldRows.findByIds(opponentRowIds))
      .map((row) => [row.id, row.participantId]));
    const participantIds = new Set([...shown.map((pick) => pick.participantId), ...participantOfRow.values()]);
    const participantById = new Map((participantIds.size === 0 ? [] : await this.deps.participants.findByIds([...participantIds]))
      .map((participant) => [participant.id, participant]));
    const gameOf = (pick: SurvivorSeasonPick): SurvivorLeaderboardPickGameRow | null => {
      const game = gameById.get(pick.sportEventRoundMatchId)?.game;
      const opponentRow = opponentRowOf(pick);
      const opponentId = opponentRow === null ? undefined : participantOfRow.get(opponentRow);
      const opponent = opponentId === undefined ? undefined : participantById.get(opponentId);
      if (game && opponentRow !== null && !opponent) {
        // A data gap, not a side still to be decided: the team shows, its game does not.
        this.logger.warn({ contestId, sportEventRoundMatchId: game.id, participantId: opponentId ?? null, fieldRowId: opponentRow }, 'survivor leaderboard pick game opponent missing');
      }
      // An opponent is found only from the picked team's side, so the side is there whenever it is.
      const pickedSide = game ? sideOfParticipant(game, pick.sportEventParticipantId) : null;
      if (!game || !opponent || pickedSide === null) return null;
      return {
        opponent: opponent.name,
        opponentShortName: opponent.shortName ?? null,
        sideNumber: pickedSide.sideNumber,
        homeAway: matchHomeAwayOf(game, pickedSide.sideNumber),
        scheduledDate: game.scheduledDate,
        status: game.status,
        outcome: pickedSide.outcome,
        teamScore: matchScoreOf(game, pickedSide.sideNumber),
        opponentScore: matchScoreOf(game, opposingSideOf(game, pickedSide.sideNumber).sideNumber),
      };
    };
    // A completed season's places, weeks survived and weeks out are the ones its settle saved (#4194).
    const savedSeasonOf = contest.status === ContestStatus.COMPLETED ? savedSurvivorSeasons(contestId, await this.deps.standings.findSettledSurvivorStandings(contestId)) : null;

    const entries = season.entries.map(({ entry, run, picks, alive, ...live }) => {
      const { position, displayPosition, weeksSurvived, eliminatedInSlotId, alive: stillIn } = savedSeasonOf === null
        ? { position: live.position, displayPosition: live.displayPosition, weeksSurvived: run.weeksSurvived, eliminatedInSlotId: run.eliminatedInSlotId, alive }
        : savedSeasonOf(entry.id);
      return {
        entryId: entry.id,
        entryName: entry.name,
        entryNumber: entry.entryNumber,
        squadId: entry.squadId,
        squadName: entry.squadName,
        alive: stillIn,
        eliminatedInSlotId,
        weeksSurvived,
        // Not saved: the board of a completed contest answers none (`toSurvivorLeaderboard`).
        livesLeft: run.livesLeft,
        position,
        displayPosition,
        podiumPlace: contestPodiumPlace(contest, position),
        weeks: season.weeks.map(({ contestSeasonSlotId }, index) => {
          const pick = shownPick(entry, contestSeasonSlotId, picks.get(contestSeasonSlotId));
          const team = pick === undefined ? undefined : participantById.get(pick.participantId);
          return {
            contestSeasonSlotId,
            outcome: run.weeks[index]?.outcome ?? null,
            team: team?.name ?? null,
            teamShortName: team?.shortName ?? null,
            game: pick === undefined || team === undefined ? null : gameOf(pick),
          };
        }),
      };
    }).sort((left, right) => left.position - right.position || left.entryNumber - right.entryNumber || left.entryName.localeCompare(right.entryName));

    // A week is decided once its outcome is known: settled, cancelled, or every game final or called off.
    // Decided on the week's own games, never its event's status: a playoff's round is decided while
    // the playoffs play on (#2695).
    const decidedOf = (week: (typeof season.weeks)[number]) =>
      week.settled || week.cancelled || (week.games.length > 0 && week.games.every((game) => isMatchDecided(game.status)));
    const currentWeek = boardCurrentWeek(season.weeks);
    const leaderboard: SurvivorLeaderboardModel = {
      contestId,
      contestStatus: contest.status,
      standsLevel: doesBoardStandLevel(contest, entries, (entry) => entry.weeks.some(({ outcome }) => outcome !== null && outcome !== SurvivorWeekOutcome.PENDING)),
      rules,
      stillInCount: entries.filter(({ alive }) => alive).length,
      currentWeekId: currentWeek?.contestSeasonSlotId ?? null,
      liveWeekId: boardCurrentWeekLive(currentWeek, decidedOf) ? currentWeek?.contestSeasonSlotId ?? null : null,
      isFinal: contest.status === ContestStatus.COMPLETED,
      weeks: season.weeks.map((week, index) => ({
        contestSeasonSlotId: week.contestSeasonSlotId,
        name: week.name,
        status: boardWeekStatus(week),
        started: week.started,
        aliveCount: week.started && !week.cancelled
          // Still in after the week: those who survived it or lost a life they stay in with (#1754),
          // and those whose game is still to finish.
          ? season.entries.filter(({ run }) => {
            const outcome = run.weeks[index]?.outcome ?? null;
            return outcome === SurvivorWeekOutcome.SURVIVED || outcome === SurvivorWeekOutcome.LIFE_LOST || outcome === SurvivorWeekOutcome.PENDING;
          }).length
          : 0,
      })),
      entries,
    };
    const validUntil = soonestAfter(now, season.weeks.flatMap((week) => [week.event.startDate, week.startDate, week.locksAt, ...week.games.map((game) => game.scheduledDate)]));
    // #4097 — a week that has not settled keeps how it is going, and its shown pick, beside the board
    // for an entry's opened row; a settled one is saved rows.
    const liveWeeks = new Map(season.weeks.flatMap(({ contestSeasonSlotId, settled }, index) => (settled ? [] : [[
      contestSeasonSlotId,
      new Map(entries.flatMap(({ entryId, weeks }) => {
        const week = weeks.at(index);
        return week === undefined ? [] : [[entryId, { outcome: week.outcome, pick: toLiveSurvivorPick(week) }] as const];
      })),
    ] as const])));
    return { leaderboard, liveWeeks, validUntil };
  }

  /**
   * Enters the caller's squad in a contest: a new draft entry with a default name and no picks,
   * while entries are open and neither the squad's nor the contest's entry limit is reached.
   */
  async createEntry(
    contestId: string,
    userId: string,
  ): Promise<ContestEntryDetailDto> {
    this.logger.debug({ contestId, userId }, 'contest entry create start');
    const context = await this.getEntryContext(contestId, userId, 'act');
    if (!(await this.areEntriesOpen(context.contest))) {
      this.logger.warn({ contestId, userId, status: context.contest.status }, 'contest entry create locked contest');
      throw entriesLockedError();
    }
    await this.assertEntryFieldReady(context.contest, userId);

    const squad = await this.requireSquadForEntry(activeSquadMembershipOf(context, userId));
    const maxEntriesPerSquad = await this.getMaxEntriesPerSquad(contestId);
    // Checked live against the plan the league is on now (#947): a contest keeps no plan of its
    // own, only its expansion (#980), which the repository reads under the contest's lock.
    const entitlements = await this.deps.planEntitlements.forLeague(context.contest.leagueId);
    const result = await this.deps.entries.create({
      contestId,
      squadId: squad.id,
      // Numbered, and the team's limit checked, under the contest's lock, so a double press or
      // two co-owners at once never take one number twice.
      nameOf: (entryNumber) => buildDefaultEntryName(squad.name, entryNumber),
      // Born a draft on each slot row it has (#2016); the owner submits each once its lineup is
      // complete (#481, #713).
      contestSeasonSlotIds: entrySlotIdsOf(context.contest),
    }, { entriesPerContest: (expandedTo) => contestEntriesCap(entitlements, expandedTo), entriesPerSquad: maxEntriesPerSquad }).catch((error: unknown) => {
      // The team renamed another entry to the name this one would take (#3151).
      if (takenKeyOf(error) !== UniqueKey.CONTEST_ENTRY_NAME) throw error;
      this.logger.warn({ contestId, userId, squadId: squad.id }, 'contest entry create default name taken');
      throw new CodedError('CONTEST_ENTRY_DEFAULT_NAME_TAKEN', 'Another of your entries already has the name a new entry would take. Rename it, then add the entry.');
    });
    // A root admin deleted the team after the checks above, while this entry waited on it (#3532).
    if (result.status === 'squadGone') {
      this.logger.warn({ contestId, userId, squadId: squad.id }, 'contest entry create team deleted');
      throw new CodedError('SQUAD_NOT_FOUND', 'Your team was deleted, so it can no longer enter this contest.');
    }
    if (result.status === 'squadLimitReached') {
      this.logger.warn({ contestId, userId, squadId: squad.id, maxEntriesPerSquad: result.entriesPerSquad }, 'contest entry create entry limit reached');
      throw new CodedError('CONTEST_ENTRY_LIMIT_REACHED', 'You already have the most entries this contest allows');
    }
    if (result.status === 'contestFull') {
      this.logger.warn({
        contestId,
        userId,
        entriesPerContest: result.entriesPerContest,
      }, 'contest entry create contest full');
      throw new CodedError('CONTEST_FULL', 'This contest is full');
    }
    // The draw closed entries after the window check above: it ran while this entry was on its way in.
    if (result.status === 'contestDrawn') {
      this.logger.warn({ contestId, userId }, 'contest entry create locked by draw');
      throw entriesLockedError();
    }
    const dto = await this.loadOwnEntryDetail(result.entry.id, context.contest);
    this.logger.info({
      contestId,
      userId,
      squadId: squad.id,
      entryId: dto.id,
    }, 'contest entry create completed');
    return dto;
  }

  /**
   * Withdraws one of the viewer's team's entries, with its picks, boxes and predictions (#2673):
   * allowed until the contest's entry cutoff for every contest type, picks made or not, and
   * refused with CONTEST_ENTRY_LOCKED after it (or once a random draw has dealt). A team with more
   * than one entry names the one it withdraws; an entry of another team is not found.
   */
  async withdrawEntry(
    contestId: string,
    entryId: string,
    userId: string,
  ): Promise<void> {
    this.logger.debug({ contestId, entryId, userId }, 'contest entry withdraw start');
    const context = await this.getEntryContext(contestId, userId, 'act');
    if (!(await this.areEntriesOpen(context.contest))) {
      this.logger.warn({ contestId, entryId, userId, status: context.contest.status }, 'contest entry withdraw locked contest');
      throw entriesLockedError();
    }
    const squadMembership = activeSquadMembershipOf(context, userId);

    if (!(await this.deps.entries.isEntryOfSquad(entryId, contestId, squadMembership.squadId))) {
      this.logger.warn({ contestId, entryId, userId, squadId: squadMembership.squadId }, 'contest entry withdraw missing owned entry');
      throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contestId} and squad ${squadMembership.squadId}`);
    }

    const deleted = await this.deps.entries.delete(entryId);
    if (deleted.status === 'contestDrawn') {
      this.logger.warn({ contestId, entryId, userId }, 'contest entry withdraw locked by draw');
      throw entriesLockedError();
    }
    this.logger.info({ contestId, entryId, userId }, 'contest entry withdraw completed');
  }

  /**
   * Changes the name or the roster tiebreaker guess of one of the caller's squad's entries, while
   * the contest's entries are open.
   * Don't use for: a prediction contest's tiebreaker, which is saved with its picks. Use
   * `PredictionService.saveGamePicks`.
   */
  async updateEntry(
    contestId: string,
    entryId: string,
    userId: string,
    updates: EntryDetailsChange,
  ): Promise<ContestEntryDetailDto> {
    this.logger.debug({
      contestId,
      entryId,
      userId,
      updateKeys: Object.keys(updates),
    }, 'contest entry update start');
    const context = await this.getEntryContext(contestId, userId, 'act');
    const squadMembership = activeSquadMembershipOf(context, userId);

    if (!(await this.deps.entries.isEntryOfSquad(entryId, contestId, squadMembership.squadId))) {
      this.logger.warn({ contestId, entryId, userId }, 'contest entry update missing owned entry');
      throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found for contest ${contestId} and squad ${squadMembership.squadId}`);
    }

    await this.changeEntryDetails(context.contest, entryId, updates, 'name');
    const dto = await this.loadOwnEntryDetail(entryId, context.contest);
    this.logger.info({ contestId, entryId, userId }, 'contest entry update completed');
    return dto;
  }

  /**
   * The one judging and write of an entry's name and a roster entry's tiebreaker guess (#4313), in
   * the caller's unit of work, so what the caller writes beside it is saved with it or not at all.
   * Refused once the contest's entries have closed, for a name another of the team's entries has,
   * and for a guess the contest's tiebreaker does not take. The caller has checked that the entry
   * is the contest's and the member's own team's, and says which property its request spells the name
   * as, which the refusal of a taken name states (#4312).
   * Use it for: `updateEntry`, and the submits and the picks save that carry a name or a guess.
   * Don't use for: a prediction contest's tiebreaker, which `PredictionService` keeps per event.
   * Returns: the entry as written, its slot rows with it.
   */
  async changeEntryDetails(contest: ContestWithDraw, entryId: string, change: EntryDetailsChange, nameField: EntryNameField): Promise<ContestEntry> {
    const contestId = contest.id;
    if (!(await this.areEntriesOpen(contest))) {
      this.logger.warn({ contestId, entryId, status: contest.status }, 'contest entry details refused on a locked contest');
      throw entriesLockedError();
    }
    const guess = change.tiebreakerValue === undefined ? null : await this.rosterGuessTaken(contest, entryId, change.tiebreakerValue);

    // The request's shape refuses a blank name (`ContestEntryNameSchema`: trimmed, at least one character).
    // Unique among the team's entries in the contest, case ignored: the database's key decides
    // it at this write, so two renames at once cannot both take one name (#3151).
    const edit: ContestEntryEdit = {
      ...(change.name !== undefined && { name: change.name.trim() }),
      ...(guess !== null && { tiebreakerValue: guess }),
    };
    return this.deps.entries.edit(entryId, edit).catch((error: unknown) => {
      if (takenKeyOf(error) !== UniqueKey.CONTEST_ENTRY_NAME) throw error;
      this.logger.warn({ contestId, entryId }, 'contest entry details refused a duplicate name');
      throw new CodedError('CONTEST_ENTRY_NAME_DUPLICATE', 'You already have another entry with that name in this contest', { field: nameField });
    });
  }

  /**
   * Refuses a guess on an entry the contest's own tiebreaker does not take: another format's, none, or
   * one outside its range (#2018); and a clear, since an entry is submitted with its guess (#4323).
   * Returns: the guess to save; null when there is nothing to clear, on a contest with no tiebreaker.
   */
  private async rosterGuessTaken(contest: ContestWithDraw, entryId: string, guess: number | null): Promise<number | null> {
    const contestId = contest.id;
    // A bracket's tiebreaker rides with its picks, where its status is kept (#721).
    const contestFormat = contest.typeDefinition.contestFormat;
    if (contestFormat !== ContestFormat.ROSTER) {
      this.logger.warn({ contestId, entryId }, 'contest entry details refused a tiebreaker outside a roster contest');
      throw new CodedError('CONTEST_FORMAT_MISMATCH', contestFormat === ContestFormat.SQUARES
          ? 'A squares contest has no tiebreaker: its boxes win by the game\'s score.'
          : 'A prediction contest\'s tiebreaker is saved with its game picks.');
    }
    const tiebreaker = await this.deps.configurations.findTiebreakerByContest(contestId);
    const issue = guess === null && tiebreaker !== null ? 'CLEARED' : tiebreakerGuessIssue(tiebreaker, guess);
    if (issue === null) return guess;
    this.logger.warn({ contestId, entryId, issue }, 'contest entry details refused a tiebreaker guess');
    if (issue === 'CLEARED') throw new CodedError('CONTEST_TIEBREAKER_MISSING', 'A tiebreaker guess can be changed, not cleared.', { field: 'tiebreakerValue' });
    throw issue === 'NOT_TAKEN'
      ? new CodedError('CONTEST_TIEBREAKER_NOT_TAKEN', 'This contest has no tiebreaker to guess.', { field: 'tiebreakerValue' })
      : new CodedError('CONTEST_TIEBREAKER_OUT_OF_RANGE', `A tiebreaker guess must be from ${String(tiebreaker?.min)} to ${String(tiebreaker?.max)}.`, { field: 'tiebreakerValue' });
  }

  /**
   * The "Entry submitted" confirmation, sent by the selection room when an entry is submitted
   * (#481), to every owner of the entry's squad (#845, catalog row D3), with when picks close so
   * they know how long it can still change. The selection room only calls it once the lineup has
   * passed the submit check, so it does not judge the lineup again. A sweepstakes contest's draw
   * has it sent for every entry it dealt (#867), listing the dealt picks, by the job the
   * draw queues (#1171).
   *
   * The room passes what it already read for the pick (#1196): the contest, the configuration,
   * the event's valuations and the squads' memberships. What is read here is only what it does
   * not hold: the league, what heads the email about the event, and the owners. One read of each,
   * however many entries a draw dealt, and the receipts are queued in one batch (#1171). A batch
   * that cannot be queued is thrown.
   */
  async sendEntrySubmittedEmails(input: EntrySubmittedReceiptInput): Promise<void> {
    const { contest, sportEventId, entries } = input;
    const contestId = contest.id;
    const entryIds = entries.map((entry) => entry.id);
    if (!this.deps.email) {
      this.logger.debug({
        action: 'contestEntry.emailDelivery.skipped',
        data: { contestId, entryIds },
      }, 'Skipped contest entry confirmation email because dependencies are unavailable');
      return;
    }
    if (entryIds.length === 0) return;
    const email = this.deps.email;

    const cutoff = contestCutoff(contest);
    const [league, [sportEvent], locks] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      this.deps.sportEvents.findNoticeEvents([sportEventId]),
      readCutoffLocks(this.deps.eventGames, [cutoff]),
    ]);
    const tiebreaker = input.configuration?.tiebreaker ?? null;
    if (!league || sportEvent === undefined) {
      this.logger.warn({
        action: 'contestEntry.emailDelivery.entryMissing',
        data: { contestId, entryIds },
      }, 'Skipped contest entry confirmation email because entry data was unavailable');
      return;
    }

    const ownedSquadIds = new Set(entries.map((entry) => entry.squadId));
    const ownerIds = [...new Set(input.squadMemberships
      .filter((membership) => ownedSquadIds.has(membership.squadId))
      .map((membership) => membership.userId))];
    const userById = new Map((await this.deps.users.findByIds(ownerIds))
      .filter(isActiveAccount)
      .map((user) => [user.id, user]));
    const picksByEntryId = new Map<string, ContestEntryPickWithParticipant[]>();
    for (const pick of input.picks) {
      picksByEntryId.set(pick.entryId, [...(picksByEntryId.get(pick.entryId) ?? []), pick]);
    }

    const tierNumberBySportEventParticipantId = new Map<string, number>();
    const priceBySportEventParticipantId = new Map<string, number>();
    for (const valuation of input.valuations) {
      if (valuation.tierNumber !== null) {
        tierNumberBySportEventParticipantId.set(valuation.sportEventParticipantId, valuation.tierNumber);
      }
      if (valuation.price !== null) {
        priceBySportEventParticipantId.set(valuation.sportEventParticipantId, valuation.price);
      }
    }
    const rules = input.configuration?.rules;
    // A sweepstakes entry is dealt its picks by the draw (#867): nobody submitted it, and there is
    // nothing left to change.
    const quickPick = !contest.typeDefinition.membersPick;
    const templateKey = 'CONTEST_ENTRY_COMPLETED';
    const sends: Array<{ userId: string; input: EmailSendInput<typeof templateKey> }> = [];

    for (const entry of entries) {
      const entryId = entry.id;
      // A drawn entry's one submission is the contest's one draw (#1362); any other is its slot's
      // submit, as the caller's own write left it (#2600).
      const receiptTime = quickPick && contest.drawnAt !== undefined
        ? contest.drawnAt
        : contestEntrySlotSubmittedAt(entry, input.contestSeasonSlotId);
      if (receiptTime === null) {
        this.logger.warn({
          action: 'contestEntry.emailDelivery.slotNotSubmitted',
          data: { contestId, entryId },
        }, 'Skipped contest entry confirmation email because the entry has not submitted the slot');
        continue;
      }
      const entryPicks = picksByEntryId.get(entryId) ?? [];
      const lineup = {
        tiers: buildEntryTierSelections(entryPicks, tierNumberBySportEventParticipantId),
        spent: entryPicks.reduce((total, pick) => total + (priceBySportEventParticipantId.get(pick.sportEventParticipantId) ?? 0), 0),
      };
      const tiebreakerValue = contestEntrySlotTiebreaker(entry, entryOnlySlotOf(contest));
      const data = {
        leagueName: league.name,
        event: buildEmailEventHeader(this.appBaseUrl, sportEvent, sportEvent.sportLeagueName),
        contestName: contest.name,
        teamName: entry.squadName,
        entryName: entry.name,
        entryUrl: buildEntryUrl(this.appBaseUrl, league.leagueCode, contestId, entryId),
        ...(!quickPick && { submittedAt: receiptTime }),
        // A contest with a tiebreaker shows the guess (#2018). Submit does not require one, so a
        // lineup submitted without it says so; a sweepstakes shows one only when its entry gave it.
        ...(tiebreaker !== null && (!quickPick || tiebreakerValue !== null) && {
          tiebreaker: tiebreakerValue === null ? 'None' : formatTiebreakerGuess(tiebreaker.kind, tiebreakerValue),
        }),
        receipt: quickPick
          ? { kind: EntryReceiptKind.QUICK_PICK, picks: lineup.tiers.flatMap((tier) => tier.participantNames) }
          : {
            kind: EntryReceiptKind.LINEUP,
            tiers: lineup.tiers,
            ...(rules?.contestType === ContestType.BUDGET_PICK && input.salaryCap !== null && { budget: { spent: lineup.spent, salaryCap: input.salaryCap } }),
            // A roster contest's picks close at its cutoff: its first covered slot's first game
            // (#2694), the window every other entry check reads, not its event's start.
            changeUntil: cutoffTiming(cutoff, sportEvent, locks).startDate,
          },
      } satisfies Omit<ContestEntryCompletedEmailData, 'userName'>;
      const owners = input.squadMemberships
        .filter((membership) => membership.squadId === entry.squadId)
        .flatMap((membership) => userById.get(membership.userId) ?? []);
      for (const user of owners) {
        sends.push({
          userId: user.id,
          input: {
            to: emailRecipientOf(user),
            about: { kind: EmailSubjectKind.ENTRY_SUBMISSION, entryId, sportEventId: sportEvent.id, submittedAt: receiptTime },
            league: { id: contest.leagueId, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
            refs: { contestId },
            data: { userName: formatPersonName(user), ...data },
          },
        });
      }
    }

    // Every receipt goes to the outbox in one batch (#1173): a failure is the whole batch's, and
    // is thrown for the caller, who decides whether it fails anything.
    try {
      await email.sendMany(templateKey, sends.map((send) => send.input));
    } catch (err) {
      this.logger.error({
        action: 'contestEntry.emailDelivery.failure',
        data: { contestId, entryIds, recipientCount: sends.length, templateKey, error: errorMessage(err) },
      }, 'Failed to queue contest entry confirmation emails');
      throw err;
    }
    this.logger.info({
      action: 'contestEntry.emailDelivery.success',
      data: { contestId, entryIds, userIds: sends.map((send) => send.userId), templateKey },
    }, 'Queued contest entry confirmation emails');
  }

  /**
   * A leaderboard's contest as a poll needs it (#2089): its own row alone, which says whether a
   * kept board is current. The route's gate has checked the reader is a member of its league.
   */
  private async leaderboardContest(contestId: string, requesterUserId: string): Promise<ContestRow> {
    const head = await this.deps.contests.findRowById(contestId);
    if (!head) {
      this.logger.warn({ contestId, userId: requesterUserId }, 'contest leaderboard missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', `Contest not found: ${contestId}`);
    }
    return head;
  }

  /** The slots a leaderboard's contest covers, read only when an event's board is asked for. */
  private async coverageOfHead(head: ContestRow): Promise<ContestWithCoverage> {
    const contest = await this.deps.contests.findWithCoverageById(head.id);
    if (!contest) throw new CodedError('CONTEST_NOT_FOUND', `Contest not found: ${head.id}`);
    return contest;
  }

  /**
   * The one resolver behind every entry operation (#291): the contest, and the caller's league
   * and squad memberships in its league. **Only ACTIVE memberships are returned.** An inactive
   * row is a relation that has ended — leaving a league keeps both rows as INACTIVE — and it
   * confers nothing, so no caller can act on one by forgetting to check its status.
   *
   * `access` says what the operation does with them:
   * - `'read'` — inactive rows confer nothing and nothing is refused here. League access for the
   *   reads is the route's `LEAGUE_MEMBER` access, which also carries the root-admin
   *   bypass; a caller with no active squad simply owns nothing.
   * - `'act'` — the operation acts for the caller's squad, so the caller must be an ACTIVE league
   *   member (403 `LEAGUE_MEMBERSHIP_REQUIRED` absent, `LEAGUE_MEMBERSHIP_INACTIVE` ended). An
   *   ACTIVE league member always holds an ACTIVE squad membership
   *   (`domain-model-conventions-rules.md` §12), which the caller reads with
   *   `activeSquadMembershipOf`.
   */
  private async getEntryContext(
    contestId: string,
    userId: string,
    access: 'read' | 'act',
  ): Promise<{
    contest: ContestWithDraw;
    membership: LeagueMembership | null;
    squadMembership: SquadMembership | null;
  }> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (!contest) {
      this.logger.warn({ contestId, userId }, 'contest entry context missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', `Contest not found: ${contestId}`);
    }
    const firstLeagueRow = await this.deps.memberships.findByLeagueAndUser(contest.leagueId, userId);
    const squadRow = firstLeagueRow
      ? await this.deps.squadMemberships.findByLeagueAndUser(contest.leagueId, userId)
      : null;
    // A leave ends both rows in one transaction (#2901). One that commits between the two reads
    // shows an ACTIVE league row and an ended team row: read the league row again, and the caller
    // is the former member they now are. A rejoin restores both rows together, so the other order
    // only ever shows an ended league row first, which is refused as ended.
    const leagueRow = isActiveMembership(firstLeagueRow) && !isActiveSquadMembership(squadRow)
      ? await this.deps.memberships.findByLeagueAndUser(contest.leagueId, userId)
      : firstLeagueRow;
    const membership = isActiveMembership(leagueRow) ? leagueRow : null;
    const squadMembership = membership && isActiveSquadMembership(squadRow)
      ? squadRow
      : null;

    if (access === 'act') {
      if (!leagueRow) {
        this.logger.warn({ contestId, userId }, 'contest entry access missing league membership');
        throw new CodedError('LEAGUE_MEMBERSHIP_REQUIRED', 'You must be an active member of this league to change its contest entries');
      }
      if (!membership) {
        this.logger.warn({ contestId, userId, status: leagueRow.status }, 'contest entry access inactive league membership');
        throw new CodedError('LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
      }
    }
    return { contest, membership, squadMembership };
  }

  /**
   * Whether entries can be created, renamed or left now: see entry-window.ts. Also how long the
   * contest can be expanded (#987). Reads the contest's events' own rows for it.
   * Don't use for: a contest whose events the caller already holds. Use `filterEntriesOpen`.
   */
  async areEntriesOpen(contest: ContestWithDraw): Promise<boolean> {
    return (await this.filterEntriesOpen([contest], await this.findEventTimings([contest]))).length > 0;
  }

  /**
   * The contests whose entries are open now, as `areEntriesOpen` judges each, in the same few
   * reads however many there are (#1248). `eventsById` holds the open contests' events, already
   * read: this reads none, so a caller that shows them reads them once. Only an OPEN contest's
   * rules are read: no other takes entries.
   */
  async filterEntriesOpen<C extends ContestEntryWindow>(contests: readonly C[], eventsById: ReadonlyMap<string, EventTiming & { id: string }>): Promise<C[]> {
    const open = contests.filter((contest) => contest.status === ContestStatus.OPEN);
    const now = this.now();
    const windows = await this.findWindowsOfContests(open, (contest) => contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []));
    return open.filter((contest) => areContestEntriesOpen(contest, (windows.get(contest.id) ?? []).map(({ window }) => window), now));
  }

  /**
   * The open contests' events by id, each its own row and nothing beside it, for `filterEntriesOpen`.
   * No event is read for a contest that is not OPEN: it takes no entries whenever its events start.
   * Don't use for: events a screen shows. Use `findEventsForContests`, and give those to `filterEntriesOpen`.
   */
  private async findEventTimings(contests: readonly ContestEntryWindow[]): Promise<Map<string, EventTiming & { id: string }>> {
    const eventIds = [...new Set(contests.flatMap((contest) => (contest.status === ContestStatus.OPEN ? contest.sportEventIds : [])))];
    const events = eventIds.length === 0 ? [] : await this.deps.sportEvents.findRowsByIds(eventIds);
    return new Map(events.map((event) => [event.id, event]));
  }

  /**
   * The entry as its own squad just wrote it, whole: the answer of an entry write, with every
   * pick it holds, since the writer owns it.
   * Don't use for: a read by anyone else, who sees only revealed picks. Use `getEntryDetail`.
   */
  private async loadOwnEntryDetail(entryId: string, contest: ContestWithDraw): Promise<ContestEntryDetailDto> {
    const row = await this.deps.entriesWithSquads.findByIdWithSquad(entryId);
    if (!row) {
      throw new CodedError('CONTEST_ENTRY_NOT_FOUND', `Contest entry not found: ${entryId}`);
    }

    const picks = await this.rosterPicksOf(row.id, contest);
    return toContestEntryDetail(
      { ...withContestSlotOrder(row, contest), currentPick: await currentPickOf(this.deps, contest, row.id, this.now()), currentSlotStatus: currentSlotStatusOf(contest, row, this.now()), picksCount: picks.length },
      entryLineups(contest, picks, await this.lineupValuesOf(contest, picks)),
      await this.entrySlotsShown(contest, await this.findEntryEvents(contest, true), row, true),
    );
  }

  /**
   * Every roster pick one entry holds, for its page and the answer of its own edit. Only a roster
   * contest's entry holds any, so nothing is asked for an entry of any other contest type.
   * Don't use for: an entry's game picks, which its pick screen reads.
   */
  private async rosterPicksOf(entryId: string, contest: ContestWithDraw): Promise<ContestEntryPickWithParticipant[]> {
    return isRosterContestType(contest.typeDefinition) ? this.deps.picks.findByEntriesWithParticipant([entryId], contest.sportEventIds) : [];
  }

  /**
   * The contest's events, as one entry's answer needs them: for what may be done on its slots, and
   * for another team's entry which of its picks are revealed. A squares entry answers its own team
   * without them, so none is read.
   * Don't use for: a contest's events for any other answer. Use `findContestEvents`.
   */
  private async findEntryEvents(contest: ContestWithDraw, own: boolean): Promise<SportEvent[]> {
    return own && contest.typeDefinition.entryMethod === ContestEntryMethod.BOXES ? [] : this.findContestEvents(contest);
  }

  /** What the viewer may do on each of the entry's slots, the one its page opens on for them, and those it has results for. `events` are the contest's. */
  private async entrySlotsShown(contest: ContestWithDraw, events: readonly SportEvent[], entry: ContestEntry, own: boolean): Promise<EntrySlotsShown> {
    const now = this.now();
    const refusals = await entrySlotRefusals(this.deps, contest, events, entry, own, now);
    return {
      refusals,
      shownSlotId: entryPageSlot(contest, refusals, now)?.contestSeasonSlotId ?? null,
      resultSlotIds: entryResultSlots(contest, events, own, now),
    };
  }

  /** An entry waits on the field of the event its contest starts on (`startingSlotOf`): entering before any golfer is known is refused. */
  private async assertEntryFieldReady(contest: ContestWithCoverage, userId: string): Promise<void> {
    const firstSportEventId = startingSlotOf(contest)?.sportEventId;
    if (!firstSportEventId) {
      return;
    }

    const participantCount = (await this.deps.sportEvents.countParticipants([firstSportEventId]))
      .get(firstSportEventId) ?? 0;
    if (participantCount > 0) {
      return;
    }

    this.logger.warn({
      contestId: contest.id,
      sportEventId: firstSportEventId,
      userId,
    }, 'contest entry create rejected because event participant field is not loaded');
    throw new CodedError('CONTEST_ENTRY_FIELD_NOT_LOADED', 'Contest entries are not available until the event participant field has loaded.');
  }

  /** The team an active squad membership holds; its squad id is a foreign key, so a missing team is a broken row. */
  private async requireSquadForEntry(squadMembership: SquadMembership) {
    const squad = await this.deps.squads.findById(squadMembership.squadId);
    if (!squad) {
      throw new Error(`Squad membership ${squadMembership.id} names team ${squadMembership.squadId}, which does not exist.`);
    }
    return squad;
  }

  private async getMaxEntriesPerSquad(contestId: string): Promise<number | null> {
    const limit = await this.deps.configurations.findEntryLimitByContest(contestId);
    // A contest is written with its configuration, all or none: one without is a broken row.
    if (limit === null) throw new Error(`Contest ${contestId} has no configuration.`);
    return limit.maxEntriesPerSquad;
  }

}

/**
 * The caller's squad membership, for an operation acting for their team. Every ACTIVE league member
 * holds an ACTIVE squad membership (`domain-model-conventions-rules.md` §12 *Membership and squad
 * membership are one unit*), so an absent one is a broken invariant (a 500), not a refusal.
 */
function activeSquadMembershipOf(
  context: { contest: Pick<Contest, 'leagueId'>; squadMembership: SquadMembership | null },
  userId: string,
): SquadMembership {
  if (!context.squadMembership) {
    throw new Error(`User ${userId} is an active member of league ${context.contest.leagueId} with no active team.`);
  }
  return context.squadMembership;
}

/**
 * Why a leaderboard cannot be ranked under the contest's scoring: a 400 for a contest scored by a
 * definition this board does not rank. Every contest is written with its configuration (#2014),
 * so one with none is a broken row (a 500), not a refusal.
 */
export function leaderboardScoringRefusal(contestId: string, reason: ContestScoringResolutionFailure): Error {
  if (reason === 'CONFIGURATION_MISSING') return new Error(`Contest ${contestId} has no configuration.`);
  return new CodedError('CONTEST_LEADERBOARD_SCORING_MISMATCH', 'The leaderboard requires the contest to be scored by a scoring definition this leaderboard ranks.');
}

/**
 * Whether the contest covers several events, by how it covers its Season (its template's coverage
 * mode), never by how many of its events exist so far: a whole-Season contest is one of several
 * events from the day it is made, with one event or none loaded. ONE_SLOT and ALL_LISTED cover one
 * event by the model's rule (`TemplateCoverageProblem.ALL_LISTED_SPANS_EVENTS`); SEASON covers
 * several. FROM_SLOT runs from a slot on, inside one event (a bracket from its second round) or
 * across many (a survivor from week 5), and so does a contest with no configuration: several unless
 * one event plays every covered slot, where a slot no event plays yet is not that event's.
 */
function coversSeveralEvents(contest: Pick<ListedContest, 'coveredSlots' | 'coverageMode'>): boolean {
  if (contest.coverageMode === TemplateCoverageMode.SEASON) return true;
  if (contest.coverageMode === TemplateCoverageMode.ONE_SLOT || contest.coverageMode === TemplateCoverageMode.ALL_LISTED) return false;
  const first = startingSlotOf(contest)?.sportEventId ?? null;
  return contest.coveredSlots.some((slot) => slot.sportEventId === null || slot.sportEventId !== first);
}

/**
 * What a contest is played on, as one name (#3980), for a list row and the one-contest read alike:
 * its event's shown name (`eventNameOf`) when it covers one event, and its Season's name when it
 * covers several (`coversSeveralEvents`), so no row counts or lists a contest's events. Null for a
 * contest with no event yet, or whose first event was not given.
 */
function contestEventName(
  contest: Pick<ListedContest, 'sportEventIds' | 'coveredSlots' | 'seasonName' | 'sportLeagueName' | 'coverageMode'>,
  eventsById: ReadonlyMap<string, { id: string; name: string | null }>,
): EventName | null {
  const first = contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []).at(0);
  if (first === undefined) return null;
  if (coversSeveralEvents(contest)) return { name: contest.seasonName, weekName: null };
  return eventNameOf(first, { leagueName: contest.sportLeagueName, slots: contest.coveredSlots.filter((slot) => slot.sportEventId === first.id) });
}

/**
 * A contest's lock and first start on the event it starts on (`startingSlotOf`; `ContestTimes`), the one computation behind
 * both a list row and the one-contest read (#3980): `cutoffLock` and `cutoffFirstStart` over the
 * contest's cutoff. Both null for a contest with no event, or whose first event was not given.
 */
function contestTimesOf(
  contest: Pick<ListedContest, 'coveredSlots'>,
  cutoff: ContestCutoff,
  eventsById: ReadonlyMap<string, Pick<EventTiming, 'startDate'> & { id: string }>,
  gameTimes: readonly GameTimes[],
): ContestTimes {
  const startingEventId = startingSlotOf(contest)?.sportEventId ?? null;
  const first = startingEventId === null ? undefined : eventsById.get(startingEventId);
  if (first === undefined) return { locksAt: null, startsAt: null };
  return { locksAt: cutoffLock(cutoff, first, gameTimes), startsAt: cutoffFirstStart(cutoff, contest.coveredSlots, first, gameTimes) };
}

/** Each event's timing as a contest's window runs on it: its cutoff's, over the event's covered slots or its Game (`window`, whose start is the lock until the event finishes). */
function eventWindows<Event extends EventTiming & { id: string }>(
  events: readonly Event[],
  cutoff: ContestCutoff,
  locks: readonly GameLock[],
): Array<EventWindow<Event>> {
  return events.map((event) => ({ event, window: cutoffTiming(cutoff, event, locks) }));
}

/** A contest's window on one of its events (`eventWindows`). */
type EventWindow<Event extends EventTiming> = { event: Event; window: EventTiming };

/**
 * When a contest closes and when it starts (#3079): `locksAt`, its lock on its first event, when
 * entries close and it goes live; `startsAt`, that event's real first start it covers, from the feed.
 */
export interface ContestTimes {
  locksAt: Date | null;
  startsAt: Date | null;
}

function entriesLockedError(): CodedError {
  return new CodedError('CONTEST_ENTRY_LOCKED', 'Contest entries can only be changed before the contest starts');
}

function buildDefaultEntryName(squadName: string, entryNumber: number): string {
  return `${squadName} ${entryNumber}`;
}

function buildEntryTierSelections(
  picks: readonly ContestEntryPickWithParticipant[],
  tierNumberBySportEventParticipantId: Map<string, number>,
): ContestEntryCompletedTierSelection[] {
  const groups = new Map<string, string[]>();
  for (const pick of picks) {
    const tierNumber = tierNumberBySportEventParticipantId.get(pick.sportEventParticipantId);
    const tierName = tierNumber === undefined ? 'Selections' : tierLabel(tierNumber);
    const participants = groups.get(tierName) ?? [];
    participants.push(pick.participant.participantName);
    groups.set(tierName, participants);
  }
  return Array.from(groups.entries()).map(([tierName, participantNames]) => ({
    tierName,
    participantNames,
  }));
}

/**
 * The entry as its DTO shows it: its slot rows in the contest's covered slot order (#2016), and
 * a roster contest's tiebreaker, kept on its one row (null in every other contest, whose guess
 * goes with its game picks and stays hidden until they are revealed).
 */
function withContestSlotOrder<Entry extends ContestEntry>(
  entry: Entry,
  contest: Pick<Contest, 'contestType' | 'typeDefinition'> & { coveredSlots: Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'playOrder'>[] },
): Entry & { tiebreakerValue: number | null } {
  const slotIds = contest.coveredSlots.map((slot) => slot.contestSeasonSlotId);
  const order = (contestSeasonSlotId: string) => {
    const index = slotIds.indexOf(contestSeasonSlotId);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return {
    ...entry,
    slots: [...entry.slots].sort((left, right) => order(left.contestSeasonSlotId) - order(right.contestSeasonSlotId)),
    tiebreakerValue: contest.typeDefinition.contestFormat === ContestFormat.ROSTER
      ? contestEntrySlotTiebreaker(entry, entryOnlySlotOf(contest))
      : null,
  };
}

/** The event of the one slot a roster contest's entry has a row for, which its tiebreaker is guessed for; null when no event plays it yet. */
function entryOnlyEventOf(contest: Pick<Contest, 'typeDefinition' | 'coveredSlots'>): string | null {
  const slotId = entryOnlySlotOf(contest);
  return slotId === null ? null : eventOfCoveredSlot(contest, slotId);
}

/** One of a contest's events as its leaderboard lists it. */
function boardEventOf({ id, name, weekName, startDate, status }: SportEvent, isRevealed: boolean): ContestLeaderboardEventRow {
  return { id, name, weekName, startDate, status, isRevealed };
}

/** What a bracket being played keeps beside its board (#4096): its games, and each entry's standing picks as just scored. */
function liveBracketOf(standings: BracketStandings<ContestEntryWithSquad>): LiveBracket {
  const scoreOf = new Map(standings.entries.map(({ entry, score }) => [entry.id, score]));
  const picksByEntry = new Map(standings.entries.map(({ entry }): [string, ShownBracketPick[]] => [entry.id, []]));
  for (const { contestEntryId, sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId } of standings.picks) {
    // A pick a later change stranded stands nowhere, and is not scored.
    const scored = scoreOf.get(contestEntryId)?.picks.get(sportEventRoundMatchId);
    if (scored !== undefined) picksByEntry.get(contestEntryId)?.push({ sportEventRoundMatchId, sportEventParticipantId, fedSeasonSeatId, outcome: scored.outcome, points: scored.points });
  }
  return { bracket: standings.bracket, picksByEntry };
}

/** Each entry's counted picks of a pick'em week being played (#4096), in game order, each with how it stands and whether its game has kicked off. */
function livePickEmPicksOf(live: PickEmWeekStandings<ContestEntryWithSquad>, scoring: GamePickScoring, isRevealed: (game: SportEventRoundMatchSchedule) => boolean): Map<string, LivePickEmPick[]> {
  const scoreOf = new Map(live.entries.map((standing) => [standing.entry.id, standing.score]));
  const gameOrder = new Map(live.weekMatches.map((game, index) => [game.id, { index, result: game, revealed: isRevealed(game) }]));
  const byEntry = new Map(live.entries.map(({ entry }): [string, LivePickEmPick[]] => [entry.id, []]));
  const ordered = live.picks
    .flatMap((pick) => {
      const game = gameOrder.get(pick.sportEventRoundMatchId);
      return game === undefined ? [] : [{ pick, game }];
    })
    .sort((left, right) => left.game.index - right.game.index);
  for (const { pick: { contestEntryId, sportEventRoundMatchId, sportEventParticipantId, confidence }, game } of ordered) {
    // A pick on a game the week does not count has no score, and is left out.
    const scored = scoreOf.get(contestEntryId)?.picks.get(sportEventRoundMatchId);
    if (scored !== undefined) byEntry.get(contestEntryId)?.push({ sportEventRoundMatchId, sportEventParticipantId, confidence, outcome: scored.outcome, points: scored.points, winningNow: isPickWinningNow(game.result, { sportEventParticipantId }, scoring), revealed: game.revealed });
  }
  return byEntry;
}

/** The computed board of `kind`: the cache computes each subject's own kind, so another kind is a fault. */
function boardOfKind<K extends LeaderboardKind>(contestId: string, stored: StoredLeaderboard, kind: K): KeptBoard<K> {
  if (stored.kind !== kind) throw new Error(`Contest ${contestId} computed a ${stored.kind} board for a ${kind} read`);
  // The tag names the board's kind, so a match is that kind's board.
  return stored as KeptBoard<K>;
}

/** One entry's week on the pick'em board: its points and place, saved or live, and how many picks it got right. */
interface PickEmWeekCell {
  points: number | null;
  position: number | null;
  displayPosition: string | null;
  correctPickCount: number | null;
}

/** Each ranked entry's place on a live board, by squad; an entry with nothing scored is left out. */
function positionsOn(board: StoredBoards[LeaderboardKind]): RankedContestEntry[] {
  return board.entries.flatMap(({ squad, position }) => (position === null ? [] : [{ squadId: squad.id, position }]));
}

/** The viewer's entries across a league's current contests, and when to read them again. */
export interface MyLeagueEntryList {
  entries: MyLeagueEntry[];
  times: CheckTimes;
}

/** One of the viewer's entries as `listMyLeagueEntries` answers it: `MyContestEntrySummaryDto`'s row. */
export type MyLeagueEntry = MyContestEntrySummaryDto;

/** The league's current contests in their one order, when to read them again, and whether the league has no contest at all: current, finished, or a draft this viewer is not shown. */
export interface CurrentContestListView {
  contests: readonly CurrentContest[];
  noneInAnyView: boolean;
  times: CheckTimes;
}

/** The league's current contests as League Home shows them (`ContestService.getLeagueHomeContests`). */
export interface LeagueHomeContestsView {
  leading: readonly CurrentContest[];
  others: readonly CurrentContest[];
  times: CheckTimes;
}

/** The top of a contest's leaderboard (`ContestService.getTopStandings`). */
export interface ContestTopStandingsView {
  contestId: string;
  /** Whether its board ranks entries at all; `standings` is empty where it does not. */
  ranksEntries: boolean;
  standings: readonly { entry: ContestEntryStandingSummaryDto; isMine: boolean }[];
  times: CheckTimes;
}

/** A current contest as the league's lists show it (`ContestService.listCurrentContests`): `ContestSummaryDto`'s inputs. */
export interface CurrentContest extends ContestTimes {
  contest: ListedContest;
  /** What it is played on, as one name (`contestEventName`). */
  eventName: EventName | null;
  /** Whether it takes entries now (`areContestEntriesOpen`). */
  entriesOpen: boolean;
  /** Whether it is at the stage it is opened from (`canOpenContest`). */
  canOpen: boolean;
  /** Whether it can be deleted (`canDeleteContest`). */
  canDelete: boolean;
}

/** A bracket's board as one viewer is answered it: the kept board, and their own best entry on it. */
type OwnBracketBoard = BracketBoard & Pick<BracketLeaderboardResponse, 'myBestEntryId'>;

/** A board read narrowed to a team's entries and a search, under a tag that says so; the read itself when neither is asked. */
function narrowedBoard<Board extends { entries: LeaderboardRow[] }>(read: LeaderboardRead<Board>, narrowing: LeaderboardNarrowing): LeaderboardRead<Board> {
  const search = (narrowing.search ?? '').trim();
  if (narrowing.mineOf === undefined && search === '') return read;
  return { etag: narrowedEtag(read.etag, narrowing.mineOf, search), board: { ...read.board, entries: narrowedEntries(read.board.entries, narrowing) } };
}

/** What a contest's entries come to for its detail: its cap, every entry's count, and the viewer's squad's own. */
interface ContestDetailEntryFacts {
  entriesPerContest: number | null;
  allEntryCount: number;
  myEntryIds: string[];
  /** The places the squad's entries finished in, best first; none until the contest is final. */
  myFinishes: number[];
}

/** One contest whole (`ContestService.getContestDetail`): `ContestDetailDto`'s inputs. */
export interface ContestDetail {
  contest: ContestWithSport;
  /** Its events, by id (`findEventsForContests`). */
  eventsById: ReadonlyMap<string, SportEvent>;
  /** The Season slot whose set each event's picks come from (#2044), by event id; empty for a contest that picks from no set. */
  tierSetSeasonSlots: ReadonlyMap<string, string>;
  currentSlotId: string | null;
  times: ContestTimes;
  /** What it is played on, as one name (`contestEventName`). */
  eventName: EventName | null;
  /** Each covered slot's pick window, by `contestSeasonSlotId` (#2016). */
  pickWindows: ReadonlyMap<string, SlotPickWindow>;
  /** Whether it is still in Set up (`isContestInSetUp`). */
  isBeingSetUp: boolean;
  isPickingOver: boolean;
  /** Whether it shows its results rather than who has entered (`areContestResultsShown`). */
  resultsShown: boolean;
  myEntryIds: string[];
  /** The places those entries finished in, best first; none until the contest is final. */
  myFinishes: number[];
  entriesPerContest: number | null;
  isFull: boolean;
  entriesOpen: boolean;
  canOpen: boolean;
  canDelete: boolean;
  /** Why the viewer cannot start an entry now; null when they can. */
  entryRefusal: ContestEntryRefusal | null;
  canWithdraw: boolean;
  canManage: boolean;
}
