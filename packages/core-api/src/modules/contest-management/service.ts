import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import { LEAGUE_READ_ONLY } from '../leagues/league-read-only';
import type {
  ContestTypeDefinitionReader,
  ScoringFamilyDefinitionReader,
  ContestSetupRepository,
  ContestConfigurationRepository,
  ContestRepository,
  CoverableSeasonSlotRow,
  ContestYearLimits,
  LeagueRepository,
  ClosedYearReader,
} from '@poolmaster/shared/db';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';
import type { SeasonSlotEventsReads } from '../events/season-slot-events-reader';
import { OWN_TEAM_SET, type ContestPriceAsk, type ContestSetAsk } from '../events/event-set-slot-reader';
import type { SportEventTierGroup, SportEventTierService } from '../events/sport-event-tier-service';
import type { ContestOpenedNotice, OpeningFacts } from '../notifications/contest-notices';
import type { DomainEvents } from '../domain-events';
import type { ContestTurnout, SquadsYetToEnterReader } from './squads-yet-to-enter';
import {
  offeringAtSlot,
  offeringLabel,
  startDateOf,
  startSlotsOf,
  type ContestOffering,
  type OfferingEvent,
  type OfferingRunning,
} from './offerings';
import { ContestOfferingsReader } from './offerings-reader';
import { setUpContestTypesOf, type SetUpContestType } from './set-up-offerings';
import type { OfferingParticipant, OfferingParticipantsReader } from './offering-participants-reader';
import { batchedCoverageReads, tierSizesReadOnce, type CoverageCheckReads } from './coverage-check-reads';
import { contestEventListOf, type ContestEventList, type ListedEvent } from './event-list';
import { readCurrent, type KeptRead, type ReadCache } from '../../core/read-cache';
import { ContestLifecycle } from '../contests/contest-lifecycle';
import type { CupService } from '../cups/service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { PickPreviewRefusal, PlainErrorCode } from '@poolmaster/contract';
import type {
  ContestManagementDetailDto,
  ContestManagementSportEventDto,
  ContestConfigurationRequest,
  UpdateContestConfigurationRequest,
  CreateContestRequest,
  SetContestCoverageRequest,
} from '@poolmaster/shared/dto';
import {
  CONTEST_ALREADY_RUNNING,
  CONTEST_SAME_FORMAT_RUNNING,
  CONTEST_BUDGET_SALARY_CAP_MISMATCH,
  CONTEST_BRACKET_SINGLE_EVENT,
  CONTEST_CLUTCH_CARD_SINGLE_EVENT,
  CONTEST_CLUTCH_CARD_NOT_OFFERED,
  CONTEST_DRAW_SINGLE_EVENT,
  CONTEST_EVENTS_LEAGUE_MISMATCH,
  CONTEST_EVENTS_LOCKED,
  CONTEST_EVENTS_SEASON_MISMATCH,
  CONTEST_COVERAGE_NO_LISTED_SLOT,
  CONTEST_COVERAGE_SLOT_NOT_CHOSEN,
  CONTEST_COVERAGE_SLOT_NOT_COVERABLE,
  CONTEST_BUDGET_UNFILLABLE,
  CONTEST_CONFIGURATION_LOCKED,
  CONTEST_CONFIGURATION_REQUIRED,
  CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH,
  CONTEST_EVENT_NOT_PRICED,
  CONTEST_SEASON_TEAMS_NOT_VALUED,
  CONTEST_EVENT_ALREADY_STARTED,
  CONTEST_EVENT_NOT_A_BRACKET,
  CONTEST_EVENT_HAS_NO_GAMES,
  CONTEST_EVENT_SPREAD_MISSING,
  CONTEST_NOT_DRAFT,
  CONTEST_RULES_CONTEST_TYPE_MISMATCH,
  CONTEST_SCORING_DEFINITION_NOT_ALLOWED,
  CONTEST_SPREAD_NOT_OFFERED,
  PICK_EM_RANKED_TOP_N_UNAVAILABLE,
  CONTEST_SQUARES_GAME_INVALID,
  CONTEST_SQUARES_GAME_REQUIRED,
  CONTEST_SQUARES_SINGLE_EVENT,
} from '@poolmaster/shared/dto';
import {
  type BudgetContestRules,
  type Contest,
  type GamesSlot,
  type ContestRow,
  type ContestWithCoverage,
  type ContestWithDraw,
  type ChosenGameChoices,
  type ContestConfigTemplate,
  type ContestConfiguration,
  type ContestTypeDefinition,
  type ContestRoundCoverage,
  type ContestScoring,
  type ContestScoringSettings,
  type ContestScoringRequest,
  type PickEmScoring,
  type ContestRules,
  type ParticipantType,
  type ScoringFamily,
  type SportEventStatus,
  type EventWeekName,
  type TieredContestRules,
  type TieredRosterChoice,
  type Sport,
  type ContestRulesLimits,
  type OneEventContestType,
  type CoverableSeasonSlot,
  type SportLeagueSeasonSlot,
  type ContestTiebreaker,
  type ContestRulesInput,
  type RunningContestShape,
  type SquaresGameChoice,
  type League,
  type SportEventRoundMatchStructure,
  type CheckTimes,
  CoverageChangeRefusal,
  ContestCutoffKind,
  CodedError,
  ContestEntryMethod,
  isContestInSetUp,
  contestRulesLimits,
  rankedTopNUnavailable,
  contestRoundCoverage,
  ContestCoverageProblem,
  compareSeasonSlots,
  compareSlotStarts,
  COMING_SOON_WITHIN_WEEKS,
  ContestEventGroup,
  ContestOpeningReason,
  isRosterContestType,
  LineupValue,
  resolveCoveredSeasonSlots,
  seasonSlotsRoundCoverage,
  keepingUnsentSettings,
  ContestStatus,
  ContestType,
  canFillBudgetRoster,
  isOneEventContestType,
  tieredRosterChoices,
  tieredRulesProblem,
  isContestFormatValidForEvent,
  ScoringDefinition,
  contestScoringBounds,
  isParticipantScoring,
  contestPickBasis,
  isPickEmScoring,
  GamePickBasis,
  isOverSportLeagueCap,
  leagueOfferRefusal,
  type LeagueOfferRefusal,
  PlanCap,
  storedContestRules,
  contestRulesProblem,
  byeCountsAsWin,
  contestGamesOf,
  hasSportEventStarted,
  tiebreakerKindIsRead,
  contestSetChoice,
  TierSetKind,
  picksFromSeasonPool,
  soleItem,
  startingSlotOf,
  pickPreviewRefusal,
  previewsFromTeamSet,
  contestTierCounts,
  isPicksByTierRules,
  chosenGameChoicesOf,
  contestsRunningOnSlots,
  isOfferingTaken,
  formatContestTypeName,
  itemAt,
  RefusalOffer,
  contestEventListChangeAt,
  offeringsCheckTimesOf,
  isLeagueReadOnly,
  canOpenContest,
} from '@poolmaster/shared/domain';
import { toEffectiveTierDtoList, withScoringOfType } from '../../mappers/contest-management.mapper';
import { eventOpening, scoresKnockoutRounds, type EventOpeningReason } from './contest-opening';
import { weeklyGamesWait, type EventGames, type WeeklyGamesWait } from './event-games';
import { contestCutoff, slotWaitsForFeedingGames, type ContestCutoff, type CoveredSlotTiming, type EventTiming } from '../contests/entry-window';
import { errorMessage } from '../../core/error-message';
import type { LeaguePollSizes } from '../sport-catalog/league-poll-sizes';

import { contestRulesProblemRefusal } from './contest-rules-problem';

interface CreateContestManagementContext {
  leagueId: string;
}

type LifecycleLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn' | 'error' | 'fatal'>;

/**
 * The event Create contest's Set up page is for, as its header shows it (#3960): read with the
 * offerings, so a commissioner sees an event not yet released (whose full read refuses them) with
 * what its formats wait for.
 */
export interface OfferingsEvent extends Omit<OfferingEvent, 'nextSlotLocksAt'> {
  name: string | null;
  weekName: EventWeekName | null;
  sport: Sport;
  startDate: Date;
  /** Whether its play has begun (`hasSportEventStarted`): the header then says it is under way. */
  hasStarted: boolean;
}

export interface ContestCreateSportEventState {
  id: string;
  /** Its shown name as data (`eventNameOf`, #2314): its own name, or a week event's league and week. */
  name: string | null;
  weekName: EventWeekName | null;
  status: SportEventStatus;
  startDate: Date;
  sport: Sport;
  /** The event's sport league, read through its Season. */
  sportLeagueId: string;
  /** The Season it is played in (#2003): a contest's events and covered slots are all of one (#2014). */
  sportLeagueSeasonId: string;
  /** That Season's championship year (#2003). */
  championshipYear: number;
  /** Whether the event plays matches (`eventPlaysMatches`): a field-only event takes roster contests only. */
  playsMatches: boolean;
  participantCount: number;
  /** The slot definitions its Season slots play (#2010): a contest whose template lists every one covers all its rounds (#2014). */
  slotDefinitionIds: string[];
  /** Its sport league's participant type and scoring family (#2001). Read through `eventSportDefinition`. */
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
}

/** A budget contest asking whether its set is priced: its event, and the slot definitions its coverage lists. */
export interface SetPricedAsk { sportEventId: string; coveredSlotDefinitionIds: readonly string[] }

export interface ContestCreateSportEventReader {
  findById(
    sportEventId: string,
  ): Promise<ContestCreateSportEventState | null>;
  /** The states of the events found among `sportEventIds`, read together whatever their number (#1355). */
  findByIds(sportEventIds: readonly string[]): Promise<ContestCreateSportEventState[]>;
  /**
   * Each event's Season slots in play order, read together whatever their number (#2020). Play order
   * matters: `slotToStartNext` breaks a tie in start time by it.
   */
  findSlots(sportEventIds: readonly string[]): Promise<Map<string, SportLeagueSeasonSlot[]>>;
  /**
   * The prices of the event's active golfers in the set each contest asked about picks from (#4416),
   * for a contest of its number of picks (#4428), in the order asked, in whole dollars, unpriced golfers left out: read together whatever the
   * number of asks (#3738). Empty where there are none.
   */
  findActiveFieldPrices(asks: readonly ContestPriceAsk[]): Promise<number[][]>;
  /**
   * Each event's games as the week-by-week checks count them (`EventGames`), read together whatever
   * the number of events (#3738), cancelled games left out: by slot definition, so each contest
   * counts the rounds it covers (`gamesCovered`, #716, #2241) from one read, whatever each covers
   * (#3851). Every event asked about has an entry, empty for one with no games. Counted by the
   * database (`countWeekGamesBySportEvents`, #3956): no game row is read.
   */
  countEventGames(sportEventIds: readonly string[]): Promise<Map<string, EventGames>>;
  /**
   * Why each event's games cannot be filled in as a bracket, or null when they can (#721), read
   * together whatever the number of events (#3836): what Create contest refuses a bracket on, and
   * what the offerings and event pages ask before they offer one. Every event asked about has an
   * entry. With `shapes` (the events' matches as their shape), the games are not read again (#3953).
   */
  findBracketProblems(sportEventIds: readonly string[], shapes?: readonly SportEventRoundMatchStructure[]): Promise<ReadonlyMap<string, string | null>>;
  /**
   * Whether every team of a Season slot's games on the event is known (`isSlotFieldDecided`,
   * #2015): no side of a game of it, cancelled ones left out, still waits for the game feeding it.
   */
  isSlotFieldDecided(sportEventId: string, seasonSlotId: string): Promise<boolean>;
  /** Whether the event's slot played in the Season slot holds its player tier set yet (#2030): a contest picking players opens once it does. */
  isPlayerSetBuilt(sportEventId: string, seasonSlotId: string): Promise<boolean>;
  /**
   * Whether the team set each contest asked about picks from is priced (#4378), in the order asked:
   * what Create contest refuses a budget contest without (`salaryCapOfEach`, 409
   * CONTEST_EVENT_NOT_PRICED), asked by the slots a contest of it would cover.
   * The slots' read alone (`EventSetSlotReader.findSetSlotOfEach`), however many asks.
   * Don't use for: the cap itself (`SportEventTierService.salaryCapOfEach`), or the tiers and pricing of
   * the set a setup would pick from (`SportEventTierService.contestSets`).
   */
  areSetsPriced(asks: readonly SetPricedAsk[]): Promise<boolean[]>;
  /**
   * Why knockout round points cannot score each event (it plays no knockout round), or null when
   * they can (#2225, #2241, #3722): read together whatever the number of events (#3745). Every
   * event asked about has an entry. With `shapes` (the events' matches as their shape), the games
   * are not read again (#3953).
   */
  findKnockoutProblems(sportEventIds: readonly string[], shapes?: readonly SportEventRoundMatchStructure[]): Promise<Map<string, string | null>>;
  /**
   * The events' head-to-head matches as their shape, with no Game, no score and no slot team, in
   * one read (the event games reader's `eventShapes`, #3955): what a caller asking both the bracket
   * and the knockout check of the same events reads once and hands to each (Change event's list,
   * Create contest's offerings). Don't use for: a check asked alone, which reads them itself; who
   * a contest covers (`OfferingParticipantsReader`).
   */
  findEventShapes(sportEventIds: readonly string[]): Promise<SportEventRoundMatchStructure[]>;
  /** The Season slot of the Game a squares contest names, or null when none can be played on it at `now` (the event games reader's `squaresGameSlot`, #2050, #4064). */
  findSquaresGameSlot(sportEventIds: readonly string[], gameId: string, now: Date): Promise<string | null>;
  /** The Games of an event a contest played on one Game can be made on at `now`, each with its match, in choice order (the event games reader's `squaresGameChoices`, #4655). */
  findSquaresGameChoices(sportEventId: string, now: Date): Promise<SquaresGameChoice[]>;
  /** The names of an event's teams by field row id, for a chosen Game's suggested contest name (`findFieldTeams`, #4681). */
  findFieldTeamNames(sportEventId: string): Promise<ReadonlyMap<string, string>>;
  /** The Games of an event's slot a squares contest can be made on at `now`, by id (the event games reader's `squaresGameIdsInSlot`, #4611). */
  findSquaresGameIdsInSlot(sportEventId: string, seasonSlotId: string, now: Date): Promise<string[]>;
  /**
   * When a contest with this cutoff closes on each event, in the order given (#721): at its start,
   * or at its squares game's kickoff. One read of the events' games however many (#3738), and none
   * for a cutoff no game decides.
   */
  findCutoffTimings(sportEvents: readonly ContestCreateSportEventState[], cutoff: ContestCutoff): Promise<EventTiming[]>;
}

/** The event's games from `countEventGames`'s answer, which holds an entry for every event asked about. */
function eventGamesOf(counts: ReadonlyMap<string, EventGames>, sportEventId: string): EventGames {
  const found = counts.get(sportEventId);
  if (found === undefined) throw new Error(`countEventGames answered nothing for event ${sportEventId}.`);
  return found;
}

/** What Create contest refuses a week-by-week contest with, for each wait its event's games give (`weeklyGamesWait`, #3851). */
const WEEKLY_GAMES_REFUSALS: Readonly<Record<WeeklyGamesWait, { message: string; code: PlainErrorCode; log: string }>> = {
  [ContestOpeningReason.GAMES_NOT_SET]: {
    message: 'A pick\'em contest\'s events must each have games to pick.',
    code: CONTEST_EVENT_HAS_NO_GAMES,
    log: 'contest management rules refused a pick\'em event with no games',
  },
  [ContestOpeningReason.SPREADS_NOT_SET]: {
    message: 'Every game of a released week needs its spread before a contest can score it against the spread.',
    code: CONTEST_EVENT_SPREAD_MISSING,
    log: 'contest management rules refused against-the-spread picks on a released event with a game missing its spread',
  },
};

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

/** An event of the list as one league sees it (#3960): each contest type with the league's contests already running it there. */
export interface LeagueContestEventListing {
  group: ContestEventGroup;
  event: ListedEvent;
  contestTypes: Array<{ contestType: ContestType; runningContestIds: string[] }>;
}

/**
 * Create contest's event list as one league sees it (#3960, #3977): its events, and for an empty
 * list's message the window Coming soon covers and the next event further off.
 */
export interface LeagueContestEventList {
  listings: LeagueContestEventListing[];
  /** The soonest start of an event left off for being further off; null when the Season has none. */
  nextLaterStartDate: Date | null;
  /** How soon an event must start to be listed as Coming soon (`COMING_SOON_WITHIN_WEEKS`). */
  comingSoonWithinWeeks: number;
  /** When to read it again (`contestEventListChangeAt`). */
  times: CheckTimes;
}

/** A start a contest in Set up can move to (#3960): an offering of its template, as Change event lists it. */
export interface ContestStart {
  sportEventId: string;
  startingSlotId: string;
  label: string;
  startsAt: Date | null;
  /** Whether it is the start the contest has now. */
  isCurrent: boolean;
}

export interface ContestManagementServiceDeps {
  contests: Pick<ContestRepository, 'create' | 'findRowById' | 'findRunningShapesByLeague' | 'findSportLeagueIdsByYear' | 'findSportLeagueIdsOfEveryYear' | 'findWithCoverageById' | 'findWithDrawById' | 'moveStatus' | 'replaceCoveredSlots'>;
  /** A contest's league, for whether it still takes changes where the contest is read by its row alone. */
  leagues: Pick<LeagueRepository, 'findById'>;
  /** The teams an Open contest is still waiting on (#3437), and whether nobody has entered it (#3455). */
  squadsYetToEnter: Pick<SquadsYetToEnterReader, 'ofContest' | 'ofContestJustOpened'>;
  contestSetups: Pick<ContestSetupRepository, 'findActiveSetupsOfLeagues' | 'findSetupById'>;
  /** Every contest type's definition, for the limits the rules of each are held to (#4419). */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>;
  /** What each scoring family is, for the tiebreaker its events supply (`tiebreakerKindIsRead`). */
  scoringFamilyDefinitions: Pick<ScoringFamilyDefinitionReader, 'definitionOf'>;
  configurations: Pick<ContestConfigurationRepository, 'editSettings' | 'findForEditByContest'>;
  tiers: SportEventTierService;
  sportEventReader: ContestCreateSportEventReader;
  /** How many a contest of an offering covers, and who (#3453). */
  offeringParticipants: Pick<OfferingParticipantsReader, 'counted' | 'namesOf'>;
  /** The Season slots a new contest's coverage is resolved from (#2014), and a league's offerings (#2020). */
  seasons: Pick<SeasonSlotEventsReads, 'findCoverableSlots' | 'findCurrentSeasonSlots'>;
  /** Create contest's event list per sport league (#3960), the same for every office league: kept for the public reads' lifetime. */
  eventLists: ReadCache<KeptRead<ContestEventList>>;
  /** Makes the cup a new contest counts toward, when its league has none yet (#841). */
  cups: Pick<CupService, 'ensureCups'>;
  /** The league's plan caps (#947): how many sports leagues a year its contests may use. */
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  /** Which sport leagues offer the Clutch Card (#2030): a player-pick contest is made only on one. */
  clutchCardOffering: Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds' | 'holdOfferedScoringProfileId'>;
  /** How many teams a league's weekly poll ranks (#2165): a ranked pick'em is offered only where it has one, and bounded by it. */
  pollSizes: Pick<LeaguePollSizes, 'ofLeagues' | 'ofSeason'>;
  /** Which of the league's championship years are closed (#2021): the Plan page's open-year count leaves them out. */
  closedYears: Pick<ClosedYearReader, 'findYearNumbers'>;
  logger?: LifecycleLogger;
  /** Tells the league a contest has opened (#845, the "New contest open" email). */
  contestOpened?: ContestOpenedNotice;
  /** What follows a contest's status change (#1949), for the contest writer opening a draft moves it through. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
  now: Clock;
}

/** What the server says when a game is named, or asked for, for a contest type not played on one game. */
const NOT_PLAYED_ON_ONE_GAME = 'Only a squares contest is played on one game.';

/** What the server says when a new contest's coverage cannot be resolved (#2014), one line per problem. */
const COVERAGE_REFUSALS: Readonly<Record<ContestCoverageProblem, { message: string; code: PlainErrorCode }>> = {
  [ContestCoverageProblem.NO_LISTED_SLOT]: {
    message: 'This event has none of the slots the contest type covers.',
    code: CONTEST_COVERAGE_NO_LISTED_SLOT,
  },
  [ContestCoverageProblem.SLOT_NOT_CHOSEN]: {
    message: 'This event has several of the slots the contest type covers: choose the one the contest covers.',
    code: CONTEST_COVERAGE_SLOT_NOT_CHOSEN,
  },
  [ContestCoverageProblem.SLOT_NOT_COVERABLE]: {
    message: 'That slot is not one of the event\'s slots the contest type covers.',
    code: CONTEST_COVERAGE_SLOT_NOT_COVERABLE,
  },
};

/**
 * What the server says when a new contest's cutoff on an event has passed (#1990): one code per
 * cutoff kind, so each is worded once. Its first covered Game, which for a contest not made yet is
 * the event's start; or a squares contest's own Game's kickoff.
 */
const CUTOFF_PASSED: Readonly<Record<ContestCutoffKind, { message: string; code: PlainErrorCode }>> = {
  [ContestCutoffKind.FIRST_COVERED_GAME]: {
    message: 'Selected sporting event has already started, so contests can no longer be created on it.',
    code: 'CONTEST_FIRST_GAME_STARTED',
  },
  [ContestCutoffKind.GAME_START]: {
    message: 'That game has already kicked off, so a squares contest can no longer be played on it.',
    code: 'CONTEST_SQUARES_GAME_STARTED',
  },
};

/**
 * What the server says when an event does not open to a new contest yet (#1932): one code per
 * wait, keyed by the one rule's reason. A passed cutoff is `CUTOFF_PASSED`'s.
 */
const NOT_OPEN_REFUSALS: Readonly<Record<Exclude<EventOpeningReason, 'EVENT_STARTED'>, { message: string; code: PlainErrorCode }>> = {
  [ContestOpeningReason.EVENT_NOT_RELEASED]: {
    message: 'Selected sporting event is not released for contest creation yet.',
    code: 'SPORT_EVENT_NOT_RELEASED',
  },
  [ContestOpeningReason.FIELD_NOT_LOADED]: {
    message: 'Selected sporting event field has not loaded yet.',
    code: 'SPORT_EVENT_FIELD_NOT_LOADED',
  },
};

/**
 * Why a draft does not open now (#2015, #2672): its cutoff has passed, an event of it is not
 * released or has no field loaded, its first slot's teams are still to be decided, a tier it
 * picks from has nobody in it (#2030, #4337), or its rules do not fit its tiers (#4337). The one rule for Open and the manage page's
 * `openBlockedBy`: the web shows the reason and works out none of its own.
 */
type ContestOpenRefusal = typeof ContestOpeningReason.EVENT_STARTED | typeof ContestOpeningReason.EVENT_NOT_RELEASED | typeof ContestOpeningReason.FIELD_NOT_LOADED
  | typeof ContestOpeningReason.FIELD_NOT_DECIDED | typeof ContestOpeningReason.PICKS_NOT_TIERED | typeof ContestOpeningReason.RULES_DO_NOT_FIT_TIERS;

/** What a contest in Set up still waits for, as its commissioner's page shows it (`setUpWaits`). */
interface ContestSetUpWaits {
  openBlockedBy: ContestOpenRefusal | null;
  previewRefusal: PickPreviewRefusal | null;
}

/** What the server says when "Open to league" is refused, one code per reason. */
const OPEN_REFUSALS: Readonly<Record<ContestOpenRefusal, { message: string; code: PlainErrorCode }>> = {
  ...NOT_OPEN_REFUSALS,
  [ContestOpeningReason.EVENT_STARTED]: {
    message: 'This contest\'s event has already started, so it can no longer be opened.',
    code: CONTEST_EVENT_ALREADY_STARTED,
  },
  [ContestOpeningReason.FIELD_NOT_DECIDED]: {
    message: 'This contest picks from its first round\'s teams, and the games deciding some of them have not finished.',
    code: 'CONTEST_FIELD_NOT_DECIDED',
  },
  [ContestOpeningReason.PICKS_NOT_TIERED]: {
    message: 'This contest picks from every tier of its first round, and those tiers are not all filled yet.',
    code: 'CONTEST_PICKS_NOT_TIERED',
  },
  [ContestOpeningReason.RULES_DO_NOT_FIT_TIERS]: {
    message: 'This contest\'s picks per tier or counted scores are more than its tiers allow. Edit its rules first.',
    code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE',
  },
};

/** What the server says when a one-event contest is given more events, one line per such type. */
const ONE_EVENT_REFUSALS: Readonly<Record<OneEventContestType, { message: string; code: PlainErrorCode }>> = {
  [ContestType.RANDOM_DRAW]: {
    message: 'A random-draw contest covers one event: the draw deals that event\'s field.',
    code: CONTEST_DRAW_SINGLE_EVENT,
  },
  [ContestType.BRACKET]: {
    message: 'A bracket contest covers one event: its knockout, picked to the final.',
    code: CONTEST_BRACKET_SINGLE_EVENT,
  },
  [ContestType.SQUARES]: {
    message: 'A squares contest covers one event: it is played on one of its games.',
    code: CONTEST_SQUARES_SINGLE_EVENT,
  },
  [ContestType.CLUTCH_CARD]: {
    message: 'A Clutch Card covers one event: its stars are the players of one playoff.',
    code: CONTEST_CLUTCH_CARD_SINGLE_EVENT,
  },
};

/**
 * Whether a template's setup offers a spread (#2016, plan §9c): a pick'em setup whose scoring
 * picks against the spread (#2018). A league's templates say it, never its sport.
 */
function templateOffersSpread(template: Pick<ContestConfigTemplate, 'scoring'>): boolean {
  return contestPickBasis(template.scoring) === GamePickBasis.AGAINST_THE_SPREAD;
}

/**
 * Owns a contest's configuration and setup checks (templates, coverage, year limits); every setup
 * path goes through it.
 */
/** A Season slot a contest could cover, with the status and lock its window runs on (#2639, #3078). */
type TimedCoverableSlot = CoverableSeasonSlot & Pick<CoverableSeasonSlotRow, 'status' | 'locksAt' | 'label'> & { name: string | null };

/** The covered slots' timing, from the Season's coverable slots, as a contest's cutoff reads them (#2639). */
function coveredSlotTimings(coverable: readonly TimedCoverableSlot[], seasonSlotIds: readonly string[]): CoveredSlotTiming[] {
  const covered = new Set(seasonSlotIds);
  return coverable.flatMap((slot) => (slot.sportEventId === null || !covered.has(slot.id)
    ? []
    : [{ seasonSlotId: slot.id, sportEventId: slot.sportEventId, status: slot.status, locksAt: slot.locksAt }]));
}

export class ContestManagementService {
  private readonly contestRepo: Pick<ContestRepository, 'create' | 'findRowById' | 'findRunningShapesByLeague' | 'findSportLeagueIdsByYear' | 'findSportLeagueIdsOfEveryYear' | 'findWithCoverageById' | 'findWithDrawById' | 'replaceCoveredSlots'>;
  private readonly squadsYetToEnter: ContestManagementServiceDeps['squadsYetToEnter'];
  private readonly leagues: ContestManagementServiceDeps['leagues'];
  private readonly contestConfigTemplateRepo: Pick<ContestSetupRepository, 'findSetupById'>;
  private readonly contestTypeDefinitions: ContestManagementServiceDeps['contestTypeDefinitions'];
  private readonly scoringFamilyDefinitions: ContestManagementServiceDeps['scoringFamilyDefinitions'];
  private readonly contestConfigurationRepo: Pick<ContestConfigurationRepository, 'editSettings' | 'findForEditByContest'>;
  private readonly sportEventTierService: SportEventTierService;
  private readonly sportEventReader: ContestCreateSportEventReader;
  private readonly seasons: Pick<SeasonSlotEventsReads, 'findCoverableSlots' | 'findCurrentSeasonSlots'>;
  private readonly cups: Pick<CupService, 'ensureCups'>;
  private readonly planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  private readonly closedYears: Pick<ClosedYearReader, 'findYearNumbers'>;
  private readonly clutchCardOffering: ContestManagementServiceDeps['clutchCardOffering'];
  private readonly pollSizes: ContestManagementServiceDeps['pollSizes'];
  private readonly logger: LifecycleLogger;
  private readonly contestOpened?: ContestOpenedNotice;
  /** The one writer of a contest's status (#1949). */
  private readonly contestLifecycle: ContestLifecycle;
  /** The one read of a league's offerings (#2020), which the commissioner notices also make. */
  private readonly offeringsReader: ContestOfferingsReader;
  private readonly eventLists: ReadCache<KeptRead<ContestEventList>>;
  private readonly offeringParticipants: ContestManagementServiceDeps['offeringParticipants'];
  private readonly now: Clock;
  /** The reads a coverage change's checks make, each made as asked (`coverageChangeChecked`). */
  private readonly coverageReads: CoverageCheckReads;

  constructor(deps: ContestManagementServiceDeps) {
    this.contestRepo = deps.contests;
    this.squadsYetToEnter = deps.squadsYetToEnter;
    this.leagues = deps.leagues;
    this.contestConfigTemplateRepo = deps.contestSetups;
    this.contestTypeDefinitions = deps.contestTypeDefinitions;
    this.scoringFamilyDefinitions = deps.scoringFamilyDefinitions;
    this.contestConfigurationRepo = deps.configurations;
    this.sportEventTierService = deps.tiers;
    this.sportEventReader = deps.sportEventReader;
    this.seasons = deps.seasons;
    this.cups = deps.cups;
    this.planEntitlements = deps.planEntitlements;
    this.closedYears = deps.closedYears;
    this.clutchCardOffering = deps.clutchCardOffering;
    this.pollSizes = deps.pollSizes;
    this.coverageReads = { events: deps.sportEventReader, tiers: deps.tiers, pollSizes: deps.pollSizes };
    this.logger = deps.logger ?? createNoopLogger();
    this.contestOpened = deps.contestOpened;
    this.contestLifecycle = new ContestLifecycle(deps.contests, deps.domainEvents);
    this.now = deps.now;
    this.eventLists = deps.eventLists;
    this.offeringParticipants = deps.offeringParticipants;
    this.offeringsReader = new ContestOfferingsReader({ templates: deps.contestSetups, seasons: deps.seasons, sportEvents: deps.sportEventReader, clutchCardOffering: deps.clutchCardOffering, seasonPools: deps.tiers, sets: deps.tiers, participants: deps.offeringParticipants, now: this.now });
  }

  /**
   * Create contest's event list for one sport league (#3960): its events a contest can be set up on
   * now (Ready) and those starting within the coming-soon window that cannot yet (Coming soon,
   * `contestEventGroup`), soonest first, each with the contest types the league's setups offer on
   * it by the event-level rule (`eventLevelOfferingsOf`, the step Set up's offerings start from:
   * a type can still wait on the event's games, which Set up says). That part reads no game and is
   * the same for every office league, so it is kept per sport league for the public reads'
   * lifetime (`ReadCache`) and never past a time on it (`readCurrent`, #4401), computed from the sport league id and the clock alone. Over it, per
   * request and never kept: on each Ready event's contest type, the league's current contests of
   * that type on the slots of one of its offerings (`contestsRunningOnSlots`, #3460, #3468).
   */
  async listContestEvents(leagueId: string, sportLeagueId: string): Promise<LeagueContestEventList> {
    const now = this.now();
    const [{ value: list, changeAt }, contests] = await Promise.all([
      readCurrent(this.eventLists, { key: sportLeagueId, changeAtOf: contestEventListChangeAt, compute: () => this.eventListOf(sportLeagueId, now) }, now),
      this.contestRepo.findRunningShapesByLeague(leagueId, now),
    ]);
    const listed = list.listings.map((listing) => ({
      group: listing.group,
      event: listing.event,
      contestTypes: listing.contestTypes.map((type) => ({
        contestType: type.contestType,
        runningContestIds: listing.group === ContestEventGroup.READY ? runningOnOfferings(contests, type.offerings) : [],
      })),
    }));
    this.logger.debug({ leagueId, sportLeagueId, eventCount: listed.length, runningCount: listed.flatMap((listing) => listing.contestTypes).filter((type) => type.runningContestIds.length > 0).length }, 'contest management event list read');
    return { listings: listed, nextLaterStartDate: list.nextLaterStartDate, comingSoonWithinWeeks: COMING_SOON_WITHIN_WEEKS, times: { answeredAt: now, checkAgainAt: changeAt } };
  }

  /** The cached part of the event list: the sport league's offerings by the event-level step, grouped by event, and the next later event's start. */
  private async eventListOf(sportLeagueId: string, now: Date): Promise<ContestEventList> {
    const { offerings, events } = await this.offeringsReader.readEventLevel(sportLeagueId, now);
    return contestEventListOf(offerings, events, now);
  }

  /**
   * What a league's commissioner can set a contest up as on one event (#2020, #3960, #4569), for
   * Create contest's Set up page: the contest types the event's sport league offers on it, in the
   * contest type definitions' order, each refused with what it waits for or with its presets and
   * their starts (`setUpContestTypesOf`), as Create contest would take them
   * (`ContestOfferingsReader.ofEvent`, the event checks asked of this event alone), and the
   * league's contests already running it (`offeringRunning`, #3460, #3468); and the event with its next
   * slot to start. 404 for an event that does not exist.
   * Don't use for: which events to choose from (`listContestEvents`), or one preset on one slot,
   * for an event page's Start (`offeringAtSlot`).
   */
  async createContestSetUpOn(leagueId: string, sportEventId: string): Promise<{ contestTypes: SetUpContestType[]; event: OfferingsEvent; times: CheckTimes }> {
    const event = await this.offeredEvent(leagueId, sportEventId);
    const now = this.now();
    const [{ offerings, events, templates }, contests] = await Promise.all([
      this.offeringsReader.ofEvent(event, now),
      this.contestRepo.findRunningShapesByLeague(leagueId, now),
    ]);
    const nextSlot = events.find((each) => each.sportEventId === sportEventId);
    const contestTypes = setUpContestTypesOf(
      offerings.map((offering) => ({ ...offering, ...offeringRunning(contests, offering) })),
      templates,
      this.contestTypeDefinitions.allDefinitions(),
    );
    this.logger.debug({ leagueId, sportEventId, templateCount: templates.length, offeringCount: offerings.length, contestTypeCount: contestTypes.length, refusedCount: contestTypes.filter((type) => type.setUpRefusal !== null).length, runningCount: contestTypes.filter((type) => type.existingContestId !== null).length }, 'contest management set up read');
    return {
      contestTypes,
      event: {
        sportEventId,
        name: event.name,
        weekName: event.weekName,
        sport: event.sport,
        startDate: event.startDate,
        championshipYear: event.championshipYear,
        hasStarted: hasSportEventStarted(event, now),
        nextSlotName: nextSlot?.nextSlotName ?? null,
      },
      times: offeringsCheckTimesOf({ startDate: event.startDate, nextSlotLocksAt: nextSlot?.nextSlotLocksAt ?? null }, offerings, now),
    };
  }

  /**
   * Who a contest of an offering covers, by name (#3453): the names behind the offering's
   * `participantCount`, read once a commissioner opens them. The offering is named by its event and
   * the Season slots it covers, as `createContestSetUpOn` gave them. 404 for an event that does not exist.
   * Don't use for: how many (`createContestSetUpOn` counts them by the same rule).
   */
  async listOfferingParticipants(leagueId: string, input: { sportEventId: string; seasonSlotIds: readonly string[] }): Promise<OfferingParticipant[]> {
    const participants = await this.offeringParticipants.namesOf(await this.offeredEvent(leagueId, input.sportEventId), input.seasonSlotIds);
    this.logger.debug({ leagueId, sportEventId: input.sportEventId, slotCount: input.seasonSlotIds.length, participantCount: participants.length }, 'contest management offering participants listed');
    return participants;
  }

  /** The event a league's offerings are asked of; 404 for one that does not exist. */
  private async offeredEvent(leagueId: string, sportEventId: string): Promise<ContestCreateSportEventState> {
    const event = await this.sportEventReader.findById(sportEventId);
    if (event === null) {
      this.logger.warn({ leagueId, sportEventId }, 'contest management offerings read for a missing event');
      throw new CodedError('SPORT_EVENT_NOT_FOUND', 'That event does not exist.');
    }
    return event;
  }

  /**
   * A template's offering on one Season slot for a league (#2693), as an event page's offer names
   * it (`offeringAtSlot`), with what the league already runs on its slots (`offeringRunning`,
   * #3460, #3468: its contest type on exactly its slots, by preset, the rule Create contest checks by). A contest on
   * other slots of the same event is not it: a whole-playoff Clutch Card is not the Super Bowl's.
   * The offerings' event checks and games are read for this template's offerings on the slot alone
   * (#3960). `setUpRefusal` is why this league cannot set it up, by the two reasons createContest
   * refuses by (`leagueOfferRefusal`): a contest played on one Game is taken only once every Game
   * of the slot is, so an `existingContestId` can come with no refusal (#4611). The template, the offerings' reads, and the league's current contests.
   */
  async offeringAtSlot(input: { leagueId: string; templateId: string; seasonSlotId: string }): Promise<{ offering: ContestOffering | null; setUpRefusal: LeagueOfferRefusal | null } & OfferingRunning> {
    const template = await this.contestConfigTemplateRepo.findSetupById(input.templateId);
    if (template === null) {
      this.logger.debug({ ...input }, 'contest management offering at slot: no such template');
      return { offering: null, setUpRefusal: null, ...NOTHING_RUNNING };
    }
    const now = this.now();
    const { offerings, events } = await this.offeringsReader.ofTemplateAtSlot(template, input.seasonSlotId, now);
    const offering = offeringAtSlot(offerings, input.templateId, input.seasonSlotId);
    if (offering === null) {
      this.logger.debug({ ...input }, 'contest management offering at slot: none on the slot');
      return { offering: null, setUpRefusal: null, ...NOTHING_RUNNING };
    }
    const [{ isTaken, ...running }, isOverPlanCap] = await Promise.all([
      this.runningAtSlot(input.leagueId, offering, now),
      this.overPlanCap(input.leagueId, offering.sportLeagueId, events.find((event) => event.sportEventId === offering.sportEventId)?.championshipYear ?? null),
    ]);
    const setUpRefusal = leagueOfferRefusal({ isAlreadyRunning: isTaken, isOverPlanCap });
    this.logger.debug({ ...input, existingContestId: running.existingContestId, sameFormatCount: running.sameFormatRunning.length, setUpRefusal }, 'contest management offering at slot read');
    return { offering, setUpRefusal, ...running };
  }

  /**
   * The Games a contest of one preset can be played on, on one event, for a league (#4655): what
   * Create contest's game picker lists once such a preset is chosen. Any contest type played on one
   * chosen Game (`playedOnOneGame`); a preset of another is refused, never answered empty, as is
   * an event or a preset createContest would not take. The free Games, each with its
   * suggested name, and those the league already has the preset on come apart, by create's own rule,
   * with the one default (`chosenGameChoicesOf`). The event,
   * the preset, the Games, the event's team names, the Season's slots the preset covers and the league's current contests:
   * the same reads however many Games and contests.
   * Don't use for: whether a league can set up an event page's offer (use `offeringAtSlot`).
   */
  async chosenGameChoices(input: { leagueId: string; sportEventId: string; templateId: string }): Promise<ChosenGameChoices> {
    const template = await this.contestConfigTemplateRepo.findSetupById(input.templateId);
    if (template === null) {
      this.logger.warn({ ...input }, 'contest management game choices asked for a missing template');
      throw new CodedError('CONTEST_CONFIG_TEMPLATE_NOT_FOUND', 'Contest configuration template not found');
    }
    if (!template.active) {
      this.logger.warn({ ...input }, 'contest management game choices refused for a preset no longer offered');
      throw new CodedError('CONTEST_CONFIGURATION_INVALID', 'Contest configuration template not found');
    }
    if (!template.typeDefinition.playedOnOneGame) {
      this.logger.warn({ ...input, contestType: template.contestType }, 'contest management game choices refused for a contest type not played on one game');
      throw new CodedError(CONTEST_SQUARES_GAME_INVALID, NOT_PLAYED_ON_ONE_GAME);
    }
    const event = this.assertOneSportLeague(await this.findSportEventsToBuildOn([input.sportEventId], template.typeDefinition));
    this.assertTemplateOfLeague(template, event);
    const now = this.now();
    const [games, teamNames, coverable, contests] = await Promise.all([
      this.sportEventReader.findSquaresGameChoices(event.id, now),
      this.sportEventReader.findFieldTeamNames(event.id),
      this.coverableSlots(template, event.sportLeagueSeasonId),
      this.contestRepo.findRunningShapesByLeague(input.leagueId, now),
    ]);
    const choices = chosenGameChoicesOf({ template, sportEventId: event.id, coverable, contests, games, teamNames });
    this.logger.debug({ ...input, gameCount: choices.games.length, usedGameCount: choices.usedGames.length, defaultGameId: choices.defaultGameId, setUpRefusal: choices.setUpRefusal }, 'contest management game choices read');
    return choices;
  }

  /**
   * What the league runs on one offering's slots (`offeringRunning`), and whether that leaves no
   * contest of it to make (`isOfferingTaken`, #4611). The slot's Games are read only for a contest
   * type played on one Game (`playedOnOneGame`) that the league already runs there.
   */
  private async runningAtSlot(leagueId: string, offering: ContestOffering, now: Date): Promise<OfferingRunning & { isTaken: boolean }> {
    const contests = await this.contestRepo.findRunningShapesByLeague(leagueId, now);
    const running = offeringRunning(contests, offering);
    const openGameIds = offering.typeDefinition.playedOnOneGame && running.existingContestId !== null
      ? await this.sportEventReader.findSquaresGameIdsInSlot(offering.sportEventId, offering.startingSlotId, now)
      : null;
    return { ...running, isTaken: isOfferingTaken(contests, offering, openGameIds) };
  }

  /**
   * Whether createContest would refuse a contest of the offering for the plan's sports leagues a
   * year now (#947): the same cap (`yearLimits`), count (`findSportLeagueIdsByYear`, its event's
   * championship year, as the offerings read already has it) and rule (`isOverSportLeagueCap`) the
   * contest write refuses by under the league's lock. Reads nothing more without a cap.
   * Use for: Start's answer for one offering. Don't use for: the sports leagues used each open year
   * (`listOpenYearSportLeagues`).
   */
  private async overPlanCap(leagueId: string, sportLeagueId: string, championshipYear: number | null): Promise<boolean> {
    if (championshipYear === null) return false;
    const limits = await this.yearLimits(leagueId, sportLeagueId);
    if (limits.sportLeaguesPerYear === null) return false;
    const used = await this.contestRepo.findSportLeagueIdsByYear(leagueId, championshipYear);
    return isOverSportLeagueCap(used, limits.sportLeaguesPerYear, sportLeagueId);
  }

  /**
   * The starts a contest still in Set up can move to (#3960), for Change event: each slot of its
   * Season its template's contest can start at (`startSlotsOf`, the rule Create contest's offerings
   * start from) that Set Coverage would take, checked by the PUT's own checks and nothing else
   * (`coverageChangeChecked`: the event released, its field loaded, the contest's window over the
   * new slots still ahead, its rules against the new events, the bracket, knockout and week-by-week
   * games checks, a whole-Season pool valued), less any whose slots the league already runs
   * another contest of the same preset on, which Set Coverage refuses (409 CONTEST_ALREADY_RUNNING).
   * Each start is labelled and dated as its offering is (`offeringLabel`, `startDateOf`). Its own
   * start is marked current while it is still one of them. None for a contest whose coverage
   * cannot change (open, or squares). The same statements however many starts: the contest with
   * its coverage, its configuration and template, the league's running contests as the duplicate
   * rule reads them, the Season's coverable slots, and each check's read once for every start, the
   * events' matches read once as their shape for the bracket and knockout checks and the games
   * counted by the database (`batchedCoverageReads`). Don't use for
   * Create contest (`getCreateContestSetUp`) or an event page's Start (`offeringAtSlot`), which
   * choose among every preset rather than move one contest.
   */
  async listContestStarts(leagueId: string, contestId: string): Promise<ContestStart[]> {
    const contest = await this.contestRepo.findWithCoverageById(contestId);
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management list starts missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', 'Contest not found');
    }
    if (coverageChangeRefusal(contest) !== null) {
      this.logger.debug({ contestId, status: contest.status, contestType: contest.contestType }, 'contest management list starts: coverage cannot change');
      return [];
    }
    const configuration = await this.configurationOf(contestId);
    const template = await this.templateOf(contestId, configuration);
    const now = this.now();
    const [running, coverable] = await Promise.all([
      this.contestRepo.findRunningShapesByLeague(leagueId, now),
      this.coverableSlots(template, contest.sportLeagueSeasonId),
    ]);
    const others = running.filter((each) => each.id !== contestId);
    // Every start checked side by side, so each check's read is made once for all of them.
    const reads = batchedCoverageReads(this.coverageReads);
    const checked = await Promise.all(startSlotsOf(template.coverageMode, coverable, now).map(async (start) => {
      const sportEventId = start.sportEventId;
      if (sportEventId === null) return null;
      try {
        const { seasonSlotIds } = await this.coverageChangeChecked({ contest, configuration, template, coverable }, [sportEventId], start.id, reads);
        if (contestsRunningOnSlots(others, { contestType: contest.contestType, templateId: template.id, seasonSlotIds }).samePreset !== null) return null;
        const covered = coverable.filter((slot) => seasonSlotIds.includes(slot.id));
        return { sportEventId, startingSlotId: start.id, label: offeringLabel(covered), startsAt: startDateOf(covered), start };
      } catch (error) {
        // A refusal is a start the contest cannot move to; anything else is a fault.
        if (!(error instanceof CodedError)) throw error;
        this.logger.debug({ contestId, sportEventId, startingSlotId: start.id, code: error.code }, 'contest management list starts: a start the contest cannot move to');
        return null;
      }
    }));
    const starts = checked.flatMap((each) => (each === null ? [] : [each]))
      // In start order, then the starting slots' play order, as the offerings are.
      .sort((left, right) => compareSlotStarts(left.startsAt, right.startsAt) || compareSeasonSlots(left.start, right.start))
      .map(({ start: _start, ...each }) => ({ ...each, isCurrent: each.startingSlotId === startingSlotOf(contest)?.seasonSlotId }));
    this.logger.debug({ leagueId, contestId, templateId: template.id, startCount: starts.length }, 'contest management starts listed');
    return starts;
  }

  /**
   * The one way a contest is created (#245). The configuration comes from the named template,
   * from `configuration`, or from both — the template seeding it and `configuration` replacing
   * it. Returns the new contest's id; the route answers with the canonical contest read.
   */
  async createContest(
    context: CreateContestManagementContext,
    input: CreateContestRequest,
  ): Promise<string> {
    this.logger.debug({
      leagueId: context.leagueId,
      sportEventIds: input.sportEventIds,
      contestType: input.contestType,
      hasTemplate: input.templateId !== undefined,
      hasConfiguration: input.configuration !== undefined,
    }, 'contest create start');
    const resolvedConfiguration = await resolveCreateConfiguration(
      input,
      this.contestConfigTemplateRepo,
    );
    const { typeDefinition } = resolvedConfiguration.template;
    const sportEvents = await this.findSportEventsToBuildOn(input.sportEventIds, typeDefinition);
    // A squares contest's window is its Game's kickoff, known before coverage: a Game kicked off is refused as started (#711).
    if (input.sportEventRoundMatchGameId !== undefined) {
      await this.assertBeforeCutoff(sportEvents, typeDefinition, contestCutoff({
        typeDefinition,
        squaresGame: { sportEventRoundMatchGameId: input.sportEventRoundMatchGameId },
        coveredSlots: [],
      }));
    }
    const squaresGameSlotId = await this.assertSquaresGame(input, typeDefinition, sportEvents);
    const sportEvent = this.assertOneSportLeague(sportEvents);
    const { template } = resolvedConfiguration;
    this.assertTemplateOfLeague(template, sportEvent);
    // A contest picking players needs a league that can score and tier them (#2030), and is
    // scored by that league's scoring profile, copied onto it (#2027).
    const picksPlayers = typeDefinition.picksPlayers;
    // Read holding the league, so an edit of its profiles waits for this contest and then sees it (#3520).
    const platformScoringProfileId = picksPlayers
      ? await this.clutchCardOffering.holdOfferedScoringProfileId(sportEvent.sportLeagueId)
      : null;
    if (picksPlayers && platformScoringProfileId === null) {
      this.logger.warn({ sportLeagueId: sportEvent.sportLeagueId, contestType: input.contestType }, 'contest management create contest refused on a league that does not offer player picks');
      throw new CodedError(CONTEST_CLUTCH_CARD_NOT_OFFERED, 'This sport league does not offer the Clutch Card: its roster provider lists no players, its box scores provider sends no player stats, or it names no scoring, rating or player tier profile.');
    }
    // A contest type plays one contest format (#716, #2051): pick'em is a prediction contest. The
    // template is of the requested type (`resolveCreateConfiguration`), so its definition is the type's.
    const { contestFormat } = template.typeDefinition;
    if (!isContestFormatValidForEvent(sportEvent.playsMatches, contestFormat)) {
      this.logger.warn({
        sportEventId: sportEvent.id,
        sport: sportEvent.sport,
        playsMatches: sportEvent.playsMatches,
        contestFormat,
      }, 'contest management create contest rejected for invalid sport contest format');
      throw new CodedError('CONTEST_FORMAT_NOT_ALLOWED', `Selected sporting event does not support a ${contestFormat} contest picked by ${input.contestType}.`);
    }
    // A tiebreaker the contest's ranking cannot read would leave every tie shared without a word
    // (#2018). Templates are seeded by migration, so one is a data defect: refused, never copied.
    // After the format check: an event the type cannot be played on is the request's fault, not the template's.
    if (template.tiebreaker !== null && !tiebreakerKindIsRead(template.tiebreaker.kind, template.typeDefinition, this.scoringFamilyDefinitions.definitionOf(sportEvent.scoringFamily))) {
      this.logger.error({
        templateId: template.id,
        contestType: input.contestType,
        scoringFamily: sportEvent.scoringFamily,
        tiebreakerKind: template.tiebreaker.kind,
      }, 'contest management create contest refused a template whose tiebreaker its ranking cannot read');
      throw new Error(`Template ${template.id}'s ${template.tiebreaker.kind} tiebreaker is not read by a ${input.contestType} contest's ranking.`);
    }
    const { contestType } = input;
    assertRulesMatchContestType(resolvedConfiguration.configuration, contestType);
    this.assertNoRulesProblem(resolvedConfiguration.configuration, resolvedConfiguration.configuration.maxEntriesPerSquad, typeDefinition);
    this.assertEventCountFitsContestType(typeDefinition, sportEvents.length);
    // Its Season is its events' (#841, #2003, #2014): a pick'em season's January playoff weeks
    // keep the season's year, because they are in the same Season.
    this.assertOneSeason(sportEvents, sportEvent.sportLeagueSeasonId);
    const { sportLeagueSeasonId, championshipYear } = sportEvent;
    // A contest is never refused for its championship year (#2657): Derek, 12-06, "we shouldn't block
    // contests". One made into a year the league has closed is filed in that year like any other.
    // A squares contest covers its game's slot (#2014): its game chooses the slot, over any starting slot sent.
    // A squares contest starts at its Game's slot, which coverage refuses unless the template lists it
    // (#2050): so the Game is always in a covered slot.
    const coverable = await this.coverableSlots(template, sportLeagueSeasonId);
    const seasonSlotIds = this.coveredSlotsOrRefuse(template, coverable, sportEvents.map((event) => event.id), squaresGameSlotId ?? input.startingSlotId);
    const { rules, scoring } = await this.resolveContestRules(
      typeDefinition,
      sportEvents,
      resolvedConfiguration.configuration,
      () => Promise.resolve(template),
      { requested: resolvedConfiguration.scoring, base: template.scoring },
      // The slots it covers, not every slot its template lists: it picks from their set (#4416).
      seasonSlotsRoundCoverage(coverable, seasonSlotIds),
    );
    await this.assertSeasonPoolValued(template, sportEvent.id);
    // Its window is its covered slots' (#2639): past it, nothing is made. A squares contest's, its
    // Game's kickoff, was asked before its Game was checked.
    if (input.sportEventRoundMatchGameId === undefined) {
      await this.assertBeforeCutoff(sportEvents, typeDefinition, contestCutoff({
        typeDefinition,
        squaresGame: undefined,
        coveredSlots: coveredSlotTimings(coverable, seasonSlotIds),
      }));
    }
    const limits = await this.yearLimits(context.leagueId, sportEvent.sportLeagueId);
    const created = await this.contestRepo.create({
      leagueId: context.leagueId,
      sportLeagueSeasonId,
      seasonSlotIds,
      championshipYear,
      name: input.name,
      // A new contest is the commissioner's draft (#117), the status every contest is created in:
      // only they see it, nobody can enter, and its settings stay editable until they open it.
      contestType,
      squaresGameId: input.sportEventRoundMatchGameId,
      platformScoringProfileId,
      // The contest gets its own scoring configuration, a copy of its template's, made with it
      // and never shared (#2018).
      configuration: {
        templateId: template.id,
        rules,
        maxEntriesPerSquad: resolvedConfiguration.configuration.maxEntriesPerSquad,
        scoring,
        tiebreaker: template.tiebreaker,
      },
    }, limits, this.now(), input.confirmedSameFormatContestIds ?? []);
    if (created.status === 'alreadyRunning') {
      this.logger.warn({ leagueId: context.leagueId, contestType, templateId: template.id, existingContestId: created.contest.id }, 'contest management create contest refused: the league already runs it');
      throw alreadyRunningError(created.contest);
    }
    if (created.status === 'sameFormatRunning') {
      this.logger.warn({ leagueId: context.leagueId, contestType, templateId: template.id, unconfirmedContestIds: created.contests.map((running) => running.id) }, 'contest management create contest refused: another preset runs there, not confirmed');
      throw sameFormatRunningError(created.contests);
    }
    if (created.status === 'sportsLeagueLimitReached') {
      this.logger.warn({ leagueId: context.leagueId, championshipYear, sportLeagueId: sportEvent.sportLeagueId, used: created.sportLeagueCount, cap: limits.sportLeaguesPerYear }, 'contest management create contest refused past the plan\'s sports leagues a year');
      throw new CodedError('PLAN_SPORTS_LEAGUE_LIMIT_REACHED', `This league's plan allows ${created.sportLeaguesPerYear} ${created.sportLeaguesPerYear === 1 ? 'sports league' : 'sports leagues'} a year, and ${championshipYear} already has contests in ${created.sportLeagueCount}. New contests can only be in those.`, { offers: RefusalOffer.SEE_PLANS });
    }
    const { contest } = created;
    // The cups its Season has that count it are made with it (#2036): a contest no cup counts makes none.
    await this.cups.ensureCups(contest.id);

    this.logger.info({
      contestId: contest.id,
      leagueId: context.leagueId,
      contestType,
      templateId: template.id,
      coveredSlotCount: seasonSlotIds.length,
    }, 'contest create completed');

    return contest.id;
  }

  /**
   * Read-only echo of the tier structure the contest inherits from each of its events
   * (plans/124 §4.6/§5.3, per event since #713). Tiers are event-owned — there is no per-contest
   * override — so every ContestManagementDetailDto carries them so the commissioner UI can show
   * what was inherited without a mode flag. Reads through the same SportEventTierService
   * resolution the root-admin tier routes use; an event with no tiers yet has an empty list.
   * Only a tiered contest picks by tier, so only its tiers are read, every event's in one read
   * (#1201); any other format's events carry an empty list.
   */
  private async resolveContestSportEvents(contest: ContestWithCoverage, choicesByEvent: TieredChoicesByEvent): Promise<ContestManagementSportEventDto[]> {
    // The set the contest picks from: the first slot it covers holding one (#2044).
    const tiersByEvent = contest.typeDefinition.picksBy === LineupValue.TIER
      ? await this.sportEventTierService.getEffectiveTiersForSportEvents(contest.sportEventIds, contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds))
      : new Map<string, SportEventTierGroup[]>();
    return contest.sportEventIds.map((sportEventId) => ({
      sportEventId,
      effectiveTiers: toEffectiveTierDtoList(tiersByEvent.get(sportEventId) ?? []),
      tieredRosterChoices: [...choicesByEvent.get(sportEventId) ?? []],
    }));
  }

  /**
   * The picks per tier each of a contest's events allows (`tieredRosterChoices`), by event, from the
   * sizes its rules are checked against, which count only who is still in the field (#4337). The one
   * read behind the choices the manage page shows, `openBlockedBy` and Open. Empty, reading
   * nothing, for a contest that does not pick by tier.
   */
  private async tieredChoicesOf(contest: ContestWithCoverage, reads: CoverageCheckReads): Promise<TieredChoicesByEvent> {
    const asks = tierSizeAsksOf(contest);
    return choicesOfSizes(asks, await reads.tiers.tierSizes(asks));
  }

  /**
   * What a contest's answer shows of its tiers: `tieredChoicesOf`'s choices and, for a contest in
   * Set up whose preview picks by tier, the sizes of its first event's own team set, which that
   * preview picks from (#4376). One read of the sizes for both.
   */
  private async answerTiersOf(contest: ContestWithCoverage): Promise<AnswerTiers> {
    const asks = tierSizeAsksOf(contest);
    const previewed = canOpenContest(contest) && contest.typeDefinition.picksBy === LineupValue.TIER ? previewSetAsksOf(contest.typeDefinition, itemAt(contest.sportEventIds, 0, 'contest events')) : [];
    const sizes = await this.coverageReads.tiers.tierSizes([...asks, ...previewed]);
    return { choicesByEvent: choicesOfSizes(asks, sizes), previewTierSizes: sizes.at(asks.length) ?? [] };
  }

  /**
   * A budget contest's salary cap (#2050): its starting slot's pricing (`startingSlotOf`), read
   * there and never stored on the rules. Null for any other contest, and until that slot is priced.
   */
  private async contestSalaryCap(contest: ContestWithCoverage): Promise<number | null> {
    const first = startingSlotOf(contest)?.sportEventId ?? null;
    if (contest.typeDefinition.picksBy !== LineupValue.PRICE || first === null) return null;
    const caps = await this.sportEventTierService.salaryCaps([first], contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds));
    return caps.get(first) ?? null;
  }

  /** The league's weekly poll size, bounding a pick'em's top N (#2165); read only for a pick'em, the one contest type it bounds. */
  private async pollRankCountOf(contest: ContestRow): Promise<number | null> {
    return contest.contestType === ContestType.PICK_EM ? this.pollSizes.ofSeason(contest.sportLeagueSeasonId) : null;
  }

  /**
   * The contest's whole configuration, for the edit page, an edit, opening or a coverage change. A contest is created with its configuration in one transaction
   * (#2626), so a contest without one is a broken invariant, answered as an internal error.
   */
  private async configurationOf(contestId: string): Promise<ContestConfiguration> {
    const configuration = await this.contestConfigurationRepo.findForEditByContest(contestId);
    if (!configuration) {
      this.logger.error({ contestId }, 'contest management found a contest with no configuration');
      throw new Error(`Contest ${contestId} has no configuration: a contest is created with its configuration`);
    }
    return configuration;
  }

  /**
   * A contest's commissioner view. The route's gate proves the caller commissions `leagueId`;
   * a contest in another league is not theirs to read, and answers as missing.
   */
  async getContest(leagueId: string, contestId: string): Promise<ContestManagementDetailDto> {
    this.logger.debug({ leagueId, contestId }, 'contest management get contest start');
    const contest = await this.contestRepo.findWithDrawById(contestId);
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ contestId }, 'contest management get contest missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', 'Contest not found');
    }

    const configuration = await this.configurationOf(contestId);

    this.logger.info({
      contestId,
      contestType: contest.contestType,
      templateId: configuration.templateId,
    }, 'contest management get contest completed');
    return this.detailOf(contest, configuration, await this.turnoutOf(contest), await this.answerTiersOf(contest));
  }

  /** The commissioner's view of a contest whose configuration, turnout and tiers the caller has already read. */
  private async detailOf(contest: ContestWithDraw, configuration: ContestConfiguration, turnout: ContestTurnout, tiers: AnswerTiers): Promise<ContestManagementDetailDto> {
    return buildContestManagementDetail(
      contest,
      configuration,
      await this.resolveContestSportEvents(contest, tiers.choicesByEvent),
      await this.contestSalaryCap(contest),
      await this.setUpWaits(contest, configuration, tiers),
      contestRulesLimits(this.contestTypeDefinitions.allDefinitions(), await this.pollRankCountOf(contest)),
      turnout,
    );
  }

  /** Changes a draft's configuration. As with reading, a contest in another league than the path's answers as missing. */
  async updateContestConfiguration(
    leagueId: string,
    contestId: string,
    input: UpdateContestConfigurationRequest,
  ): Promise<ContestManagementDetailDto> {
    this.logger.debug({ leagueId, contestId }, 'contest management update configuration start');
    const contest = await this.contestRepo.findWithDrawById(contestId);
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management update configuration missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', 'Contest not found');
    }
    this.assertLeagueWritable(contest, { status: contest.leagueStatus });
    const configuration = await this.configurationOf(contestId);
    // Only a draft's configuration can change (#117). Once the contest is open to the league,
    // members enter against these rules, so they are locked for good: nothing returns a contest
    // to DRAFT. The one exception is squares' box limit, which changes until the digits are drawn
    // (#711, design Q3.3): it limits claims still to come, and takes no box away.
    const squaresBoxLimitOnly = canChangeBoxLimitOnly(contest);
    // Its entry limit is fixed (#2629): the rules check below refuses any other.
    if (squaresBoxLimitOnly && input.name !== undefined && input.name !== contest.name) {
      this.logger.warn({ contestId }, 'contest management update configuration refused a rename of an open squares contest');
      throw new CodedError(CONTEST_CONFIGURATION_LOCKED, 'This contest is open to the league, so only its box limit can change, until the numbers are drawn.');
    }
    if (!canChangeRules(contest) && !squaresBoxLimitOnly) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management update configuration refused for a contest that is not a draft');
      throw new CodedError(CONTEST_CONFIGURATION_LOCKED, 'This contest is open to the league, so its settings are locked.');
    }
    assertRulesMatchContestType(input, contest.contestType);
    this.assertNoRulesProblem(input, input.maxEntriesPerSquad, contest.typeDefinition);
    // A rules change that does not send scoring keeps the contest's (its place points, say).
    const { rules, scoring } = await this.resolveContestRules(contest.typeDefinition, await this.findContestSportEvents(contest), input, () => this.templateOf(contestId, configuration), {
      requested: input.scoring,
      base: configuration.scoring,
    }, contestRoundCoverage(contest), startingSlotOf(contest)?.sportEventId ?? null);

    // One write (#2626): the rules, the entry limit as sent (null is unlimited) and the name.
    const refreshedConfiguration = await this.contestConfigurationRepo.editSettings(configuration.id, {
      rules,
      maxEntriesPerSquad: input.maxEntriesPerSquad,
      ...(input.scoring !== undefined && { scoring }),
      ...(input.name !== undefined && { contestName: input.name }),
    });
    const renamed = input.name === undefined ? contest : { ...contest, name: input.name };

    this.logger.info({
      contestId,
      contestType: contest.contestType,
    }, 'contest management update configuration completed');
    const tiers = await this.answerTiersOf(contest);
    return buildContestManagementDetail(
      renamed,
      refreshedConfiguration,
      await this.resolveContestSportEvents(contest, tiers.choicesByEvent),
      await this.contestSalaryCap(contest),
      await this.setUpWaits(contest, refreshedConfiguration, tiers),
      contestRulesLimits(this.contestTypeDefinitions.allDefinitions(), await this.pollRankCountOf(contest)),
      await this.turnoutOf(contest),
    );
  }

  /**
   * An inactive league is read-only (#2692): a contest's setup changes nothing there. Read from the
   * contest as loaded (`leagueStatus`), so the check costs no query.
   */
  private assertLeagueWritable(contest: ContestRow, league: Pick<League, 'status'>): void {
    if (!isLeagueReadOnly(league)) return;
    this.logger.warn({ leagueId: contest.leagueId, contestId: contest.id }, 'contest management refused a change in an inactive league');
    throw new CodedError(LEAGUE_READ_ONLY.code, LEAGUE_READ_ONLY.message);
  }

  /**
   * "Open to league" (#117): the commissioner releases a draft contest, DRAFT → OPEN, and
   * members can enter it. There is no undo. Refused when the contest is not a draft, for any
   * reason `openingRefusal` gives (its event started, not released or with no field loaded, its
   * first slot's teams or tiers not ready, its rules not fitting those tiers), or when its stored
   * configuration no longer fits the event.
   */
  async openContest(leagueId: string, contestId: string): Promise<ContestManagementDetailDto> {
    this.logger.debug({ leagueId, contestId }, 'contest management open contest start');
    const contest = await this.contestRepo.findWithDrawById(contestId);
    // The route's gate proves the caller commissions `leagueId`; a contest in another league is
    // not theirs to open, and answers as missing.
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management open contest missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', 'Contest not found');
    }
    this.assertLeagueWritable(contest, { status: contest.leagueStatus });
    if (!canOpenContest(contest)) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management open contest refused for a contest that is not a draft');
      throw contestNotDraftError();
    }
    const configuration = await this.configurationOf(contestId);

    const sportEvents = await this.findContestSportEvents(contest);
    // Its tiers' sizes, read once for the refusal, the rules check and the answer.
    const reads = tierSizesReadOnce(this.coverageReads);
    const choicesByEvent = await this.tieredChoicesOf(contest, reads);
    const refusal = await this.openingRefusal(contest, sportEvents, configuration.rules, contestCutoff(contest), choicesByEvent);
    if (refusal !== null) {
      this.logger.warn({ contestId, refusal }, 'contest management open contest refused');
      throw new CodedError(OPEN_REFUSALS[refusal].code, OPEN_REFUSALS[refusal].message);
    }
    // The events may have changed since the rules were saved: their tiers, or which golfers are
    // still in the field. Rules nobody could enter are refused here too.
    const startingEventId = startingSlotOf(contest)?.sportEventId ?? null;
    const { tierSizes } = await this.resolveContestRules(contest.typeDefinition, sportEvents, configuration.rules, () => this.templateOf(contestId, configuration), {
      base: configuration.scoring,
    }, contestRoundCoverage(contest), startingEventId, reads);

    // Compare-and-set: of two presses racing, only one moves the contest.
    const openedAt = this.now();
    const opened = await this.contestLifecycle.transition(contestId, {
      from: [ContestStatus.DRAFT],
      to: ContestStatus.OPEN,
      openedAt,
      // The entry reminder sweep works out the first reminder on its next pass (#1170).
      nextReminderAt: openedAt,
      // The event it starts on: it goes live at that cutoff, and the go-live job queues itself for
      // it (#2927).
      ...(startingEventId !== null && { sportEventId: startingEventId }),
    });
    if (!opened) {
      this.logger.warn({ contestId }, 'contest management open contest lost the race to another transition');
      throw contestNotDraftError();
    }
    await this.onContestOpened(contest.id, contest.leagueId, {
      settings: { rules: configuration.rules, scoring: configuration.scoring, maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null },
      tierSizes: tierSizes ?? new Map(),
    });

    // Answered as getContest answers it, from the contest read again now it is open; opening
    // changes no configuration, so the one read above stands.
    const openContest = await this.contestRepo.findWithDrawById(contestId);
    if (!openContest) {
      throw new CodedError('CONTEST_NOT_FOUND', 'Contest not found');
    }
    return this.detailOf(openContest, configuration, await this.squadsYetToEnter.ofContestJustOpened(openContest.leagueId), { choicesByEvent, previewTierSizes: [] });
  }

  /**
   * Tells the league a contest has opened (#117): the "New contest open" email to every member
   * (#845). The contest is open whatever happens to the email, so a failure is only logged.
   */
  private async onContestOpened(contestId: string, leagueId: string, opening: OpeningFacts): Promise<void> {
    this.logger.info({ contestId, leagueId }, 'contest opened to league');
    try {
      await this.contestOpened?.contestOpened(contestId, opening);
    } catch (error) {
      this.logger.error({ contestId, leagueId, error: errorMessage(error) }, 'contest opened email could not be queued');
    }
  }

  /**
   * Changes a contest's events and starting slot while it is in Set up (#2014). The covered Season
   * slots are resolved again from its template, as at create, and the events are checked as at
   * create; once the contest opens its coverage is fixed (409 CONTEST_EVENTS_LOCKED).
   */
  async setContestCoverage(
    leagueId: string,
    contestId: string,
    input: SetContestCoverageRequest,
  ): Promise<ContestManagementDetailDto> {
    this.logger.debug({ leagueId, contestId, sportEventIds: input.sportEventIds, startingSlotId: input.startingSlotId }, 'contest management set coverage start');
    // The contest's own row and its league's: the slots it covers now are replaced, never read.
    const [contest, league] = await Promise.all([this.contestRepo.findRowById(contestId), this.leagues.findById(leagueId)]);
    if (!contest || !league || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management set coverage missing contest');
      throw new CodedError('CONTEST_NOT_FOUND', 'Contest not found');
    }
    this.assertLeagueWritable(contest, league);
    const refusal = coverageChangeRefusal(contest);
    if (refusal === CoverageChangeRefusal.NOT_SET_UP) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management set coverage refused outside Set up');
      throw coverageLockedError();
    }
    if (refusal === CoverageChangeRefusal.SQUARES) {
      this.logger.warn({ contestId }, 'contest management set coverage refused for a squares contest');
      throw new CodedError(CONTEST_EVENTS_LOCKED, 'A squares contest is built on one game, so its event cannot change. Delete it and create another on the right game.');
    }
    const configuration = await this.configurationOf(contestId);
    const template = await this.templateOf(contestId, configuration);

    const requestedIds = [...new Set(input.sportEventIds)];
    const coverable = await this.coverableSlots(template, contest.sportLeagueSeasonId);
    const { seasonSlotIds } = await this.coverageChangeChecked({ contest, configuration, template, coverable }, requestedIds, input.startingSlotId);

    // The write checks Set up again under the contest row lock, which opening's guarded status
    // write waits on, so a contest opened since it was read keeps its coverage. A contest in Set up has no
    // reminders to move: opening it sets them (#1170).
    const replaced = await this.contestRepo.replaceCoveredSlots(contestId, contest.leagueId, seasonSlotIds, [ContestStatus.DRAFT], this.now(), input.confirmedSameFormatContestIds ?? []);
    if (replaced.status === 'notInStatus') {
      this.logger.warn({ contestId }, 'contest management set coverage refused: the contest opened meanwhile');
      throw coverageLockedError();
    }
    // A league runs one contest per format and preset on the same slots (#3460, #3468), and a second
    // preset only once confirmed, whether made there or moved there.
    if (replaced.status === 'alreadyRunning') {
      this.logger.warn({ contestId, existingContestId: replaced.contest.id }, 'contest management set coverage refused: the league already runs a contest on those slots');
      throw alreadyRunningError(replaced.contest);
    }
    if (replaced.status === 'sameFormatRunning') {
      this.logger.warn({ contestId, unconfirmedContestIds: replaced.contests.map((running) => running.id) }, 'contest management set coverage refused: another preset runs there, not confirmed');
      throw sameFormatRunningError(replaced.contests);
    }
    this.logger.info({
      contestId,
      sportEventIds: requestedIds,
      startingSlotId: input.startingSlotId,
      coveredSlotCount: seasonSlotIds.length,
    }, 'contest management set coverage completed');
    return this.getContest(leagueId, contestId);
  }

  /**
   * The checks a coverage change makes on one start (#2014, #3960), the one code path Set Coverage
   * and Change event's list both run, so the dialog never offers a start the PUT refuses: the
   * events exist and open to the contest's type, keep to its sport league and Season and to its
   * type's count of events; the template covers the start; a whole-Season pool is valued; the
   * contest's own window (its configuration's cutoff over the new slots) is still ahead; and its
   * own rules fit the new events (a budget roster under their cap, tiered picks within their
   * tiers), as at create. Throws the refusal; answers the new covered slots. `reads` is where the
   * checks read: as asked, or batched across the starts Change event lists.
   */
  private async coverageChangeChecked(
    { contest, configuration, template, coverable }: {
      contest: Pick<Contest, 'id' | 'contestType' | 'typeDefinition' | 'sportLeagueSeasonId' | 'championshipYear'>;
      configuration: ContestConfiguration;
      template: ContestConfigTemplate;
      /** The Season's slots the template lists, read once whatever the number of starts checked. */
      coverable: TimedCoverableSlot[];
    },
    requestedIds: readonly string[],
    startingSlotId: string | undefined,
    reads: CoverageCheckReads = this.coverageReads,
  ): Promise<{ seasonSlotIds: string[] }> {
    const sportEvents = await this.findSportEventsToBuildOn(requestedIds, contest.typeDefinition, reads);
    // Every template is one sport league's (#1825), so the contest's league is its template's:
    // the new events keep to it.
    const sportEvent = this.assertOneSportLeague(sportEvents);
    if (sportEvent.sportLeagueId !== template.sportLeagueId) {
      this.logger.warn({ contestId: contest.id, sportEventId: sportEvent.id, eventSportLeagueId: sportEvent.sportLeagueId, templateSportLeagueId: template.sportLeagueId }, 'contest management set coverage refused another league\'s event');
      throw new CodedError(CONTEST_EVENTS_LEAGUE_MISMATCH, 'Every event in a contest comes from the same sport league.');
    }
    this.assertEventCountFitsContestType(contest.typeDefinition, sportEvents.length);
    // A contest's Season is fixed at creation (#2014): its events change only inside it.
    const otherSeason = sportEvents.find((sportEvent) => sportEvent.sportLeagueSeasonId !== contest.sportLeagueSeasonId);
    if (otherSeason) {
      this.logger.warn({ contestId: contest.id, sportEventId: otherSeason.id, sportLeagueSeasonId: contest.sportLeagueSeasonId, eventSportLeagueSeasonId: otherSeason.sportLeagueSeasonId }, 'contest management set coverage refused an event of another season');
      throw new CodedError(CONTEST_EVENTS_SEASON_MISMATCH, `This contest is in the ${contest.championshipYear} season, so its events must be too.`);
    }
    const seasonSlotIds = this.coveredSlotsOrRefuse(template, coverable, requestedIds, startingSlotId);
    await this.assertSeasonPoolValued(template, sportEvent.id, reads);
    // The new coverage's window must still be ahead on every event (#2639), as at create.
    await this.assertBeforeCutoff(sportEvents, contest.typeDefinition, contestCutoff({
      typeDefinition: contest.typeDefinition,
      squaresGame: undefined,
      coveredSlots: coveredSlotTimings(coverable, seasonSlotIds),
    }), reads);
    // The rules are checked against the new events as at create: a budget contest's roster must
    // fit under the new event's cap, which it reads from that event's slot and never stores (#2050).
    await this.resolveContestRules(contest.typeDefinition, sportEvents, configuration.rules, () => Promise.resolve(template), {
      base: configuration.scoring,
    }, seasonSlotsRoundCoverage(coverable, seasonSlotIds), null, reads);
    return { seasonSlotIds };
  }

  /** Every template is one sport league's (#1825), offered only on that league's events. */
  private assertTemplateOfLeague(template: Pick<ContestConfigTemplate, 'id' | 'sportLeagueId'>, sportEvent: Pick<ContestCreateSportEventState, 'id' | 'sportLeagueId'>): void {
    if (template.sportLeagueId === sportEvent.sportLeagueId) return;
    this.logger.warn({
      sportEventId: sportEvent.id,
      eventSportLeagueId: sportEvent.sportLeagueId,
      templateId: template.id,
      templateSportLeagueId: template.sportLeagueId,
    }, 'contest management rejected another league\'s template');
    throw new CodedError(CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH, 'That template is another sport league\'s preset; it is offered only for that league\'s events.');
  }

  /** The Season's slots playing the template's listed definitions, placed by the template's slot. */
  private async coverableSlots(template: ContestConfigTemplate, sportLeagueSeasonId: string): Promise<TimedCoverableSlot[]> {
    const places = new Map(template.slots.map((slot) => [slot.id, slot]));
    const rows = await this.seasons.findCoverableSlots(sportLeagueSeasonId, template.slots.map((slot) => slot.id));
    return rows.flatMap((row) => {
      const place = places.get(row.slotDefinitionId);
      return place === undefined ? [] : [{
        ...row,
        phase: place.phase,
        competitionOrderIndex: place.competitionOrderIndex,
        slotKind: place.slotKind,
        weekNumber: place.weekNumber,
        key: place.key,
        name: place.name,
      }];
    });
  }

  private coveredSlotsOrRefuse(
    template: ContestConfigTemplate,
    seasonSlots: readonly CoverableSeasonSlot[],
    sportEventIds: readonly string[],
    startingSlotId: string | undefined,
  ): string[] {
    const resolved = resolveCoveredSeasonSlots(
      { coverageMode: template.coverageMode, slotDefinitionIds: template.slots.map((slot) => slot.id) },
      { sportEventIds, seasonSlots, startingSlotId },
    );
    if ('problem' in resolved) {
      const refusal = COVERAGE_REFUSALS[resolved.problem];
      this.logger.warn({ templateId: template.id, sportEventIds, startingSlotId, problem: resolved.problem }, 'contest management coverage refused');
      throw new CodedError(refusal.code, refusal.message);
    }
    return resolved.seasonSlotIds;
  }

  /** Every event of a contest is in its one Season (#2014), which the contest is created in. */
  private assertOneSeason(sportEvents: readonly ContestCreateSportEventState[], sportLeagueSeasonId: string): void {
    const otherSeason = sportEvents.find((sportEvent) => sportEvent.sportLeagueSeasonId !== sportLeagueSeasonId);
    if (otherSeason) {
      this.logger.warn({ sportEventId: otherSeason.id, sportLeagueSeasonId, eventSportLeagueSeasonId: otherSeason.sportLeagueSeasonId }, 'contest management create contest refused events of two seasons');
      throw new CodedError(CONTEST_EVENTS_SEASON_MISMATCH, 'Every event of a contest must be in one season.');
    }
  }

  /** The contest's events in its sequence order, read together (#1355); each must still exist. */
  private async findContestSportEvents(contest: ContestWithCoverage): Promise<ContestCreateSportEventState[]> {
    const byId = new Map((await this.sportEventReader.findByIds(contest.sportEventIds)).map((sportEvent) => [sportEvent.id, sportEvent]));
    return contest.sportEventIds.map((sportEventId) => {
      const sportEvent = byId.get(sportEventId);
      if (!sportEvent) {
        this.logger.warn({ contestId: contest.id, sportEventId }, 'contest management contest event missing');
        throw new CodedError('SPORT_EVENT_NOT_FOUND', 'Selected sporting event was not found.');
      }
      return sportEvent;
    });
  }

  /**
   * Why "Open to league" would be refused for this draft now, or null when it would open (#2015):
   * one rule for the Open action and for the manage page's readiness, so the page never offers an
   * Open the server refuses (#2672). EVENT_STARTED: the contest's cutoff on one of its events has
   * passed (the event's start, or a squares contest's game's kickoff). EVENT_NOT_RELEASED and
   * FIELD_NOT_LOADED: an event still waits on its release or its field, by `eventOpening`.
   * FIELD_NOT_DECIDED: a contest picking from the field starts at a slot with a team the games
   * feeding it have still to decide; its field is that slot's teams. Its covered slots are in play
   * order, so the first is where it starts. PICKS_NOT_TIERED: a contest picking by tier starts at a
   * slot with no choices of picks per tier, its set not built or a tier of it with nobody in it, so
   * nobody could complete an entry (#4337). RULES_DO_NOT_FIT_TIERS: its rules do not fit the choices
   * of one of its events, as a draft set up before its tiers were filled may not.
   */
  private async openingRefusal(
    contest: Pick<Contest, 'id' | 'contestType' | 'typeDefinition' | 'coveredSlots'>,
    sportEvents: readonly ContestCreateSportEventState[],
    rules: ContestRules,
    cutoff: ContestCutoff,
    choicesByEvent: TieredChoicesByEvent,
  ): Promise<ContestOpenRefusal | null> {
    const now = this.now();
    const timings = await this.sportEventReader.findCutoffTimings(sportEvents, cutoff);
    if (timings.some((timing) => hasSportEventStarted(timing, now))) return ContestOpeningReason.EVENT_STARTED;
    // Each event's own wait (#2672), by the rule contest setup reads (`eventOpening`): its
    // release, then its field. The contest's own cutoff, read above, stands for the event's start.
    const waits = sportEvents.flatMap((sportEvent, index) => {
      const { reason } = eventOpening(sportEvent, contest.typeDefinition, now, timings[index]);
      return reason === ContestOpeningReason.EVENT_NOT_RELEASED || reason === ContestOpeningReason.FIELD_NOT_LOADED ? [reason] : [];
    });
    if (waits.includes(ContestOpeningReason.EVENT_NOT_RELEASED)) return ContestOpeningReason.EVENT_NOT_RELEASED;
    if (waits.includes(ContestOpeningReason.FIELD_NOT_LOADED)) return ContestOpeningReason.FIELD_NOT_LOADED;
    const firstSlot = startingSlotOf(contest);
    const sportEvent = sportEvents.find((each) => each.id === firstSlot?.sportEventId);
    // A contest picking by tier whose first slot is on no event yet has no set to pick from.
    if (isPicksByTierRules(rules) && sportEvent === undefined) return ContestOpeningReason.PICKS_NOT_TIERED;
    if (!isRosterContestType(contest.typeDefinition) || firstSlot === undefined || sportEvent === undefined) return null;
    if (slotWaitsForFeedingGames(sportEvent, firstSlot.slotDefinitionId)
      && !await this.sportEventReader.isSlotFieldDecided(sportEvent.id, firstSlot.seasonSlotId)) return ContestOpeningReason.FIELD_NOT_DECIDED;
    if (!isPicksByTierRules(rules)) return null;
    if ((choicesByEvent.get(sportEvent.id) ?? []).length === 0) return ContestOpeningReason.PICKS_NOT_TIERED;
    return [...choicesByEvent.values()].some((choices) => tieredRulesProblem(rules, choices) !== null) ? ContestOpeningReason.RULES_DO_NOT_FIT_TIERS : null;
  }

  /**
   * The teams an Open contest is still waiting on (#3437) and whether nobody has entered it (#3455);
   * neither is said of a contest in any other status, where nobody can enter, so nothing is read there.
   */
  private async turnoutOf(contest: ContestRow): Promise<ContestTurnout> {
    return contest.status === ContestStatus.OPEN
      ? this.squadsYetToEnter.ofContest(contest)
      : { squadsYetToEnter: [], nobodyHasEntered: false };
  }

  /**
   * What a contest in Set up still waits for: `openBlockedBy`, what holds Open back now, and
   * `previewRefusal`, why its picks cannot be previewed (#4376). Both null, reading nothing, for a
   * contest past its draft. It reads the contest's events once for both, as Open does
   * (`findContestSportEvents`), so an event gone is the same 404 here as there, never a check
   * quietly skipped (#2302).
   */
  private async setUpWaits(contest: ContestWithDraw, configuration: { rules: ContestRules }, { choicesByEvent, previewTierSizes }: AnswerTiers): Promise<ContestSetUpWaits> {
    if (!canOpenContest(contest)) return { openBlockedBy: null, previewRefusal: null };
    const sportEvents = await this.findContestSportEvents(contest);
    return {
      openBlockedBy: await this.openingRefusal(contest, sportEvents, configuration.rules, contestCutoff(contest), choicesByEvent),
      previewRefusal: await this.previewRefusalOn(contest.typeDefinition, itemAt(sportEvents, 0, 'contest events'), previewTierSizes),
    };
  }

  /**
   * Why the picks of a contest in Set up cannot be previewed on its first event, by the rule Create
   * contest's offerings answer by (`pickPreviewRefusal`, #4378). The preview picks from the event's
   * own team set: its tier sizes come from the caller's read, and whether it is priced is asked
   * only for a contest type whose picks are by price.
   */
  private async previewRefusalOn(typeDefinition: ContestTypeDefinition, event: ContestCreateSportEventState, tierSizes: readonly number[]): Promise<PickPreviewRefusal | null> {
    const caps = await this.sportEventTierService.salaryCapOfEach(typeDefinition.picksBy === LineupValue.PRICE ? previewSetAsksOf(typeDefinition, event.id) : []);
    return pickPreviewRefusal(typeDefinition, { ...event, ownTeamSet: { tierSizes, isPriced: caps.some((cap) => cap !== null) } });
  }

  /**
   * Every event of a contest is from one sport league (#713), so one sport's rules, templates and
   * scoring fit them all. Answers with the first event, whose league stands for the list.
   */
  private assertOneSportLeague(
    sportEvents: readonly ContestCreateSportEventState[],
  ): ContestCreateSportEventState {
    const first = sportEvents.at(0);
    if (!first) {
      throw new CodedError('SPORT_EVENT_NOT_FOUND', 'Choose at least one event for the contest.');
    }
    const other = sportEvents.find((sportEvent) => sportEvent.sportLeagueId !== first.sportLeagueId);
    if (other) {
      this.logger.warn({
        sportEventId: other.id,
        sportLeagueId: other.sportLeagueId,
        contestSportLeagueId: first.sportLeagueId,
      }, 'contest management events refused for mixing sport leagues');
      throw new CodedError(CONTEST_EVENTS_LEAGUE_MISMATCH, 'Every event in a contest must be from the same sport league.');
    }
    return first;
  }

  /**
   * A squares contest is played on one game of its event (#711), named at create: it must be one
   * of the event's games, not cancelled, and in a round of single games (#787: not a Champions
   * League two-legged tie); whether it has kicked off is the contest's cutoff, checked with the
   * event. Only a squares contest names a game.
   */
  /** Refuses a squares game the contest cannot be played on; answers the Season slot of its game, or undefined for a contest that is not squares. */
  /**
   * A squares contest's Game (#711, #2050): required, and one of its event's squares Game choices
   * (`squaresGameSlot`), the rule Create contest lists them by. Answers the Season slot the
   * Game is played in, which the contest's coverage starts at, so the Game is in a covered slot.
   */
  private async assertSquaresGame(input: CreateContestRequest, typeDefinition: Pick<ContestTypeDefinition, 'playedOnOneGame'>, sportEvents: readonly ContestCreateSportEventState[]): Promise<string | undefined> {
    const gameId = input.sportEventRoundMatchGameId;
    if (!typeDefinition.playedOnOneGame) {
      if (gameId !== undefined) {
        this.logger.warn({ contestType: input.contestType, sportEventRoundMatchGameId: gameId }, 'contest management create refused a game for a contest that is not squares');
        throw new CodedError(CONTEST_SQUARES_GAME_INVALID, NOT_PLAYED_ON_ONE_GAME);
      }
      return undefined;
    }
    if (gameId === undefined) {
      this.logger.warn({ sportEventIds: input.sportEventIds }, 'contest management create refused a squares contest without its game');
      throw new CodedError(CONTEST_SQUARES_GAME_REQUIRED, 'Choose the game the squares contest is played on.');
    }
    const seasonSlotId = await this.sportEventReader.findSquaresGameSlot(sportEvents.map((sportEvent) => sportEvent.id), gameId, this.now());
    if (seasonSlotId === null) {
      this.logger.warn({ sportEventIds: input.sportEventIds, sportEventRoundMatchGameId: gameId }, 'contest management create refused a squares game that is not one of the event\'s squares game choices');
      throw new CodedError(CONTEST_SQUARES_GAME_INVALID, 'A squares contest can\'t be played on that game: choose one of the event\'s games still to kick off.');
    }
    return seasonSlotId;
  }


  /**
   * The sports leagues the league's contests use in each championship year not yet closed (#947,
   * #2021), oldest first: what the commissioner Plan page counts against the cap. A closed year is
   * left out of the Plan page until the championship-year decision (#2657), though Create still
   * counts its sports leagues against the cap. The one owner of "used under the plan".
   *
   * Use for: the Plan page's lines, and Create contest's menu marks and its "n of m" line
   * (`CreateContestMenuReader`). Don't use for: whether one new contest fits the cap (`overPlanCap`,
   * which counts its own year as createContest does).
   */
  async listOpenYearSportLeagues(leagueId: string): Promise<{ championshipYear: number; sportLeagueIds: string[] }[]> {
    const [byYear, closed] = await Promise.all([
      this.contestRepo.findSportLeagueIdsOfEveryYear(leagueId),
      this.closedYears.findYearNumbers(leagueId),
    ]);
    const closedYears = new Set(closed);
    return [...byYear.entries()]
      .filter(([championshipYear]) => !closedYears.has(championshipYear))
      .sort(([left], [right]) => left - right)
      .map(([championshipYear, sportLeagueIds]) => ({ championshipYear, sportLeagueIds }));
  }

  /**
   * A league's plan caps the different sports leagues its contests use in a championship year (#947), read
   * live: the repository counts them under the league's row lock when a contest is made in a
   * year or moved into one, and over the cap a year still takes the sports leagues it uses.
   */
  private async yearLimits(leagueId: string, sportLeagueId: string): Promise<ContestYearLimits> {
    const { caps } = await this.planEntitlements.forLeague(leagueId);
    const sportLeaguesPerYear = caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
    return sportLeaguesPerYear === null ? { sportLeaguesPerYear } : { sportLeaguesPerYear, sportLeagueId };
  }

  /** Refuses rules no event can make valid (#2626), as a template edit refuses them. */
  private assertNoRulesProblem(rules: ContestRulesInput, maxEntriesPerSquad: number | null, typeDefinition: ContestTypeDefinition): void {
    const problem = contestRulesProblem(rules, maxEntriesPerSquad, typeDefinition);
    if (problem === null) return;
    this.logger.warn({ contestType: rules.contestType, problem: problem.kind }, 'contest management refused rules no event can make valid');
    const { code, message } = contestRulesProblemRefusal(problem);
    throw new CodedError(code, message);
  }


  /**
   * A random draw is made on one event (#601, #713): the one whose field it deals, or the first event
   * of a contest covering a whole Season, whose coverage then runs on from it (#2971); so is
   * a bracket, which is one knockout picked to its final (#721), and squares, played on one of its
   * event's games (#711).
   */
  private assertEventCountFitsContestType(typeDefinition: ContestTypeDefinition, eventCount: number): void {
    if (!isOneEventContestType(typeDefinition) || eventCount <= 1) {
      return;
    }
    const refusal = ONE_EVENT_REFUSALS[typeDefinition.code];
    this.logger.warn({ contestType: typeDefinition.code, eventCount }, 'contest management events refused: this contest type covers one event');
    throw new CodedError(refusal.code, refusal.message);
  }

  /**
   * The chosen events, each still existing and, by the one opening rule (`eventOpening`, #1932),
   * released with its field loaded: a wait is refused with its reason's code (`NOT_OPEN_REFUSALS`).
   * Whether the contest's window on each has started is asked once its covered slots are known
   * (`assertBeforeCutoff`, #2639), since that window is theirs, not the event's.
   */
  private async findSportEventsToBuildOn(sportEventIds: readonly string[], typeDefinition: ContestTypeDefinition, reads: CoverageCheckReads = this.coverageReads): Promise<ContestCreateSportEventState[]> {
    const requested = [...new Set(sportEventIds)];
    // Every chosen event in one read, however many (#3738), then each checked in the order chosen.
    const byId = new Map((await reads.events.findByIds(requested)).map((sportEvent) => [sportEvent.id, sportEvent]));
    return requested.map((sportEventId) => {
      const sportEvent = byId.get(sportEventId);
      if (!sportEvent) {
        this.logger.warn({ sportEventId }, 'contest management create contest missing sport event');
        throw new CodedError('SPORT_EVENT_NOT_FOUND', 'Selected sporting event was not found.');
      }
      const { reason } = eventOpening(sportEvent, typeDefinition, this.now());
      if (reason !== null && reason !== ContestOpeningReason.EVENT_STARTED) {
        this.logger.warn({ sportEventId, status: sportEvent.status, participantCount: sportEvent.participantCount, contestType: typeDefinition.code, reason }, 'contest management create contest rejected: the event does not open to it yet');
        throw new CodedError(NOT_OPEN_REFUSALS[reason].code, NOT_OPEN_REFUSALS[reason].message);
      }
      return sportEvent;
    });
  }

  /**
   * Refuses a contest whose window on one of its events has started (#2639): the window of the
   * slots it covers there (a play-in under way leaves a contest on the Round of 64 open), or a
   * squares contest's game's kickoff, which closes later than the event's start. The opening rule
   * (`eventOpening`) is asked over that window, so Create and the offers answer alike.
   */
  private async assertBeforeCutoff(
    sportEvents: readonly ContestCreateSportEventState[],
    typeDefinition: ContestTypeDefinition,
    cutoff: ContestCutoff,
    reads: CoverageCheckReads = this.coverageReads,
  ): Promise<void> {
    const now = this.now();
    const timings = await reads.events.findCutoffTimings(sportEvents, cutoff);
    sportEvents.forEach((sportEvent, index) => {
      const timing = itemAt(timings, index, 'event timing');
      const { reason } = eventOpening(sportEvent, typeDefinition, now, timing);
      if (reason === null && !hasSportEventStarted(timing, now)) return;
      this.logger.warn({
        sportEventId: sportEvent.id,
        status: sportEvent.status,
        contestType: typeDefinition.code,
        cutoff: cutoff.kind,
        cutoffAt: timing.startDate?.toISOString() ?? null,
        reason,
      }, 'contest management create contest rejected for a sport event past the contest cutoff');
      const refusal = reason === null || reason === ContestOpeningReason.EVENT_STARTED ? CUTOFF_PASSED[cutoff.kind] : NOT_OPEN_REFUSALS[reason];
      throw new CodedError(refusal.code, refusal.message);
    });
  }

  /**
   * The rules a contest stores, checked against its event (#93) and its sport's definition
   * (#602): one arm per contest type. Create, rules changes and opening all come through
   * here, so each holds the same rules. Also answers how the contest is scored
   * (`resolveContestScoring`).
   */
  /** The template a contest's configuration was made from: its slots, and whether its setup offers a spread. */
  private async templateOf(contestId: string, configuration: Pick<ContestConfiguration, 'templateId'>): Promise<ContestConfigTemplate> {
    const template = await this.contestConfigTemplateRepo.findSetupById(configuration.templateId);
    if (!template) {
      this.logger.error({ contestId, templateId: configuration.templateId }, 'contest management configuration template missing');
      throw new CodedError('CONTEST_CONFIG_TEMPLATE_NOT_FOUND', 'Contest configuration template not found');
    }
    return template;
  }

  private async resolveContestRules(
    typeDefinition: ContestTypeDefinition,
    sportEvents: readonly ContestCreateSportEventState[],
    rules: ContestRulesInput,
    /**
     * The template the contest is made from: whether its setup offers a spread is its scoring's
     * pick basis (#2016, #2018). Read only for a pool against the spread, so the other contests
     * pay no read for it.
     */
    template: () => Promise<Pick<ContestConfigTemplate, 'scoring'>>,
    scoringInput: ContestScoringInput,
    coverage: ContestRoundCoverage,
    /**
     * The event of the contest's first covered slot, where it starts, once its events are all the
     * events it covers (opening it, a rules edit). Null where the events are the ones it is made on
     * (create, a coverage change), each of which it starts on.
     */
    startsOn: string | null = null,
    /** Where its checks read: as asked, or batched across the starts Change event lists (#3960). */
    reads: CoverageCheckReads = this.coverageReads,
  ): Promise<{ rules: ContestRules; scoring: ContestScoring; tierSizes?: ReadonlyMap<string, readonly number[]> }> {
    // A contest picked week by week (pick'em, survivor) needs the games of the week it starts on,
    // both teams of each known: a later week's games and teams come from the feed and the results
    // before it, and its picks open once they are known (#785, #2971). A whole-Season contest's
    // knockout waits on its group stage, so only the event it starts on is asked.
    const startEvents = startsOn === null ? sportEvents : sportEvents.filter((each) => each.id === startsOn);
    // One sport league, so one sport: the first event answers the sport's questions, and every
    // event is checked where the events can differ (tiers, prices, rounds).
    const sportEvent = this.assertOneSportLeague(sportEvents);
    // The league offers the contest's type: it is made from one of the league's active templates
    // of that type (resolveCreateConfiguration and the league check), never the sport's list (#2020).
    if (rules.contestType === ContestType.PICK_EM) {
      const scoring = this.resolveCorrectPickScoring(sportEvent, scoringInput);
      const againstTheSpread = scoring.settings.pickBasis === GamePickBasis.AGAINST_THE_SPREAD;
      // A pool is scored against the spread only where its template's setup offers it (#792, #2016):
      // the league's templates say which setups have a spread, never the sport.
      if (againstTheSpread && !templateOffersSpread(await template())) {
        this.logger.warn({ sportEventId: sportEvent.id, sport: sportEvent.sport }, 'contest management rules refused against-the-spread picks on a template that offers no spread');
        throw new CodedError(CONTEST_SPREAD_NOT_OFFERED, 'This contest setup isn\'t scored against the spread.');
      }
      // A pick'em entry picks the winner of each game, so every event must have games (#716).
      // Every event's games are counted in one read, however many events (#3738).
      // Whether the games stop it is the rule the offerings and event pages ask (`weeklyGamesWait`, #3851).
      const counts = await reads.events.countEventGames(sportEvents.map((each) => each.id));
      const setup = { contestType: ContestType.PICK_EM, scoring, coverage };
      for (const each of startEvents) {
        const games = eventGamesOf(counts, each.id);
        this.refuseWeeklyGamesWait(each.id, weeklyGamesWait(setup, games), ContestOpeningReason.GAMES_NOT_SET);
        // Its opening round is picked first, so both teams of each of its games must be known; a
        // playoff's later rounds' come from the results, as a playoff survivor's do (#785).
        this.assertOpeningRoundDecided(each.id, games.undecidedOpeningRound);
      }
      // Picks against the spread need every game's spread before the week joins the contest (#720).
      for (const each of sportEvents) this.refuseWeeklyGamesWait(each.id, weeklyGamesWait(setup, eventGamesOf(counts, each.id)), ContestOpeningReason.SPREADS_NOT_SET);
      // A ranked pick'em (#2165) only where the league's feed sends a weekly poll, at most its size.
      const pollRankCount = (await reads.pollSizes.ofLeagues([sportEvent.sportLeagueId])).get(sportEvent.sportLeagueId) ?? null;
      if (rankedTopNUnavailable(rules, { rankedTopNMax: pollRankCount })) {
        this.logger.warn({ sportLeagueId: sportEvent.sportLeagueId, rankedTopN: rules.rankedTopN, pollRankCount }, 'contest management rules refused a ranked top N the league cannot take');
        throw new CodedError(PICK_EM_RANKED_TOP_N_UNAVAILABLE, pollRankCount === null
            ? 'This league\'s feed sends no weekly poll, so its pick\'em can\'t be narrowed to ranked games.'
            : `A ranked pick'em's top N is at most ${pollRankCount}, the teams the league's weekly poll ranks.`);
      }
      return {
        rules: storedContestRules(rules),
        scoring,
      };
    }
    if (rules.contestType === ContestType.SURVIVOR) {
      // A survivor entry picks one team a week to win its game (#719): every week needs its games,
      // with both teams known. A playoff's rounds are each a week (#785), so only its first round's
      // teams must be known: the later rounds' come from the results. No pick earns points: the
      // leaderboard and settlement count weeks survived: its setup scores by CORRECT_PICK.
      // The event's opening round, whatever the contest covers: a playoff whose first covered
      // round waits on its play-in (the NCAA tournament's First Four) is still picked round by round.
      // Every event's games are counted in one read, however many events (#3738).
      const counts = await reads.events.countEventGames(startEvents.map((each) => each.id));
      const scoring = this.resolveFixedScoring(sportEvent, scoringInput);
      for (const each of startEvents) {
        const games = eventGamesOf(counts, each.id);
        // The rule the offerings and event pages ask (`weeklyGamesWait`, #3851).
        this.refuseWeeklyGamesWait(each.id, weeklyGamesWait({ contestType: ContestType.SURVIVOR, scoring, coverage }, games), ContestOpeningReason.GAMES_NOT_SET);
        // A survivor playoff's opening round is picked first, so both teams of each of its games must be known (#785).
        this.assertOpeningRoundDecided(each.id, games.undecidedOpeningRound);
      }
      return {
        rules: storedContestRules(rules),
        scoring,
      };
    }
    if (rules.contestType === ContestType.SQUARES) {
      // A squares box wins by the game's score, not by a pick (#711): its setup scores by
      // SQUARES_PERIOD_WIN, which has no settings.
      return {
        rules: { contestType: rules.contestType, maxSquaresPerEntry: rules.maxSquaresPerEntry },
        scoring: this.resolveFixedScoring(sportEvent, scoringInput),
      };
    }
    const scoring = this.resolveContestScoring(sportEvent, scoringInput);
    // Knockout round points score how far a team went (#715): a regular-season week plays no
    // knockout round, so there is no round to reach. A bracket makes the same check below, in its
    // own words, since its entry picks every game. Every event is asked about at once (#3745).
    // Where the contest also scores a win before the knockout rounds (#2971), a week of games or
    // a group matchday has wins to score, so it is asked nothing.
    if (scoresKnockoutRounds(typeDefinition, scoring)) {
      this.assertEventsAreKnockouts(sportEvents, await reads.events.findKnockoutProblems(sportEvents.map((each) => each.id)));
    }
    switch (rules.contestType) {
      case ContestType.TIERED: {
        const tierSizes = await this.assertTieredRulesFitTierCount(sportEvents.map((each) => each.id), rules, coverage, TierSetKind.FIELD, reads);
        return {
          tierSizes,
          rules: {
            contestType: rules.contestType,
            picksPerTier: rules.picksPerTier,
            countedScores: rules.countedScores,
          },
          scoring,
        };
      }
      case ContestType.CLUTCH_CARD: {
        // Checked against the player set it picks from once that set is built (#2030); until
        // then its tiers are empty, as a tiered contest's are before its field is placed.
        const tierSizes = await this.assertTieredRulesFitTierCount(sportEvents.map((each) => each.id), rules, coverage, TierSetKind.PLAYER, reads);
        return {
          tierSizes,
          rules: {
            contestType: rules.contestType,
            picksPerTier: rules.picksPerTier,
            countedScores: rules.countedScores,
          },
          scoring,
        };
      }
      case ContestType.BUDGET_PICK:
        return {
          rules: await this.resolveBudgetRulesForEvents(sportEvents, rules, coverage, reads),
          scoring,
        };
      case ContestType.RANDOM_DRAW:
        // The field is checked against the entries when the draw runs (#601): until then nobody
        // knows how many entries it must deal to. Counted scores against picks dealt is
        // `contestRulesProblem`'s, checked before the events are (#2626).
        return {
          rules: {
            contestType: rules.contestType,
            picksPerEntry: rules.picksPerEntry,
            countedScores: rules.countedScores,
          },
          scoring,
        };
      case ContestType.BRACKET:
        // A bracket entry picks every game to the final, so the games must fill in as a bracket (#721).
        this.assertEventsAreBrackets(sportEvents, await reads.events.findBracketProblems(sportEvents.map((each) => each.id)));
        return {
          rules: { contestType: rules.contestType },
          scoring,
        };
    }
  }

  /** Refuses a bracket on the first event, in the contest's order, whose games do not fill in as one. */
  private assertEventsAreBrackets(sportEvents: readonly ContestCreateSportEventState[], problems: ReadonlyMap<string, string | null>): void {
    for (const { id: sportEventId } of sportEvents) {
      const problem = problems.get(sportEventId);
      if (problem === undefined) throw new Error(`findBracketProblems answered nothing for event ${sportEventId}.`);
      if (problem === null) continue;
      this.logger.warn({ sportEventId, problem }, 'contest management rules refused a bracket event whose games do not fill in as a bracket');
      throw new CodedError(CONTEST_EVENT_NOT_A_BRACKET, `A bracket contest's event must be a knockout every game of which can be picked: ${problem}.`);
    }
  }

  /** Refuses knockout round points on the first event, in the contest's order, that plays no knockout. */
  private assertEventsAreKnockouts(sportEvents: readonly ContestCreateSportEventState[], problems: ReadonlyMap<string, string | null>): void {
    for (const { id: sportEventId } of sportEvents) {
      const problem = problems.get(sportEventId);
      if (problem === undefined) throw new Error(`findKnockoutProblems answered nothing for event ${sportEventId}.`);
      if (problem === null) continue;
      this.logger.warn({ sportEventId, problem }, 'contest management scoring refused knockout round points on an event whose games form no bracket');
      throw new CodedError(CONTEST_EVENT_NOT_A_BRACKET, `Knockout round points score a knockout, but this event's games do not form one: ${problem}.`);
    }
  }

  /**
   * Refuses a week-by-week contest on an event its games stop (`weeklyGamesWait`, the offerings'
   * and event pages' rule) when the wait is `refused`, with that wait's refusal; any other answer
   * passes, for the step that asks it.
   */
  private refuseWeeklyGamesWait(sportEventId: string, wait: WeeklyGamesWait | null, refused: WeeklyGamesWait): void {
    if (wait !== refused) {
      return;
    }
    const refusal = WEEKLY_GAMES_REFUSALS[wait];
    this.logger.warn({ sportEventId, wait }, refusal.log);
    throw new CodedError(refusal.code, refusal.message);
  }

  /**
   * A pick names one of a game's two teams, so the week a contest starts on needs both teams of
   * every game of its opening round, which no earlier result decides. Release refuses an event
   * with such a place empty (`SportEventBracketService.releaseBlockers`: every side named or fed by
   * an earlier match, a reseeded round's excepted, and its opening round is never reseeded). After
   * release nothing empties one: a match edit (`updateMatch`) writes no side, a sync never takes a
   * team off a game, and the one writer of games after release (`addRoundMatches`, from the feed's
   * `openFeedRounds`) joins a stored round only with both teams named, else opens a round of its
   * own, which follows the rounds release already placed every team in. So one here is a broken
   * invariant, not a refusal (a 500).
   */
  private assertOpeningRoundDecided(sportEventId: string, undecided: number): void {
    if (undecided === 0) {
      return;
    }
    this.logger.error({ sportEventId, undecided }, 'contest management found a released event whose opening round has a game with a team still to be decided');
    throw new Error(`Released event ${sportEventId}'s opening round has ${String(undecided)} game(s) with a team still to be decided.`);
  }


  /**
   * How a participant-scored contest is scored (#2018): the settings it was sent, else the ones it
   * starts from (its template's at create, its own afterwards). The definition is the setup's: a
   * request may change its settings but never which definition scores it (422
   * CONTEST_SCORING_DEFINITION_NOT_ALLOWED). The settings were parsed by their definition's schema
   * on the way in, so they are valid settings of that definition.
   */
  private resolveContestScoring(
    sportEvent: ContestCreateSportEventState,
    { requested, base }: ContestScoringInput,
  ): ContestScoringSettings {
    if (!isParticipantScoring(base)) {
      // Every roster and bracket setup scores participants: its migration and every write give it settings.
      throw new Error(`A ${sportEvent.sport} roster or bracket contest's setup scores by ${base.scoringDefinition}, which scores no participant`);
    }
    if (requested === undefined) {
      return base;
    }
    if (!isParticipantScoring(requested) || requested.scoringDefinition !== base.scoringDefinition) {
      throw this.scoringDefinitionNotAllowed(sportEvent, requested, base);
    }
    return keepingUnsentSettings(requested, base);
  }
  /**
   * A survivor's or squares contest's scoring: its setup's, which takes no settings, so a sent
   * scoring is refused (422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED) whatever its definition.
   */
  private resolveFixedScoring(sportEvent: ContestCreateSportEventState, { requested, base }: ContestScoringInput): ContestScoring {
    if (requested !== undefined) {
      this.logger.warn({ sportEventId: sportEvent.id, requested: requested.scoringDefinition, setup: base.scoringDefinition }, 'contest management scoring refused for a contest whose scoring takes no settings');
      throw new CodedError(CONTEST_SCORING_DEFINITION_NOT_ALLOWED, `This contest is scored by ${base.scoringDefinition}, which takes no settings.`);
    }
    return base;
  }

  /**
   * A pick'em's scoring (#2018): the settings it was sent, else the ones it starts from. Every
   * pick'em setup has its settings: its migration and every write give it them.
   */
  private resolveCorrectPickScoring(sportEvent: ContestCreateSportEventState, { requested, base }: ContestScoringInput): PickEmScoring {
    if (!isPickEmScoring(base)) {
      throw new Error(`A ${sportEvent.sport} pick'em setup scores by ${base.scoringDefinition} with no pick'em settings`);
    }
    if (requested === undefined) {
      return base;
    }
    if (requested.scoringDefinition !== ScoringDefinition.CORRECT_PICK) {
      throw this.scoringDefinitionNotAllowed(sportEvent, requested, base);
    }
    return requested;
  }

  /** 422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED: a request may change its setup's settings, never which definition scores it. */
  private scoringDefinitionNotAllowed(sportEvent: ContestCreateSportEventState, requested: ContestScoringRequest, base: ContestScoring): CodedError {
    this.logger.warn({
      sportEventId: sportEvent.id,
      requested: requested.scoringDefinition,
      setup: base.scoringDefinition,
    }, 'contest management scoring refused for a definition other than its setup\'s');
    return new CodedError(CONTEST_SCORING_DEFINITION_NOT_ALLOWED, `This contest is scored by ${base.scoringDefinition}, so it can't be scored by ${requested.scoringDefinition}.`);
  }

  /**
   * Budget rules against every event of the contest (#713): each must fill the roster under its
   * cap, its first covered slot's pricing (#2050), and they must share one cap, since every
   * reader takes the cap from the contest's first event.
   */
  private async resolveBudgetRulesForEvents(
    sportEvents: readonly ContestCreateSportEventState[],
    rules: BudgetContestRules,
    coverage: ContestRoundCoverage,
    reads: CoverageCheckReads,
  ): Promise<BudgetContestRules> {
    // Every event's cap and prices in one read each, however many events (#3738), both of the set the contest picks from (#4416).
    const asks = sportEvents.map(({ id }) => ({ sportEventId: id, coveredSlotDefinitionIds: coverage.slotDefinitionIds, setKind: TierSetKind.FIELD }));
    const caps = await reads.tiers.salaryCapOfEach(asks);
    const prices = await reads.events.findActiveFieldPrices(asks.map((ask) => ({ ...ask, rosterSize: rules.rosterSize })));
    const salaryCaps = sportEvents.map((sportEvent, index) => this.assertBudgetRulesFit(sportEvent, rules, itemAt(caps, index, 'salary cap'), itemAt(prices, index, 'prices')));
    if (salaryCaps.some((salaryCap) => salaryCap !== salaryCaps[0])) {
      this.logger.warn({ salaryCaps }, 'contest management budget rules refused for events priced against different caps');
      throw new CodedError(CONTEST_BUDGET_SALARY_CAP_MISMATCH, 'Every event in a budget contest must be priced against the same salary cap.');
    }
    return { contestType: rules.contestType, rosterSize: rules.rosterSize, countedScores: rules.countedScores };
  }

  /**
   * Tiers are event-owned data now (plans/124 §4.6) — there's no per-contest
   * custom list to validate against, only the event's own tiers. The rules are judged by the
   * choices the rules form is given (`tieredRulesProblem`, #4337), so while a tier is empty nothing is
   * checked: a contest may be set up before its field is placed, and Open refuses it until then. Every event
   * of the contest is checked from one read of their tiers and one count of who is in them (#1355).
   */
  private async assertTieredRulesFitTierCount(
    sportEventIds: readonly string[],
    rules: TierPickRules,
    coverage: ContestRoundCoverage,
    setKind: TierSetKind,
    reads: CoverageCheckReads,
  ): Promise<ReadonlyMap<string, readonly number[]>> {
    // The tiers of the set the contest will pick from (#2044, #2030), and how many each holds.
    const tierSizes = await reads.tiers.tierSizes(sportEventIds.map((sportEventId) => ({ sportEventId, coveredSlotDefinitionIds: coverage.slotDefinitionIds, setKind })));
    for (const sizes of tierSizes) assertTieredRulesFitTiers(rules, sizes);
    return new Map(sportEventIds.map((sportEventId, index) => [sportEventId, itemAt(tierSizes, index, 'tier sizes')]));
  }

  /**
   * A whole-Season tiered or budget contest picks from every team of its Season (#3075), valued in
   * the set of its first covered slot: refused, with its own code, when any Season team holds no
   * tier (or no price) there, or the set values a team that is not one of the Season's, by the one
   * answer the offerings read too (`seasonPoolValues`), so a setup is never offered where this
   * refuses it. Any other contest reads nothing here.
   */
  private async assertSeasonPoolValued(template: ContestConfigTemplate, sportEventId: string, reads: CoverageCheckReads = this.coverageReads): Promise<void> {
    if (!picksFromSeasonPool(template.coverageMode, template.typeDefinition)) return;
    const pool = await reads.tiers.seasonPoolValues([{ sportEventId, coveredSlotDefinitionIds: template.slots.map((slot) => slot.id), typeDefinition: template.typeDefinition }]).then(soleItem);
    if (pool?.valued) return;
    this.logger.warn(
      { sportEventId, templateId: template.id, contestType: template.contestType, unvaluedParticipantIds: pool?.unvaluedParticipantIds ?? [], outsideSeasonParticipantIds: pool?.outsideSeasonParticipantIds ?? [] },
      'contest management create contest refused: the first covered slot\'s set does not value exactly the Season\'s teams',
    );
    throw new CodedError(CONTEST_SEASON_TEAMS_NOT_VALUED, 'A full-tournament contest picks from every team of the Season, and the first round\'s tiers or prices are not set for exactly the Season\'s teams yet.');
  }

  /**
   * Budget rules need the event's salary cap, so the event's covered slot must have been priced,
   * and the cheapest roster of `rosterSize` active golfers must fit under it: a contest nobody could
   * submit an entry to is refused here, not discovered by its members. Returns the cap.
   */
  private assertBudgetRulesFit(
    sportEvent: ContestCreateSportEventState,
    rules: BudgetContestRules,
    salaryCap: number | null,
    prices: readonly number[],
  ): number {
    const sportEventId = sportEvent.id;
    if (salaryCap === null) {
      this.logger.warn({ sportEventId }, 'contest management budget rules refused for an unpriced event');
      throw new CodedError(CONTEST_EVENT_NOT_PRICED, "This event's golfers have no prices, so it can't run a budget contest.");
    }
    if (!canFillBudgetRoster(prices, rules.rosterSize, salaryCap)) {
      this.logger.warn({
        sportEventId,
        rosterSize: rules.rosterSize,
        salaryCap,
        pricedGolferCount: prices.length,
      }, 'contest management budget rules refused for a roster nobody could afford');
      throw new CodedError(CONTEST_BUDGET_UNFILLABLE, `No ${rules.rosterSize} golfers in this event's field fit under its $${salaryCap.toLocaleString('en-US')} salary cap. Pick a smaller roster.`);
    }
    return salaryCap;
  }
}

/**
 * The league already runs a contest of this type and preset on exactly these slots (#3460, #3468,
 * Derek 12-16): a second is refused, so two for one event are never set up by accident. Another
 * one is run in another league, with its own members.
 */
function alreadyRunningError(existing: Pick<Contest, 'name' | 'contestType'>): CodedError {
  return new CodedError(CONTEST_ALREADY_RUNNING, `This league already runs "${existing.name}", a ${formatContestTypeName(existing.contestType)} contest with this setup on the same games. To run another, set it up in a second league.`);
}

/**
 * The league runs contests of this type from other presets on exactly these slots that the
 * commissioner has not confirmed (#3468, Derek 12-16): a second preset is allowed, each contest
 * being more for the league, but only once they have been warned.
 */
function sameFormatRunningError([first]: readonly [Pick<Contest, 'name' | 'contestType'>, ...Pick<Contest, 'name' | 'contestType'>[]]): CodedError {
  return new CodedError(CONTEST_SAME_FORMAT_RUNNING, `This league already runs "${first.name}", a ${formatContestTypeName(first.contestType)} contest with another setup on the same games. Confirm to run this one beside it.`);
}

/** Nothing running on an offering's slots. */
const NOTHING_RUNNING: OfferingRunning = { existingContestId: null, sameFormatRunning: [] };

/**
 * What a league's current contests run on an offering's slots (#3460, #3468): its contest of the
 * offering's preset, and its contests of the format from other presets. The rule create and Change
 * event check by (`contestsRunningOnSlots`), so what the offering says is what the action does.
 */
function offeringRunning(contests: readonly RunningContestShape[], offering: Pick<ContestOffering, 'contestType' | 'templateId' | 'seasonSlotIds'>): OfferingRunning {
  const running = contestsRunningOnSlots(contests, offering);
  return {
    existingContestId: running.samePreset?.id ?? null,
    sameFormatRunning: running.otherPresets.map((contest) => ({ contestId: contest.id, templateId: contest.templateId })),
  };
}

/** The league's contests running on one of the offerings' slots, of any preset, each once: an event list tile's mark (#3960). */
function runningOnOfferings(contests: readonly RunningContestShape[], offerings: readonly Pick<ContestOffering, 'contestType' | 'templateId' | 'seasonSlotIds'>[]): string[] {
  return [...new Set(offerings.flatMap((offering) => {
    const running = offeringRunning(contests, offering);
    return [...(running.existingContestId === null ? [] : [running.existingContestId]), ...running.sameFormatRunning.map((contest) => contest.contestId)];
  }))];
}

/**
 * Whether a contest's rules and name may change (#117): only in Set up. Once it is open to the
 * league, members enter against these rules, so they are locked for good. The one rule the
 * configuration update applies and the managed-contest read reports as `canEditRules` (#2873);
 * squares' box limit alone is `canChangeBoxLimitOnly`.
 */
function canChangeRules(contest: { status: ContestStatus }): boolean {
  return isContestInSetUp(contest);
}

/**
 * Whether a contest past Set up may still change its box limit, and only that: an Open contest
 * entered by claiming boxes whose digits are not drawn (#711, design Q3.3). The one rule the configuration update
 * applies and the managed-contest read reports as `canChangeBoxLimit` (#2695).
 */
function canChangeBoxLimitOnly(contest: { status: ContestStatus; typeDefinition: Pick<ContestTypeDefinition, 'entryMethod'>; drawnAt?: Date }): boolean {
  return contest.typeDefinition.entryMethod === ContestEntryMethod.BOXES
    && contest.status === ContestStatus.OPEN
    && contest.drawnAt === undefined;
}

/**
 * Why Change event would be refused now, or null when it would succeed: the one rule
 * `setContestCoverage` applies and the managed-contest read reports as `canChangeCoverage` (#2634).
 */
function coverageChangeRefusal(contest: { status: ContestStatus; typeDefinition: Pick<ContestTypeDefinition, 'playedOnOneGame'> }): CoverageChangeRefusal | null {
  if (!isContestInSetUp(contest)) return CoverageChangeRefusal.NOT_SET_UP;
  if (contest.typeDefinition.playedOnOneGame) return CoverageChangeRefusal.SQUARES;
  return null;
}

function coverageLockedError(): CodedError {
  return new CodedError(CONTEST_EVENTS_LOCKED, 'This contest is no longer in Set up, so its event and starting slot can no longer change.');
}

function contestNotDraftError(): CodedError {
  return new CodedError(CONTEST_NOT_DRAFT, 'This contest is already open to the league.');
}

/** The rules of a contest that picks the same number from every tier of its set: tiered, or a Clutch Card (#2030). */
type TierPickRules = Pick<TieredContestRules, 'picksPerTier' | 'countedScores'>;

/** The choices of picks per tier each event of a contest offers (`tieredRosterChoices`), by event id. */
type TieredChoicesByEvent = ReadonlyMap<string, readonly TieredRosterChoice[]>;

/** A contest's tiers as its answer reads them (`answerTiersOf`). */
interface AnswerTiers {
  choicesByEvent: TieredChoicesByEvent;
  /** How many each tier of the set a preview picks from holds; empty where no preview reads it. */
  previewTierSizes: readonly number[];
}

/** The sets whose tier sizes a contest's picks per tier are checked against, one for each of its events; none for a contest that does not pick by tier. */
function tierSizeAsksOf(contest: ContestWithCoverage): ContestSetAsk[] {
  const choice = contestSetChoice(contest.typeDefinition, contestRoundCoverage(contest).slotDefinitionIds);
  return choice === null || contest.typeDefinition.picksBy !== LineupValue.TIER ? [] : contest.sportEventIds.map((sportEventId) => ({ sportEventId, ...choice }));
}

/** The picks per tier each ask's sizes allow, by event; `sizes` holds the asks' answers first, in their order. */
function choicesOfSizes(asks: readonly ContestSetAsk[], sizes: readonly (readonly number[])[]): TieredChoicesByEvent {
  return new Map(asks.map(({ sportEventId }, index) => [sportEventId, tieredRosterChoices(itemAt(sizes, index, 'tier sizes'))]));
}

/** The set a preview of this contest type's picks reads on the event, its own team set; none for a type whose preview reads none. */
function previewSetAsksOf(typeDefinition: ContestTypeDefinition, sportEventId: string): ContestSetAsk[] {
  return previewsFromTeamSet(typeDefinition) ? [{ sportEventId, ...OWN_TEAM_SET }] : [];
}

/** 422 CONTEST_TIER_FIELD_OUT_OF_RANGE when tiered rules do not fit tiers of these sizes (`tieredRulesProblem`). */
function assertTieredRulesFitTiers(rules: TierPickRules, tierSizes: readonly number[]): void {
  const problem = tieredRulesProblem(rules, tieredRosterChoices(tierSizes));
  if (problem === null) return;
  throw new CodedError('CONTEST_TIER_FIELD_OUT_OF_RANGE', problem.problem === 'PICKS_PER_TIER_TOO_HIGH'
      ? `picksPerTier (${rules.picksPerTier}) cannot exceed ${problem.picksPerTierMax}, the size of the event's smallest tier.`
      : `countedScores (${rules.countedScores}) cannot exceed the roster of ${problem.rosterSize} (${tierSizes.length} tier(s) × ${rules.picksPerTier} pick(s) per tier).`);
}

/**
 * A contest's rules are its own contest type's shape: tiered rules on a budget contest would
 * be read as nonsense by every engine downstream.
 */
function assertRulesMatchContestType(rules: Pick<ContestRules, 'contestType'>, contestType: ContestType): void {
  if (rules.contestType !== contestType) {
    throw new CodedError(CONTEST_RULES_CONTEST_TYPE_MISMATCH, `This contest is ${contestType}, so its rules must be ${contestType} rules, not ${rules.contestType}.`);
  }
}

/**
 * What a contest's scoring is resolved from (#2018): the settings sent, if any, and the scoring it
 * starts from: its template's at create, its own afterwards.
 */
interface ContestScoringInput {
  requested?: ContestScoringRequest;
  base: ContestScoring;
}

function buildContestManagementDetail(
  contest: {
    id: string;
    leagueId: string;
    name: string;
    contestType: ContestType;
    typeDefinition: ContestTypeDefinition;
    status: ContestManagementDetailDto['status'];
    coveredSlots: readonly GamesSlot[];
    drawnAt?: Date;
    createdAt: Date;
    updatedAt: Date;
  },
  configuration: {
    id: string;
    contestId: string;
    templateId?: string | null;
    rules: ContestRules;
    maxEntriesPerSquad?: number | null;
    scoring: ContestScoring;
    tiebreaker: ContestTiebreaker | null;
  },
  sportEvents: ContestManagementSportEventDto[],
  salaryCap: number | null,
  { openBlockedBy, previewRefusal }: ContestSetUpWaits,
  rulesLimits: ContestRulesLimits,
  { squadsYetToEnter, nobodyHasEntered }: ContestTurnout,
): ContestManagementDetailDto {
  // Every event of a contest that picks by tier has the same number of tiers (the set it picks
  // from is checked equal across them), so the first event's tiers are the contest's.
  const tierCount = sportEvents[0]?.effectiveTiers.length ?? 0;
  const { rules } = configuration;
  return {
    id: contest.id,
    leagueId: contest.leagueId,
    sportEvents,
    picksByTier: contest.typeDefinition.picksBy === LineupValue.TIER,
    ...contestTierCounts(tierCount, isPicksByTierRules(rules) ? rules.picksPerTier : null),
    rulesLimits,
    fixedEntryLimit: contest.typeDefinition.fixedEntryLimit,
    scoringBounds: contestScoringBounds(),
    byeCountsAsWin: byeCountsAsWin(contest.typeDefinition),
    salaryCap,
    games: contestGamesOf(contest.coveredSlots),
    openBlockedBy,
    previewRefusal,
    squadsYetToEnter: squadsYetToEnter.map(({ squadId, name, hasUnsubmittedEntry }) => ({ squadId, name, hasUnsubmittedEntry })),
    nobodyHasEntered,
    canEditRules: canChangeRules(contest),
    canChangeCoverage: coverageChangeRefusal(contest) === null,
    canChangeBoxLimit: canChangeBoxLimitOnly(contest),
    name: contest.name,
    status: contest.status,
    createdAt: contest.createdAt.toISOString(),
    updatedAt: contest.updatedAt.toISOString(),
    templateId: configuration.templateId ?? null,
    tiebreaker: configuration.tiebreaker,
    configuration: {
      id: configuration.id,
      contestId: configuration.contestId,
      ...withScoringOfType(configuration.rules, configuration.scoring, `Contest ${contest.id}`),
      maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null,
    },
  };
}

/**
 * A create's configuration and the scoring it sends. The template seeds both, and the request's
 * configuration replaces its rules; the request's scoring, when sent, replaces the template's
 * settings, and when not, the template's still apply (#2018), so choosing a template and adjusting
 * its rules keeps its place points.
 */
async function resolveCreateConfiguration(
  input: CreateContestRequest,
  templateRepo: Pick<ContestSetupRepository, 'findSetupById'>,
): Promise<{
  template: ContestConfigTemplate;
  configuration: ContestConfigurationRequest;
  scoring?: ContestScoringRequest;
}> {
  // Every contest is made from a template (#2014): its slots are what the contest covers.
  if (input.templateId === undefined) {
    throw new CodedError(CONTEST_CONFIGURATION_REQUIRED, 'A contest is made from a contest type: name its template.');
  }

  const template = await templateRepo.findSetupById(input.templateId);
  if (!template || !template.active) {
    throw new CodedError('CONTEST_CONFIGURATION_INVALID', 'Contest configuration template not found');
  }

  if (template.contestType !== input.contestType) {
    throw new CodedError('CONTEST_CONFIGURATION_INVALID', 'Contest configuration template does not match the requested contest type');
  }

  return {
    template,
    configuration: input.configuration ?? { ...template.rules, maxEntriesPerSquad: template.maxEntriesPerSquad },
    scoring: input.configuration?.scoring,
  };
}
