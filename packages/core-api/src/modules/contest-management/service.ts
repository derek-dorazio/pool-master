import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestConfigTemplateRepository,
  ContestConfigurationRepository,
  ContestRepository,
  ContestYearLimits,
  LeagueChampionshipYearRepository,
  ParticipantContestScoringRuleRepository,
  SportLeagueSeasonRepository,
} from '@poolmaster/shared/db';
import type { SportEventTierGroup, SportEventTierService } from '../events/sport-event-tier-service';
import type { ContestOpenedNotice } from '../notifications/contest-notices';
import type { DomainEvents } from '../domain-events';
import { ContestLifecycle } from '../contests/contest-lifecycle';
import type { CupService } from '../cups/service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type {
  ContestManagementDetailDto,
  ContestManagementSportEventDto,
  ContestConfigurationRequest,
  CreateContestRequest,
  SetContestCoverageRequest,
  ApiErrorCode,
} from '@poolmaster/shared/dto';
import {
  CONTEST_BUDGET_FIELD_OUT_OF_RANGE,
  CONTEST_BUDGET_SALARY_CAP_MISMATCH,
  CONTEST_DRAW_FIELD_OUT_OF_RANGE,
  CONTEST_BRACKET_SINGLE_EVENT,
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
  CONTEST_EVENT_ALREADY_STARTED,
  CONTEST_EVENT_GAME_UNDECIDED,
  CONTEST_EVENT_NOT_A_BRACKET,
  CONTEST_EVENT_HAS_NO_GAMES,
  CONTEST_EVENT_SPREAD_MISSING,
  CONTEST_NOT_DRAFT,
  CONTEST_RULES_CONTEST_TYPE_MISMATCH,
  CONTEST_SCORING_DEFINITION_NOT_ALLOWED,
  CONTEST_SCORING_ROUNDS_MISMATCH,
  CONTEST_SCORING_SETTINGS_REQUIRED,
  CONTEST_TYPE_NOT_ALLOWED,
  CONTEST_SPREAD_NOT_OFFERED,
  CONTEST_SQUARES_GAME_INVALID,
  CONTEST_SQUARES_ONE_ENTRY_PER_SQUAD,
  CONTEST_SQUARES_GAME_REQUIRED,
  CONTEST_SQUARES_SINGLE_EVENT,
} from '@poolmaster/shared/dto';
import type {
  BudgetContestRules,
  Contest,
  ContestConfigTemplate,
  ContestConfiguration,
  ContestRoundCoverage,
  ContestScoringSettings,
  ContestRules,
  ParticipantContestScoringRule,
  ParticipantType,
  ParticipantScoringDefinitionId,
  ScoringFamily,
  SportEventStatus,
  TieredContestRules,
  Sport,
  CupWeight,
  OneEventContestType,
  CoverableSeasonSlot,
  SquaresGameChoice,
  ContestTiebreaker,
} from '@poolmaster/shared/domain';
import {
  CONTEST_RULES_LIMITS,
  contestRoundCoverage,
  ContestCoverageProblem,
  ContestOpeningReason,
  isRosterContestType,
  resolveCoveredSeasonSlots,
  ContestStatus,
  ContestType,
  canFillBudgetRoster,
  coversOneEvent,
  eventSportDefinition,
  sportAllowsContestType,
  getTieredRosterSize,
  tieredRosterChoices,
  contestFormatForContestType,
  isContestFormatValidForEvent,
  UpsetBonusRule,
  isOverSportLeagueCap,
  PlanCap,
  survivorLivesOf,
  hasSportEventStarted,
  tiebreakerKindIsRead,
} from '@poolmaster/shared/domain';
import { toEffectiveTierDtoList } from '../../mappers/contest-management.mapper';
import { eventOpening, type EventOpeningReason } from './contest-opening';
import { ContestCutoffKind, contestCutoff, contestStartSlot, slotWaitsForFeedingGames, type ContestCutoff, type EventTiming } from '../contests/entry-window';
import { errorMessage } from '../../core/error-message';

interface CreateContestManagementContext {
  leagueId: string;
}

type LifecycleLogger = Pick<FastifyBaseLogger, 'debug' | 'info' | 'warn' | 'error' | 'fatal'>;

export interface ContestCreateSportEventState {
  id: string;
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
  /** The event's round count, which a knockout round-points table must match (#699); null when unset. */
  rounds: number | null;
  /** The slot definitions its Season slots play (#2010): a contest whose template lists every one covers all its rounds (#2014). */
  slotDefinitionIds: string[];
  /**
   * Whether every slot it plays is a knockout round's (`playsKnockoutRounds`, #2241): then its round
   * count is its knockout's. A soccer tournament's group matchdays are rounds that knockout round
   * points do not score.
   */
  playsOnlyKnockoutRounds: boolean;
  /** Its sport league's participant type and scoring family (#2001). Read through `eventSportDefinition`. */
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
}

export interface ContestCreateSportEventReader {
  findById(
    sportEventId: string,
  ): Promise<ContestCreateSportEventState | null>;
  /** The states of the events found among `sportEventIds`, read together whatever their number (#1355). */
  findByIds(sportEventIds: readonly string[]): Promise<ContestCreateSportEventState[]>;
  /** The prices of the event's active golfers, in whole dollars; unpriced golfers are left out. */
  findActiveFieldPrices(sportEventId: string): Promise<number[]>;
  /** How many games the event has to pick, cancelled games left out (#716). */
  countGames(sportEventId: string): Promise<number>;
  /**
   * How many of those games still have a team to be decided: in every round, or with
   * `openingRoundOnly` in the event's first round, as a playoff survivor pool needs (#785).
   */
  countUndecidedGames(sportEventId: string, options?: { openingRoundOnly: boolean }): Promise<number>;
  /** How many of those games have no spread yet (#720). */
  countGamesWithoutSpread(sportEventId: string): Promise<number>;
  /** Why the event's games cannot be filled in as a bracket, or null when they can (#721). */
  findBracketProblem(sportEventId: string): Promise<string | null>;
  /**
   * Whether every team of a Season slot's games on the event is known (`isSlotFieldDecided`,
   * #2015): no side of a game of it, cancelled ones left out, still waits for the game feeding it.
   */
  isSlotFieldDecided(sportEventId: string, seasonSlotId: string): Promise<boolean>;
  /** Why knockout round points cannot score the event (no knockout round, or knockout games forming no bracket nor a slate of one-off games), or null when they can (#2225, #2241). */
  findKnockoutProblem(sportEventId: string): Promise<string | null>;
  /** How many of the event's knockout rounds, by its rounds' slots, a contest of this coverage covers (#2014, #2241): known before any game is placed. */
  countCoveredRounds(sportEventId: string, coverage: ContestRoundCoverage): Promise<number>;
  /** The Games a squares contest can be played on at `now` (`squaresGameChoices`, #2050), default first. */
  findSquaresGameChoices(sportEventId: string, now: Date): Promise<SquaresGameChoice[]>;
  /** When a contest with this cutoff closes on the event (#721): at its start, or at its squares game's kickoff. */
  findCutoffTiming(sportEvent: ContestCreateSportEventState, cutoff: ContestCutoff): Promise<EventTiming>;
}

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

/** A championship year's sports leagues used, and which offered ones a new contest would put over the cap. */
export interface SportLeaguesUsed {
  sportLeagueIds: string[];
  overCapSportLeagueIds: string[];
}

export interface ContestManagementServiceDeps {
  contests: ContestRepository;
  configTemplates: ContestConfigTemplateRepository;
  configurations: ContestConfigurationRepository;
  scoringRules: ParticipantContestScoringRuleRepository;
  tiers: SportEventTierService;
  sportEventReader: ContestCreateSportEventReader;
  /** The Season slots a new contest's coverage is resolved from (#2014). */
  seasons: Pick<SportLeagueSeasonRepository, 'findCoverableSlots'>;
  /** Makes the cup a new contest counts toward, when its league has none yet (#841). */
  cups: Pick<CupService, 'ensureCup'>;
  /** The league's plan caps (#947): how many sports leagues a year its contests may use. */
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  /** The league's closed championship years (#2021): no contest is created into one. */
  championshipYears: Pick<LeagueChampionshipYearRepository, 'isClosed' | 'findClosedYears'>;
  logger?: LifecycleLogger;
  /** Tells the league a contest has opened (#845, the "New contest open" email). */
  contestOpened?: ContestOpenedNotice;
  /** What follows a contest's status change (#1949), for the contest writer opening a draft moves it through. */
  domainEvents: Pick<DomainEvents, 'collect' | 'collectEach'>;
  now?: () => Date;
}

/** What the server says when a new contest's coverage cannot be resolved (#2014), one line per problem. */
const COVERAGE_REFUSALS: Readonly<Record<ContestCoverageProblem, { message: string; code: ApiErrorCode }>> = {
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
const CUTOFF_PASSED: Readonly<Record<ContestCutoffKind, { message: string; code: ApiErrorCode }>> = {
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
const NOT_OPEN_REFUSALS: Readonly<Record<Exclude<EventOpeningReason, 'EVENT_STARTED'>, { message: string; code: ApiErrorCode }>> = {
  [ContestOpeningReason.EVENT_NOT_RELEASED]: {
    message: 'Selected sporting event is not released for contest creation yet.',
    code: 'SPORT_EVENT_NOT_RELEASED',
  },
  [ContestOpeningReason.FIELD_NOT_LOADED]: {
    message: 'Selected sporting event field has not loaded yet.',
    code: 'SPORT_EVENT_FIELD_NOT_LOADED',
  },
};

/** Why a draft does not open now (#2015): its cutoff has passed, or its first slot's teams are still to be decided. */
type ContestOpenRefusal = typeof ContestOpeningReason.EVENT_STARTED | typeof ContestOpeningReason.FIELD_NOT_DECIDED;

/** What the server says when "Open to league" is refused, one code per reason. */
const OPEN_REFUSALS: Readonly<Record<ContestOpenRefusal, { message: string; code: ApiErrorCode }>> = {
  [ContestOpeningReason.EVENT_STARTED]: {
    message: 'This contest\'s event has already started, so it can no longer be opened.',
    code: CONTEST_EVENT_ALREADY_STARTED,
  },
  [ContestOpeningReason.FIELD_NOT_DECIDED]: {
    message: 'This contest picks from its first round\'s teams, and the games deciding some of them have not finished.',
    code: 'CONTEST_FIELD_NOT_DECIDED',
  },
};

/** What the server says when a one-event contest is given more events, one line per such type. */
const ONE_EVENT_REFUSALS: Readonly<Record<OneEventContestType, { message: string; code: ApiErrorCode }>> = {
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
};

/**
 * Whether a template's setup offers a spread (#2016, plan §9c): a pick'em setup whose config is
 * scored against the spread. A league's templates say it, never its sport.
 */
function templateOffersSpread(template: Pick<ContestConfigTemplate, 'configJson'>): boolean {
  const { configJson } = template;
  return configJson.contestType === ContestType.PICK_EM && configJson.againstTheSpread;
}

/**
 * Owns a contest's configuration and setup checks (templates, coverage, year limits); every setup
 * path goes through it.
 */
export class ContestManagementService {
  private readonly contestRepo: ContestRepository;
  private readonly contestConfigTemplateRepo: ContestConfigTemplateRepository;
  private readonly contestConfigurationRepo: ContestConfigurationRepository;
  private readonly participantContestScoringRuleRepo: ParticipantContestScoringRuleRepository;
  private readonly sportEventTierService: SportEventTierService;
  private readonly sportEventReader: ContestCreateSportEventReader;
  private readonly seasons: Pick<SportLeagueSeasonRepository, 'findCoverableSlots'>;
  private readonly cups: Pick<CupService, 'ensureCup'>;
  private readonly planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>;
  private readonly championshipYears: Pick<LeagueChampionshipYearRepository, 'isClosed' | 'findClosedYears'>;
  private readonly logger: LifecycleLogger;
  private readonly contestOpened?: ContestOpenedNotice;
  /** The one writer of a contest's status (#1949). */
  private readonly contestLifecycle: ContestLifecycle;
  private readonly now: () => Date;

  constructor(deps: ContestManagementServiceDeps) {
    this.contestRepo = deps.contests;
    this.contestConfigTemplateRepo = deps.configTemplates;
    this.contestConfigurationRepo = deps.configurations;
    this.participantContestScoringRuleRepo = deps.scoringRules;
    this.sportEventTierService = deps.tiers;
    this.sportEventReader = deps.sportEventReader;
    this.seasons = deps.seasons;
    this.cups = deps.cups;
    this.planEntitlements = deps.planEntitlements;
    this.championshipYears = deps.championshipYears;
    this.logger = deps.logger ?? createNoopLogger();
    this.contestOpened = deps.contestOpened;
    this.contestLifecycle = new ContestLifecycle(deps.contests, deps.domainEvents);
    this.now = deps.now ?? (() => new Date());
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
    const sportEvents = await this.assertSportEventsContestEligible(
      input.sportEventIds,
      input.contestType,
      contestCutoff(
        resolvedConfiguration.configuration,
        input.sportEventRoundMatchGameId === undefined ? {} : { squaresGame: { sportEventRoundMatchGameId: input.sportEventRoundMatchGameId } },
      ),
    );
    const squaresGameSlotId = await this.assertSquaresGame(input, sportEvents);
    const sportEvent = this.assertOneSportLeague(sportEvents);
    // Every template is one sport league's (#1825), offered only on that league's events.
    const { template } = resolvedConfiguration;
    if (template.sportLeagueId !== sportEvent.sportLeagueId) {
      this.logger.warn({
        sportEventId: sportEvent.id,
        eventSportLeagueId: sportEvent.sportLeagueId,
        templateId: template.id,
        templateSportLeagueId: template.sportLeagueId,
      }, 'contest management create contest rejected for another league\'s template');
      throw new ContestManagementError(
        'That template is another sport league\'s preset; it is offered only for that league\'s events.',
        CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH,
      );
    }
    // A tiebreaker the contest's ranking cannot read would leave every tie shared without a word
    // (#2018). Templates are seeded by migration, so one is a data defect: refused, never copied.
    if (template.tiebreaker !== null && !tiebreakerKindIsRead(template.tiebreaker.kind, input.contestType, sportEvent.scoringFamily)) {
      this.logger.error({
        templateId: template.id,
        contestType: input.contestType,
        scoringFamily: sportEvent.scoringFamily,
        tiebreakerKind: template.tiebreaker.kind,
      }, 'contest management create contest refused a template whose tiebreaker its ranking cannot read');
      throw new Error(`Template ${template.id}'s ${template.tiebreaker.kind} tiebreaker is not read by a ${input.contestType} contest's ranking.`);
    }
    // A contest type plays one contest format (#716, #2051): pick'em is a prediction contest.
    const contestFormat = contestFormatForContestType(input.contestType);
    if (!isContestFormatValidForEvent(sportEvent.playsMatches, contestFormat)) {
      this.logger.warn({
        sportEventId: sportEvent.id,
        sport: sportEvent.sport,
        playsMatches: sportEvent.playsMatches,
        contestFormat,
      }, 'contest management create contest rejected for invalid sport contest format');
      throw new ContestManagementError(
        `Selected sporting event does not support a ${contestFormat} contest picked by ${input.contestType}.`,
        'CONTEST_FORMAT_NOT_ALLOWED',
      );
    }
    const { contestType } = input;
    assertRulesMatchContestType(resolvedConfiguration.configuration, contestType);
    this.assertOneEntryPerSquadForSquares(contestType, resolvedConfiguration.configuration.maxEntriesPerSquad);
    this.assertEventCountFitsContestType(contestType, sportEvents.length);
    const { configJson, scoring } = await this.resolveContestRules(
      sportEvents,
      resolvedConfiguration.configuration,
      () => Promise.resolve(template),
      { requested: resolvedConfiguration.scoring, kept: null },
      // The contest covers the slots its template lists (#2014).
      { slotDefinitionIds: template.slots.map((slot) => slot.id) },
    );
    // Its Season is its events' (#841, #2003, #2014): a pick'em season's January playoff weeks
    // keep the season's year, because they are in the same Season.
    this.assertOneSeason(sportEvents, sportEvent.sportLeagueSeasonId);
    const { sportLeagueSeasonId, championshipYear } = sportEvent;
    // A closed year never reopens (#2021): its championship, cups and history are final.
    if (await this.championshipYears.isClosed({ leagueId: context.leagueId, championshipYear })) {
      this.logger.warn({ leagueId: context.leagueId, championshipYear }, 'contest management create contest refused into a closed championship year');
      throw new ContestManagementError(
        `The league's ${String(championshipYear)} championship year is over, so no contest can be added to it.`,
        'CHAMPIONSHIP_YEAR_CLOSED',
        409,
      );
    }
    // A squares contest covers its game's slot (#2014): its game chooses the slot, over any starting slot sent.
    // A squares contest starts at its Game's slot, which coverage refuses unless the template lists it
    // (#2050): so the Game is always in a covered slot.
    const seasonSlotIds = await this.resolveCoverage(template, sportLeagueSeasonId, sportEvents.map((event) => event.id), squaresGameSlotId ?? input.startingSlotId);
    const limits = await this.yearLimits(context.leagueId, sportEvent.sportLeagueId);
    const created = await this.contestRepo.create({
      leagueId: context.leagueId,
      sportLeagueSeasonId,
      seasonSlotIds,
      championshipYear,
      name: input.name,
      // A new contest is the commissioner's draft (#117): only they see it, nobody can enter,
      // and its settings stay editable until they open it to the league.
      status: ContestStatus.DRAFT,
      contestType,
      squaresGameId: input.sportEventRoundMatchGameId,
    }, limits);
    if (created.status === 'sportsLeagueLimitReached') {
      this.logger.warn({ leagueId: context.leagueId, championshipYear, sportLeagueId: sportEvent.sportLeagueId, used: created.sportLeagueCount, cap: limits.sportLeaguesPerYear }, 'contest management create contest refused past the plan\'s sports leagues a year');
      throw sportsLeagueLimitError(created.sportLeaguesPerYear, championshipYear, created.sportLeagueCount, 'New contests can only be in those.');
    }
    const { contest } = created;

    // The contest gets its own scoring configuration, a copy of its template's, made by this create
    // and never shared (#2018): the service is the guard, as no key across the two tables can be.
    const configuration = await this.contestConfigurationRepo.create({
      contestId: contest.id,
      templateId: template.id,
      configJson,
      maxEntriesPerSquad: resolvedConfiguration.configuration.maxEntriesPerSquad,
    }, template.tiebreaker);

    await syncDerivedScoring(
      configuration,
      scoring,
      this.participantContestScoringRuleRepo,
    );
    await this.cups.ensureCup({ leagueId: context.leagueId, seasonYear: championshipYear, sportLeagueId: sportEvent.sportLeagueId });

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
  private async resolveContestSportEvents(contest: Contest): Promise<ContestManagementSportEventDto[]> {
    // The set the contest picks from: the first slot it covers holding one (#2044).
    const tiersByEvent = contest.contestType === ContestType.TIERED
      ? await this.sportEventTierService.getEffectiveTiersForSportEvents(contest.sportEventIds, { coveredSlotDefinitionIds: contestRoundCoverage(contest).slotDefinitionIds })
      : new Map<string, SportEventTierGroup[]>();
    return contest.sportEventIds.map((sportEventId) => ({
      sportEventId,
      effectiveTiers: toEffectiveTierDtoList(tiersByEvent.get(sportEventId) ?? []),
      tieredRosterChoices: tieredRosterChoices((tiersByEvent.get(sportEventId) ?? []).map((tier) => tier.participants.length)),
    }));
  }

  /**
   * A budget contest's salary cap (#2050): its first event's first covered slot's pricing, read
   * there and never stored on the rules. Null for any other contest, and until that slot is priced.
   */
  private async contestSalaryCap(contest: Contest): Promise<number | null> {
    const first = contest.sportEventIds.at(0);
    if (contest.contestType !== ContestType.BUDGET_PICK || first === undefined) return null;
    const caps = await this.sportEventTierService.salaryCaps([first], { coveredSlotDefinitionIds: contestRoundCoverage(contest).slotDefinitionIds });
    return caps.get(first) ?? null;
  }

  async getContest(contestId: string): Promise<ContestManagementDetailDto> {
    this.logger.debug({ contestId }, 'contest management get contest start');
    const contest = await this.contestRepo.findById(contestId);
    if (!contest) {
      this.logger.warn({ contestId }, 'contest management get contest missing contest');
      throw new ContestManagementError('Contest not found', 'CONTEST_NOT_FOUND', 404);
    }

    const configuration = await this.contestConfigurationRepo.findByContest(
      contestId,
    );
    if (!configuration) {
      this.logger.warn({ contestId }, 'contest management get contest missing configuration');
      throw new ContestManagementError('Contest configuration not found', 'CONTEST_NOT_FOUND', 404);
    }

    this.logger.info({
      contestId,
      contestType: contest.contestType,
      templateId: configuration.templateId,
    }, 'contest management get contest completed');
    return buildContestManagementDetail(
      contest,
      configuration,
      await this.resolveContestSportEvents(contest),
      await this.contestSalaryCap(contest),
      await this.openBlockedBy(contest, configuration),
    );
  }

  async updateContestConfiguration(
    contestId: string,
    input: ContestConfigurationRequest,
  ): Promise<ContestManagementDetailDto> {
    this.logger.debug({ contestId }, 'contest management update configuration start');
    const configuration = await this.contestConfigurationRepo.findByContest(
      contestId,
    );
    if (!configuration) {
      this.logger.warn({ contestId }, 'contest management update configuration missing configuration');
      throw new ContestManagementError('Contest configuration not found', 'CONTEST_NOT_FOUND', 404);
    }

    const contest = await this.contestRepo.findById(contestId);
    if (!contest) {
      this.logger.warn({ contestId }, 'contest management update configuration missing contest');
      throw new ContestManagementError('Contest not found', 'CONTEST_NOT_FOUND', 404);
    }
    // Only a draft's configuration can change (#117). Once the contest is open to the league,
    // members enter against these rules, so they are locked for good: nothing returns a contest
    // to DRAFT. The one exception is squares' box limit, which changes until the digits are drawn
    // (#711, design Q3.3): it limits claims still to come, and takes no box away.
    const squaresBoxLimitOnly = contest.contestType === ContestType.SQUARES
      && contest.status === ContestStatus.OPEN
      && contest.drawnAt === undefined;
    if (squaresBoxLimitOnly && (input.maxEntriesPerSquad ?? null) !== (configuration.maxEntriesPerSquad ?? null)) {
      this.logger.warn({ contestId }, 'contest management update configuration refused an entry limit change on an open squares contest');
      throw new ContestManagementError(
        'This contest is open to the league, so only its box limit can change, until the numbers are drawn.',
        CONTEST_CONFIGURATION_LOCKED,
        409,
      );
    }
    if (contest.status !== ContestStatus.DRAFT && !squaresBoxLimitOnly) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management update configuration refused for a contest that is not a draft');
      throw new ContestManagementError(
        'This contest is open to the league, so its settings are locked.',
        CONTEST_CONFIGURATION_LOCKED,
        409,
      );
    }
    assertRulesMatchContestType(input, contest.contestType);
    this.assertOneEntryPerSquadForSquares(contest.contestType, input.maxEntriesPerSquad);
    // A rules change that does not send scoring keeps the contest's (its points table, say).
    const { configJson, scoring } = await this.resolveContestRules(await this.findContestSportEvents(contest), input, () => this.templateOf(contestId, configuration), {
      requested: input.scoring,
      kept: currentScoring(await this.participantContestScoringRuleRepo.findByContestConfiguration(configuration.id)),
    }, contestRoundCoverage(contest));

    await this.contestConfigurationRepo.update(configuration.id, {
      configJson,
      maxEntriesPerSquad: input.maxEntriesPerSquad,
    });

    const refreshedConfiguration =
      await this.contestConfigurationRepo.findByContest(contestId);
    if (!refreshedConfiguration) {
      this.logger.error({ contestId }, 'contest management update configuration refresh missing configuration');
      throw new ContestManagementError('Contest configuration not found', 'CONTEST_NOT_FOUND', 404);
    }

    await syncDerivedScoring(
      refreshedConfiguration,
      scoring,
      this.participantContestScoringRuleRepo,
    );

    this.logger.info({
      contestId,
      contestType: contest.contestType,
    }, 'contest management update configuration completed');
    return buildContestManagementDetail(
      contest,
      refreshedConfiguration,
      await this.resolveContestSportEvents(contest),
      await this.contestSalaryCap(contest),
      await this.openBlockedBy(contest, refreshedConfiguration),
    );
  }

  /**
   * How much a contest counts toward its cup and the league championship (#841). The
   * commissioner can change it until the contest goes final: settlement writes the championship's
   * points with the weight it finds, so a final contest's weight is fixed (409 CONTEST_FINAL).
   */
  async setContestCupWeight(leagueId: string, contestId: string, cupWeight: CupWeight): Promise<ContestManagementDetailDto> {
    this.logger.debug({ leagueId, contestId, cupWeight }, 'contest management set cup weight start');
    const contest = await this.contestRepo.findById(contestId);
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management set cup weight missing contest');
      throw new ContestManagementError('Contest not found', 'CONTEST_NOT_FOUND', 404);
    }
    const changed = contest.status !== ContestStatus.COMPLETED && await this.contestRepo.setCupWeight(
      contestId,
      cupWeight,
      [ContestStatus.DRAFT, ContestStatus.OPEN, ContestStatus.ACTIVE],
    );
    if (!changed) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management set cup weight refused for a final contest');
      throw new ContestManagementError('This contest is final, so how much it counts is fixed.', 'CONTEST_FINAL', 409);
    }
    this.logger.info({ contestId, cupWeight }, 'contest management set cup weight completed');
    return this.getContest(contestId);
  }

  /**
   * "Open to league" (#117): the commissioner releases a draft contest, DRAFT → OPEN, and
   * members can enter it. There is no undo. Refused when the contest is not a draft, when its
   * event has started, or when its stored configuration no longer fits the event's tiers.
   * The field need not be ready: entries already wait on it.
   */
  async openContest(leagueId: string, contestId: string): Promise<ContestManagementDetailDto> {
    this.logger.debug({ leagueId, contestId }, 'contest management open contest start');
    const contest = await this.contestRepo.findById(contestId);
    // The route's gate proves the caller commissions `leagueId`; a contest in another league is
    // not theirs to open, and answers as missing.
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management open contest missing contest');
      throw new ContestManagementError('Contest not found', 'CONTEST_NOT_FOUND', 404);
    }
    if (contest.status !== ContestStatus.DRAFT) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management open contest refused for a contest that is not a draft');
      throw contestNotDraftError();
    }
    const configuration = await this.contestConfigurationRepo.findByContest(contestId);
    if (!configuration) {
      this.logger.warn({ contestId }, 'contest management open contest missing configuration');
      throw new ContestManagementError('Contest configuration not found', 'CONTEST_NOT_FOUND', 404);
    }

    const sportEvents = await this.findContestSportEvents(contest);
    const refusal = await this.openingRefusal(contest, sportEvents, contestCutoff(configuration.configJson, contest));
    if (refusal !== null) {
      this.logger.warn({ contestId, refusal }, 'contest management open contest refused');
      throw new ContestManagementError(OPEN_REFUSALS[refusal].message, OPEN_REFUSALS[refusal].code, 409);
    }
    // The events may have changed since the rules were saved: their tiers, or which golfers are
    // still in the field. Rules nobody could enter are refused here too.
    await this.resolveContestRules(sportEvents, ensureTypedConfiguration(configuration), () => this.templateOf(contestId, configuration), {
      kept: currentScoring(await this.participantContestScoringRuleRepo.findByContestConfiguration(configuration.id)),
    }, contestRoundCoverage(contest));

    // Compare-and-set: of two presses racing, only one moves the contest.
    const openedAt = this.now();
    const opened = await this.contestLifecycle.transition(contestId, {
      from: [ContestStatus.DRAFT],
      to: ContestStatus.OPEN,
      openedAt,
      // The entry reminder sweep works out the first reminder on its next pass (#1170).
      nextReminderAt: openedAt,
    });
    if (!opened) {
      this.logger.warn({ contestId }, 'contest management open contest lost the race to another transition');
      throw contestNotDraftError();
    }
    await this.onContestOpened(contest.id, contest.leagueId);

    return this.getContest(contestId);
  }

  /**
   * Tells the league a contest has opened (#117): the "New contest open" email to every member
   * (#845). The contest is open whatever happens to the email, so a failure is only logged.
   */
  private async onContestOpened(contestId: string, leagueId: string): Promise<void> {
    this.logger.info({ contestId, leagueId }, 'contest opened to league');
    try {
      await this.contestOpened?.contestOpened(contestId);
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
    const contest = await this.contestRepo.findById(contestId);
    if (!contest || contest.leagueId !== leagueId) {
      this.logger.warn({ leagueId, contestId }, 'contest management set coverage missing contest');
      throw new ContestManagementError('Contest not found', 'CONTEST_NOT_FOUND', 404);
    }
    if (contest.status !== ContestStatus.DRAFT) {
      this.logger.warn({ contestId, status: contest.status }, 'contest management set coverage refused outside Set up');
      throw coverageLockedError();
    }
    // A squares contest covers its game's slot, chosen with its game at create (#711): moving it
    // would leave that game on an event it no longer covers, so its event stays.
    if (contest.contestType === ContestType.SQUARES) {
      this.logger.warn({ contestId }, 'contest management set coverage refused for a squares contest');
      throw new ContestManagementError(
        'A squares contest is built on one game, so its event cannot change. Delete it and create another on the right game.',
        CONTEST_EVENTS_LOCKED,
        409,
      );
    }
    const configuration = await this.contestConfigurationRepo.findByContest(contestId);
    if (!configuration) {
      this.logger.warn({ contestId }, 'contest management set coverage missing configuration');
      throw new ContestManagementError('Contest configuration not found', 'CONTEST_NOT_FOUND', 404);
    }
    const template = await this.templateOf(contestId, configuration);

    const requestedIds = [...new Set(input.sportEventIds)];
    const sportEvents = await this.assertSportEventsContestEligible(
      requestedIds,
      contest.contestType,
      contestCutoff(configuration.configJson, contest),
    );
    // Every template is one sport league's (#1825), so the contest's league is its template's:
    // the new events keep to it.
    const sportEvent = this.assertOneSportLeague(sportEvents);
    if (sportEvent.sportLeagueId !== template.sportLeagueId) {
      this.logger.warn({ contestId, sportEventId: sportEvent.id, eventSportLeagueId: sportEvent.sportLeagueId, templateSportLeagueId: template.sportLeagueId }, 'contest management set coverage refused another league\'s event');
      throw new ContestManagementError('Every event in a contest comes from the same sport league.', CONTEST_EVENTS_LEAGUE_MISMATCH);
    }
    this.assertEventCountFitsContestType(contest.contestType, sportEvents.length);
    // A contest's Season is fixed at creation (#2014): its events change only inside it.
    const otherSeason = sportEvents.find((sportEvent) => sportEvent.sportLeagueSeasonId !== contest.sportLeagueSeasonId);
    if (otherSeason) {
      this.logger.warn({ contestId, sportEventId: otherSeason.id, sportLeagueSeasonId: contest.sportLeagueSeasonId, eventSportLeagueSeasonId: otherSeason.sportLeagueSeasonId }, 'contest management set coverage refused an event of another season');
      throw new ContestManagementError(
        `This contest is in the ${contest.championshipYear} season, so its events must be too.`,
        CONTEST_EVENTS_SEASON_MISMATCH,
      );
    }
    const seasonSlotIds = this.coveredSlotsOrRefuse(
      template,
      await this.coverableSlots(template, contest.sportLeagueSeasonId),
      requestedIds,
      input.startingSlotId,
    );
    // The rules are checked against the new events as at create: a budget contest's roster must
    // fit under the new event's cap, which it reads from that event's slot and never stores (#2050).
    await this.resolveContestRules(sportEvents, ensureTypedConfiguration(configuration), () => Promise.resolve(template), {
      kept: currentScoring(await this.participantContestScoringRuleRepo.findByContestConfiguration(configuration.id)),
    }, { slotDefinitionIds: template.slots.map((slot) => slot.id) });

    // The write checks Set up again under the contest row lock, which opening's guarded status
    // write waits on, so a contest opened since it was read keeps its coverage. A contest in Set up has no
    // reminders to move: opening it sets them (#1170).
    if (!await this.contestRepo.replaceCoveredSlots(contestId, seasonSlotIds, [ContestStatus.DRAFT])) {
      this.logger.warn({ contestId }, 'contest management set coverage refused: the contest opened meanwhile');
      throw coverageLockedError();
    }
    this.logger.info({
      contestId,
      sportEventIds: requestedIds,
      startingSlotId: input.startingSlotId,
      coveredSlotCount: seasonSlotIds.length,
    }, 'contest management set coverage completed');
    return this.getContest(contestId);
  }

  /**
   * The Season slots a new contest covers (#2014), resolved once by `resolveCoveredSeasonSlots`
   * from its template and the chosen events; a problem is refused with 422.
   */
  private async resolveCoverage(
    template: ContestConfigTemplate,
    sportLeagueSeasonId: string,
    sportEventIds: readonly string[],
    startingSlotId: string | undefined,
  ): Promise<string[]> {
    return this.coveredSlotsOrRefuse(template, await this.coverableSlots(template, sportLeagueSeasonId), sportEventIds, startingSlotId);
  }

  /** The Season's slots playing the template's listed definitions, placed by the template's slot. */
  private async coverableSlots(template: ContestConfigTemplate, sportLeagueSeasonId: string): Promise<CoverableSeasonSlot[]> {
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
      throw new ContestManagementError(refusal.message, refusal.code);
    }
    return resolved.seasonSlotIds;
  }

  /** Every event of a contest is in its one Season (#2014), which the contest is created in. */
  private assertOneSeason(sportEvents: readonly ContestCreateSportEventState[], sportLeagueSeasonId: string): void {
    const otherSeason = sportEvents.find((sportEvent) => sportEvent.sportLeagueSeasonId !== sportLeagueSeasonId);
    if (otherSeason) {
      this.logger.warn({ sportEventId: otherSeason.id, sportLeagueSeasonId, eventSportLeagueSeasonId: otherSeason.sportLeagueSeasonId }, 'contest management create contest refused events of two seasons');
      throw new ContestManagementError('Every event of a contest must be in one season.', CONTEST_EVENTS_SEASON_MISMATCH);
    }
  }

  /** The contest's events in its sequence order, read together (#1355); each must still exist. */
  private async findContestSportEvents(contest: Contest): Promise<ContestCreateSportEventState[]> {
    const byId = new Map((await this.sportEventReader.findByIds(contest.sportEventIds)).map((sportEvent) => [sportEvent.id, sportEvent]));
    return contest.sportEventIds.map((sportEventId) => {
      const sportEvent = byId.get(sportEventId);
      if (!sportEvent) {
        this.logger.warn({ contestId: contest.id, sportEventId }, 'contest management contest event missing');
        throw new ContestManagementError(
          'Selected sporting event was not found.',
          'SPORT_EVENT_NOT_FOUND',
          404,
        );
      }
      return sportEvent;
    });
  }

  /**
   * Refuses opening a contest past its cutoff on any of its events: the event's start, or a
   * squares contest's game's kickoff.
   */
  /**
   * Why "Open to league" would be refused for this draft now, or null when it would open (#2015):
   * one rule for the Open action and for the manage page's readiness, so the page never offers an
   * Open the server refuses. EVENT_STARTED: the contest's cutoff on one of its events has passed.
   * FIELD_NOT_DECIDED: a contest picking from the field starts at a slot with a team the games
   * feeding it have still to decide; its field is that slot's teams. Its covered slots are in play
   * order, so the first is where it starts.
   */
  private async openingRefusal(
    contest: Pick<Contest, 'id' | 'contestType' | 'coveredSlots'>,
    sportEvents: readonly ContestCreateSportEventState[],
    cutoff: ContestCutoff,
  ): Promise<ContestOpenRefusal | null> {
    const timings = await Promise.all(sportEvents.map((sportEvent) => this.sportEventReader.findCutoffTiming(sportEvent, cutoff)));
    if (timings.some((timing) => hasSportEventStarted(timing, this.now()))) return ContestOpeningReason.EVENT_STARTED;
    // The contest's first event is its first covered slot's (they are ordered by event start); its
    // start slot on that event is the one the event plays first.
    const sportEvent = sportEvents.find((each) => each.id === contest.coveredSlots.at(0)?.sportEventId);
    const firstSlot = sportEvent === undefined ? undefined : contestStartSlot(contest.coveredSlots, sportEvent);
    if (!isRosterContestType(contest.contestType) || firstSlot === undefined || sportEvent === undefined
      || !slotWaitsForFeedingGames(sportEvent, firstSlot.slotDefinitionId)) return null;
    return await this.sportEventReader.isSlotFieldDecided(sportEvent.id, firstSlot.seasonSlotId) ? null : ContestOpeningReason.FIELD_NOT_DECIDED;
  }

  /**
   * A draft's `openBlockedBy`: what holds Open back now; null for a contest past its draft. It reads
   * the contest's events as Open does (`findContestSportEvents`), so an event gone is the same 404
   * here as there, never a check quietly skipped (#2302).
   */
  private async openBlockedBy(contest: Contest, configuration: { configJson?: ContestRules }): Promise<ContestOpenRefusal | null> {
    if (contest.status !== ContestStatus.DRAFT) return null;
    return this.openingRefusal(contest, await this.findContestSportEvents(contest), contestCutoff(configuration.configJson, contest));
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
      throw new ContestManagementError('Choose at least one event for the contest.', 'SPORT_EVENT_NOT_FOUND', 404);
    }
    const other = sportEvents.find((sportEvent) => sportEvent.sportLeagueId !== first.sportLeagueId);
    if (other) {
      this.logger.warn({
        sportEventId: other.id,
        sportLeagueId: other.sportLeagueId,
        contestSportLeagueId: first.sportLeagueId,
      }, 'contest management events refused for mixing sport leagues');
      throw new ContestManagementError(
        'Every event in a contest must be from the same sport league.',
        CONTEST_EVENTS_LEAGUE_MISMATCH,
      );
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
   * (`squaresGameChoices`), the rule Create contest lists them by. Answers the Season slot the
   * Game is played in, which the contest's coverage starts at, so the Game is in a covered slot.
   */
  private async assertSquaresGame(input: CreateContestRequest, sportEvents: readonly ContestCreateSportEventState[]): Promise<string | undefined> {
    const gameId = input.sportEventRoundMatchGameId;
    if (input.contestType !== ContestType.SQUARES) {
      if (gameId !== undefined) {
        this.logger.warn({ contestType: input.contestType, sportEventRoundMatchGameId: gameId }, 'contest management create refused a game for a contest that is not squares');
        throw new ContestManagementError('Only a squares contest is played on one game.', CONTEST_SQUARES_GAME_INVALID);
      }
      return undefined;
    }
    if (gameId === undefined) {
      this.logger.warn({ sportEventIds: input.sportEventIds }, 'contest management create refused a squares contest without its game');
      throw new ContestManagementError('Choose the game the squares contest is played on.', CONTEST_SQUARES_GAME_REQUIRED);
    }
    const now = this.now();
    const choices = (await Promise.all(sportEvents.map((sportEvent) => this.sportEventReader.findSquaresGameChoices(sportEvent.id, now)))).flat();
    const choice = choices.find(({ game }) => game.id === gameId);
    if (choice === undefined) {
      this.logger.warn({ sportEventIds: input.sportEventIds, sportEventRoundMatchGameId: gameId, choiceCount: choices.length }, 'contest management create refused a squares game that is not one of the event\'s squares game choices');
      throw new ContestManagementError(
        'A squares contest can\'t be played on that game: choose one of the event\'s games still to kick off.',
        CONTEST_SQUARES_GAME_INVALID,
      );
    }
    return choice.match.slot.seasonSlotId;
  }


  /**
   * The sports leagues the league's contests use in one championship year (#947), for Create
   * contest's counter, and which of the `offered` sports leagues a new contest that year would put
   * over the plan's cap, so a page locks an offering on the API's answer.
   */
  async listSportLeaguesUsed(leagueId: string, championshipYear: number, offered: readonly string[] = []): Promise<SportLeaguesUsed> {
    this.logger.debug({ leagueId, championshipYear, offeredCount: offered.length }, 'contest management list sports leagues used start');
    const [sportLeagueIds, { caps }] = await Promise.all([
      this.contestRepo.findSportLeagueIdsByYear(leagueId, championshipYear),
      offered.length === 0 ? Promise.resolve({ caps: null }) : this.planEntitlements.forLeague(leagueId),
    ]);
    const cap = caps?.[PlanCap.SPORTS_LEAGUES_PER_YEAR] ?? null;
    return {
      sportLeagueIds,
      overCapSportLeagueIds: [...new Set(offered)].filter((sportLeagueId) => isOverSportLeagueCap(sportLeagueIds, cap, sportLeagueId)),
    };
  }

  /**
   * The sports leagues the league's contests use in each championship year not yet closed (#947,
   * #2021), oldest first: what the commissioner Plan page counts against the cap. A year that has
   * closed takes no new contest, so it no longer counts.
   */
  async listOpenYearSportLeagues(leagueId: string): Promise<{ championshipYear: number; sportLeagueIds: string[] }[]> {
    const [byYear, closed] = await Promise.all([
      this.contestRepo.findSportLeagueIdsOfEveryYear(leagueId),
      this.championshipYears.findClosedYears(leagueId),
    ]);
    const closedYears = new Set(closed.map((year) => year.championshipYear));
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

  /**
   * A squares contest takes one entry per squad (#711, design Q3.3): the box limit is per entry, so
   * a second entry would double a squad's boxes. Any other entry limit, or none, is refused.
   */
  private assertOneEntryPerSquadForSquares(contestType: ContestType, maxEntriesPerSquad: number | null | undefined): void {
    if (contestType !== ContestType.SQUARES || maxEntriesPerSquad === 1) return;
    this.logger.warn({ contestType, maxEntriesPerSquad }, 'contest management refused a squares contest that allows more than one entry per squad');
    throw new ContestManagementError(
      'A squares contest takes one entry per squad.',
      CONTEST_SQUARES_ONE_ENTRY_PER_SQUAD,
    );
  }

  /**
   * A random draw deals one event's field (#601), so its contest covers exactly one (#713); so does
   * a bracket, which is one knockout picked to its final (#721), and squares, played on one of its
   * event's games (#711).
   */
  private assertEventCountFitsContestType(contestType: ContestType, eventCount: number): void {
    if (!coversOneEvent(contestType) || eventCount <= 1) {
      return;
    }
    const refusal = ONE_EVENT_REFUSALS[contestType];
    this.logger.warn({ contestType, eventCount }, 'contest management events refused: this contest type covers one event');
    throw new ContestManagementError(refusal.message, refusal.code);
  }

  private async assertSportEventsContestEligible(
    sportEventIds: readonly string[],
    contestType: ContestType,
    cutoff: ContestCutoff,
  ): Promise<ContestCreateSportEventState[]> {
    const eligible: ContestCreateSportEventState[] = [];
    for (const sportEventId of new Set(sportEventIds)) {
      eligible.push(await this.assertSportEventContestEligible(sportEventId, contestType, cutoff));
    }
    return eligible;
  }

  /**
   * Whether a contest of this contest type can be built on the event, by the one opening rule
   * (`eventOpening`, #1932) that the event list and event pages read: a reason it does not open is
   * refused with that reason's code (`NOT_OPEN_REFUSALS`). Then its own cutoff must still be ahead:
   * the event's start, or a squares contest's game's kickoff, which closes later than the event's.
   */
  private async assertSportEventContestEligible(
    sportEventId: string,
    contestType: ContestType,
    cutoff: ContestCutoff,
  ): Promise<ContestCreateSportEventState> {
    const sportEvent = await this.sportEventReader.findById(sportEventId);
    if (!sportEvent) {
      this.logger.warn({ sportEventId }, 'contest management create contest missing sport event');
      throw new ContestManagementError(
        'Selected sporting event was not found.',
        'SPORT_EVENT_NOT_FOUND',
        404,
      );
    }

    const { reason } = eventOpening(sportEvent, contestType, this.now());
    if (reason !== null) {
      this.logger.warn({
        sportEventId,
        status: sportEvent.status,
        participantCount: sportEvent.participantCount,
        contestType,
        reason,
      }, 'contest management create contest rejected: the event does not open to it');
      // The event under way is past every cutoff but squares', which a knockout under way still opens to.
      const refusal = reason === ContestOpeningReason.EVENT_STARTED ? CUTOFF_PASSED[cutoff.kind] : NOT_OPEN_REFUSALS[reason];
      throw new ContestManagementError(refusal.message, refusal.code);
    }

    const timing = await this.sportEventReader.findCutoffTiming(sportEvent, cutoff);
    if (hasSportEventStarted(timing, this.now())) {
      this.logger.warn({
        sportEventId,
        status: sportEvent.status,
        cutoff: cutoff.kind,
        cutoffAt: timing.startDate?.toISOString() ?? null,
      }, 'contest management create contest rejected for a sport event past the contest cutoff');
      throw new ContestManagementError(CUTOFF_PASSED[cutoff.kind].message, CUTOFF_PASSED[cutoff.kind].code);
    }

    return sportEvent;
  }

  /**
   * The rules a contest stores, checked against its event (#93) and its sport's definition
   * (#602): one arm per contest type. Create, rules changes and opening all come through
   * here, so each holds the same rules. Also answers how the contest is scored
   * (`resolveContestScoring`).
   */
  /** The template a contest's configuration was made from: its slots, and whether its setup offers a spread. */
  private async templateOf(contestId: string, configuration: Pick<ContestConfiguration, 'templateId'>): Promise<ContestConfigTemplate> {
    const template = await this.contestConfigTemplateRepo.findById(configuration.templateId);
    if (!template) {
      this.logger.error({ contestId, templateId: configuration.templateId }, 'contest management configuration template missing');
      throw new ContestManagementError('Contest configuration template not found', 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND', 404);
    }
    return template;
  }

  private async resolveContestRules(
    sportEvents: readonly ContestCreateSportEventState[],
    rules: ContestRules,
    /**
     * The template the contest is made from: whether its setup offers a spread is its config
     * (#2016). Read only for a pool against the spread, so the other contests pay no read for it.
     */
    template: () => Promise<Pick<ContestConfigTemplate, 'configJson'>>,
    scoringInput: ContestScoringInput,
    coverage: ContestRoundCoverage,
  ): Promise<{ configJson: ContestRules; scoring: ContestScoringSettings }> {
    // One sport league, so one sport: the first event answers the sport's questions, and every
    // event is checked where the events can differ (tiers, prices, rounds).
    const sportEvent = this.assertOneSportLeague(sportEvents);
    const definition = eventSportDefinition(sportEvent);
    if (!sportAllowsContestType(definition, rules.contestType)) {
      this.logger.warn({
        sportEventId: sportEvent.id,
        sport: sportEvent.sport,
        contestType: rules.contestType,
      }, 'contest management rules refused for a contest type the sport does not offer');
      throw new ContestManagementError(
        `A ${sportEvent.sport} contest can't use ${rules.contestType} selection.`,
        CONTEST_TYPE_NOT_ALLOWED,
      );
    }
    if (rules.contestType === ContestType.PICK_EM) {
      // A pool is scored against the spread only where its template's setup offers it (#792, #2016):
      // the league's templates say which setups have a spread, never the sport.
      if (rules.againstTheSpread && !templateOffersSpread(await template())) {
        this.logger.warn({ sportEventId: sportEvent.id, sport: sportEvent.sport }, 'contest management rules refused against-the-spread picks on a template that offers no spread');
        throw new ContestManagementError(
          'This contest setup isn\'t scored against the spread.',
          CONTEST_SPREAD_NOT_OFFERED,
        );
      }
      // A pick'em entry picks the winner of each game, so every event must have games (#716).
      for (const each of sportEvents) {
        await this.assertEventHasGames(each.id);
        await this.assertEventGamesDecided(each.id);
        // Picks against the spread need every game's spread before the week joins the contest (#720).
        if (rules.againstTheSpread) {
          await this.assertEventGamesSpread(each.id);
        }
      }
      return {
        configJson: { contestType: rules.contestType, mode: rules.mode, againstTheSpread: rules.againstTheSpread },
        scoring: this.resolvePickEmScoring(sportEvent, scoringInput),
      };
    }
    if (rules.contestType === ContestType.SURVIVOR) {
      // A survivor entry picks one team a week to win its game (#719): every week needs its games,
      // with both teams known. A playoff's rounds are each a week (#785), so only its first round's
      // teams must be known: the later rounds' come from the results. No pick earns points: the
      // leaderboard and settlement count weeks survived. The rule is still stored because every
      // contest carries one (a configuration's scoring is required), so a survivor contest keeps
      // pick'em's one-point default.
      for (const each of sportEvents) {
        await this.assertEventHasGames(each.id);
        await this.assertEventGamesDecided(each.id, { openingRoundOnly: true });
      }
      return {
        configJson: { contestType: rules.contestType, reuseTeamsOnceAllUsed: rules.reuseTeamsOnceAllUsed ?? true, lives: survivorLivesOf(rules) },
        scoring: this.resolvePickEmScoring(sportEvent, scoringInput),
      };
    }
    if (rules.contestType === ContestType.SQUARES) {
      // A squares box wins by the game's score, not by a pick (#711): no scoring definition applies.
      // Every contest still stores a rule, so squares keeps pick'em's one-point default, as survivor does.
      return {
        configJson: { contestType: rules.contestType, maxSquaresPerEntry: rules.maxSquaresPerEntry },
        scoring: this.resolvePickEmScoring(sportEvent, scoringInput),
      };
    }
    const scoring = this.resolveContestScoring(sportEvent, scoringInput);
    for (const each of sportEvents) {
      // Knockout round points score how far a team went (#715): a regular-season week plays no
      // knockout round, so there is no round to reach. Checked before the round values, which a
      // week, with no knockout round to give one to, could never match. A bracket makes the same
      // check below, in its own words, since its entry picks every game.
      if (scoring.participantScoringDefinitionId === 'KNOCKOUT_ROUND_POINTS' && rules.contestType !== ContestType.BRACKET) {
        await this.assertEventIsKnockout(each.id);
      }
      await this.assertScoringFitsEvent(each, scoring, coverage);
    }
    switch (rules.contestType) {
      case ContestType.TIERED:
        await this.assertTieredRulesFitTierCount(sportEvents.map((each) => each.id), rules, coverage);
        return {
          configJson: {
            contestType: rules.contestType,
            picksPerTier: rules.picksPerTier,
            countedScores: rules.countedScores,
          },
          scoring,
        };
      case ContestType.BUDGET_PICK:
        return {
          configJson: await this.resolveBudgetRulesForEvents(sportEvents, rules, coverage),
          scoring,
        };
      case ContestType.RANDOM_DRAW:
        // The field is checked against the entries when the draw runs (#601): until then nobody
        // knows how many entries it must deal to.
        if (rules.countedScores > rules.picksPerEntry) {
          throw new ContestManagementError(
            `countedScores (${rules.countedScores}) cannot exceed the ${rules.picksPerEntry} the draw deals each entry.`,
            CONTEST_DRAW_FIELD_OUT_OF_RANGE,
          );
        }
        return {
          configJson: {
            contestType: rules.contestType,
            picksPerEntry: rules.picksPerEntry,
            countedScores: rules.countedScores,
          },
          scoring,
        };
      case ContestType.BRACKET:
        // A bracket entry picks every game to the final, so the games must fill in as a bracket (#721).
        for (const each of sportEvents) {
          await this.assertEventIsBracket(each.id);
        }
        return {
          configJson: { contestType: rules.contestType },
          scoring,
        };
    }
  }

  private async assertEventIsBracket(sportEventId: string): Promise<void> {
    const problem = await this.sportEventReader.findBracketProblem(sportEventId);
    if (problem === null) {
      return;
    }
    this.logger.warn({ sportEventId, problem }, 'contest management rules refused a bracket event whose games do not fill in as a bracket');
    throw new ContestManagementError(
      `A bracket contest's event must be a knockout every game of which can be picked: ${problem}.`,
      CONTEST_EVENT_NOT_A_BRACKET,
    );
  }

  private async assertEventIsKnockout(sportEventId: string): Promise<void> {
    const problem = await this.sportEventReader.findKnockoutProblem(sportEventId);
    if (problem === null) {
      return;
    }
    this.logger.warn({ sportEventId, problem }, 'contest management scoring refused knockout round points on an event whose games form no bracket');
    throw new ContestManagementError(
      `Knockout round points score a knockout, but this event's games do not form one: ${problem}.`,
      CONTEST_EVENT_NOT_A_BRACKET,
    );
  }

  private async assertEventHasGames(sportEventId: string): Promise<void> {
    if (await this.sportEventReader.countGames(sportEventId) > 0) {
      return;
    }
    this.logger.warn({ sportEventId }, 'contest management rules refused a pick\'em event with no games');
    throw new ContestManagementError(
      'A pick\'em contest\'s events must each have games to pick.',
      CONTEST_EVENT_HAS_NO_GAMES,
    );
  }

  /** A pick names one of a game's two teams, so a week with a team still to be decided could never be submitted. */
  private async assertEventGamesDecided(sportEventId: string, options?: { openingRoundOnly: boolean }): Promise<void> {
    const undecided = await this.sportEventReader.countUndecidedGames(sportEventId, options);
    if (undecided === 0) {
      return;
    }
    this.logger.warn({ sportEventId, undecided }, 'contest management rules refused a pick\'em event with an undecided game');
    throw new ContestManagementError(
      'A pick\'em contest\'s events must have both teams of every game decided.',
      CONTEST_EVENT_GAME_UNDECIDED,
    );
  }

  private async assertEventGamesSpread(sportEventId: string): Promise<void> {
    const unspread = await this.sportEventReader.countGamesWithoutSpread(sportEventId);
    if (unspread === 0) {
      return;
    }
    this.logger.warn({ sportEventId, unspread }, 'contest management rules refused against-the-spread picks on a released event with a game missing its spread');
    throw new ContestManagementError(
      'Every game of a released week needs its spread before a contest can score it against the spread.',
      CONTEST_EVENT_SPREAD_MISSING,
    );
  }

  /**
   * How a contest is scored: the scoring definition and settings it was sent (or its template
   * presets), else the ones it already has. The definition must be one the event's sport offers
   * (422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED). The server picks no settings for any definition
   * (#2255): a points table, a knockout table or golf's unplayed-round score is the commissioner's
   * choice or the template's preset, so a contest with none is refused (422
   * CONTEST_SCORING_SETTINGS_REQUIRED). The settings themselves were parsed by their definition's
   * schema on the way in, so they are valid settings of that definition.
   */
  private resolveContestScoring(
    sportEvent: ContestCreateSportEventState,
    { requested, kept }: ContestScoringInput,
  ): ContestScoringSettings {
    const definition = eventSportDefinition(sportEvent);
    const offered = (id: ParticipantScoringDefinitionId) => definition.scoringDefinitions.includes(id);
    if (requested) {
      if (!offered(requested.participantScoringDefinitionId)) {
        this.logger.warn({
          sportEventId: sportEvent.id,
          sport: sportEvent.sport,
          participantScoringDefinitionId: requested.participantScoringDefinitionId,
        }, 'contest management scoring refused for a definition the sport does not offer');
        throw new ContestManagementError(
          `A ${sportEvent.sport} contest can't be scored by ${requested.participantScoringDefinitionId}.`,
          CONTEST_SCORING_DEFINITION_NOT_ALLOWED,
        );
      }
      return requested;
    }
    if (kept && offered(kept.participantScoringDefinitionId)) {
      return kept;
    }
    this.logger.warn({
      sportEventId: sportEvent.id,
      sport: sportEvent.sport,
      participantScoringDefinitions: definition.scoringDefinitions,
    }, 'contest management scoring refused: no scoring settings were sent and the contest has none');
    throw new ContestManagementError(
      `A ${sportEvent.sport} contest needs its scoring settings: send scoring, or create the contest from a template.`,
      CONTEST_SCORING_SETTINGS_REQUIRED,
    );
  }

  /**
   * A pick'em contest's stored scoring rule. A pick'em pool scores by its mode (#717): a correct
   * pick is worth a point, or its confidence value, whatever rule the contest carries, so the
   * commissioner sets no scoring table and the rule is never checked against a week's rounds. Every
   * contest stores a rule: one sent is held to the definitions the sport offers, like any contest's
   * (`resolveContestScoring`); one the contest already has is kept; otherwise the rule says what
   * straight up scores, one point.
   */
  private resolvePickEmScoring(sportEvent: ContestCreateSportEventState, scoringInput: ContestScoringInput): ContestScoringSettings {
    if (scoringInput.requested) {
      return this.resolveContestScoring(sportEvent, { requested: scoringInput.requested });
    }
    return scoringInput.kept ?? {
      participantScoringDefinitionId: 'KNOCKOUT_ROUND_POINTS',
      config: { roundValues: [1], upsetBonus: { rule: UpsetBonusRule.NONE } },
    };
  }

  /**
   * Settings that must agree with the event (#699, design Q3.3): a knockout round-points table has
   * one value per round the contest covers (#2014), so a short table never quietly scores a late
   * round as 0 (422 CONTEST_SCORING_ROUNDS_MISMATCH). A contest covering every round of the event
   * gives one per round of it; one whose template leaves the play-in out, one per round after it.
   * The other definitions' settings fit any event.
   */
  private async assertScoringFitsEvent(sportEvent: ContestCreateSportEventState, scoring: ContestScoringSettings, coverage: ContestRoundCoverage): Promise<void> {
    switch (scoring.participantScoringDefinitionId) {
      case 'GOLF_RELATIVE_TO_PAR_TOTAL':
      case 'FINISH_POSITION_POINTS':
        return;
      case 'KNOCKOUT_ROUND_POINTS': {
        const valueCount = scoring.config.roundValues.length;
        // A contest covering every slot of an event played in knockout rounds only covers all its
        // rounds; one whose template leaves a slot out (a play-in), or an event with group
        // matchdays (#2241), reads which knockout rounds its rounds' slots cover.
        const listed = coverage.slotDefinitionIds;
        const coversAll = sportEvent.slotDefinitionIds.every((id) => listed.includes(id));
        const rounds = coversAll && sportEvent.playsOnlyKnockoutRounds
          ? sportEvent.rounds
          : await this.sportEventReader.countCoveredRounds(sportEvent.id, coverage);
        if (valueCount === rounds) {
          return;
        }
        this.logger.warn({
          sportEventId: sportEvent.id,
          rounds,
          roundValues: valueCount,
        }, 'contest management scoring refused: the round values do not match the rounds the contest covers');
        throw new ContestManagementError(
          `The round values give ${valueCount} round(s), but the event has ${rounds ?? 'no'} rounds the contest covers: give one value per round.`,
          CONTEST_SCORING_ROUNDS_MISMATCH,
        );
      }
    }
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
  ): Promise<BudgetContestRules> {
    const caps = await this.sportEventTierService.salaryCaps(sportEvents.map(({ id }) => id), { coveredSlotDefinitionIds: coverage.slotDefinitionIds });
    const salaryCaps: number[] = [];
    for (const sportEvent of sportEvents) {
      salaryCaps.push(await this.assertBudgetRulesFit(sportEvent, rules, caps.get(sportEvent.id) ?? null));
    }
    if (salaryCaps.some((salaryCap) => salaryCap !== salaryCaps[0])) {
      this.logger.warn({ salaryCaps }, 'contest management budget rules refused for events priced against different caps');
      throw new ContestManagementError(
        'Every event in a budget contest must be priced against the same salary cap.',
        CONTEST_BUDGET_SALARY_CAP_MISMATCH,
        409,
      );
    }
    return { contestType: rules.contestType, rosterSize: rules.rosterSize, countedScores: rules.countedScores };
  }

  /**
   * Tiers are event-owned data now (plans/124 §4.6) — there's no per-contest
   * custom list to validate against, only the event's own tier count. Skips validation when the event has no tiers yet (e.g. a legacy
   * event never run through admin tier setup) — same "nothing to validate
   * against" behavior the old participantCount-based check had. Picks per tier stop at the
   * smallest tier's size (#2107, `tieredRosterChoices`), once every tier holds someone. Every event
   * of the contest is checked from one read of their tiers and one count of who is in them (#1355).
   */
  private async assertTieredRulesFitTierCount(
    sportEventIds: readonly string[],
    rules: TieredContestRules,
    coverage: ContestRoundCoverage,
  ): Promise<void> {
    // The tiers of the set the contest will pick from (#2044), and how many each holds.
    const tierSizes = await this.sportEventTierService.tierSizes(sportEventIds, { coveredSlotDefinitionIds: coverage.slotDefinitionIds });
    for (const sizes of tierSizes.values()) {
      if (sizes.length > 0) {
        assertPicksPerTierFitTiers(rules, sizes);
        assertCountedScoresFitRoster(rules, sizes.length);
      }
    }
  }

  /**
   * Budget rules need the event's salary cap, so the event's covered slot must have been priced,
   * and the cheapest roster of `rosterSize` active golfers must fit under it: a contest nobody could
   * submit an entry to is refused here, not discovered by its members. Returns the cap.
   */
  private async assertBudgetRulesFit(
    sportEvent: ContestCreateSportEventState,
    rules: BudgetContestRules,
    salaryCap: number | null,
  ): Promise<number> {
    const sportEventId = sportEvent.id;
    if (rules.countedScores > rules.rosterSize) {
      throw new ContestManagementError(
        `countedScores (${rules.countedScores}) cannot exceed the roster of ${rules.rosterSize}.`,
        CONTEST_BUDGET_FIELD_OUT_OF_RANGE,
      );
    }
    if (salaryCap === null) {
      this.logger.warn({ sportEventId }, 'contest management budget rules refused for an unpriced event');
      throw new ContestManagementError(
        "This event's golfers have no prices, so it can't run a budget contest.",
        CONTEST_EVENT_NOT_PRICED,
        409,
      );
    }
    const prices = await this.sportEventReader.findActiveFieldPrices(sportEventId);
    if (!canFillBudgetRoster(prices, rules.rosterSize, salaryCap)) {
      this.logger.warn({
        sportEventId,
        rosterSize: rules.rosterSize,
        salaryCap,
        pricedGolferCount: prices.length,
      }, 'contest management budget rules refused for a roster nobody could afford');
      throw new ContestManagementError(
        `No ${rules.rosterSize} golfers in this event's field fit under its $${salaryCap.toLocaleString('en-US')} salary cap. Pick a smaller roster.`,
        CONTEST_BUDGET_UNFILLABLE,
        409,
      );
    }
    return salaryCap;
  }
}

/** A season without room for the contest's sports league (#947); `outcome` says what is refused. */
function sportsLeagueLimitError(cap: number, championshipYear: number, used: number, outcome: string): ContestManagementError {
  return new ContestManagementError(
    `This league's plan allows ${cap} ${cap === 1 ? 'sports league' : 'sports leagues'} a year, and ${championshipYear} already has contests in ${used}. ${outcome}`,
    'PLAN_SPORTS_LEAGUE_LIMIT_REACHED',
    409,
  );
}

function coverageLockedError(): ContestManagementError {
  return new ContestManagementError(
    'This contest is no longer in Set up, so its event and starting slot can no longer change.',
    CONTEST_EVENTS_LOCKED,
    409,
  );
}

function contestNotDraftError(): ContestManagementError {
  return new ContestManagementError(
    'This contest is already open to the league.',
    CONTEST_NOT_DRAFT,
    409,
  );
}

export class ContestManagementError extends Error {
  constructor(
    message: string,
    readonly code: ApiErrorCode = 'CONTEST_CONFIGURATION_INVALID',
    readonly statusCode: number = 422,
  ) {
    super(message);
    this.name = 'ContestManagementError';
  }
}

/**
 * A tier cannot give an entry more of it than it holds (#2107): picks per tier stop at the
 * smallest tier's size, the last of `tieredRosterChoices`. Tiers some of which are still empty
 * offer no choices, and are not checked until the field is placed.
 */
function assertPicksPerTierFitTiers(configuration: TieredContestRules, tierSizes: readonly number[]): void {
  const choices = tieredRosterChoices(tierSizes);
  const picksPerTierMax = choices.at(-1)?.picksPerTier;
  if (picksPerTierMax !== undefined && configuration.picksPerTier > picksPerTierMax) {
    throw new ContestManagementError(
      `picksPerTier (${configuration.picksPerTier}) cannot exceed ${picksPerTierMax}, the size of the event's smallest tier.`,
      'CONTEST_TIER_FIELD_OUT_OF_RANGE',
    );
  }
}

/**
 * Tiers are event-owned (plans/124 §4.6) and every tier takes the contest's
 * picksPerTier (#479), so the roster is the event's tier count times picksPerTier.
 * What is left to validate against the event is that countedScores fits that roster.
 */
function assertCountedScoresFitRoster(
  configuration: TieredContestRules,
  tierCount: number,
): void {
  const rosterSize = getTieredRosterSize(tierCount, configuration.picksPerTier);
  if (configuration.countedScores > rosterSize) {
    throw new ContestManagementError(
      `countedScores (${configuration.countedScores}) cannot exceed the roster of ${rosterSize} (${tierCount} tier(s) × ${configuration.picksPerTier} pick(s) per tier).`,
      'CONTEST_TIER_FIELD_OUT_OF_RANGE',
    );
  }
}

/**
 * A contest's rules are its own contest type's shape: tiered rules on a budget contest would
 * be read as nonsense by every engine downstream.
 */
function assertRulesMatchContestType(rules: ContestRules, contestType: ContestType): void {
  if (rules.contestType !== contestType) {
    throw new ContestManagementError(
      `This contest is ${contestType}, so its rules must be ${contestType} rules, not ${rules.contestType}.`,
      CONTEST_RULES_CONTEST_TYPE_MISMATCH,
    );
  }
}

async function syncDerivedScoring(
  configuration: ContestConfiguration,
  scoring: ContestScoringSettings,
  participantRuleRepo: ParticipantContestScoringRuleRepository,
): Promise<void> {
  // A configuration without typed rules is refused before its scoring rule is replaced.
  ensureTypedConfiguration(configuration);
  await participantRuleRepo.deleteByContestConfiguration(configuration.id);

  await participantRuleRepo.create({
    contestConfigurationId: configuration.id,
    sortOrder: 1,
    scoring,
    active: true,
  });
}

/** What a contest's scoring is resolved from: the settings sent, and the ones it already has. */
interface ContestScoringInput {
  requested?: ContestScoringSettings;
  kept?: ContestScoringSettings | null;
}

/** A configuration's current scoring: its first active rule, when that rule reads as valid. */
function currentScoring(rules: readonly ParticipantContestScoringRule[]): ContestScoringSettings | null {
  const rule = [...rules]
    .filter((candidate) => candidate.active)
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .at(0);
  return rule?.scoring.success ? rule.scoring.data : null;
}

function buildContestManagementDetail(
  contest: {
    id: string;
    leagueId: string;
    name: string;
    status: ContestManagementDetailDto['status'];
    cupWeight: CupWeight;
    createdAt: Date;
    updatedAt: Date;
  },
  configuration: {
    id: string;
    contestId: string;
    templateId?: string | null;
    configJson?: ContestRules;
    maxEntriesPerSquad?: number | null;
    tiebreaker: ContestTiebreaker | null;
  },
  sportEvents: ContestManagementSportEventDto[],
  salaryCap: number | null,
  openBlockedBy: ContestOpenRefusal | null,
): ContestManagementDetailDto {
  const configJson = ensureTypedConfiguration(configuration);
  return {
    id: contest.id,
    leagueId: contest.leagueId,
    sportEvents,
    rulesLimits: { ...CONTEST_RULES_LIMITS },
    salaryCap,
    openBlockedBy,
    name: contest.name,
    status: contest.status,
    cupWeight: contest.cupWeight,
    createdAt: contest.createdAt.toISOString(),
    updatedAt: contest.updatedAt.toISOString(),
    templateId: configuration.templateId ?? null,
    tiebreaker: configuration.tiebreaker,
    configuration: {
      id: configuration.id,
      contestId: configuration.contestId,
      ...configJson,
    },
  };
}

/**
 * A configuration's typed rules. Every tiered and budget configuration carries them: the one
 * create writes them, and #479's and #93's migrations wrote them for older rows.
 */
function ensureTypedConfiguration(configuration: {
  configJson?: ContestRules;
  maxEntriesPerSquad?: number | null;
}): ContestRules & {
  maxEntriesPerSquad: number | null;
} {
  if (configuration.configJson) {
    return {
      ...configuration.configJson,
      maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null,
    };
  }

  throw new ContestManagementError(
    'Contest configuration is missing typed golf contest data',
  );
}

/**
 * A create's configuration and scoring. The template seeds both, and the request's configuration
 * replaces its rules; the request's scoring, when sent, replaces the template's preset, and when
 * not, the preset still applies, so choosing a template and adjusting its rules keeps its points
 * table.
 */
async function resolveCreateConfiguration(
  input: CreateContestRequest,
  templateRepo: ContestConfigTemplateRepository,
): Promise<{
  template: ContestConfigTemplate;
  configuration: ContestConfigurationRequest;
  scoring?: ContestScoringSettings;
}> {
  // Every contest is made from a template (#2014): its slots are what the contest covers.
  if (input.templateId === undefined) {
    throw new ContestManagementError(
      'A contest is made from a contest type: name its template.',
      CONTEST_CONFIGURATION_REQUIRED,
      400,
    );
  }

  const template = await templateRepo.findById(input.templateId);
  if (!template || !template.active) {
    throw new ContestManagementError('Contest configuration template not found');
  }

  if (template.contestType !== input.contestType) {
    throw new ContestManagementError(
      'Contest configuration template does not match the requested contest type',
    );
  }

  return {
    template,
    configuration: input.configuration ?? template.configJson,
    scoring: input.configuration?.scoring ?? template.configJson.scoring,
  };
}
