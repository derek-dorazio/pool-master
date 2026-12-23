/**
 * ContestService — contest creation, retrieval, update, and deletion.
 *
 * Implements the multi-step contest wizard: sport/event, draft config,
 * scoring rules, payout structure, and scheduling.
 */

import { managesLeague } from '../leagues/league-manager';
import type { Clock } from '../../core/clock';
import { tierLabel } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import { describeContestProgress, slotCountedByGames, type ContestProgress } from './contest-progress';
import type {
  ContestConfigurationRepository,
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryPickRepository,
  ContestEntryPickWithParticipant,
  ContestEntrySlotStandingRepository,
  ContestEntrySlotStandingResult,
  ContestEntryStandingRepository,
  ContestHead,
  ContestRepository,
  ContestEntryRepository,
  ContestEntryTotals,
  ContestEntryEdit,
  ContestEntryWithSquad,
  SportEventParticipantRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  ParticipantRepository,
  SportEventRoundMatchRepository,
  SportEventRepository,
  SportLeagueRepository,
  SquadMembershipRepository,
  SquadRepository,
  UserRepository,
  ContestExpansionRepository,
  ContestLeaderboardSnapshot,
  ContestLeaderboardSnapshotKey,
  ContestLeaderboardSnapshotRepository,
  BracketSeatRepository,
  FieldGameRepository,
  GamePlayerScoreRepository,
  PollRankReader,
} from '@poolmaster/shared/db';
import type {
  Contest,
  ContestConfiguration,
  ContestEntry,
  ContestEntryRoundMatchPrediction,
  LeagueMembership,
  RankedContestEntry,
  SportEvent,
  SportEventRoundMatch,
  SquadMembership,
  ContestCoveredSlot,
} from '@poolmaster/shared/domain';
import {
  EmailSubjectKind,
  formatPersonName,
  contestRoundCoverage,
  isActiveAccount,
  isMatchDecided,
  contestSetChoice,
  tierSetKindOf,
  ContestFormat,
  contestFormatForContestType,
  ContestStatus,
  ContestType,
  ContestEntryStatus,
  contestEntrySlotStatus,
  contestEntrySlotSubmittedAt,
  contestEntrySlotTiebreaker,
  entryOnlySlotOf,
  entrySlotIdsOf,
  eventOfCoveredSlot,
  firstCoveredSlotOfEvent,
  picksSlotBySlot,
  hasSubmittedAnySlot,
  LeagueMembershipStatus,
  SeasonSlotStatus,
  SportEventStatus,
  SquadMembershipStatus,
  SurvivorWeekOutcome,
  PickOutcome,
  sideOfParticipant,
  opposingSideOf,
  matchHomeAwayOf,
  matchScoreOf,
  currentCoveredSlot,
  standingPicks,
  tiebreakerGuessIssue,
  formatTiebreakerGuess,
  GamePickBasis,
  ACTIVE_LEAGUE_CONTEST_STATUSES,
  scoreRankOf,
  contestHasEntryRoom,
  squadHasEntryRoom,
  soleItem,
  PickWindowScope,
} from '@poolmaster/shared/domain';
import { type ApiErrorCode } from '@poolmaster/contract';
import { CONTEST_EVENT_NOT_IN_CONTEST, type BracketLeaderboardResponse, type ContestEntryDto, type ContestEntryPlaceDto, type ContestLeaderboardResponse, type OpenContestUsageDto, type PickEmLeaderboardResponse, type SurvivorLeaderboardResponse } from '@poolmaster/shared/dto';
import {
  toContestEntryDto,
  toContestLeaderboardResponse,
  type ContestEntryEventResultRow,
  type ContestEntryStandingRow,
  type ContestLeaderboardEntryRow,
  type ContestLeaderboardModel,
} from '../../mappers/contests.mapper';
import { toBracketLeaderboardResponse, type BracketLeaderboardEntryRow, type BracketLeaderboardModel } from '../../mappers/bracket-leaderboard.mapper';
import { toPickEmLeaderboardResponse, type PickEmLeaderboardEntryPickRow, type PickEmLeaderboardEntryRow, type PickEmLeaderboardMissedPickRow, type PickEmLeaderboardModel } from '../../mappers/pick-em-leaderboard.mapper';
import { BracketScoringUnavailableError, loadBracketStandings } from './bracket-standings';
import {
  DEFAULT_BOARD,
  LEADERBOARD_SNAPSHOT_MAX_AGE_MS,
  LeaderboardKind,
  isSnapshotCurrent,
  LEADERBOARD_BOARD_FORMAT,
  leaderboardKindOf,
  nextKickoffAfter,
  type LeaderboardChanges,
  type LeaderboardRebuilds,
} from './leaderboard-snapshots';
import { boardWeekGames, gamePickTeamOf, teamByFieldRow, weekGameFieldRowIds, weekGameSidesOf } from '../selections/week-games';
import { loadPickEmPolls, loadPickEmScoring, loadPickEmWeekStandings, pickEmWeekGames, type PickEmWeekGames } from './pick-em-standings';
import { narrowedEntries } from './leaderboard-narrowing';
import { boardCurrentWeek, boardCurrentWeekLive, contestWeeksOf } from './contest-weeks';
import { scoreGamePicks, weeklySeasonTeamPicks, type TeamPick } from '../scoring-families/head-to-head/game-picks';
import { currentRoundOfField } from '../scoring-families/stroke-play/scored-rounds';
import { unplayedRoundToParOf } from '../scoring-families/stroke-play/unplayed-rounds';
import type { BracketScore } from '../scoring-families/head-to-head/bracket-picks';
import { loadSurvivorSeason, type SurvivorSeasonPick } from './survivor-standings';
import { toSurvivorLeaderboardResponse, type SurvivorLeaderboardModel, type SurvivorLeaderboardPickGameRow } from '../../mappers/survivor-leaderboard.mapper';
import {
  applySettledContestStandings,
  applySettledContestTotals,
  rankContestTotals,
  oneSlotPlaces,
  resolveContestCountingRule,
  hasUpsetBonus,
  resolveLineupSize,
  resolveContestScoringDefinition,
  type ContestEntryEventScore,
  type ContestLeaderboardEntryInput,
  type ContestScoringResolutionFailure,
  type ParticipantScore,
} from './contest-leaderboard-calculator';
import {
  loadContestScoringConfiguration,
  loadEventField,
  loadEventPicks,
  rankContestEvent,
  scoreContestField,
  submittedLeaderboardEntries,
  toLeaderboardEntryInput,
} from './contest-leaderboard-reads';
import {
  ContestCutoffKind,
  areContestEntriesOpen,
  PickWindow,
  areEventPicksRevealed,
  picksRevealOf,
  areMatchPicksRevealed,
  contestCutoff,
  cutoffFirstStart,
  cutoffTiming,
  type ContestCutoff,
  type EventTiming,
  isContestPickingOver,
  slotPickWindow,
  type SlotPickWindow,
} from './entry-window';
import type { EventFieldReads, SportEventParticipantView } from '../events/sport-event-participant-service';
import { batchedLeaderboardDeps } from './batched-leaderboard-reads';
import type { EventPickValues, ParticipantValuationView, SportEventTierService } from '../events/sport-event-tier-service';
import { entryLineup, lineupValueShown } from './entry-lineup';
import { contestEntriesCap, type PlanEntitlements, type PlanEntitlementsService } from '../plans/plan-entitlements-service';
import {
  emailRecipientOf,
  EntryReceiptKind,
  buildEmailEventHeader,
  buildEntryUrl,
  type ContestEntryCompletedEmailData,
  type ContestEntryCompletedTierSelection,
  type EmailSendInput,
  type EmailService,
} from '../email';
import { errorMessage } from '../../core/error-message';
import { storeFromRead } from '../../core/unit-of-work';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';

/** Why a leaderboard GET may write: it stores the stale board it computed again. */
const STALE_BOARD_STORE = 'a leaderboard read stores the stale board it computed again from committed rows';
/** Why a read may queue jobs: it asks for the stale stored boards it found to be rebuilt. */
const STALE_BOARD_REBUILDS = 'a read queues the rebuild of the stale stored boards it found';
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
  contest: Contest;
  sportEvent: SportEvent;
  configuration: ContestConfiguration | null;
  /** The contest's salary cap, as the room read it with its set (#2050); null unless priced. */
  salaryCap: number | null;
  /** The event's effective valuations: each pick's tier label and price. */
  valuations: readonly ParticipantValuationView[];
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
  contests: ContestRepository;
  configurations: ContestConfigurationRepository;
  entries: ContestEntryRepository;
  picks: ContestEntryPickRepository;
  predictions: Pick<ContestEntryRoundMatchPredictionRepository, 'findByEntriesAndEvent' | 'findByEntriesAndEvents'>;
  /** A bracket's seats and play-in links (10h.2f.2): its play-in-fed sides. */
  seats: Pick<BracketSeatRepository, 'findForEvent'>;
  /** A week's stored poll (#2165), which sets a ranked pick'em's slate; read only for a ranked pick'em. */
  polls: Pick<PollRankReader, 'findForEvents'>;
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent' | 'findBySportEvents'>;
  /** A survivor leaderboard's picked teams' and their opponents' names (#719, #1757). */
  participants: Pick<ParticipantRepository, 'findByIds'>;
  /** A survivor leaderboard's opponents' field rows, for their teams (#1757). */
  fieldRows: Pick<SportEventParticipantRepository, 'findByIds'>;
  standings: ContestEntryStandingRepository;
  slotStandings: ContestEntrySlotStandingRepository;
  memberships: LeagueMembershipRepository;
  squads: SquadRepository;
  squadMemberships: SquadMembershipRepository;
  leagues: LeagueRepository;
  users: UserRepository;
  sportEvents: SportEventRepository;
  /** An event's sport league, named on an entry receipt. */
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  eventParticipants: EventFieldReads;
  /** The players' stored Game scores summed, which a Clutch Card ranks by (#2030). */
  compositeTotals: Pick<GamePlayerScoreRepository, 'findCompositeTotals'>;
  /** The rounds the feed called off, which stroke play scores for nobody (#3359). */
  fieldGames: Pick<FieldGameRepository, 'findFieldRounds'>;
  /** The set each event of a tiered or budget contest picks from (#2044), and its picks' tiers and prices in it (#3140). */
  tiers: Pick<SportEventTierService, 'tierSetSlots' | 'pickValuesForSportEvents'>;
  /** The league's plan caps (#947): how many entries a contest may hold. */
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  /** Each contest's expansion (#987), for the cap a contest read shows. */
  expansions: Pick<ContestExpansionRepository, 'findHighestBands'>;
  logger?: LifecycleLogger;
  email?: EmailService;
  appBaseUrl?: string;
  now: Clock;
  /** Each contest's leaderboard as last computed (#1435), which every viewer's poll reads. */
  leaderboardSnapshots: ContestLeaderboardSnapshotRepository<StoredLeaderboard>;
  /**
   * How old a snapshot may be before a read computes it again (#1435), for the changes no write
   * signals (a participant's name, a squad's). Five minutes unless set.
   */
  leaderboardSnapshotMaxAgeMs?: number;
  /**
   * Where a read that computed boards without storing them asks for the stale stored ones to be
   * rebuilt (#1788): my entries and a cup's projection, which store nothing themselves so they
   * cost the same statements however many contests they read.
   */
  leaderboardRebuilds: Pick<LeaderboardRebuilds, 'contestsChanged'>;
}

/** A stored board, tagged with the leaderboard it is (#1435): a contest has one kind of board. */
interface StoredBoards {
  [LeaderboardKind.ROSTER]: ContestLeaderboardResponse;
  [LeaderboardKind.BRACKET]: BracketLeaderboardResponse;
  [LeaderboardKind.PICK_EM]: PickEmLeaderboardResponse;
  [LeaderboardKind.SURVIVOR]: SurvivorLeaderboardResponse;
}

/** The board of one kind. */
export type StoredBoardOf<Kind extends LeaderboardKind> = StoredBoards[Kind];

export type StoredLeaderboard = { [Kind in LeaderboardKind]: { kind: Kind; board: StoredBoards[Kind] } }[LeaderboardKind];

/** The refusal of a board for an event, or a slot, the contest does not cover. */
function eventNotInContest(): ContestOperationError {
  return new ContestOperationError('That event is not one this contest covers.', CONTEST_EVENT_NOT_IN_CONTEST);
}

/** A stored leaderboard as the snapshot table holds it. */
export type ContestLeaderboardSnapshotRead = ContestLeaderboardSnapshot<StoredLeaderboard>;

/**
 * One entry's row on any kind of board: whose it is, its place (null while it has none), and
 * whether it is out, which only a survivor board says (#2641).
 */
type LiveBoardRow = { entryId: string; squadId: string; position: number | null; tied: boolean; displayPosition: string | null; isOut: boolean };

/** A contest's live board rows, and whether they were computed because its stored board is stale (#1788). */
type LiveBoard = { contestId: string; rows: readonly LiveBoardRow[]; staleStored: boolean };

/** A contest's board with the snapshot version it was read from, for the poll's ETag (#1436). */
export interface LeaderboardRead<Board> {
  version: number;
  /** When the stored board began computing: with `version`, names this board for an ETag (#1436). */
  computedFrom: Date;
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
  private readonly snapshotMaxAgeMs: number;
  /** The boards this service is computing now, by key, so viewers asking at once share one. */
  private readonly snapshotsInFlight = new Map<string, Promise<ContestLeaderboardSnapshotRead>>();

  constructor(private readonly deps: ContestServiceDeps) {
    this.logger = deps.logger ?? createNoopLogger();
    this.appBaseUrl = deps.appBaseUrl ?? 'http://localhost:5173';
    this.now = deps.now;
    this.snapshotMaxAgeMs = deps.leaderboardSnapshotMaxAgeMs ?? LEADERBOARD_SNAPSHOT_MAX_AGE_MS;
  }

  /**
   * Reads a contest. With a `viewer`, a DRAFT contest answers as missing unless the viewer can
   * see drafts in its league (#117): only its commissioners and root admins can.
   */
  async getContest(
    contestId: string,
    viewer?: ContestViewer,
  ): Promise<Contest | null> {
    this.logger.debug({ contestId }, 'contest get start');
    const contest = await this.deps.contests.findById(contestId);
    if (!contest) {
      this.logger.warn({ contestId }, 'contest get missing contest');
      return null;
    }
    if (
      viewer
      && contest.status === ContestStatus.DRAFT
      && !(await this.canManageContests(contest.leagueId, viewer))
    ) {
      this.logger.warn({ contestId, userId: viewer.userId }, 'contest get hid a draft contest from a member');
      return null;
    }
    this.logger.info({ contestId }, 'contest get completed');
    return contest;
  }

  /**
   * The league's contests the viewer can see (#1161): the current ones, or, given
   * `finishedYear`, the ones that went final in that championship year. DRAFT contests only for
   * its commissioners (#117).
   */
  async listByLeague(leagueId: string, viewer: ContestViewer, finishedYear?: number): Promise<Contest[]> {
    const contests = finishedYear === undefined
      ? await this.deps.contests.findCurrentByLeague(leagueId, this.now())
      : await this.deps.contests.findFinishedByLeague(leagueId, finishedYear);
    if (await this.canManageContests(leagueId, viewer)) {
      return contests;
    }
    return contests.filter((contest) => contest.status !== ContestStatus.DRAFT);
  }

  /** Each championship year a contest of the league went final in, newest first (#1161). */
  async listFinishedYears(leagueId: string): Promise<number[]> {
    return this.deps.contests.findFinishedYearsByLeague(leagueId);
  }

  /**
   * The league's contests still taking entries (#972), newest first, each with every entry it
   * holds, drafts included, as the plan's entry cap counts them (#947): what the commissioner
   * Plan page warns a lower plan would stop.
   */
  async listOpenContestUsage(leagueId: string): Promise<OpenContestUsageDto[]> {
    this.logger.debug({ leagueId }, 'contest open usage list start');
    const contests = await this.deps.contests.findByLeague(leagueId, [ContestStatus.OPEN]);
    const open = await this.filterEntriesOpen(contests);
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
  async findEventsForContests(contests: readonly Contest[]): Promise<Map<string, SportEvent>> {
    const eventIds = [...new Set(contests.flatMap((contest) => contest.sportEventIds))];
    const events = await this.deps.sportEvents.findByIds(eventIds);
    return new Map(events.map((event) => [event.id, event]));
  }

  /**
   * The Season slot of each of a tiered or budget contest's events whose set its picks come from
   * (#2044, `contestTierSetSlot`): the first slot the contest covers holding a set. Empty for a
   * contest of another contest type, which picks from no set.
   */
  async findTierSetSeasonSlots(contest: Contest): Promise<Map<string, string>> {
    if (tierSetKindOf(contest.contestType) === null) return new Map();
    const slots = await this.deps.tiers.tierSetSlots(contest.sportEventIds, contestSetChoice(contest.contestType, contestRoundCoverage(contest).slotDefinitionIds));
    return new Map([...slots].map(([sportEventId, slot]) => [sportEventId, slot.seasonSlotId]));
  }

  /**
   * The tiers and prices of shown picks in the sets their events' picks come from
   * (`findTierSetSeasonSlots`'s), by event, for `entryLineup` (#3140). One read of the sets however
   * many entries the picks belong to; none for a contest whose picks show neither.
   */
  private async lineupValuesOf(contest: Contest, picks: readonly ContestEntryPickWithParticipant[]): Promise<Map<string, EventPickValues>> {
    const sportEventIds = [...new Set(picks.map((pick) => pick.sportEventId))];
    return lineupValueShown(contest.contestType) === null || sportEventIds.length === 0
      ? new Map<string, EventPickValues>()
      : this.deps.tiers.pickValuesForSportEvents(sportEventIds, contestSetChoice(contest.contestType, contestRoundCoverage(contest).slotDefinitionIds));
  }

  /** The contest's events, in its sequence order. */
  private async findContestEvents(contest: Contest): Promise<SportEvent[]> {
    const eventsById = await this.findEventsForContests([contest]);
    return contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []);
  }

  /**
   * Each event's timing as the contest's window runs on it (#721): its first covered Game's
   * (#2013), or for squares its Game's kickoff (#711). Only squares reads its rules for it.
   */
  private async findContestWindows<Event extends SportEvent>(contest: Contest, events: readonly Event[]): Promise<Array<EventWindow<Event>>> {
    const cutoff = (await this.findCutoffs([contest])).get(contest.id);
    const games = cutoff === undefined || events.length === 0 ? [] : await this.deps.matches.findBySportEvents(events.map((event) => event.id));
    return eventWindows(events, contest, cutoff ?? contestCutoff(undefined, contest), games);
  }

  /**
   * `findContestWindows` for several contests, by contest id, in the same few reads however many
   * there are (#1248): their rules in one read and their cutoff games in one more. `eventsOf`
   * gives each contest's events, already read.
   */
  private async findWindowsOfContests<Event extends SportEvent>(
    contests: readonly Contest[],
    eventsOf: (contest: Contest) => readonly Event[],
  ): Promise<Map<string, Array<EventWindow<Event>>>> {
    const cutoffs = await this.findCutoffs(contests);
    const gameEventIds = contests.filter((contest) => cutoffs.has(contest.id)).flatMap((contest) => eventsOf(contest).map((event) => event.id));
    const games = gameEventIds.length === 0 ? [] : await this.deps.matches.findBySportEvents([...new Set(gameEventIds)]);
    return new Map(contests.map((contest) => [contest.id, eventWindows(eventsOf(contest), contest, cutoffs.get(contest.id) ?? contestCutoff(undefined, contest), games)]));
  }

  /**
   * The cutoff of each contest whose window closes at one Game's kickoff, by contest id: a squares
   * grid's (#711). Every other contest's closes at its first covered Game, which needs no Game read. Only squares reads its rules for it, a lone contest through its remembered point read (#1176) and several in one read.
   */
  private async findCutoffs(contests: readonly Contest[]): Promise<Map<string, ContestCutoff>> {
    const ruled = contests.filter((contest) => contest.contestType === ContestType.SQUARES);
    const onlyRuled = soleItem(ruled);
    const configurations = onlyRuled !== undefined
      ? [await this.deps.configurations.findByContest(onlyRuled.id)].filter((configuration) => configuration !== null)
      : await this.deps.configurations.findByContests(ruled.map((contest) => contest.id));
    const rulesOf = new Map(configurations.map((configuration) => [configuration.contestId, configuration.rules]));
    return new Map(ruled.flatMap((contest) => {
      const cutoff = contestCutoff(rulesOf.get(contest.id), contest);
      return cutoff.kind === ContestCutoffKind.GAME_START ? [[contest.id, cutoff] as const] : [];
    }));
  }

  /** The ids of the contest's events whose picks everyone may see as of now (#713). */
  private async findRevealedEventIds(contest: Contest): Promise<Set<string>> {
    const now = this.now();
    const windows = await this.findContestWindows(contest, await this.findContestEvents(contest));
    return new Set(windows.filter(({ window }) => areEventPicksRevealed(contest, window, now)).map(({ event }) => event.id));
  }

  /**
   * Each contest's entry cap (#987): its league plan's, raised by its expansion. Read for showing;
   * an entry is checked against the cap under the contest's lock (`createEntry`).
   */
  async findEntryCaps(contests: readonly Contest[]): Promise<Map<string, number | null>> {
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
   * Entries that submitted at least one event: a draft is not an entry until its owner submits
   * it (#481), and in a contest of several events one submitted event is enough (#713).
   */
  async countEntriesByContest(contestIds: string[]): Promise<Map<string, number>> {
    return this.deps.entries.countSubmittedByContests(contestIds);
  }

  /** Every entry each contest holds, drafts included, as its cap counts them (#1781). */
  async countAllEntriesByContest(contestIds: string[]): Promise<Map<string, number>> {
    return this.deps.entries.countByContests(contestIds);
  }

  /**
   * When each contest closes and starts, by contest id (#2015, #3079), on its first event in play
   * order: `locksAt`, its lock (the earliest lock of its covered slots there, or a squares grid's
   * own Game's lock), when entries close and the lifecycle takes it live; `startsAt`, the real first
   * start it covers there, from the feed. Each null until set. Read from the slots and Games, never
   * stored on the contest; do not add a column. The same few reads however many contests
   * (`findWindowsOfContests`).
   */
  async findContestTimes(contests: readonly Contest[], eventsById: ReadonlyMap<string, SportEvent>): Promise<Map<string, ContestTimes>> {
    const windows = await this.findWindowsOfContests(contests, (contest) => contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []));
    return new Map(contests.map((contest) => [contest.id, contestTimesOf(windows.get(contest.id) ?? [])]));
  }

  /**
   * Each contest's current covered slot (#2014), by contest id: the one its pages open on, by
   * `currentCoveredSlot` at this service's clock, by the covered slots' locks; a contest covering
   * no slot is left out.
   */
  findCurrentSlotIds(contests: readonly Contest[]): Map<string, string> {
    const now = this.now();
    return new Map(contests.flatMap((contest) => {
      const current = currentCoveredSlot(contest.coveredSlots, now);
      return current ? [[contest.id, current.seasonSlotId] as const] : [];
    }));
  }

  /**
   * The pick window of each slot the contest covers (#2016), by `contestSeasonSlotId`, at this
   * service's clock (`slotPickWindow`), and whether its picking is over (`isContestPickingOver`):
   * its cutoff, plus one read of its events' games for whether each slot's matchups are known.
   * `eventsById` holds the contest's events, already read.
   */
  async findSlotPickWindows(contest: Contest, eventsById: ReadonlyMap<string, SportEvent>): Promise<{ pickWindows: Map<string, SlotPickWindow>; isPickingOver: boolean }> {
    const now = this.now();
    const [cutoffs, matches] = await Promise.all([
      this.findCutoffs([contest]),
      contest.sportEventIds.length === 0 ? Promise.resolve([]) : this.deps.matches.findBySportEvents(contest.sportEventIds),
    ]);
    const cutoff = cutoffs.get(contest.id) ?? contestCutoff(undefined, contest);
    const windowOf = (slot: ContestCoveredSlot, scope: PickWindowScope) => {
      const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
      const ofEvent = sportEvent === undefined ? [] : matches.filter((match) => match.sportEventId === sportEvent.id);
      return slotPickWindow(contest, cutoff, slot, sportEvent, ofEvent, now, scope);
    };
    // A contest picked once (a bracket, a field contest) has one window, its first slot's under the
    // whole contest's cutoff, which every slot shares; a weekly one gives each slot its own.
    const first = contest.coveredSlots.at(0);
    const contestWindow = picksSlotBySlot(contest) || first === undefined ? null : windowOf(first, PickWindowScope.CONTEST);
    const pickWindows = new Map(contest.coveredSlots.map((slot) => [slot.contestSeasonSlotId, contestWindow ?? windowOf(slot, PickWindowScope.SLOT)] as const));
    return { pickWindows, isPickingOver: isContestPickingOver(contest, [...pickWindows.values()]) };
  }

  /**
   * For each live contest picked slot by slot (pick'em, survivor), the covered slot taking picks
   * now (#2641), by contest id, as `contestSeasonSlotId`: its first covered slot whose own pick
   * window (`slotPickWindow`, the rule the one-contest read's `isOpen` uses) is open. Other
   * contests, and one with no slot open, are left out. One read of games for every such contest,
   * however many are listed.
   */
  async findOpenPickSlots(contests: readonly Contest[], eventsById: ReadonlyMap<string, SportEvent>): Promise<Map<string, string>> {
    const weekly = contests.filter((contest) => contest.status === ContestStatus.ACTIVE && picksSlotBySlot(contest));
    if (weekly.length === 0) return new Map();
    const now = this.now();
    const eventIds = [...new Set(weekly.flatMap((contest) => contest.sportEventIds))];
    const matches = eventIds.length === 0 ? [] : await this.deps.matches.findBySportEvents(eventIds);
    const matchesByEvent = new Map<string, typeof matches>();
    for (const match of matches) matchesByEvent.set(match.sportEventId, [...(matchesByEvent.get(match.sportEventId) ?? []), match]);
    return new Map(weekly.flatMap((contest) => {
      // A contest picked slot by slot is never squares, so its cutoff needs no rules read (`findCutoffs`).
      const cutoff = contestCutoff(undefined, contest);
      const windows = new Map(contest.coveredSlots.map((slot) => {
        const sportEvent = slot.sportEventId === null ? undefined : eventsById.get(slot.sportEventId);
        const ofEvent = sportEvent === undefined ? [] : matchesByEvent.get(sportEvent.id) ?? [];
        return [slot.contestSeasonSlotId, slotPickWindow(contest, cutoff, slot, sportEvent, ofEvent, now, PickWindowScope.SLOT)] as const;
      }));
      const open = this.openPickSlotOf(contest, windows);
      return open === null ? [] : [[contest.id, open] as const];
    }));
  }

  /**
   * The covered slot taking picks now in a live contest picked slot by slot (#2641), the one rule
   * the list and the one-contest read share: its first covered slot whose window (`pickWindows`, by
   * `contestSeasonSlotId`) is open. Null for any other contest, and while no slot is open.
   */
  openPickSlotOf(contest: Contest, pickWindows: ReadonlyMap<string, Pick<SlotPickWindow, 'isOpen'>>): string | null {
    if (contest.status !== ContestStatus.ACTIVE || !picksSlotBySlot(contest)) return null;
    return contest.coveredSlots.find((slot) => pickWindows.get(slot.contestSeasonSlotId)?.isOpen === true)?.contestSeasonSlotId ?? null;
  }

  /**
   * Each live contest's progress (#1782, #2515), by contest id, for a list: over each contest's
   * covered slots, with one read of games for the one-slot prediction contests among them,
   * however many there are.
   */
  async findLiveProgress(contests: readonly Contest[]): Promise<Map<string, ContestProgress>> {
    const gameEventIds = [...new Set(contests.flatMap((contest) => slotCountedByGames(contest)?.sportEventId ?? []))];
    const games = gameEventIds.length === 0 ? [] : await this.deps.matches.findBySportEvents(gameEventIds);
    const gamesByEvent = new Map<string, SportEventRoundMatch[]>();
    for (const game of games) {
      const ofEvent = gamesByEvent.get(game.sportEventId);
      if (ofEvent) ofEvent.push(game);
      else gamesByEvent.set(game.sportEventId, [game]);
    }
    return new Map(contests.flatMap((contest) => {
      const sportEventId = slotCountedByGames(contest)?.sportEventId;
      const progress = describeContestProgress(contest, sportEventId ? gamesByEvent.get(sportEventId) ?? [] : []);
      return progress ? [[contest.id, progress] as const] : [];
    }));
  }

  /** Deletes a contest. Only allowed when status is DRAFT. */
  async deleteContest(contestId: string): Promise<void> {
    this.logger.debug({ contestId }, 'contest delete start');
    const contest = await this.deps.contests.findById(contestId);
    if (!contest) {
      this.logger.warn({ contestId }, 'contest delete missing contest');
      throw new ContestNotFoundError(contestId);
    }
    if (contest.status !== ContestStatus.DRAFT) {
      this.logger.warn({ contestId, status: contest.status }, 'contest delete invalid status');
      throw new ContestOperationError(
        'Contest can only be deleted in DRAFT status',
        'CONTEST_DELETE_STATUS_INVALID',
      );
    }
    await this.deps.contests.delete(contestId);
    this.logger.info({ contestId }, 'contest delete completed');
  }

  /**
   * The contest's entries, the requester's own squad's first. Another squad's entry is listed
   * once it has been submitted for one of the contest's events: a draft shows only to its own
   * squad (#1739). Each lists its picks: all of the requester's own squad's, and only the
   * revealed events' picks of everyone else's.
   */
  async listEntries(
    contestId: string,
    userId: string,
  ): Promise<{ entries: ContestEntryDto[] }> {
    const context = await this.getEntryContext(contestId, userId, 'read');
    const squadId = context.squadMembership?.squadId ?? null;
    const revealedEventIds = await this.findRevealedEventIds(context.contest);
    const entries = await this.loadEntryDetailDtos(context.contest, {
      requesterSquadId: squadId,
      revealedEventIds,
    });

    return {
      entries: [
        ...entries.filter((entry) => entry.squadId === squadId),
        ...entries.filter((entry) => entry.squadId !== squadId),
      ],
    };
  }

  /**
   * What a single-contest read adds to the contest (#1197): its entries counted, and the ids of
   * the viewer's own squad's entries, drafts included, in entry-number order. A viewer without
   * an active squad in the league has none.
   */
  async getContestEntrySummary(
    contest: Contest,
    userId: string,
  ): Promise<{ totals: ContestEntryTotals; myEntryIds: string[] }> {
    const [totals, myEntryIds] = await Promise.all([
      this.deps.entries.countForContest(contest.id),
      this.findActiveSquadId(contest.leagueId, userId)
        .then((squadId) => (squadId ? this.deps.entries.findIdsByContestAndSquad(contest.id, squadId) : [])),
    ]);
    return { totals, myEntryIds };
  }

  /**
   * The viewer's own squad's entries, drafts included, in each of the league's OPEN and ACTIVE
   * contests (#1197), without their picks: what league home, the Contests page's "My entries"
   * and My team show, in a fixed number of reads however many contests are current.
   */
  async listMyLeagueEntries(leagueId: string, userId: string): Promise<MyLeagueEntries> {
    const squadId = await this.findActiveSquadId(leagueId, userId);
    if (!squadId) {
      return { contests: [] };
    }
    const contests = await this.deps.contests.findByLeague(leagueId, ACTIVE_LEAGUE_CONTEST_STATUSES);
    const rows = await this.deps.entries.findBySquadAndContests(squadId, contests.map((contest) => contest.id));
    const contestsById = new Map(contests.map((contest) => [contest.id, contest]));
    const enteredLive = contests.filter((contest) => contest.status === ContestStatus.ACTIVE && rows.some((row) => row.contestId === contest.id));
    const [pickCounts, places] = await Promise.all([
      this.deps.picks.countByEntries(rows.map((row) => row.id)),
      this.placesOfEntries(enteredLive, new Set(rows.map((row) => row.id))),
    ]);
    const entries = rows.flatMap((row) => {
      const contest = contestsById.get(row.contestId);
      return contest
        ? [toContestEntryDto({ ...withContestSlotOrder(row, contest), picksCount: pickCounts.get(row.id) ?? 0 }, { name: row.squadName })]
        : [];
    });
    return { contests: myEntriesByContest(contests, entries, places) };
  }

  /**
   * The places of `entryIds` in the live contests named, as each contest's leaderboard stands
   * (#1565): read from the stored boards the leaderboards answer from, together, and the ones not
   * current computed side by side on reads batched across them (#1315), as a cup's projection
   * does. Those are not stored, so the read costs the same statements however many contests it
   * names; the stale stored ones are rebuilt by one queued job each, asked for in one write
   * (#1788). An entry the board does not rank is left out.
   */
  private async placesOfEntries(contests: readonly Contest[], entryIds: ReadonlySet<string>): Promise<ContestEntryPlaceDto[]> {
    if (contests.length === 0) return [];
    const batched = new ContestService({ ...batchedLeaderboardDeps(this.deps), logger: this.logger, now: this.now });
    const boards = await Promise.all(contests.map((contest) => batched.boardOrNoneOf(contest)));
    await this.rebuildStaleStoredBoards(boards);
    return boards.flatMap(({ rows }) => rows.flatMap(({ entryId, position, tied, displayPosition, isOut }) => (
      position === null || displayPosition === null || !entryIds.has(entryId) ? [] : [{ entryId, position, tied, displayPosition, isOut }]
    )));
  }

  /**
   * The contest's live board, as `liveBoardOf` reads it, for my entries' places. No rows while no
   * picks are revealed. A board that cannot be shown for another reason is logged and has no
   * rows, so one broken contest leaves the rest listed.
   */
  private async boardOrNoneOf(contest: Contest): Promise<LiveBoard> {
    try {
      return await this.liveBoardOf(contest);
    } catch (error) {
      if (!(error instanceof ContestOperationError)) throw error;
      if (error.code === 'CONTEST_LEADERBOARD_PICKS_HIDDEN') {
        this.logger.debug({ contestId: contest.id }, 'entry places: picks are not revealed yet, so nothing is ranked');
      } else {
        this.logger.warn({ contestId: contest.id, code: error.code }, 'entry places: the leaderboard cannot be shown, so its entries have no place');
      }
      return { contestId: contest.id, rows: [], staleStored: false };
    }
  }

  /**
   * The one read of a contest's live places (#1575), behind both an entry's place in my entries
   * and a cup's "if it ended now" projection: each entry's row on its stored board when current
   * (#1435), else on the board computed now and not stored, marked when it was computed because
   * the stored one is stale (#1788). None for squares, whose grid has no places until it settles.
   * A board that cannot be shown throws as the leaderboard read would.
   */
  private async liveBoardOf(contest: Contest): Promise<LiveBoard> {
    const kind = leaderboardKindOf(contest);
    if (!kind) return { contestId: contest.id, rows: [], staleStored: false };
    const stored = await this.deps.leaderboardSnapshots.find({ contestId: contest.id, contestSeasonSlotId: DEFAULT_BOARD });
    const board = stored && isSnapshotCurrent(stored, contest, this.now(), this.snapshotMaxAgeMs) ? boardOfKind(stored.board, kind) : null;
    if (board) return { contestId: contest.id, rows: liveBoardRowsOf(board), staleStored: false };
    const { board: computed } = await this.computeStoredLeaderboard(contest, kind, DEFAULT_BOARD);
    return { contestId: contest.id, rows: liveBoardRowsOf(computed.board), staleStored: stored !== null };
  }

  /**
   * Asks, in one write, for the stored boards these reads found stale to be rebuilt (#1788), so
   * the reads after answer from them. A contest with none stored is computed on its first view,
   * and asks nothing.
   */
  private async rebuildStaleStoredBoards(boards: readonly LiveBoard[]): Promise<void> {
    const stale = boards.flatMap((board) => (board.staleStored ? [board.contestId] : []));
    // A read that found stale stored boards asks for them, no write behind it (#1788). This is the
    // one service still handed a queue (the rebuilds'), until #3114 lands (#3152).
    if (stale.length > 0) await storeFromRead(STALE_BOARD_REBUILDS, () => this.deps.leaderboardRebuilds.contestsChanged(stale));
  }

  /**
   * The viewer's squad in the league, while their squad membership is active. Both callers sit
   * behind the route's active league membership gate, which has already read the league
   * membership, and leaving a league ends the squad membership with it.
   */
  /**
   * Whether the viewer can start an entry in each of a league's contests now (#2633), by the rule
   * `createEntry` applies: the contest's entries are open, the viewer has an active team in the
   * league, the team holds fewer entries than the contest's most entries per team, and the contest
   * holds fewer than its cap (`allEntryCounts` against `entryCaps`, as the reads count them). The
   * web offers to start or add an entry only on this answer. A few reads however many contests.
   */
  async findCanEnter(
    contests: readonly Contest[],
    userId: string | undefined,
    counts: { allEntryCounts: ReadonlyMap<string, number>; entryCaps: ReadonlyMap<string, number | null> },
    /** The contests whose entries are open, when the caller has already read them (`findEntryChoices`). */
    entriesOpen?: readonly Contest[],
  ): Promise<Map<string, boolean>> {
    const canEnter = new Map(contests.map((contest) => [contest.id, false]));
    const leagueId = contests.at(0)?.leagueId;
    if (userId === undefined || leagueId === undefined) return canEnter;
    const roomy = contests.filter((contest) => contest.leagueId === leagueId
      && contestHasEntryRoom(counts.allEntryCounts.get(contest.id) ?? 0, counts.entryCaps.get(contest.id) ?? null));
    if (roomy.length === 0) return canEnter;
    const openRoomy = entriesOpen === undefined ? this.filterEntriesOpen(roomy) : Promise.resolve(roomy.filter((contest) => entriesOpen.some((each) => each.id === contest.id)));
    const [open, squadId] = await Promise.all([openRoomy, this.findActiveSquadId(leagueId, userId)]);
    if (squadId === null || open.length === 0) return canEnter;
    const openIds = open.map((contest) => contest.id);
    const [configurations, mine] = await Promise.all([
      this.deps.configurations.findByContests(openIds),
      this.deps.entries.findBySquadAndContests(squadId, openIds),
    ]);
    const limitOf = new Map(configurations.map((configuration) => [configuration.contestId, configuration.maxEntriesPerSquad ?? null]));
    for (const contestId of openIds) {
      canEnter.set(contestId, squadHasEntryRoom(mine.filter((entry) => entry.contestId === contestId).length, limitOf.get(contestId) ?? null));
    }
    return canEnter;
  }

  private async findActiveSquadId(leagueId: string, userId: string): Promise<string | null> {
    const squadMembership = await this.deps.squadMemberships.findByLeagueAndUser(leagueId, userId);
    return squadMembership?.status === SquadMembershipStatus.ACTIVE ? squadMembership.squadId : null;
  }

  async getEntryDetail(
    contestId: string,
    entryId: string,
    requesterUserId: string,
  ): Promise<{ entry: ContestEntryDto }> {
    const context = await this.getEntryContext(contestId, requesterUserId, 'read');
    const requesterSquadId = context.squadMembership?.squadId ?? null;
    const revealedEventIds = await this.findRevealedEventIds(context.contest);
    const picksRevealed = revealedEventIds.size > 0;

    const found = await this.deps.entries.findByIdWithSquad(entryId);
    const row = found?.contestId === contestId ? found : null;
    if (!row) {
      throw new ContestEntryNotFoundError(contestId, entryId);
    }

    // pool-master-dxd.13 — non-owning squad members see an entry's picks only in the events
    // whose picks are revealed (#713); owning squad members see all of their own picks
    // regardless of contest status.
    const isOwner = requesterSquadId !== null && row.squadId === requesterSquadId;
    const picks = await this.deps.picks.findByEntriesWithParticipant([row.id]);
    const visiblePicks = isOwner ? picks : picks.filter((pick) => revealedEventIds.has(pick.sportEventId));

    const entry = toContestEntryDto(
      {
        ...withContestSlotOrder(row, context.contest),
        picksCount: picks.length,
      },
      {
        name: row.squadName,
      },
      // Another squad's entry lists no picks at all (rather than none) until an event is revealed.
      isOwner || picksRevealed ? entryLineup(context.contest, visiblePicks, await this.lineupValuesOf(context.contest, visiblePicks)) : null,
    );

    return { entry };
  }

  /**
   * The contest leaderboard (#713): every entry's contest total and its result in each revealed
   * event, with its picks in one shown event — `sportEventId`, else the latest revealed one. A
   * completed event answers from the standings frozen when it settled; a COMPLETED contest's
   * totals are the ones frozen at its settlement. Every viewer polls it, so it is answered from the
   * contest's snapshot (#1435), computed once after the writes that change it; the reader is
   * checked each time.
   */
  async getLeaderboard(
    contestId: string,
    requesterUserId: string,
    requestedSportEventId?: string,
    narrowing: { mine?: boolean; search?: string } = {},
  ): Promise<LeaderboardRead<ContestLeaderboardResponse>> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    return this.narrowedRead(head, requesterUserId, await this.rosterBoardOf(head, requestedSportEventId), narrowing);
  }

  /**
   * A board read narrowed to My entries and a search (#3173), the one step every leaderboard read
   * takes after its board is found or computed: the stored board stays whole for every reader, and
   * the viewer's team is read only when My entries is asked.
   */
  private async narrowedRead<Board extends { entries: Array<{ squadId: string; entryName: string; squadName: string }> }>(
    head: ContestHead,
    requesterUserId: string,
    read: LeaderboardRead<Board>,
    narrowing: { mine?: boolean; search?: string },
  ): Promise<LeaderboardRead<Board>> {
    if (!narrowing.mine && (narrowing.search ?? '').trim() === '') return read;
    const mineOf = narrowing.mine ? await this.findActiveSquadId(head.leagueId, requesterUserId) : undefined;
    return { ...read, board: { ...read.board, entries: narrowedEntries(read.board.entries, { mineOf, search: narrowing.search }) } };
  }

  /** The roster board of the shown event: `sportEventId`, else the default board of the latest revealed one. */
  private async rosterBoardOf(head: ContestHead, requestedSportEventId: string | undefined): Promise<LeaderboardRead<ContestLeaderboardResponse>> {
    if (requestedSportEventId === undefined) return this.leaderboardSnapshotOf(head, LeaderboardKind.ROSTER, DEFAULT_BOARD);
    // An event's board is kept on its first covered slot (#2016), until slots are shown by id (#2016 part C).
    const shownSlot = firstCoveredSlotOfEvent(await this.contestOfHead(head), requestedSportEventId);
    if (shownSlot === null) throw eventNotInContest();
    return this.leaderboardSnapshotOf(head, LeaderboardKind.ROSTER, shownSlot);
  }

  /**
   * The contest's stored board of `kind` for the shown event when it is current, else one computed
   * now and stored (#1435): none is stored yet, it is older than the max age, a game or event it
   * does not show has started since, or the contest changed since. A contest whose board is not of
   * `kind` computes, which refuses it as that leaderboard's read does.
   */
  private async leaderboardSnapshotOf<Kind extends LeaderboardKind>(head: ContestHead, kind: Kind, shownSlot: string | null): Promise<LeaderboardRead<StoredBoardOf<Kind>>> {
    const stored = await this.deps.leaderboardSnapshots.find({ contestId: head.id, contestSeasonSlotId: shownSlot });
    if (stored && isSnapshotCurrent(stored, head, this.now(), this.snapshotMaxAgeMs)) {
      const board = boardOfKind(stored.board, kind);
      if (board) return { version: stored.version, computedFrom: stored.computedFrom, board };
    }
    // Only a board computed now reads the rest of the contest: its sport, rules and covered slots.
    const contest = await this.contestOfHead(head);
    const rebuilt = await this.rebuildLeaderboardSnapshot(contest, kind, shownSlot);
    const board = boardOfKind(rebuilt.board, kind);
    if (!board) throw new Error(`Contest ${contest.id} stored a ${rebuilt.board.kind} board for a ${kind} read`);
    return { version: rebuilt.version, computedFrom: rebuilt.computedFrom, board };
  }

  /**
   * Computes the contest's board of `kind` for the shown event from the scores as they stand and
   * stores it, unless a board computed from newer reads was stored meanwhile. Viewers asking at
   * once share one computation. A board that cannot be shown throws as the read would, and stores
   * nothing.
   */
  private rebuildLeaderboardSnapshot(contest: Contest, kind: LeaderboardKind, shownSlot: string | null): Promise<ContestLeaderboardSnapshotRead> {
    const key = `${contest.id}:${kind}:${shownSlot ?? 'default'}`;
    const inFlight = this.snapshotsInFlight.get(key);
    if (inFlight) return inFlight;
    const rebuild = (async () => {
      const computedFrom = this.now();
      const { board, validUntil } = await this.computeStoredLeaderboard(contest, kind, shownSlot);
      const write = {
        contestId: contest.id,
        contestSeasonSlotId: shownSlot,
        boardFormat: LEADERBOARD_BOARD_FORMAT,
        computedFrom,
        contestUpdatedAt: contest.updatedAt,
        validUntil,
        board,
      };
      // A newer board stored meanwhile answers instead of this one. The one write a GET makes
      // (#3005's named exception): the board is derived from rows already committed, and a GET
      // that finds it stale stores it so the viewers polling it share it.
      return (await storeFromRead(STALE_BOARD_STORE, () => this.deps.leaderboardSnapshots.save(write)))
        ?? (await this.deps.leaderboardSnapshots.find({ contestId: contest.id, contestSeasonSlotId: shownSlot }))
        ?? { ...write, version: 1 };
    })();
    this.snapshotsInFlight.set(key, rebuild);
    // Nothing replaces an in-flight rebuild (a second asker shares it), so it is still this one.
    const settle = () => {
      this.snapshotsInFlight.delete(key);
    };
    rebuild.then(settle, settle);
    return rebuild;
  }

  /**
   * The contest's board of `kind` as the API answers it, with the moment it must be computed again
   * to show something time alone reveals: a lineup board's next event to start, a pick'em or
   * survivor board's next event or game to start, whose picks it reveals. A bracket reveals every
   * pick when it starts, so only a result changes its board after.
   */
  private async computeStoredLeaderboard(contest: Contest, kind: LeaderboardKind, shownSlot: string | null): Promise<{ board: StoredLeaderboard; validUntil: Date | null }> {
    switch (kind) {
      case LeaderboardKind.ROSTER: {
        const shownEvent = shownSlot === DEFAULT_BOARD ? undefined : eventOfCoveredSlot(contest, shownSlot);
        // A slot no longer covered has no board: its stored one is dropped on rebuild.
        if (shownEvent === null) throw eventNotInContest();
        const { leaderboard, validUntil } = await this.boardOf(
          contest,
          shownEvent,
          (sportEventId) => loadEventField(this.deps, contest, sportEventId),
        );
        return { board: { kind, board: toContestLeaderboardResponse(leaderboard) }, validUntil };
      }
      case LeaderboardKind.BRACKET:
        // Every pick of a bracket is revealed at once, when it starts; only results change it after.
        return { board: { kind, board: toBracketLeaderboardResponse((await this.bracketStandingsOf(contest)).leaderboard) }, validUntil: null };
      case LeaderboardKind.PICK_EM: {
        const { leaderboard, validUntil } = await this.pickEmBoardOf(contest);
        return { board: { kind, board: toPickEmLeaderboardResponse(leaderboard) }, validUntil };
      }
      case LeaderboardKind.SURVIVOR: {
        const { leaderboard, validUntil } = await this.survivorBoardOf(contest);
        return { board: { kind, board: toSurvivorLeaderboardResponse(leaderboard) }, validUntil };
      }
    }
  }

  /**
   * Computes again every stored board of the contests named and of the contests on the events
   * named (#1435), after a write changed what they are computed from. A contest no viewer has read
   * has none, and is computed on its first read. A board that can no longer be shown is dropped,
   * so the next read answers why: all such boards in one statement. Each board's failure is logged and leaves the others to finish.
   * Answers how many boards it wrote or dropped (#1861).
   */
  async rebuildLeaderboardSnapshots(changes: LeaderboardChanges): Promise<number> {
    const keys = await this.deps.leaderboardSnapshots.findKeysByContestsOrEvents(changes.contestIds, changes.sportEventIds);
    if (keys.length === 0) return 0;
    const contests = new Map((await this.deps.contests.findByIds([...new Set(keys.map((key) => key.contestId))]))
      .map((contest) => [contest.id, contest]));
    // Built side by side on reads batched across them (#1315), as a cup's projection is.
    const batched = new ContestService({ ...batchedLeaderboardDeps(this.deps), logger: this.logger, now: this.now });
    const outcomes = await Promise.all(keys.map(async (key): Promise<{ key: ContestLeaderboardSnapshotKey; outcome: 'WRITTEN' | 'DROPPED' | null }> => {
      const contest = contests.get(key.contestId);
      // A squares contest has no leaderboard (its grid is its board), so none is ever stored.
      const kind = contest ? leaderboardKindOf(contest) : null;
      if (!contest || !kind) return { key, outcome: null };
      try {
        await batched.rebuildLeaderboardSnapshot(contest, kind, key.contestSeasonSlotId);
        return { key, outcome: 'WRITTEN' };
      } catch (error) {
        // The board's own refusal, thrown by its computation before the one write: the board can
        // no longer be shown, so it is dropped. Any other failure fails the rebuild (#3069).
        if (!(error instanceof ContestOperationError)) throw error;
        this.logger.info({ contestId: key.contestId, contestSeasonSlotId: key.contestSeasonSlotId, code: error.code }, 'leaderboard snapshot dropped: the board can no longer be shown');
        return { key, outcome: 'DROPPED' };
      }
    }));
    // Every board that can no longer be shown is dropped in one statement, however many (#3150).
    await this.deps.leaderboardSnapshots.deleteAll(outcomes.filter(({ outcome }) => outcome === 'DROPPED').map(({ key }) => key));
    return outcomes.filter(({ outcome }) => outcome !== null).length;
  }

  /**
   * The same leaderboard for a contest already in hand, with no reader to check: what the live
   * standings emails read (#877), computed afresh from fields read now, so an email never
   * reports a board older than the scores that queued it.
   */
  async leaderboardOf(contest: Contest, requestedSportEventId?: string): Promise<ContestLeaderboardModel> {
    return (await this.boardOf(contest, requestedSportEventId, (sportEventId) => loadEventField(this.deps, contest, sportEventId))).leaderboard;
  }

  private async boardOf(
    contest: Contest,
    requestedSportEventId: string | undefined,
    readField: (sportEventId: string) => Promise<SportEventParticipantView[]>,
  ): Promise<{ leaderboard: ContestLeaderboardModel; validUntil: Date | null }> {
    const contestId = contest.id;
    const now = this.now();
    // No event's picks are revealed while the contest takes entries, unless a draw dealt them.
    if (contest.drawnAt === undefined && (contest.status === ContestStatus.DRAFT || contest.status === ContestStatus.OPEN)) {
      throw new ContestOperationError(
        'The leaderboard is not available until contest picks are revealed.',
        'CONTEST_LEADERBOARD_PICKS_HIDDEN',
      );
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
      throw new ContestOperationError(
        'The leaderboard is not available until contest picks are revealed.',
        'CONTEST_LEADERBOARD_PICKS_HIDDEN',
      );
    }

    const contestFormat = contestFormatForContestType(contest.contestType);
    if (contestFormat !== ContestFormat.ROSTER) {
      throw new ContestOperationError(
        contestFormat === ContestFormat.SQUARES
          ? 'A squares contest\'s entries claim boxes, not a lineup: its grid is its leaderboard.'
          : 'A prediction contest\'s entries pick games, not a lineup: a bracket and a pick\'em pool each have their own leaderboard.',
        'CONTEST_FORMAT_MISMATCH',
      );
    }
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
    // only in the events scored live here: the shown one, and each other one not settled or
    // cancelled. A settled event answers from its frozen standings alone.
    const contestEntries = await this.deps.entries.findByContestWithSquad(contestId);
    const scoredLive = revealed.filter((event) => event.id === shownEvent.id
      || (!settledByEvent.has(event.id) && event.status !== SportEventStatus.CANCELLED));
    const picks = await loadEventPicks(this.deps, contestEntries.map((entry) => entry.id), scoredLive.map((event) => event.id));

    // Each revealed event's standings: frozen once it settled, else computed from its field. The
    // shown event is always computed too, for its picks' scores.
    const eventScores: ContestEntryEventScore[] = [];
    // Each event's places, for a one-slot contest's totals to keep its tiebreaker order (#368).
    const eventPlaces: Array<{ entryId: string; position: number | null }> = [];
    const resultsByEntry = new Map<string, ContestEntryEventResultRow[]>();
    const entriesById = new Map<string, ContestLeaderboardEntryInput>();
    // The shown event is one of the revealed events, and is always computed, so the loop sets it.
    let shown!: { field: SportEventParticipantView[]; rows: ContestEntryStandingRow[]; asOf: Date | null };
    for (const event of revealed) {
      const entries = submittedLeaderboardEntries(contestEntries, { sportEventId: event.id, entrySlotId: entryOnlySlotOf(contest) }, picks);
      for (const entry of entries) entriesById.set(entry.id, entry);
      const settled = settledByEvent.get(event.id) ?? [];
      const isShown = event.id === shownEvent.id;
      let rows: ContestEntryStandingRow[] | null = null;
      if (isShown || (settled.length === 0 && event.status !== SportEventStatus.CANCELLED)) {
        const field = await readField(event.id);
        const fieldScores = await scoreContestField(this.deps, { contestId, sportEventId: event.id, field, event, scoring: scoring.scoring, coverage: scoring.coverage });
        const { rows: rankedRows, scores } = rankContestEvent({ field, scores: fieldScores, countingRule, direction, submitted: entries, tiebreaker: configuration?.tiebreaker ?? null });
        rows = rankedRows;
        if (settled.length > 0) {
          rows = applySettledContestStandings(rows, settled.map(toSettledStanding));
        }
        if (isShown) {
          shown = { field, rows, asOf: settled.at(0)?.asOf ?? latestAsOf(scores) };
        }
      }
      // A cancelled event counts for nothing (#743): its picks still show, but no result of it
      // reaches an entry's events or its total.
      if (event.status === SportEventStatus.CANCELLED) continue;
      // A settled event answers from its frozen standings, which also hold the entries that
      // missed it (#714); a live one from the rows computed above.
      const results = rows && settled.length === 0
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
    if (contest.status === ContestStatus.COMPLETED) {
      const standings = await this.deps.standings.findByContest(contestId);
      if (standings.length > 0) {
        totals = applySettledContestTotals(totals, standings.map(toSettledStanding));
      } else if (events.every((event) => event.status === SportEventStatus.CANCELLED)) {
        // Every event was cancelled (#743): the contest completed with no standings by design.
        this.logger.debug({ contestId }, 'completed contest had every event cancelled; leaderboard lists entries unscored');
      } else {
        this.logger.warn({ contestId }, 'completed contest has no settled standings; leaderboard computed live');
      }
    }

    // Live before the first score (#1768, #2632), every entry holds 1st together; a final board
    // with nothing scored (every event cancelled) keeps its entries unplaced, never crowning all.
    const standsLevel = contest.status === ContestStatus.ACTIVE && totals.length > 0 && totals.every((total) => total.score === null);
    const levelPlace = scoreRankOf(1, totals.length > 1);
    const leaderboardEntries: ContestLeaderboardEntryRow[] = totals.map((total) => {
      const shownRow = shownRows.get(total.entryId);
      return {
        entryId: total.entryId,
        entryName: total.entryName,
        entryNumber: total.entryNumber,
        squadId: total.entry.squadId,
        squadName: total.entry.squad.name,
        score: total.score,
        position: standsLevel ? levelPlace.position : total.position,
        displayPosition: standsLevel ? levelPlace.displayPosition : total.displayPosition,
        tiebreakerValue: total.entry.tiebreakerValue,
        countingPickLimit: shownRow?.countingPickLimit ?? countingRule.count,
        scoredPickCount: shownRow?.scoredPickCount ?? 0,
        picks: shownRow?.picks ?? [],
        events: resultsByEntry.get(total.entryId) ?? [],
      };
    });

    // The board shows only the events revealed now: the next window to lock reveals another (#3706).
    const nextReveal = reveals
      .flatMap(({ reveal }) => (reveal.revealsAt === null ? [] : [reveal.revealsAt]))
      .reduce<Date | null>((soonest, revealsAt) => (soonest === null || revealsAt < soonest ? revealsAt : soonest), null);
    const leaderboard: ContestLeaderboardModel = {
      contestId,
      sportEventId: shownEvent.id,
      sport: shownEvent.sport,
      participantType: shownEvent.participantType,
      scoringFamily: shownEvent.scoringFamily,
      scoringDefinitionId,
      // #1740 — M of "best N of M": the picks a full entry holds, said once in the header.
      countingRule: { ...countingRule, pickCount: resolveLineupSize(configuration?.rules, shown.field) },
      // #1748 — whether the board has an Upset column, which members cannot read from the settings.
      upsetBonus: hasUpsetBonus(scoring.scoring),
      unplayedRoundToPar: unplayedRoundToParOf(scoring.scoring),
      currentRound: currentRoundOfField(shown.field),
      participants: shown.field,
      entries: leaderboardEntries,
      standsLevel,
      asOf: shown.asOf,
    };
    return { leaderboard, validUntil: nextReveal };
  }

  /**
   * A bracket contest's leaderboard (#721): every submitted entry's points, the most it can still
   * reach, and its place, once the event has started and picks are revealed. A COMPLETED contest
   * answers from the standings frozen at settlement, so a later result correction does not change
   * a settled place.
   */
  async getBracketLeaderboard(contestId: string, requesterUserId: string, narrowing: { mine?: boolean } = {}): Promise<LeaderboardRead<BracketLeaderboardResponse>> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    return this.narrowedRead(head, requesterUserId, await this.leaderboardSnapshotOf(head, LeaderboardKind.BRACKET, DEFAULT_BOARD), narrowing);
  }

  /**
   * The same bracket leaderboard for a contest already in hand, with no reader to check: what the
   * bracket round emails read (#877), each entry's champion pick among them.
   */
  async bracketStandingsOf(contest: Contest): Promise<{ leaderboard: BracketLeaderboardModel }> {
    const contestId = contest.id;
    if (contest.contestType !== ContestType.BRACKET) {
      throw new ContestOperationError(
        'Only a bracket contest has a bracket leaderboard.',
        'CONTEST_FORMAT_MISMATCH',
      );
    }
    const now = this.now();
    const event = (await this.findContestEvents(contest)).at(0);
    const window = event ? (await this.findContestWindows(contest, [event])).at(0)?.window : undefined;
    if (!event || !window || !areEventPicksRevealed(contest, window, now)) {
      throw new ContestOperationError(
        'The leaderboard is not available until contest picks are revealed.',
        'CONTEST_LEADERBOARD_PICKS_HIDDEN',
      );
    }
    let standings: Awaited<ReturnType<typeof loadBracketStandings>>;
    try {
      standings = await loadBracketStandings(this.deps, contest, event);
    } catch (error) {
      if (!(error instanceof BracketScoringUnavailableError)) throw error;
      this.logger.error({ contestId, reason: error.reason }, 'bracket leaderboard refused: the contest cannot be scored');
      // A contest scored by another definition than knockout round points is one a bracket does not rank.
      throw leaderboardScoringRefusal(contestId, error.reason === 'NOT_KNOCKOUT_ROUND_POINTS' ? 'NOT_PARTICIPANT_SCORED' : error.reason);
    }
    const frozen = contest.status === ContestStatus.COMPLETED
      ? new Map((await this.deps.standings.findByContest(contestId)).map((standing) => [standing.contestEntryId, standing]))
      : new Map<string, never>();
    const entries = standings.entries.map((standing): BracketLeaderboardEntryRow => {
      const settled = frozen.get(standing.entry.id);
      return {
        entryId: standing.entry.id,
        entryName: standing.entry.name,
        entryNumber: standing.entry.entryNumber,
        squadId: standing.entry.squadId,
        squadName: standing.entry.squadName,
        position: settled?.position ?? standing.position,
        displayPosition: settled?.displayPosition ?? standing.displayPosition,
        points: settled?.totalScore ?? standing.score.points,
        maxPossiblePoints: settled?.totalScore ?? standing.score.maxPossiblePoints,
        // Not frozen at settlement: a result corrected after it can move this count, never the place or points.
        correctPickCount: standing.score.correctPickCount,
        tiebreakerValue: contestEntrySlotTiebreaker(standing.entry, entryOnlySlotOf(contest)),
        champion: standing.champion,
      };
    }).sort((left, right) => left.position - right.position || left.entryNumber - right.entryNumber || left.entryName.localeCompare(right.entryName));
    return {
      leaderboard: {
        contestId,
        sportEventId: event.id,
        eventCancelled: standings.eventCancelled,
        gameCount: standings.gameCount,
        finalTotalPoints: standings.finalTotalPoints,
        entries,
      },
    };
  }

  /** A contest's board for its live positions: none ranked before any picks are revealed. */
  private async liveBoardForPositionsOf(contestId: string): Promise<LiveBoard> {
    const contest = await this.deps.contests.findById(contestId);
    if (!contest) {
      throw new ContestNotFoundError(contestId);
    }
    try {
      return await this.liveBoardOf(contest);
    } catch (error) {
      if (!(error instanceof ContestOperationError) || error.code !== 'CONTEST_LEADERBOARD_PICKS_HIDDEN') throw error;
      this.logger.debug({ contestId }, 'live positions: picks are not revealed yet, so nothing is ranked');
      return { contestId, rows: [], staleStored: false };
    }
  }

  /**
   * Each ranked entry's place in each contest as it stands, by squad and contest id: what a cup's
   * "if it ended now" projection reads (#841), off the same leaderboard the contest page shows.
   * Before any picks are revealed nothing is ranked yet, so a contest's is empty, as it is for
   * squares, whose grid has no places until the contest settles. An entry with nothing scored has
   * no place and is left out. In the same statements however many contests (#1315): their stored boards are read together (#1435), and the ones not current are built
   * side by side on reads batched across them, the stale stored ones then rebuilt by jobs asked
   * for in one write (#1788).
   */
  async livePositionsOfMany(contestIds: readonly string[]): Promise<Map<string, RankedContestEntry[]>> {
    const batched = new ContestService({ ...batchedLeaderboardDeps(this.deps), logger: this.logger, now: this.now });
    const boards = await Promise.all(contestIds.map((contestId) => batched.liveBoardForPositionsOf(contestId)));
    await this.rebuildStaleStoredBoards(boards);
    return new Map(boards.map((board) => [board.contestId, positionsOn(board)]));
  }

  /**
   * A pick'em contest's season leaderboard (#717): each entry that submitted a week, with its
   * points and place in every week that has started and its season total. A settled week answers
   * from the standings frozen at its settlement, with its winners marked; a week under way is
   * scored live, and a pick only scores once its game is played, so a live week shows nothing a
   * game's kickoff has not revealed. A COMPLETED contest's totals and places are the frozen ones.
   */
  async getPickEmLeaderboard(contestId: string, requesterUserId: string, narrowing: { mine?: boolean } = {}): Promise<LeaderboardRead<PickEmLeaderboardResponse>> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    return this.narrowedRead(head, requesterUserId, await this.leaderboardSnapshotOf(head, LeaderboardKind.PICK_EM, DEFAULT_BOARD), narrowing);
  }

  /** The same pick'em leaderboard for a contest already in hand, with no reader to check: what the week results emails read (#877). */
  async pickEmLeaderboardOf(contest: Contest): Promise<PickEmLeaderboardModel> {
    return (await this.pickEmBoardOf(contest)).leaderboard;
  }

  /** The pick'em leaderboard, with the next kickoff of the season's games, whose picks it reveals (#1435). */
  private async pickEmBoardOf(contest: Contest): Promise<{ leaderboard: PickEmLeaderboardModel; validUntil: Date | null }> {
    const contestId = contest.id;
    if (contest.contestType !== ContestType.PICK_EM) {
      throw new ContestOperationError(
        'Only a pick\'em contest has a pick\'em leaderboard.',
        'CONTEST_FORMAT_MISMATCH',
      );
    }
    const scoring = await loadPickEmScoring(this.deps, contestId);
    const now = this.now();
    const [events, entries, frozenWeeks] = await Promise.all([
      this.findContestEvents(contest),
      this.deps.entries.findByContestWithSquad(contestId),
      this.deps.slotStandings.findByContest(contestId),
    ]);
    const counted = entries.filter(hasSubmittedAnySlot);
    // Every week's games in one read (#762): a week's game count and tiebreaker total need no more.
    // A ranked pick'em's polls too, in one read for every week (#2165).
    const matchesByEvent = new Map<string, SportEventRoundMatch[]>();
    const [seasonMatches, polls] = await Promise.all([
      this.deps.matches.findBySportEvents(events.map((event) => event.id)),
      loadPickEmPolls(this.deps, scoring, events.map((event) => event.id)),
    ]);
    for (const match of seasonMatches) {
      const weekMatches = matchesByEvent.get(match.sportEventId);
      if (weekMatches) weekMatches.push(match);
      else matchesByEvent.set(match.sportEventId, [match]);
    }

    // A pick'em week is a covered slot (18.A0): a weekly league's event plays one, a ONE_EVENT
    // season's event every week. Each week opens and is revealed on its own slot's window.
    const eventsById = new Map(events.map((event) => [event.id, event]));
    const contestWeeks = contestWeeksOf(contest, eventsById).map((week) => {
      const eventMatches = matchesByEvent.get(week.event.id) ?? [];
      const window = cutoffTiming(contestCutoff(undefined, { coveredSlots: [week.slot] }), week.event, eventMatches);
      return { ...week, eventMatches, started: areEventPicksRevealed(contest, window, now) };
    });
    const weekOfMatch = new Map<string, string>();
    for (const week of contestWeeks) {
      for (const match of week.eventMatches) if (match.slot.seasonSlotId === week.slot.seasonSlotId) weekOfMatch.set(match.id, week.slot.contestSeasonSlotId);
    }

    // #1751 — every started week's picks in one read, for how many each entry got right, the teams
    // it missed and the current week's picks game by game; the week under way scores from it too.
    // A voided pick counts for nothing (#2016), and a pick on a week not started is not read here.
    const startedWeekIds = new Set(contestWeeks.filter((week) => week.started && week.event.status !== SportEventStatus.CANCELLED).map((week) => week.slot.contestSeasonSlotId));
    const seasonPicks = weeklySeasonTeamPicks(standingPicks(await this.deps.predictions.findByEntriesAndEvents(
      counted.map((entry) => entry.id),
      [...new Set(contestWeeks.filter((week) => startedWeekIds.has(week.slot.contestSeasonSlotId)).map((week) => week.event.id))],
    ))).filter((pick) => {
      const weekId = weekOfMatch.get(pick.sportEventRoundMatchId);
      return weekId !== undefined && startedWeekIds.has(weekId);
    });
    // Each entry's picks by week, and each week's picks: by entry id, then the week's covered slot.
    const picksOf = new Map<string, Map<string, typeof seasonPicks>>();
    const weekPicksOf = new Map<string, typeof seasonPicks>();
    for (const pick of seasonPicks) {
      const weekId = weekOfMatch.get(pick.sportEventRoundMatchId);
      if (weekId === undefined) continue;
      const byWeek = picksOf.get(pick.contestEntryId) ?? new Map<string, typeof seasonPicks>();
      byWeek.set(weekId, [...(byWeek.get(weekId) ?? []), pick]);
      picksOf.set(pick.contestEntryId, byWeek);
      weekPicksOf.set(weekId, [...(weekPicksOf.get(weekId) ?? []), pick]);
    }
    const entryWeekPicks = (contestEntryId: string, weekId: string) => picksOf.get(contestEntryId)?.get(weekId) ?? [];

    const weeks = await Promise.all(contestWeeks.map(async (week) => {
      const { slot, event, eventMatches, started } = week;
      const weekId = slot.contestSeasonSlotId;
      const games = pickEmWeekGames(slot, eventMatches, scoring.rankedTopN, polls);
      const frozen = frozenWeeks.filter((standing) => standing.contestSeasonSlotId === weekId);
      // A week settles by freezing its submitted entries; a cancelled week, or a completed one no
      // entry submitted, has none to freeze and counts as settled as it stands.
      const settled = frozen.length > 0
        || games.slotCancelled
        || (slot.status === SeasonSlotStatus.COMPLETED
          && !entries.some((entry) => contestEntrySlotStatus(entry, weekId) === ContestEntryStatus.SUBMITTED));
      // Only a week under way is scored live: a settled week answers from its frozen standings,
      // and one not started shows no points (#762).
      const live = started && !settled
        // Only the weeks under way are scored live, from the picks read above.
        ? await loadPickEmWeekStandings(this.deps, contest, slot, event, scoring, eventMatches, weekPicksOf.get(weekId) ?? [], polls)
        : null;
      const cells = new Map<string, { points: number | null; position: number | null; displayPosition: string | null }>(
        settled
          ? frozen.map((standing) => [standing.contestEntryId, {
            points: standing.totalScore,
            position: standing.position,
            displayPosition: standing.displayPosition,
          }])
          : (live?.entries ?? []).map((standing) => [standing.entry.id, {
            points: standing.score.points,
            position: standing.position,
            displayPosition: standing.displayPosition,
          }]),
      );
      const winnerEntryIds = settled ? frozen.filter((standing) => standing.position === 1).map((standing) => standing.contestEntryId) : [];
      return { ...week, weekId, games, settled, cells, winnerEntryIds, live };
    }));

    // Each entry's picks scored once a week, by entry id then week: the week under way from its
    // live standings, a settled week against its games here.
    const scoresOf = new Map<string, Map<string, BracketScore>>();
    const setScore = (contestEntryId: string, weekId: string, score: BracketScore) => {
      scoresOf.set(contestEntryId, (scoresOf.get(contestEntryId) ?? new Map<string, BracketScore>()).set(weekId, score));
    };
    for (const { weekId, games, live, started } of weeks) {
      if (!started || games.slotCancelled) continue;
      if (live) for (const standing of live.entries) setScore(standing.entry.id, weekId, standing.score);
      else for (const entry of counted) setScore(entry.id, weekId, scoreGamePicks(games.games, entryWeekPicks(entry.id, weekId), scoring));
    }
    const scoreOf = (contestEntryId: string, weekId: string) => scoresOf.get(contestEntryId)?.get(weekId);
    const missedParticipantIds = new Set(seasonPicks.flatMap((pick) => {
      const weekId = weekOfMatch.get(pick.sportEventRoundMatchId);
      return weekId !== undefined && scoreOf(pick.contestEntryId, weekId)?.picks.get(pick.sportEventRoundMatchId)?.outcome === PickOutcome.BUSTED
        ? [pick.participantId]
        : [];
    }));
    const currentWeek = boardCurrentWeek(weeks);
    // #3140 — the current week's games once it has started (`boardWeekGames`: postponed ones kept
    // for their chip), each side with its team and result.
    const currentWeekMatches = currentWeek?.started
      ? boardWeekGames(currentWeek.eventMatches, currentWeek.slot.seasonSlotId, currentWeek.event.startDate)
      : [];
    const gameRowIds = weekGameFieldRowIds(currentWeekMatches.map(({ match }) => match));
    const gameRows = gameRowIds.length === 0 ? [] : await this.deps.fieldRows.findByIds(gameRowIds);
    const participants = await this.deps.participants.findByIds([...new Set([...missedParticipantIds, ...gameRows.map((row) => row.participantId)])]);
    const participantById = new Map(participants.map((participant) => [participant.id, participant]));
    const teamLabelOf = new Map(participants
      .filter((participant) => missedParticipantIds.has(participant.id))
      .map((participant) => [participant.id, participant.shortName ?? participant.name]));
    const teamOf = teamByFieldRow(new Map(gameRows.map((row) => [row.id, gamePickTeamOf(row, participantById.get(row.participantId))])));
    const currentWeekGames = currentWeekMatches.map(({ match, kickoff, kickoffScheduled }) => ({
      sportEventRoundMatchId: match.id,
      kickoff,
      kickoffScheduled,
      status: match.status,
      sides: weekGameSidesOf(match, teamOf),
    }));

    const totals = new Map(rankContestTotals(
      counted,
      weeks.flatMap(({ event, cells }) => [...cells].map(([entryId, cell]) => ({
        entryId,
        sportEventId: event.id,
        score: cell.points,
        scoredPickCount: 0,
      }))),
      'HIGHER_IS_BETTER',
      // A one-week contest's total keeps the week's tiebreaker order (#368).
      oneSlotPlaces(contest, weeks.flatMap(({ live }) => live?.entries.map((standing) => ({ entryId: standing.entry.id, position: standing.position })) ?? [])),
    ).map((total) => [total.entryId, total]));
    const seasonFrozen = contest.status === ContestStatus.COMPLETED
      ? new Map((await this.deps.standings.findByContest(contestId)).map((standing) => [standing.contestEntryId, standing]))
      : new Map<string, never>();

    const rows = counted.map((entry): PickEmLeaderboardEntryRow => {
      const total = totals.get(entry.id);
      const settled = seasonFrozen.get(entry.id);
      return {
        entryId: entry.id,
        entryName: entry.name,
        entryNumber: entry.entryNumber,
        squadId: entry.squadId,
        squadName: entry.squadName,
        // Unranked until the entry has a started week.
        position: settled?.position ?? total?.position ?? null,
        displayPosition: settled?.displayPosition ?? total?.displayPosition ?? null,
        totalPoints: settled?.totalScore ?? total?.score ?? 0,
        weeks: weeks.map(({ weekId, event, cells, winnerEntryIds }) => {
          const cell = cells.get(entry.id);
          const submitted = contestEntrySlotStatus(entry, weekId) === ContestEntryStatus.SUBMITTED;
          const score = submitted ? scoreOf(entry.id, weekId) : undefined;
          return {
            contestSeasonSlotId: weekId,
            sportEventId: event.id,
            submitted,
            points: cell?.points ?? null,
            position: cell?.position ?? null,
            displayPosition: cell?.displayPosition ?? null,
            weeklyWinner: winnerEntryIds.includes(entry.id),
            correctPickCount: score?.correctPickCount ?? null,
            missedPicks: score ? entryWeekPicks(entry.id, weekId)
              .filter((pick) => score.picks.get(pick.sportEventRoundMatchId)?.outcome === PickOutcome.BUSTED)
              .flatMap((pick) => missedPickOf(pick, teamLabelOf)) : [],
          };
        }),
        // A week the entry has not submitted counts for nothing, so none of its picks show.
        currentWeekPicks: currentWeek && contestEntrySlotStatus(entry, currentWeek.weekId) === ContestEntryStatus.SUBMITTED ? revealedWeekPicks(
          currentWeek,
          entryWeekPicks(entry.id, currentWeek.weekId),
          scoreOf(entry.id, currentWeek.weekId),
          (game) => areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, contest, currentWeek.event, game, now),
        ) : [],
      };
    }).sort((left, right) =>
      (left.position ?? Number.MAX_SAFE_INTEGER) - (right.position ?? Number.MAX_SAFE_INTEGER)
      || left.entryNumber - right.entryNumber
      || left.entryName.localeCompare(right.entryName));

    const leaderboard: PickEmLeaderboardModel = {
      contestId,
      currentWeekId: currentWeek?.weekId ?? null,
      // Live while its standings are scored live: started and not yet settled.
      currentWeekLive: boardCurrentWeekLive(currentWeek, (week) => week.settled),
      mode: scoring.mode,
      againstTheSpread: scoring.pickBasis === GamePickBasis.AGAINST_THE_SPREAD,
      rankedTopN: scoring.rankedTopN,
      weeks: weeks.map(({ weekId, event, name, startDate, games, started, settled, cells, winnerEntryIds }) => ({
        contestSeasonSlotId: weekId,
        sportEventId: event.id,
        name,
        startDate,
        status: event.status,
        started,
        settled,
        gameCount: games.games.length,
        tiebreakerTotalPoints: games.tiebreakerTotalPoints,
        // #1778 — the entries on the board the week placed, counted once from the week's own places.
        placedEntryCount: rows.filter((row) => (cells.get(row.entryId)?.position ?? null) !== null).length,
        winnerEntryIds,
      })),
      entries: rows,
      currentWeekGames,
    };
    return { leaderboard, validUntil: nextKickoffAfter(now, events, [...matchesByEvent.values()].flat()) };
  }

  /**
   * A survivor contest's leaderboard (#719): each entry that submitted a week, whether it is still
   * in or the week that put it out, and its weeks survived, entries still in first. Each week shows
   * the entry's outcome and, once its game has kicked off, the team it picked. Read live from the
   * results; a COMPLETED contest's places are the ones frozen at settlement.
   */
  async getSurvivorLeaderboard(contestId: string, requesterUserId: string, narrowing: { mine?: boolean } = {}): Promise<LeaderboardRead<SurvivorLeaderboardResponse>> {
    const head = await this.leaderboardContest(contestId, requesterUserId);
    return this.narrowedRead(head, requesterUserId, await this.leaderboardSnapshotOf(head, LeaderboardKind.SURVIVOR, DEFAULT_BOARD), narrowing);
  }

  /** The same survivor leaderboard for a contest already in hand, with no reader to check: what the week results emails read (#877). */
  async survivorLeaderboardOf(contest: Contest): Promise<SurvivorLeaderboardModel> {
    return (await this.survivorBoardOf(contest)).leaderboard;
  }

  /** The survivor leaderboard, with the next kickoff of the season's games, whose picks it reveals (#1435). */
  private async survivorBoardOf(contest: Contest): Promise<{ leaderboard: SurvivorLeaderboardModel; validUntil: Date | null }> {
    const contestId = contest.id;
    if (contest.contestType !== ContestType.SURVIVOR) {
      throw new ContestOperationError(
        'Only a survivor contest has a survivor leaderboard.',
        'CONTEST_FORMAT_MISMATCH',
      );
    }
    const now = this.now();
    // The contest's own rules: the season is worked out by them and the board carries them (#3162).
    const rules = (await this.deps.configurations.findByContest(contestId))?.rules;
    if (rules?.contestType !== ContestType.SURVIVOR) throw new Error(`Survivor contest ${contestId} has no survivor rules.`);
    const season = await loadSurvivorSeason(this.deps, contest, now, rules.lives);
    const gameById = new Map(season.weeks.flatMap(({ event, games }) => games.map((game) => [game.id, { event, game }] as const)));
    const isRevealed = (sportEventRoundMatchId: string) => {
      const found = gameById.get(sportEventRoundMatchId);
      return found !== undefined
        && areMatchPicksRevealed(PickWindow.UNTIL_MATCH_START, contest, found.event, found.game, now);
    };
    // Only a submitted week's pick is shown, from its game's kickoff: a draft one never counted,
    // and the entry is out for not submitting.
    // Each week is submitted on its own slot (18.A0).
    const shownPick = (entry: ContestEntryWithSquad, contestSeasonSlotId: string, pick: SurvivorSeasonPick | undefined) =>
      pick !== undefined && contestEntrySlotStatus(entry, contestSeasonSlotId) === ContestEntryStatus.SUBMITTED && isRevealed(pick.sportEventRoundMatchId)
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
        teamScore: matchScoreOf(game, pickedSide.sideNumber),
        opponentScore: matchScoreOf(game, opposingSideOf(game, pickedSide.sideNumber).sideNumber),
      };
    };
    const settled = contest.status === ContestStatus.COMPLETED
      ? new Map((await this.deps.standings.findByContest(contestId)).map((standing) => [standing.contestEntryId, standing]))
      : new Map<string, never>();

    const entries = season.entries.map(({ entry, run, picks, alive, position, displayPosition }) => {
      const frozen = settled.get(entry.id);
      return {
        entryId: entry.id,
        entryName: entry.name,
        entryNumber: entry.entryNumber,
        squadId: entry.squadId,
        squadName: entry.squadName,
        alive,
        eliminatedInSlotId: run.eliminatedInSlotId,
        weeksSurvived: run.weeksSurvived,
        livesLeft: run.livesLeft,
        livesLost: run.livesLost,
        position: frozen?.position ?? position,
        displayPosition: frozen?.displayPosition ?? displayPosition,
        weeks: season.weeks.map(({ contestSeasonSlotId, event }, index) => {
          const pick = shownPick(entry, contestSeasonSlotId, picks.get(contestSeasonSlotId));
          const team = pick === undefined ? undefined : participantById.get(pick.participantId);
          return {
            contestSeasonSlotId,
            sportEventId: event.id,
            outcome: run.weeks[index]?.outcome ?? null,
            team: team?.name ?? null,
            teamShortName: team?.shortName ?? null,
            game: pick === undefined || team === undefined ? null : gameOf(pick),
          };
        }),
      };
    }).sort((left, right) => left.position - right.position || left.entryNumber - right.entryNumber || left.entryName.localeCompare(right.entryName));

    // A week is decided once its outcome is known: cancelled, or every game final or called off.
    // Decided on the week's own games, never its event's status: a playoff's round is decided while
    // the playoffs play on (#2695).
    const decidedOf = (week: (typeof season.weeks)[number]) =>
      week.cancelled || (week.games.length > 0 && week.games.every((game) => isMatchDecided(game.status)));
    const currentWeek = boardCurrentWeek(season.weeks);
    const leaderboard: SurvivorLeaderboardModel = {
      contestId,
      rules,
      currentWeekId: currentWeek?.contestSeasonSlotId ?? null,
      currentWeekLive: boardCurrentWeekLive(currentWeek, decidedOf),
      weeks: season.weeks.map((week, index) => ({
        contestSeasonSlotId: week.contestSeasonSlotId,
        sportEventId: week.event.id,
        weekNumber: week.weekNumber,
        name: week.name,
        roundOfEvent: week.roundOfEvent,
        startDate: week.startDate,
        status: week.event.status,
        started: week.started,
        decided: decidedOf(week),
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
    const validUntil = nextKickoffAfter(now, season.weeks.map((week) => week.event), season.weeks.flatMap((week) => week.games));
    return { leaderboard, validUntil };
  }

  async createEntry(
    contestId: string,
    userId: string,
  ): Promise<ContestEntryDto> {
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
      throw new ContestEntryOperationError(
        'Another of your entries already has the name a new entry would take. Rename it, then add the entry.',
        'CONTEST_ENTRY_NAME_DUPLICATE',
      );
    });
    // A root admin deleted the team after the checks above, while this entry waited on it (#3532).
    if (result.status === 'squadGone') {
      this.logger.warn({ contestId, userId, squadId: squad.id }, 'contest entry create team deleted');
      throw new ContestEntryOperationError('Your team was deleted, so it can no longer enter this contest.', 'SQUAD_NOT_FOUND');
    }
    if (result.status === 'squadLimitReached') {
      this.logger.warn({ contestId, userId, squadId: squad.id, maxEntriesPerSquad: result.entriesPerSquad }, 'contest entry create entry limit reached');
      throw new ContestEntryOperationError(
        'You already have the most entries this contest allows',
        'CONTEST_ENTRY_LIMIT_REACHED',
      );
    }
    if (result.status === 'contestFull') {
      this.logger.warn({
        contestId,
        userId,
        entriesPerContest: result.entriesPerContest,
      }, 'contest entry create contest full');
      throw new ContestEntryOperationError('This contest is full', 'CONTEST_FULL');
    }
    // The draw closed entries after the window check above: it ran while this entry was on its way in.
    if (result.status === 'contestDrawn') {
      this.logger.warn({ contestId, userId }, 'contest entry create locked by draw');
      throw entriesLockedError();
    }
    const dto = await this.loadEntryDtoById(result.entry.id, context.contest);
    this.logger.info({
      contestId,
      userId,
      squadId: squad.id,
      entryId: dto.id,
    }, 'contest entry create completed');
    return dto;
  }

  /**
   * What the viewer can do with entries in one contest now, from one read of whether its entries
   * are open: start one (`findCanEnter`), and withdraw one of their team's entries (#2673), by the
   * rule `withdrawEntry` applies: the team holds an entry (`myEntryIds`, as the contest read gives
   * them) and the contest's entries are open, which is until its entry cutoff, for every contest
   * type. The web offers "Withdraw" on each of the viewer's entries only on this answer. Their
   * entries' picks and names change by the same rule (`updateEntry`, #2873), so `canEditPicks`
   * is that answer too: the web offers ✎ on the viewer's own entries only on it.
   */
  async findEntryChoices(
    contest: Contest,
    userId: string | undefined,
    counts: { allEntryCounts: ReadonlyMap<string, number>; entryCaps: ReadonlyMap<string, number | null> },
    myEntryIds: readonly string[],
  ): Promise<{ entriesOpen: boolean; canEnter: boolean; canWithdraw: boolean; canEditPicks: boolean }> {
    const open = await this.filterEntriesOpen([contest]);
    const canEnter = await this.findCanEnter([contest], userId, counts, open);
    const entriesOpen = open.length > 0;
    const ownEntriesOpen = myEntryIds.length > 0 && entriesOpen;
    return { entriesOpen, canEnter: canEnter.get(contest.id) ?? false, canWithdraw: ownEntriesOpen, canEditPicks: ownEntriesOpen };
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

    const entries = await this.findEntriesBySquad(contestId, squadMembership.squadId);
    if (!entries.some((entry) => entry.id === entryId)) {
      this.logger.warn({ contestId, entryId, userId, squadId: squadMembership.squadId }, 'contest entry withdraw missing owned entry');
      throw new ContestEntryNotFoundError(contestId, squadMembership.squadId);
    }

    const deleted = await this.deps.entries.delete(entryId);
    if (deleted.status === 'contestDrawn') {
      this.logger.warn({ contestId, entryId, userId }, 'contest entry withdraw locked by draw');
      throw entriesLockedError();
    }
    this.logger.info({ contestId, entryId, userId }, 'contest entry withdraw completed');
  }

  async updateEntry(
    contestId: string,
    entryId: string,
    userId: string,
    updates: { name?: string; tiebreakerValue?: number | null },
  ): Promise<ContestEntryDto> {
    this.logger.debug({
      contestId,
      entryId,
      userId,
      updateKeys: Object.keys(updates),
    }, 'contest entry update start');
    const context = await this.getEntryContext(contestId, userId, 'act');
    if (!(await this.areEntriesOpen(context.contest))) {
      this.logger.warn({ contestId, entryId, userId, status: context.contest.status }, 'contest entry update locked contest');
      throw entriesLockedError();
    }
    const squadMembership = activeSquadMembershipOf(context, userId);

    const entries = await this.findEntriesBySquad(contestId, squadMembership.squadId);
    const existing = entries.find((entry) => entry.id === entryId);
    if (!existing) {
      this.logger.warn({ contestId, entryId, userId }, 'contest entry update missing owned entry');
      throw new ContestEntryNotFoundError(contestId, squadMembership.squadId);
    }

    const pendingUpdates: ContestEntryEdit = {};

    if (updates.name !== undefined) {
      // The request's shape refuses a blank name (`UpdateContestEntryRequestSchema`: trimmed, at least one character).
      // Unique among the team's entries in the contest, case ignored: the database's key decides
      // it at the write below, so two renames at once cannot both take one name (#3151).
      pendingUpdates.name = updates.name.trim();
    }

    if (updates.tiebreakerValue !== undefined) {
      // A bracket's tiebreaker rides with its picks, where its status is kept (#721).
      const contestFormat = contestFormatForContestType(context.contest.contestType);
      if (contestFormat !== ContestFormat.ROSTER) {
        this.logger.warn({ contestId, entryId, userId }, 'contest entry update refused a tiebreaker outside a roster contest');
        throw new ContestEntryOperationError(
          contestFormat === ContestFormat.SQUARES
            ? 'A squares contest has no tiebreaker: its boxes win by the game\'s score.'
            : 'A prediction contest\'s tiebreaker is saved with its game picks.',
          'CONTEST_FORMAT_MISMATCH',
        );
      }
      // The guess is the contest's tiebreaker's, within its range (#2018).
      const tiebreaker = (await this.deps.configurations.findByContest(contestId))?.tiebreaker ?? null;
      const issue = tiebreakerGuessIssue(tiebreaker, updates.tiebreakerValue);
      if (issue !== null) {
        this.logger.warn({ contestId, entryId, userId, issue }, 'contest entry update refused a tiebreaker guess');
        throw issue === 'NOT_TAKEN'
          ? new ContestEntryOperationError('This contest has no tiebreaker to guess.', 'CONTEST_TIEBREAKER_NOT_TAKEN')
          : new ContestEntryOperationError(
            `A tiebreaker guess must be from ${String(tiebreaker?.min)} to ${String(tiebreaker?.max)}.`,
            'CONTEST_TIEBREAKER_OUT_OF_RANGE',
          );
      }
      pendingUpdates.tiebreakerValue = updates.tiebreakerValue;
    }

    await this.deps.entries.edit(entryId, pendingUpdates).catch((error: unknown) => {
      if (takenKeyOf(error) !== UniqueKey.CONTEST_ENTRY_NAME) throw error;
      this.logger.warn({ contestId, entryId, userId }, 'contest entry update duplicate name');
      throw new ContestEntryOperationError(
        'You already have another entry with that name in this contest',
        'CONTEST_ENTRY_NAME_DUPLICATE',
      );
    });
    const dto = await this.loadEntryDtoById(entryId, context.contest);
    this.logger.info({ contestId, entryId, userId }, 'contest entry update completed');
    return dto;
  }

  /**
   * The "Entry submitted" confirmation, sent by the selection room when an entry is submitted
   * (#481), to every owner of the entry's squad (#845, catalog row D3), with when picks close so
   * they know how long it can still change. The selection room only calls it once the lineup has
   * passed the submit check, so it does not judge the lineup again. A sweepstakes contest's draw
   * has it sent for every entry it dealt (#867), listing the dealt picks, by the receipts sweep
   * after the draw (#1171).
   *
   * The room passes what it already read for the pick (#1196): the contest, the event, the
   * configuration, the event's valuations and the squads' memberships. What is read here is
   * only what it does not hold: the entries with their squad names, the league, the sport league
   * and the owners. One read of each, however many entries a draw dealt, and the receipts are
   * queued in one batch (#1171). A batch that cannot be queued is thrown.
   */
  async sendEntrySubmittedEmails(input: EntrySubmittedReceiptInput): Promise<void> {
    const { contest, sportEvent, entries } = input;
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

    // The event's games are read only when the receipt's change-until is one Game's lock.
    const cutoff = contestCutoff(input.configuration?.rules, contest);
    const [league, sportLeague, eventGames] = await Promise.all([
      this.deps.leagues.findById(contest.leagueId),
      this.deps.sportLeagues.findById(sportEvent.sportLeagueId),
      cutoff.kind === ContestCutoffKind.GAME_START ? this.deps.matches.findBySportEvent(sportEvent.id) : Promise.resolve([]),
    ]);
    const tiebreaker = input.configuration?.tiebreaker ?? null;
    if (!league) {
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
    const quickPick = rules?.contestType === ContestType.RANDOM_DRAW;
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
        event: buildEmailEventHeader(this.appBaseUrl, sportEvent, sportLeague?.name ?? ''),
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
            changeUntil: cutoffTiming(cutoff, sportEvent, eventGames).startDate,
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
   * stored board is current. The route's gate has checked the reader is a member of its league.
   */
  private async leaderboardContest(contestId: string, requesterUserId: string): Promise<ContestHead> {
    const head = await this.deps.contests.findHeadById(contestId);
    if (!head) {
      this.logger.warn({ contestId, userId: requesterUserId }, 'contest leaderboard missing contest');
      throw new ContestNotFoundError(contestId);
    }
    return head;
  }

  /** The whole contest a leaderboard's row names, read when its board is computed or an event is shown. */
  private async contestOfHead(head: ContestHead): Promise<Contest> {
    const contest = await this.deps.contests.findById(head.id);
    if (!contest) throw new ContestNotFoundError(head.id);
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
    contest: Contest;
    membership: LeagueMembership | null;
    squadMembership: SquadMembership | null;
  }> {
    const contest = await this.deps.contests.findById(contestId);
    if (!contest) {
      this.logger.warn({ contestId, userId }, 'contest entry context missing contest');
      throw new ContestNotFoundError(contestId);
    }
    const firstLeagueRow = await this.deps.memberships.findByLeagueAndUser(contest.leagueId, userId);
    const squadRow = firstLeagueRow
      ? await this.deps.squadMemberships.findByLeagueAndUser(contest.leagueId, userId)
      : null;
    // A leave ends both rows in one transaction (#2901). One that commits between the two reads
    // shows an ACTIVE league row and an ended team row: read the league row again, and the caller
    // is the former member they now are. A rejoin restores both rows together, so the other order
    // only ever shows an ended league row first, which is refused as ended.
    const leagueRow = firstLeagueRow?.status === LeagueMembershipStatus.ACTIVE && squadRow?.status !== SquadMembershipStatus.ACTIVE
      ? await this.deps.memberships.findByLeagueAndUser(contest.leagueId, userId)
      : firstLeagueRow;
    const membership = leagueRow?.status === LeagueMembershipStatus.ACTIVE ? leagueRow : null;
    const squadMembership = membership && squadRow?.status === SquadMembershipStatus.ACTIVE
      ? squadRow
      : null;

    if (access === 'act') {
      if (!leagueRow) {
        this.logger.warn({ contestId, userId }, 'contest entry access missing league membership');
        throw new ContestEntryAccessError(
          'You must be an active member of this league to change its contest entries',
          'LEAGUE_MEMBERSHIP_REQUIRED',
        );
      }
      if (!membership) {
        this.logger.warn({ contestId, userId, status: leagueRow.status }, 'contest entry access inactive league membership');
        throw new ContestEntryAccessError(
          'Your membership in this league is inactive',
          'LEAGUE_MEMBERSHIP_INACTIVE',
        );
      }
    }
    return { contest, membership, squadMembership };
  }

  /**
   * Whether entries can be created, renamed or left now: see entry-window.ts. Also how long the
   * contest can be expanded (#987).
   */
  async areEntriesOpen(contest: Contest): Promise<boolean> {
    return (await this.filterEntriesOpen([contest])).length > 0;
  }

  /**
   * The contests whose entries are open now, as `areEntriesOpen` judges each, in the same few
   * reads however many there are (#1248). Only an OPEN contest's events and rules are read: no
   * other takes entries.
   */
  async filterEntriesOpen(contests: readonly Contest[]): Promise<Contest[]> {
    const facts = await this.entryFactsOf(contests);
    return contests.filter((contest) => facts.get(contest.id)?.entriesOpen === true);
  }

  /**
   * Whether each contest takes entries now and when it locks, by contest id, its events and
   * windows read once (#3169): `entriesOpen` by `areContestEntriesOpen`, `locksAt` by
   * `contestTimesOf`. Only an OPEN contest's events and rules are read; any other is answered
   * closed with no lock, as no other takes entries.
   */
  private async entryFactsOf(contests: readonly Contest[]): Promise<Map<string, { entriesOpen: boolean; locksAt: Date | null }>> {
    const open = contests.filter((contest) => contest.status === ContestStatus.OPEN);
    const eventsById = open.length === 0 ? new Map<string, SportEvent>() : await this.findEventsForContests(open);
    const now = this.now();
    const windows = await this.findWindowsOfContests(open, (contest) => contest.sportEventIds.flatMap((sportEventId) => eventsById.get(sportEventId) ?? []));
    return new Map(contests.map((contest) => {
      const contestWindows = windows.get(contest.id) ?? [];
      return [contest.id, {
        entriesOpen: areContestEntriesOpen(contest, contestWindows.map(({ window }) => window), now),
        locksAt: contestTimesOf(contestWindows).locksAt,
      }];
    }));
  }

  /**
   * What each of the leagues has open (#3169): how many of its contests take entries now, by the
   * rule `filterEntriesOpen` applies, and the earliest of their locks (`findContestTimes`), when
   * the first of them closes. A league with no contest open is left out. The same few reads
   * however many leagues and contests.
   */
  async summarizeOpenContests(leagueIds: readonly string[]): Promise<Map<string, OpenContestsSummary>> {
    if (leagueIds.length === 0) return new Map();
    const contests = await this.deps.contests.findByLeagues(leagueIds, [ContestStatus.OPEN]);
    if (contests.length === 0) return new Map();
    const facts = await this.entryFactsOf(contests);
    const summaries = new Map<string, OpenContestsSummary>();
    for (const contest of contests) {
      const fact = facts.get(contest.id);
      if (fact?.entriesOpen !== true) continue;
      const { locksAt } = fact;
      const before = summaries.get(contest.leagueId);
      const closesAt = before === undefined ? locksAt : earlierLock(before.closesAt, locksAt);
      summaries.set(contest.leagueId, { openCount: (before?.openCount ?? 0) + 1, closesAt });
    }
    return summaries;
  }

  private async findEntriesBySquad(
    contestId: string,
    squadId: string,
  ): Promise<ContestEntry[]> {
    // Drafts and submitted entries alike: both hold one of the squad's entry places.
    return this.deps.entries.findByContestAndSquad(contestId, squadId);
  }

  private async loadEntryDetailDtos(
    contest: Contest,
    options: { requesterSquadId: string | null; revealedEventIds: ReadonlySet<string> },
  ): Promise<ContestEntryDto[]> {
    const rows = (await this.deps.entries.findByContestWithSquad(contest.id)).filter((row) => (
      row.squadId === options.requesterSquadId
      || hasSubmittedAnySlot(row)
    ));

    const entryIds = rows.map((row) => row.id);
    const [pickCountByEntry, picks] = await Promise.all([
      this.deps.picks.countByEntries(entryIds),
      this.deps.picks.findByEntriesWithParticipant(entryIds),
    ]);

    // Which picks each entry lists: all of the requester's own squad's (owners see their picks
    // pre-reveal), and everyone else's in the events whose picks are revealed (#713).
    const ownEntryIds = new Set(options.requesterSquadId
      ? rows.filter((row) => row.squadId === options.requesterSquadId).map((row) => row.id)
      : []);
    const shownByEntry = new Map<string, ContestEntryPickWithParticipant[]>();
    for (const pick of picks) {
      if (!ownEntryIds.has(pick.entryId) && !options.revealedEventIds.has(pick.sportEventId)) continue;
      shownByEntry.set(pick.entryId, [...(shownByEntry.get(pick.entryId) ?? []), pick]);
    }
    const values = await this.lineupValuesOf(contest, [...shownByEntry.values()].flat());

    return rows.map((row) => toContestEntryDto(
      {
        ...withContestSlotOrder(row, contest),
        picksCount: pickCountByEntry.get(row.id) ?? 0,
      },
      { name: row.squadName },
      // Another squad's entry lists no picks at all (rather than none) until an event is revealed.
      ownEntryIds.has(row.id) || options.revealedEventIds.size > 0 ? entryLineup(contest, shownByEntry.get(row.id) ?? [], values) : null,
    ));
  }

  /** The entry as just written, in its contest's event order. */
  private async loadEntryDtoById(entryId: string, contest: Pick<Contest, 'coveredSlots' | 'contestType'>): Promise<ContestEntryDto> {
    const row = await this.deps.entries.findByIdWithSquad(entryId);
    if (!row) {
      throw new ContestEntryOperationError(
        `Contest entry not found: ${entryId}`,
        'CONTEST_ENTRY_NOT_FOUND',
      );
    }

    const pickCounts = await this.deps.picks.countByEntries([row.id]);
    return toContestEntryDto({
      ...withContestSlotOrder(row, contest),
      picksCount: pickCounts.get(row.id) ?? 0,
    }, {
      name: row.squadName,
    });
  }

  /** An entry waits on its contest's first event's field: entering before any golfer is known is refused. */
  private async assertEntryFieldReady(contest: Contest, userId: string): Promise<void> {
    const firstSportEventId = contest.sportEventIds.at(0);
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
    throw new ContestEntryOperationError(
      'Contest entries are not available until the event participant field has loaded.',
      'CONTEST_ENTRY_FIELD_NOT_LOADED',
    );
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
    const configuration = await this.deps.configurations.findByContest(contestId);
    // A contest is written with its configuration, all or none: one without is a broken row.
    if (!configuration) throw new Error(`Contest ${contestId} has no configuration.`);

    // Every configuration has its rules (#2120): a missing limit is unlimited.
    return configuration.maxEntriesPerSquad ?? null;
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

export class ContestNotFoundError extends Error {
  readonly code: ApiErrorCode = 'CONTEST_NOT_FOUND';
  readonly statusCode = 404;

  constructor(contestId: string) {
    super(`Contest not found: ${contestId}`);
    this.name = 'ContestNotFoundError';
  }
}

/**
 * Why a leaderboard cannot be ranked under the contest's scoring: a 400 for a contest scored by a
 * definition this board does not rank. Every contest is written with its configuration (#2014),
 * so one with none is a broken row (a 500), not a refusal.
 */
function leaderboardScoringRefusal(contestId: string, reason: ContestScoringResolutionFailure): Error {
  if (reason === 'CONFIGURATION_MISSING') return new Error(`Contest ${contestId} has no configuration.`);
  return new ContestOperationError(
    'The leaderboard requires the contest to be scored by a scoring definition this leaderboard ranks.',
    'CONTEST_LEADERBOARD_SCORING_MISMATCH',
  );
}

/**
 * Each event's timing as a contest's window runs on it: its cutoff's over the event's covered slots
 * or Games (`window`, whose start is the lock), and the real first start it covers there
 * (`startsAt`, #3079), shown beside the lock and deciding nothing.
 */
function eventWindows<Event extends SportEvent>(
  events: readonly Event[],
  contest: Pick<Contest, 'coveredSlots'>,
  cutoff: ContestCutoff,
  games: readonly SportEventRoundMatch[],
): Array<EventWindow<Event>> {
  return events.map((event) => {
    const ofEvent = games.filter((game) => game.sportEventId === event.id);
    return { event, window: cutoffTiming(cutoff, event, ofEvent), startsAt: cutoffFirstStart(cutoff, contest.coveredSlots, event, ofEvent) };
  });
}

/** A contest's window on one of its events (`eventWindows`). */
type EventWindow<Event extends SportEvent> = { event: Event; window: EventTiming; startsAt: Date | null };

/**
 * When a contest closes and when it starts (#3079): `locksAt`, its lock on its first event, when
 * entries close and it goes live; `startsAt`, that event's real first start it covers, from the feed.
 */
export interface ContestTimes {
  locksAt: Date | null;
  startsAt: Date | null;
}

export class ContestOperationError extends Error {
  code: ApiErrorCode;

  constructor(reason: string, code: ApiErrorCode) {
    super(reason);
    this.name = 'ContestOperationError';
    this.code = code;
  }
}

export class ContestEntryOperationError extends Error {
  code: ApiErrorCode;

  constructor(reason: string, code: ApiErrorCode) {
    super(reason);
    this.name = 'ContestEntryOperationError';
    this.code = code;
  }
}

/**
 * The caller is not entitled to act on a contest entry: no active league membership, or no
 * active squad to act for. Routes answer 403, the same status the league pre-checks use.
 */
export class ContestEntryAccessError extends Error {
  code: ApiErrorCode;

  constructor(reason: string, code: ApiErrorCode) {
    super(reason);
    this.name = 'ContestEntryAccessError';
    this.code = code;
  }
}

export class ContestEntryNotFoundError extends Error {
  readonly code: ApiErrorCode = 'CONTEST_ENTRY_NOT_FOUND';
  readonly statusCode = 404;

  constructor(contestId: string, squadId: string) {
    super(`Contest entry not found for contest ${contestId} and squad ${squadId}`);
    this.name = 'ContestEntryNotFoundError';
  }
}

function entriesLockedError(): ContestEntryOperationError {
  return new ContestEntryOperationError(
    'Contest entries can only be changed before the contest starts',
    'CONTEST_ENTRY_LOCKED',
  );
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
  contest: Pick<Contest, 'coveredSlots' | 'contestType'>,
): Entry & { tiebreakerValue: number | null } {
  const slotIds = contest.coveredSlots.map((slot) => slot.contestSeasonSlotId);
  const order = (contestSeasonSlotId: string) => {
    const index = slotIds.indexOf(contestSeasonSlotId);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return {
    ...entry,
    slots: [...entry.slots].sort((left, right) => order(left.contestSeasonSlotId) - order(right.contestSeasonSlotId)),
    tiebreakerValue: contestFormatForContestType(contest.contestType) === ContestFormat.ROSTER
      ? contestEntrySlotTiebreaker(entry, entryOnlySlotOf(contest))
      : null,
  };
}

function latestAsOf(scores: readonly ParticipantScore[]): Date | null {
  return scores.reduce<Date | null>((latest, participant) => {
    if (!participant.asOf) return latest;
    if (!latest || participant.asOf.getTime() > latest.getTime()) return participant.asOf;
    return latest;
  }, null);
}

function toSettledStanding(standing: {
  contestEntryId: string;
  position: number | null;
  displayPosition: string | null;
  scoredPickCount: number;
  totalScore: number | null;
}) {
  return {
    contestEntryId: standing.contestEntryId,
    position: standing.position,
    displayPosition: standing.displayPosition,
    scoredPickCount: standing.scoredPickCount,
    score: standing.totalScore,
  };
}

/** The stored board when it is of `kind`, else null. */
/**
 * A board's rows as a live board reads them: a survivor board says which entries are out, the one
 * `survivorRun` the board, the standings and the reminders share; on every other board none is.
 */
function liveBoardRowsOf(board: StoredBoards[LeaderboardKind]): LiveBoardRow[] {
  return board.entries.map((row) => ({ ...row, isOut: 'alive' in row && !row.alive }));
}

function boardOfKind<K extends LeaderboardKind>(stored: StoredLeaderboard, kind: K): StoredBoardOf<K> | null {
  if (stored.kind !== kind) return null;
  // The tag names the board's kind, so a match is that kind's board.
  return stored.board as StoredBoardOf<K>;
}

/**
 * An entry's picks on a week's games, in game order, each with how it stands (#1751): only the
 * games whose picks have been revealed by their kickoff, so the shared board never shows a pick
 * another entry could still copy. A pick on a game the week no longer counts is left out.
 */
function revealedWeekPicks(
  week: { games: PickEmWeekGames },
  picks: readonly TeamPick<ContestEntryRoundMatchPrediction>[],
  score: BracketScore | undefined,
  isRevealed: (game: SportEventRoundMatch) => boolean,
): PickEmLeaderboardEntryPickRow[] {
  const pickOf = new Map(picks.map((pick) => [pick.sportEventRoundMatchId, pick]));
  return week.games.games.flatMap((game) => {
    const pick = pickOf.get(game.id);
    if (!pick || !isRevealed(game)) {
      return [];
    }
    return [{
      sportEventRoundMatchId: game.id,
      // Null for a tie pick (#792).
      sportEventParticipantId: pick.sportEventParticipantId,
      outcome: score?.picks.get(game.id)?.outcome ?? PickOutcome.PENDING,
    }];
  });
}

/** A pick that did not come true, named by its team (#1751); null names a tie pick. */
function missedPickOf(pick: { participantId: string }, teamLabelOf: ReadonlyMap<string, string>): PickEmLeaderboardMissedPickRow[] {
  const teamName = teamLabelOf.get(pick.participantId);
  // Every picked team was read above; a participant row that has since gone names nothing.
  return teamName === undefined ? [] : [{ teamName }];
}

/** Each ranked entry's place on a live board, by squad; an entry with nothing scored is left out. */
function positionsOn(board: LiveBoard): RankedContestEntry[] {
  return board.rows.flatMap(({ squadId, position }) => (position === null ? [] : [{ squadId, position }]));
}

/** What a league has open (#3169): its contests taking entries now, and when the first of them closes. */
export interface OpenContestsSummary {
  openCount: number;
  /** The earliest lock among them; null while none has a lock (none of those takes entries, so never in practice). */
  closesAt: Date | null;
}

function earlierLock(a: Date | null, b: Date | null): Date | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

/**
 * When a contest locks and starts, from its event windows in play order (#2015, #3079): the first
 * window's lock and real first start, each null until set. `findContestTimes` and the entry facts
 * both read it, so the lock is worked out in one place.
 */
function contestTimesOf(windows: readonly EventWindow<SportEvent>[]): ContestTimes {
  const first = windows.at(0);
  return { locksAt: first?.window.startDate ?? null, startsAt: first?.startsAt ?? null };
}

/** The viewer's entries across a league's current contests, by contest (#3317). */
export interface MyLeagueEntries {
  contests: { contestId: string; entries: { entry: ContestEntryDto; place: ContestEntryPlaceDto | null }[]; bestPlace: ContestEntryPlaceDto | null }[];
}

/**
 * The viewer's entries grouped by contest, in the contests' order, each with its place and the
 * contest's best place among them (#3317): the lowest position, the first in entry order where two
 * share it. A contest the viewer has no entry in is left out.
 */
function myEntriesByContest(contests: readonly Pick<Contest, 'id'>[], entries: readonly ContestEntryDto[], places: readonly ContestEntryPlaceDto[]): MyLeagueEntries['contests'] {
  const placeOf = new Map(places.map((place) => [place.entryId, place]));
  return contests.flatMap((contest) => {
    const mine = entries.filter((entry) => entry.contestId === contest.id).map((entry) => ({ entry, place: placeOf.get(entry.id) ?? null }));
    if (mine.length === 0) return [];
    const bestPlace = mine.reduce<ContestEntryPlaceDto | null>((best, { place }) => (place !== null && (best === null || place.position < best.position) ? place : best), null);
    return [{ contestId: contest.id, entries: mine, bestPlace }];
  });
}
