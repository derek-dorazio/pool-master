import type { SquadsYetToEnterReader } from '../../../packages/core-api/src/modules/contest-management/squads-yet-to-enter';
import type { ClutchCardOfferingReader } from '../../../packages/core-api/src/modules/sport-catalog/clutch-card-offering-reader';
import { countWeekGames, gameReadersOver, inMemoryMatchReads } from '../../support/in-memory-match-reads';
import { calledVia, viaCommissioner } from '../../support/in-memory-background-jobs';
import { legacyMatch, MatchSide, sideNumberOfMatchSide, squaresGameOf, withHomeAway } from '../../support/match-sides';
import { expect } from '@jest/globals';
import {
  LeagueStatus,
  ContestOpening,
  ContestOpeningReason,
  type ContestCoveredSlot,
  ContestStatus,
  type ContestRules,
  type ContestScoring,
  type ContestScoringSettings,
  ScoringDefinition,
  GamePickBasis,
  SlotKind, SeriesFormat,
  MatchStatus,
  type ParticipantType,
  PickEmMode,
  ScoringFamily,
  ContestType,
  Sport,
  SportEventStatus,
  TemplateCoverageMode,
  LeaguePlan,
  LeaguePhase,
  MatchFormat,
  type ContestTemplateSlot,
  SeasonSlotStatus,
  TiebreakerKind,
  TierSetKind,
  PlayInOutcome,
  PlayInLinkTargetKind,
  CompetitionFieldSource,
  type SportEventParticipant,
  type SportEventRound,
  type SportEventRoundMatchResults,
  type SportEventRoundMatchStructure,
  RefusalOffer,
  canOpenContest,
  ContestCutoffKind,
} from '@poolmaster/shared/domain';
import {
  CONTEST_BUDGET_FIELD_OUT_OF_RANGE,
  CONTEST_BRACKET_SINGLE_EVENT,
  CONTEST_EVENTS_LOCKED,
  CONTEST_ALREADY_RUNNING,
  CONTEST_SAME_FORMAT_RUNNING,
  CONTEST_BUDGET_UNFILLABLE,
  CONTEST_DRAW_FIELD_OUT_OF_RANGE,
  CONTEST_ENTRY_LIMIT_FIXED,
  CONTEST_RULES_CONTEST_TYPE_MISMATCH,
  CONTEST_CONFIGURATION_LOCKED,
  CONTEST_CONFIGURATION_REQUIRED,
  CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH,
  CONTEST_EVENT_ALREADY_STARTED,
  CONTEST_EVENT_HAS_NO_GAMES,
  CONTEST_EVENT_NOT_A_BRACKET,
  CONTEST_EVENT_NOT_PRICED,
  CONTEST_EVENT_SPREAD_MISSING,
  CONTEST_SPREAD_NOT_OFFERED,
  CONTEST_NOT_DRAFT,
  CONTEST_SCORING_DEFINITION_NOT_ALLOWED,
  CONTEST_SQUARES_GAME_INVALID,
  CONTEST_SQUARES_GAME_REQUIRED,
  CONTEST_SQUARES_SINGLE_EVENT,
  type CreateContestRequest,
} from '@poolmaster/shared/dto';
import type { RosterSizePrice, SlotPrice, SlotPriceAsk,
  ContestSetupRepository,
  ContestConfigurationRepository,
  ContestRepository,
} from '@poolmaster/shared/db';
import {
  ContestManagementService,
  type ContestCreateSportEventReader,
  type ContestManagementServiceDeps,
} from '../../../packages/core-api/src/modules/contest-management/service';
import { contestOpening } from '../../../packages/core-api/src/modules/contest-management/contest-opening';
import type { ContestOpenedNotice } from '../../../packages/core-api/src/modules/notifications';
import type { CupService } from '../../../packages/core-api/src/modules/cups/service';
import { cutoffTiming, type ContestCutoff } from '../../../packages/core-api/src/modules/contests/entry-window';

/**
 * The cutoff with each covered slot still without a lock locked at its event's start, as the lock
 * writer places a test slot's from its start (#3078): these tests' test slots carry no lock of their own.
 */
function testSlotsLockedAtStart(cutoff: ContestCutoff, sportEvent: { startDate: Date | null }): ContestCutoff {
  return cutoff.kind === ContestCutoffKind.FIRST_COVERED_GAME
    ? { ...cutoff, coveredSlots: cutoff.coveredSlots.map((slot) => ({ ...slot, locksAt: slot.locksAt ?? sportEvent.startDate })) }
    : cutoff;
}
import {
  createBatchedContestOpeningReader,
  createContestSportEventReader,
} from '../../../packages/core-api/src/modules/contest-management/contest-sport-event-reader';
import type { SeasonSlotEventsReads } from '../../../packages/core-api/src/modules/events/season-slot-events-reader';
import { SportEventTierService } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import {
  configurationPartsOf,
  fakeContestRepo,
  fakeSportEventParticipantRepo,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import {
  CORRECT_PICK_SCORING,
  DOUBLING_KNOCKOUT_SCORING,
  PICK_EM_ATS_SCORING,
  PICK_EM_SCORING,
  SQUARES_SCORING,
  knockoutScoring,
} from '../../support/scoring-fixtures';
import { fakeLogger } from '../../support/fake-logger';
import { expectDefined } from '../../support/expect-defined';
import { unexercised } from '../../support/unexercised';
import { EIGHT_SEEDS, bracketMatches, eightTeamBracket, withResults } from '../../support/bracket-fixtures';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { EventGamesReader } from '../../../packages/core-api/src/modules/events/event-games-reader';
import { InMemorySportEvents, NO_BRACKET_SEATS } from '../../support/in-memory-sport-events';
import { roundSlot, weekRoundSlot } from '../../support/round-slots';
import { planEntitlementsOver, platinumEntitlements } from '../../support/plan-entitlements';
import { buildContest, buildCoveredSlot, buildLeague, buildSportEventTierGroup, buildSportEventParticipant } from '../../factories';
import { LEAGUE_READ_ONLY } from '../../../packages/core-api/src/modules/leagues/league-read-only';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { testDomainEvents } from '../../support/domain-events';
import { stubInstance } from '../../support/stub-instance';
import { ReadCache, type KeptRead } from '../../../packages/core-api/src/core/read-cache';
import type { ContestEventList } from '../../../packages/core-api/src/modules/contest-management/event-list';
import { instanceOf, codeOf } from '../../support/narrow';
import { gamesOnEverySlot } from '../../support/event-games';
import type { EventGames, SlotGameCounts } from '../../../packages/core-api/src/modules/contest-management/event-games';
import type { LeaguePollSizes } from '../../../packages/core-api/src/modules/sport-catalog/league-poll-sizes';
import { leaguePollSizesOf, seasonPollSizeOf } from '../../support/week-polls';
import { contestTypeDefinitions, typeDefinitionOf, withTypeDefinition } from '../../support/contest-type-definitions';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';

/** What the reader's answer holds over the slot definitions a contest covers (every one for null), each counted once. */
function countedOver(eventGames: EventGames | undefined, coverage: { slotDefinitionIds: readonly string[] } | null) {
  const slots = [...(eventGames?.bySlotDefinition ?? new Map<string, SlotGameCounts>()).entries()].filter(([slotDefinitionId]) => coverage === null || coverage.slotDefinitionIds.includes(slotDefinitionId)).map(([, counts]) => counts);
  return {
    games: slots.reduce((sum, counts) => sum + counts.games, 0),
    undecidedOpeningRound: eventGames?.undecidedOpeningRound ?? 0,
    withoutSpread: slots.reduce((sum, counts) => sum + counts.withoutSpread, 0),
  };
}

/** Events with no bracket seats, as the contest reader reads them all at once. */
const NO_EVENT_SEATS = { ...NO_BRACKET_SEATS.seats, findForEvents: async () => new Map() };

/** Games as the shape read answers them (#3953): each match less its Games. */
function shapesOf(games: readonly SportEventRoundMatchResults[]): SportEventRoundMatchStructure[] {
  return games.map(({ games: _games, ...match }) => match);
}

/** Who a contest covers, which no test here asks. */
const NO_OFFERING_PARTICIPANTS = {
  counted: unexercised('OfferingParticipantsReader.counted'),
  namesOf: unexercised('OfferingParticipantsReader.namesOf'),
};

/** The scoring profile every offering league scores its player picks by (#2027). */
const LEAGUE_SCORING_PROFILE_ID = 'league-scoring-profile';

/** Every league offers the Clutch Card, unless a test says otherwise (#2030). */
function offeringLeagues(offering = true): Pick<ClutchCardOfferingReader, 'findOfferingLeagueIds' | 'holdOfferedScoringProfileId'> {
  return {
    findOfferingLeagueIds: async (ids) => new Set(offering ? ids : []),
    holdOfferedScoringProfileId: async () => (offering ? LEAGUE_SCORING_PROFILE_ID : null),
  };
}

/** The leagues' weekly poll sizes (#2165): none sends a poll unless a test names one. */
function pollRankCounts(counts: Readonly<Record<string, number>> = {}): LeaguePollSizes {
  return leaguePollSizesOf(counts);
}

/** No team yet to enter a contest. */
function noneYetToEnter(): { ofContest: jest.MockedFunction<SquadsYetToEnterReader['ofContest']>; ofContestJustOpened: jest.MockedFunction<SquadsYetToEnterReader['ofContestJustOpened']> } {
  return { ofContestJustOpened: jest.fn<ReturnType<SquadsYetToEnterReader['ofContestJustOpened']>, Parameters<SquadsYetToEnterReader['ofContestJustOpened']>>().mockResolvedValue({ squadsYetToEnter: [], nobodyHasEntered: false }), ofContest: jest.fn<ReturnType<SquadsYetToEnterReader['ofContest']>, Parameters<SquadsYetToEnterReader['ofContest']>>().mockResolvedValue({ squadsYetToEnter: [], nobodyHasEntered: false }) };
}

/** No championship year of the league is closed (#2021). */
const noClosedYears = { findYearNumbers: jest.fn().mockResolvedValue([]) };

/** The league every contest here is in, active unless a case says not; another id's is active too. */
const leaguesOf = (status: LeagueStatus = LeagueStatus.ACTIVE): ContestManagementServiceDeps['leagues'] => ({ findById: async (id) => buildLeague({ id, status }) });

/** The event lists' cache (#3960): a fresh one per service, so no test reads another's list. */
const eventLists = (): ContestManagementServiceDeps['eventLists'] => new ReadCache<KeptRead<ContestEventList>>(30_000);

const CONTEST_MANAGEMENT_TEST_NOW = new Date('2026-04-23T12:00:00.000Z');
/** What a Platinum league's contests are made and moved under: its 50 sports leagues a year (#947, #986). */
const PLATINUM_SEASON_LIMIT = expect.objectContaining({ sportLeaguesPerYear: 50 });

/**
 * The configuration each contest create writes with its contest, in one transaction (#2626), as
 * (configuration, tiebreaker): what a create is checked by.
 */
const configurationWrites = jest.fn();
beforeEach(() => configurationWrites.mockReset());

function createContestRepo(): ContestRepository {
  return fakeContestRepo({
    findWithSportById: jest.fn().mockResolvedValue(withTypeDefinition({
      id: 'contest-1',
      leagueId: 'league-1',
      leagueStatus: LeagueStatus.ACTIVE,
      sportEventIds: ['11111111-1111-1111-1111-111111111111'],
      coveredSlotDefinitionIds: [EVENT_SLOT_DEFINITION_ID],
      coveredSeasonSlotIds: [`season-slot-${EVENT_SLOT_DEFINITION_ID}`],
      coveredSlots: [buildCoveredSlot({ slotDefinitionId: EVENT_SLOT_DEFINITION_ID })],
      name: 'Contest 1',
      status: ContestStatus.DRAFT,
      contestType: 'TIERED',
      sportLeagueSeasonId: 'season-2026',
      championshipYear: 2026,
      createdAt: new Date('2026-04-07T12:00:00.000Z'),
      updatedAt: new Date('2026-04-07T12:00:00.000Z'),
    })),
    create: mockFn<ContestRepository['create']>(async ({ seasonSlotIds, configuration: { tiebreaker, ...configuration }, ...contest }) => {
      configurationWrites({ contestId: 'contest-1', ...configuration }, tiebreaker);
      return {
      status: 'created',
      contest: {
        id: 'contest-1',
        ...contest,
        status: ContestStatus.DRAFT,
        leagueStatus: LeagueStatus.ACTIVE,
        typeDefinition: typeDefinitionOf(contest.contestType),
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        coveredSeasonSlotIds: [...seasonSlotIds],
        coveredSlotDefinitionIds: seasonSlotIds.map((seasonSlotId) => seasonSlotId.replace('season-slot-', '')),
        coveredSlots: seasonSlotIds.map((seasonSlotId) => buildCoveredSlot({ seasonSlotId, slotDefinitionId: seasonSlotId.replace('season-slot-', '') })),
        createdAt: new Date('2026-04-07T12:00:00.000Z'),
        updatedAt: new Date('2026-04-07T12:00:00.000Z'),
      },
      };
    }),
  });
}

/** The cups contest creation asks for (#2036): each contest handed to `ensureCups` lands in `asked`. */
function createCupKeeper(asked: string[] = []): Pick<CupService, 'ensureCups'> {
  return {
    ensureCups: async (contestId) => {
      asked.push(contestId);
    },
  };
}

// NOT migrated to tests/support/repo-fakes.ts (#208), deliberately. This is a stateful
// in-memory stub, not a fake: it holds a mutable `state` so the service can read back what
// it wrote. The shared builders exist to remove duplicated METHOD LISTS; replacing this
// with neutral defaults would delete the behaviour the test depends on.
/** `scoring` and `rules` are the stored contest's; a golf tiered contest's by default. */
function createContestConfigurationRepo(
  scoring: ContestScoring = GOLF_TEMPLATE_SCORING,
  rules: ContestRules = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
): ContestConfigurationRepository {
  const state = {
    id: 'config-1',
    contestId: 'contest-1',
    templateId: null,
    rules,
    maxEntriesPerSquad: 1,
    rosterSize: 6,
    pickCount: 1,
    scoring,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const findForEditByContest = jest.fn().mockImplementation(async () => ({ ...state }));
  return {
    ...configurationPartsOf(findForEditByContest),
    findForEditByContest,
    editSettings: jest.fn().mockImplementation(async (_id, updates) => {
      Object.assign(state, updates, {
        updatedAt: new Date('2026-04-07T12:00:02.000Z'),
      });
      return { ...state };
    }),
  };
}

/** The slot definition the test event's one Season slot plays, which every fixture template lists. */
const EVENT_SLOT_DEFINITION_ID = 'definition-event-slot';
const EVENT_SLOT: ContestTemplateSlot = {
  id: EVENT_SLOT_DEFINITION_ID,
  key: 'TEST_EVENT',
  name: null,
  slotKind: SlotKind.TOURNAMENT,
  weekNumber: null,
  sportLeagueCompetitionId: 'competition-regular',
  competitionCode: 'REGULAR',
  competitionOrderIndex: 0,
  phase: LeaguePhase.REGULAR,
  matchFormat: MatchFormat.FIELD,
  seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null,
};

/** The fixture template of each contest type (#2014: every contest is made from one). */
function templateIdFor(contestType: ContestType): string {
  return `template-${contestType.toLowerCase()}`;
}

/** A pick'em setup whose config scores against the spread: the one kind of template that offers it (#2016). */
const PICK_EM_ATS_TEMPLATE_ID = 'template-pick_em-against-the-spread';

/**
 * The Season slots a test contest's coverage resolves from: one per definition asked for, on the
 * test event (every event the reader answers is that one). Test slots by default, with no lock of
 * their own, so the reader locks them at their event's start (`testSlotsLockedAtStart`); `slot`
 * sets a synced slot's own, locked at its start unless it says otherwise.
 */
function coverableSeasons(slot: { status: SeasonSlotStatus; startsAt: Date | null; locksAt?: Date | null } | null = null): Pick<SeasonSlotEventsReads, 'findCoverableSlots' | 'findCurrentSeasonSlots'> {
  return {
    findCurrentSeasonSlots: jest.fn(async () => []),
    findCoverableSlots: jest.fn(async (_seasonId: string, slotDefinitionIds: readonly string[]) => slotDefinitionIds.map((slotDefinitionId) => ({
      id: `season-slot-${slotDefinitionId}`,
      slotDefinitionId,
      seasonCompetitionId: 'season-competition-regular',
      sportEventId: '11111111-1111-1111-1111-111111111111',
      isTestData: slot === null,
      status: slot?.status ?? SeasonSlotStatus.SCHEDULED,
      startsAt: slot?.startsAt ?? null,
      locksAt: slot === null ? null : slot.locksAt ?? slot.startsAt,
      label: null,
    }))),
  };
}

/** What every stroke-play template presets (reference data): the server picks no settings (#2255). */
const GOLF_TEMPLATE_SCORING: ContestScoringSettings = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } };

/** How each prediction and squares setup scores; a roster setup scores by the template's participant scoring. */
const PREDICTION_TEMPLATE_SCORING: Partial<Record<ContestType, ContestScoring>> = {
  [ContestType.PICK_EM]: PICK_EM_SCORING,
  [ContestType.SURVIVOR]: CORRECT_PICK_SCORING,
  [ContestType.SQUARES]: { scoringDefinition: ScoringDefinition.SQUARES_PERIOD_WIN },
  [ContestType.BRACKET]: DOUBLING_KNOCKOUT_SCORING,
};

/** A stroke-play roster template's tiebreaker, as the migration seeds it: the winning score to par. */
const TEMPLATE_TIEBREAKER = { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 10 };

type FixtureTiebreaker = { kind: TiebreakerKind; min: number; max: number } | null;

/** The fixture templates, presetting the scoring of the sport the test's contests are in: golf's, else none; the golf tiered template carries the given tiebreaker, none by default. */
function createContestConfigTemplateRepo(scoring: ContestScoringSettings = GOLF_TEMPLATE_SCORING, tiebreaker: FixtureTiebreaker = null): ContestSetupRepository {
  const template = withTypeDefinition({
    id: '11111111-1111-4111-8111-111111111111',
    sportLeagueId: PGA_TOUR_LEAGUE_ID,
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    slots: [EVENT_SLOT],
    contestType: ContestType.TIERED,
    templateKey: 'golf-tiered-pick-6',
    name: 'Select one from each tier, 4 count',
    description: 'Default golf tiered template',
    sortOrder: 1,
    isDefault: true,
    active: true,
    rules: {
      contestType: ContestType.TIERED,
      picksPerTier: 1,
      countedScores: 4,
    },
    maxEntriesPerSquad: 1,
    scoring: scoring,
    tiebreaker,
    createdAt: new Date('2026-04-07T12:00:00.000Z'),
    updatedAt: new Date('2026-04-07T12:00:00.000Z'),
  });

  // A fixture template id names its contest type; the pick'em setup against the spread offers
  // the spread (#2016); any other id is the golf tiered template.
  const templateOf = (id: string) => {
    if (id === PICK_EM_ATS_TEMPLATE_ID) {
      return withTypeDefinition({
        ...template, id, contestType: ContestType.PICK_EM, templateKey: id, tiebreaker: null, scoring: PICK_EM_ATS_SCORING,
        rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
      });
    }
    const contestType = Object.values(ContestType).find((type) => templateIdFor(type) === id);
    return contestType === undefined
      ? template
      : withTypeDefinition({ ...template, id, contestType, templateKey: id, tiebreaker: null, scoring: PREDICTION_TEMPLATE_SCORING[contestType] ?? template.scoring });
  };
  return {
    countSetupsOfSportLeague: jest.fn(async () => 0),
    countSetups: jest.fn(async () => ({ contestSetupCount: 0, rosterSetupCount: 0 })),
    findPlayerPickLeagueIdsOf: jest.fn(async () => new Set<string>()),
    findSlotDefinitionIdsOfSetups: jest.fn(async () => new Set<string>()),
    findSlotDefinitionIdsOfTieredSetups: jest.fn(async () => []),
    findSetupById: jest.fn(async (id: string) => templateOf(id)),
    findSetupsByIds: jest.fn(async (ids: readonly string[]) => ids.map(templateOf)),
    findContestTypesOfSetups: jest.fn(async () => new Map()),
    hasSetupPickingPlayers: jest.fn().mockResolvedValue(false),
    findPlayerPickLeagueIds: async () => new Set(),
    findSetupsOfSportLeague: jest.fn().mockResolvedValue([template]),
    findSetupCatalogEntries: jest.fn().mockResolvedValue([]),
    findActiveSetupsOfLeagues: jest.fn().mockResolvedValue([template]),
    findDefaultSetupsListing: jest.fn().mockResolvedValue([template]),
    findSetupChoicesCovering: jest.fn().mockResolvedValue([template]),
    editSetup: mockFn<ContestSetupRepository['editSetup']>(async (_id, updates) => ({
      ...template,
      ...updates,
      updatedAt: new Date('2026-04-07T12:00:01.000Z'),
    })),
    setupHasContests: jest.fn().mockResolvedValue(false),
  };
}

/**
 * Defaults to reporting no tiers for the event, matching
 * assertTierConfigurationFitsTierCount's "nothing to validate against"
 * skip — the same default these fixtures relied on before tiers moved to
 * SportEventTierService (plans/124 §4.6/pool-master-piv). `withParticipants`
 * populates each tier's assignment list so the effectiveTiers echo
 * (plans/124 §5.3/pool-master-41t) can be asserted end to end.
 */
function createSportEventTierServiceStub(
  tierCount = 0,
  withParticipants = false,
  /** Each event's salary cap, its covered slot's own (#2050); unpriced unless named. */
  salaryCaps: Readonly<Record<string, number | null>> = {},
  /** How many are still in the field in each tier; who `withParticipants` puts there unless given. */
  tierSizes?: readonly number[],
): SportEventTierService {
  const tiers = Array.from({ length: tierCount }, (_, index) => buildSportEventTierGroup({
    id: `tier-${index + 1}`,
    tierKey: `tier-${index + 1}`,
    tierNumber: index + 1,
    participants: withParticipants
      ? [
          {
            sportEventParticipantId: `sep-${index + 1}`,
            participantId: `golfer-${index + 1}`,
            tierOrderIndex: index + 1,
          },
        ]
      : [],
  }));
  return stubInstance(SportEventTierService, {
    tierSizes: jest.fn(async (asks: readonly { sportEventId: string }[]) => asks.map(() => [...(tierSizes ?? tiers.map((tier) => tier.participants.length))])),
    salaryCapOfEach: jest.fn(async (asks: readonly { sportEventId: string }[]) => asks.map(({ sportEventId }) => salaryCaps[sportEventId] ?? null)),
    getEffectiveTiersForSportEvents: jest.fn(async (sportEventIds: readonly string[]) =>
      new Map(sportEventIds.map((sportEventId) => [sportEventId, tiers]))),
    salaryCaps: jest.fn(async (sportEventIds: readonly string[]) => new Map(sportEventIds.flatMap((sportEventId) => {
      const cap = salaryCaps[sportEventId] ?? null;
      return cap === null ? [] : [[sportEventId, cap] as const];
    }))),
  });
}

const PGA_TOUR_LEAGUE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LPGA_TOUR_LEAGUE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function createSportEventReader(overrides?: Partial<{
  status: SportEventStatus;
  startDate: Date;
  sport: Sport;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  championshipYear: number;
  playsMatches: boolean;
  participantCount: number;
  activeFieldPrices: number[];
  gameCount: number;
  undecidedGameCount: number;
  gamesWithoutSpreadCount: number;
  bracketProblem: string | null;
  /** Whether every team of the slot a field contest starts at is known; true by default. */
  slotFieldDecided: boolean;
  playerSetBuilt: boolean;
  /** Why knockout round points can't score the event; the bracket's problem unless the event is a slate of one-off games. */
  knockoutProblem: string | null;
  /** The slot definitions the event's rounds play; a template listing all of them covers every round. */
  slotDefinitionIds: string[];
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
}>): {
  findById: jest.Mock;
  findByIds: jest.Mock;
  findSlots: jest.Mock;
  findActiveFieldPrices: jest.Mock;
  countEventGames: jest.Mock;
  findBracketProblems: jest.Mock;
  isSlotFieldDecided: jest.Mock;
  isPlayerSetBuilt: jest.Mock;
  areSetsPriced: jest.Mock;
  findKnockoutProblems: jest.Mock;
  findCutoffTimings: jest.Mock;
  findSquaresGameSlot: jest.Mock;
  findSquaresGameIdsInSlot: jest.Mock;
  findSquaresGameChoices: jest.Mock;
  findFieldTeamNames: jest.Mock;
  findEventShapes: jest.Mock;
} {
  const reader = {
    findSlots: jest.fn(async () => new Map()),
    // Every event asked about holds the same field and games.
    findActiveFieldPrices: jest.fn(async (asks: readonly unknown[]) => asks.map(() => overrides?.activeFieldPrices ?? [])),
    countEventGames: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, gamesOnEverySlot({
      games: overrides?.gameCount ?? 0,
      undecidedOpeningRound: overrides?.undecidedGameCount ?? 0,
      withoutSpread: overrides?.gamesWithoutSpreadCount ?? 0,
    })]))),
    findBracketProblems: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, overrides?.bracketProblem ?? null]))),
    isSlotFieldDecided: jest.fn().mockResolvedValue(overrides?.slotFieldDecided ?? true),
    isPlayerSetBuilt: jest.fn().mockResolvedValue(overrides?.playerSetBuilt ?? true),
    areSetsPriced: jest.fn(async (asks: readonly unknown[]) => asks.map(() => true)),
    findKnockoutProblems: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, overrides?.knockoutProblem !== undefined ? overrides.knockoutProblem : overrides?.bracketProblem ?? null]))),
    // The event's own timing for an ordinary contest; a later round's start would read its games, of which this event has none.
    findCutoffTimings: mockFn<ContestCreateSportEventReader['findCutoffTimings']>(async (sportEvents, cutoff) => sportEvents.map((sportEvent) => cutoffTiming(testSlotsLockedAtStart(cutoff, sportEvent), sportEvent, []))),
    findSquaresGameSlot: jest.fn().mockResolvedValue(null),
    findSquaresGameIdsInSlot: jest.fn().mockResolvedValue([]),
    findSquaresGameChoices: jest.fn().mockResolvedValue([]),
    findFieldTeamNames: jest.fn().mockResolvedValue(new Map()),
    findEventShapes: jest.fn(async () => []),
    // Any event asked for is found, as the one it is asked by (#2302): a contest's events are read by their ids.
    findById: jest.fn(async (id: string) => ({
      id,
      status: overrides?.status ?? SportEventStatus.SCHEDULED,
      startDate: overrides?.startDate ?? new Date('2026-05-14T12:00:00.000Z'),
      sport: overrides?.sport ?? Sport.GOLF,
      sportLeagueId: overrides?.sportLeagueId ?? PGA_TOUR_LEAGUE_ID,
      sportLeagueSeasonId: overrides?.sportLeagueSeasonId ?? `season-${String(overrides?.championshipYear ?? 2026)}`,
      championshipYear: overrides?.championshipYear ?? 2026,
      playsMatches: overrides?.playsMatches ?? false,
      participantCount: overrides?.participantCount ?? 72,
      slotDefinitionIds: overrides?.slotDefinitionIds ?? [],
      ...(overrides?.participantType !== undefined && { participantType: overrides.participantType }),
      ...(overrides?.scoringFamily !== undefined && { scoringFamily: overrides.scoringFamily }),
    })),
    // Each event as `findById` answers it, so a test that changes that answer changes both.
    findByIds: jest.fn(async (ids: readonly string[]): Promise<unknown[]> => (await Promise.all(ids.map((id): Promise<unknown> => (reader.findById as jest.Mock<Promise<unknown>, [string]>)(id)))).filter((state) => state !== null)),
  };
  return reader;
}


/** A commissioner sets up and opens contests through the league routes (#3414). */
const COMMISSIONER_ROUTES = viaCommissioner();

describe('ContestManagementService', () => {
  beforeAll(() => {
    // Defect pool-master-mmj: keep event readiness dates stable after the 2026 field lock date passes.
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  it('creates a golf tiered contest as a DRAFT in its event\'s season, makes that season\'s cup and takes its template\'s scoring', async () => {
    const contestCoreRepo = createContestRepo();
    const contestConfigTemplateRepo = createContestConfigTemplateRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const cupsAsked: string[] = [];

    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: contestConfigTemplateRepo,
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(cupsAsked),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.createContest(
      { leagueId: 'league-1' },
      {
        templateId: templateIdFor('TIERED'),
        name: 'Masters Pick 6',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        configuration: {
          maxEntriesPerSquad: 3,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 4,
        },
      },
    );

    expect(contestCoreRepo.create).toHaveBeenCalledWith({
      leagueId: 'league-1',
      sportLeagueSeasonId: 'season-2026',
      seasonSlotIds: [`season-slot-${EVENT_SLOT_DEFINITION_ID}`],
      name: 'Masters Pick 6',
      contestType: 'TIERED',
      championshipYear: 2026,
      // A tiered contest picks teams, so no composite scores it.
      platformScoringProfileId: null,
      configuration: expect.anything(),
    }, PLATINUM_SEASON_LIMIT, expect.any(Date), []);
    expect(result).toBe('contest-1');
    // The cups that count the new contest are made for it, once it is written (#2036).
    expect(cupsAsked).toEqual(['contest-1']);
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: templateIdFor('TIERED'),
        // rules holds only GolfContestConfig's own fields; the entry cap has its column (#416).
        rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
        maxEntriesPerSquad: 3,
        // Sent no scoring, the contest takes its template's settings (#2018).
        scoring: GOLF_TEMPLATE_SCORING,
      }),
      null,
    );
  });

  it('refuses to create a tiered contest whose countedScores exceeds the event\'s tier count times picksPerTier, writing nothing', async () => {
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(2, false, {}, [8, 8]),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({
        participantCount: 80,
      }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(
      service.createContest(
        { leagueId: 'league-1' },
        {
          templateId: templateIdFor('TIERED'),
          name: 'Invalid counted scores',
          sportEventIds: ['11111111-1111-1111-1111-111111111111'],
          contestType: 'TIERED',
          configuration: {
            maxEntriesPerSquad: 3,
            contestType: ContestType.TIERED,
            picksPerTier: 2,
            countedScores: 5,
          },
        },
      ),
    ).rejects.toMatchObject({
      code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE',
      message: 'countedScores (5) cannot exceed the roster of 4 (2 tier(s) × 2 pick(s) per tier).',
    });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('sets up and edits a tiered contest while one of its tiers is empty, checking its counted scores against nothing, as the rules form is given no choices to check them by (#4337)', async () => {
    const contestCoreRepo = createContestRepo();
    const configurations = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations,
      tiers: createSportEventTierServiceStub(3, false, {}, [8, 0, 8]),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ participantCount: 80 }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    const rules = { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 };

    await expect(service.createContest({ leagueId: 'league-1' }, {
      templateId: templateIdFor('TIERED'), name: 'Before the field is placed', sportEventIds: ['11111111-1111-1111-1111-111111111111'], contestType: ContestType.TIERED, configuration: rules,
    })).resolves.toBe('contest-1');
    await expect(service.updateContestConfiguration('league-1', 'contest-1', rules)).resolves.toMatchObject({ configuration: { countedScores: 4 } });
    expect(configurations.editSettings).toHaveBeenCalledTimes(1);
  });

  it('refuses to create a tiered contest whose picksPerTier exceeds the event\'s smallest tier with 422 CONTEST_TIER_FIELD_OUT_OF_RANGE, writing nothing, since no entry could fill that tier', async () => {
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      // Two tiers of one participant each: one pick per tier is the most an entry can make.
      tiers: createSportEventTierServiceStub(2, true),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ participantCount: 80 }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(
      service.createContest(
        { leagueId: 'league-1' },
        {
          templateId: templateIdFor('TIERED'),
          name: 'Too many picks per tier',
          sportEventIds: ['11111111-1111-1111-1111-111111111111'],
          contestType: 'TIERED',
          configuration: {
            maxEntriesPerSquad: 3,
            contestType: ContestType.TIERED,
            picksPerTier: 2,
            countedScores: 2,
          },
        },
      ),
    ).rejects.toMatchObject({
      code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE',
      message: 'picksPerTier (2) cannot exceed 1, the size of the event\'s smallest tier.',
    });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a Clutch Card checking its rules against the player tier set, not the field set, storing picksPerTier and countedScores, scored by its sport league\'s scoring profile (#2030, #2027)', async () => {
    const contestConfigurationRepo = createContestConfigurationRepo();
    const contestCoreRepo = createContestRepo();
    const tiers = createSportEventTierServiceStub(0);
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers,
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(service.createContest({ leagueId: 'league-1' }, {
      templateId: templateIdFor(ContestType.CLUTCH_CARD),
      name: 'Clutch',
      sportEventIds: ['11111111-1111-1111-1111-111111111111'],
      contestType: ContestType.CLUTCH_CARD,
      configuration: { contestType: ContestType.CLUTCH_CARD, maxEntriesPerSquad: 1, picksPerTier: 1, countedScores: 3 },
    })).resolves.toBe('contest-1');
    expect(tiers.tierSizes).toHaveBeenCalledWith([expect.objectContaining({ sportEventId: '11111111-1111-1111-1111-111111111111', setKind: TierSetKind.PLAYER })]);
    // Its picks are scored by the league's profile, copied onto it as it is made.
    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({ platformScoringProfileId: LEAGUE_SCORING_PROFILE_ID }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.objectContaining({ rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 } }),
      null,
    );
  });

  it('creates a tiered contest whose countedScores equals the event\'s tier count times picksPerTier, storing picksPerTier and no roster size', async () => {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(2),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({
        participantCount: 80,
      }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(
      service.createContest(
        { leagueId: 'league-1' },
        {
          templateId: templateIdFor('TIERED'),
          name: 'Every pick counts',
          sportEventIds: ['11111111-1111-1111-1111-111111111111'],
          contestType: 'TIERED',
          configuration: {
            maxEntriesPerSquad: 3,
            contestType: ContestType.TIERED,
            picksPerTier: 2,
            countedScores: 4,
          },
        },
      ),
    ).resolves.toBe('contest-1');
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.objectContaining({ rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 } }),
      null,
    );
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.not.objectContaining({ rosterSize: expect.anything() }),
      null,
    );
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.not.objectContaining({ pickCount: expect.anything() }),
      null,
    );
  });

  // #246 — a settled contest's configuration is frozen with its result; reopening is the path back.
  it.each([
    ContestStatus.OPEN,
    ContestStatus.ACTIVE,
    ContestStatus.COMPLETED,
  ])('refuses a configuration edit with 409 CONTEST_CONFIGURATION_LOCKED once the contest is %s, writing nothing', async (status) => {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    const contest = await contestCoreRepo.findWithDrawById('contest-1');

    (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValueOnce({ ...contest, status });
    await expect(
      service.updateContestConfiguration('league-1', 'contest-1', { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 5, maxEntriesPerSquad: null }),
    ).rejects.toMatchObject({ code: CONTEST_CONFIGURATION_LOCKED });
    expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();
  });

  describe('a sport league\'s own template (#624)', () => {
    async function createFromLeagueTemplate(templateLeagueId: string, eventLeagueId: string) {
      const contestCoreRepo = createContestRepo();
      const templateRepo = createContestConfigTemplateRepo();
      const template = await templateRepo.findSetupById('11111111-1111-4111-8111-111111111111');
      if (!template) throw new Error('The template fake holds one template');
      jest.mocked(templateRepo.findSetupById).mockResolvedValue(withTypeDefinition({ ...template, sportLeagueId: templateLeagueId }));
      const service = calledVia(new ContestManagementService({
        contestTypeDefinitions,
        scoringFamilyDefinitions,
        offeringParticipants: NO_OFFERING_PARTICIPANTS,
        now: () => new Date(),
        domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
        contests: contestCoreRepo,
        contestSetups: templateRepo,
        configurations: createContestConfigurationRepo(),
        tiers: createSportEventTierServiceStub(),
        seasons: coverableSeasons(),
        sportEventReader: createSportEventReader({ sportLeagueId: eventLeagueId }),
        cups: createCupKeeper(),
        planEntitlements: platinumEntitlements(),
        closedYears: noClosedYears,
        leagues: leaguesOf(),
        eventLists: eventLists(),
      }), COMMISSIONER_ROUTES);
      const created = service.createContest({ leagueId: 'league-1' }, {
        name: 'Major Pick 6',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        templateId: '11111111-1111-4111-8111-111111111111',
      });
      return { created, contestCoreRepo };
    }

    it('refuses with 422 CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH and creates nothing when the template is another league\'s', async () => {
      const { created, contestCoreRepo } = await createFromLeagueTemplate(LPGA_TOUR_LEAGUE_ID, PGA_TOUR_LEAGUE_ID);

      await expect(created).rejects.toMatchObject({ code: CONTEST_CONFIG_TEMPLATE_LEAGUE_MISMATCH });
      expect(contestCoreRepo.create).not.toHaveBeenCalled();
    });

    it('creates the contest when the template is the event\'s own league\'s', async () => {
      const { created, contestCoreRepo } = await createFromLeagueTemplate(LPGA_TOUR_LEAGUE_ID, LPGA_TOUR_LEAGUE_ID);

      await expect(created).resolves.toBe('contest-1');
      expect(contestCoreRepo.create).toHaveBeenCalledTimes(1);
    });

  });

  describe('openContest', () => {
    /** The one slot a contest covers unless a test says otherwise: its event's. */
    const TOURNAMENT_SLOT = { seasonSlotId: 'tournament-2026', slotDefinitionId: 'tournament', sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2026-05-01T12:00:00.000Z'), isTestData: false };

    function buildService(options?: {
      status?: ContestStatus;
      leagueId?: string;
      tierCount?: number;
      /** How many each of the event's tiers holds: eight in each unless given. */
      tierSizes?: readonly number[];
      /** Each event's salary cap; unpriced unless named. */
      salaryCaps?: Readonly<Record<string, number>>;
      reader?: ReturnType<typeof createSportEventReader>;
      transitioned?: boolean;
      contestOpened?: ContestOpenedNotice;
      sportEventIds?: string[];
      contestType?: ContestType;
      coveredSlots?: Array<Pick<ContestCoveredSlot, 'seasonSlotId' | 'slotDefinitionId' | 'sportEventId' | 'status' | 'startsAt' | 'isTestData'>>;
      seasonPollRankCount?: number;
      leagueIsActive?: boolean;
      /** The contest's stored rules and scoring; a tiered contest's by default. */
      configuration?: { rules: ContestRules; scoring: ContestScoring };
    }) {
      const contestCoreRepo = createContestRepo();
      const coveredSlots = options?.coveredSlots ?? [TOURNAMENT_SLOT];
      const draft = withTypeDefinition({
        templateId: templateIdFor('TIERED'),
        id: 'contest-1',
        leagueId: options?.leagueId ?? 'league-1',
        leagueStatus: (options?.leagueIsActive ?? true) ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE,
        sportEventIds: options?.sportEventIds ?? ['11111111-1111-1111-1111-111111111111'],
        name: 'Contest 1',
        status: options?.status ?? ContestStatus.DRAFT,
        contestType: options?.contestType ?? 'TIERED',
        coveredSlots,
        coveredSlotDefinitionIds: coveredSlots.map((slot) => slot.slotDefinitionId),
        createdAt: new Date('2026-04-07T12:00:00.000Z'),
        updatedAt: new Date('2026-04-07T12:00:00.000Z'),
      });
      (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue(draft);
      (contestCoreRepo.moveStatus as jest.Mock).mockImplementation(async () => {
        if (options?.transitioned === false) {
          return [];
        }
        draft.status = ContestStatus.OPEN;
        return [draft.id];
      });
      const tierCount = options?.tierCount ?? 6;
      const tiers = createSportEventTierServiceStub(tierCount, false, options?.salaryCaps, options?.tierSizes ?? Array.from({ length: tierCount }, () => 8));
      const configurations = options?.configuration === undefined ? createContestConfigurationRepo() : createContestConfigurationRepo(options.configuration.scoring, options.configuration.rules);
      const polls = seasonPollSizeOf(options?.seasonPollRankCount ?? null);
      const squadsYetToEnter = noneYetToEnter();
      const service = calledVia(new ContestManagementService({
        contestTypeDefinitions,
        scoringFamilyDefinitions,
        offeringParticipants: NO_OFFERING_PARTICIPANTS,
        domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter,
      pollSizes: polls.pollSizes,
        contests: contestCoreRepo,
        contestSetups: createContestConfigTemplateRepo(),
        configurations,
        tiers,
        seasons: coverableSeasons(),
        sportEventReader: options?.reader ?? createSportEventReader(),
        contestOpened: options?.contestOpened,
        now: () => CONTEST_MANAGEMENT_TEST_NOW,
        cups: createCupKeeper(),
        planEntitlements: platinumEntitlements(),
        closedYears: noClosedYears,
        leagues: leaguesOf(),
        eventLists: eventLists(),
      }), COMMISSIONER_ROUTES);
      return { squadsYetToEnter, service, contestCoreRepo, configurations, tiers, polls };
    }

    /** The playoffs' slots in play order: the wild-card round's games decide the divisional round's teams. */
    const PLAYOFF_SLOT_DEFINITIONS = ['wild-card', 'divisional', 'conference'];

    describe('a whole-Season pool picked week by week (#2971 slice E)', () => {
      const GROUP_STAGE = '11111111-1111-1111-1111-111111111111';
      const KNOCKOUT = '22222222-2222-2222-2222-222222222222';
      const covered = [
        { seasonSlotId: 'matchday-1', slotDefinitionId: 'week-1', sportEventId: GROUP_STAGE, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-06-11T18:00:00.000Z'), isTestData: false },
        { seasonSlotId: 'round-of-32', slotDefinitionId: 'round-of-32', sportEventId: KNOCKOUT, status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-06-28T18:00:00.000Z'), isTestData: false },
      ];
      /** The group stage's games decided; the knockout's, as before the group stage is played: none placed, every seat waiting on the groups. */
      const groupStageReader = (groupStage: { games: number; undecidedOpeningRound: number }) => {
        const reader = createSportEventReader({ playsMatches: true });
        const counts = new Map([[GROUP_STAGE, groupStage], [KNOCKOUT, { games: 0, undecidedOpeningRound: 16 }]]);
        reader.countEventGames.mockImplementation(async (ids: readonly string[]) => new Map(ids.map((id) => [id, gamesOnEverySlot(counts.get(id) ?? { games: 0 })])));
        return reader;
      };
      const pools: Array<[ContestType, { rules: ContestRules; scoring: ContestScoring }]> = [
        [ContestType.SURVIVOR, { rules: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: false }, scoring: CORRECT_PICK_SCORING }],
        [ContestType.PICK_EM, { rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, scoring: PICK_EM_SCORING }],
      ];

      it.each(pools)('opens a whole-Season %s while its knockout has no game placed and every seat waits on the group stage: only the event it starts on needs its games and their teams', async (contestType, configuration) => {
        const { service, contestCoreRepo } = buildService({ reader: groupStageReader({ games: 24, undecidedOpeningRound: 0 }), contestType, sportEventIds: [GROUP_STAGE, KNOCKOUT], coveredSlots: covered, configuration });

        await service.openContest('league-1', 'contest-1');

        expect(contestCoreRepo.moveStatus).toHaveBeenCalledTimes(1);
      });

      it.each(pools)('fails to open a whole-Season %s whose first week has a game with a team still to be decided, which release never lets an event have, as a broken invariant (a 500) and not a refusal, opening nothing', async (contestType, configuration) => {
        const { service, contestCoreRepo } = buildService({ reader: groupStageReader({ games: 24, undecidedOpeningRound: 1 }), contestType, sportEventIds: [GROUP_STAGE, KNOCKOUT], coveredSlots: covered, configuration });

        const failure = service.openContest('league-1', 'contest-1');
        await expect(failure).rejects.toThrow('opening round has 1 game(s) with a team still to be decided');
        await expect(failure).rejects.not.toHaveProperty('statusCode');
        expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
      });
    });

    it('refuses to open a contest in an inactive league, which is read-only, opening nothing', async () => {
      const { service, contestCoreRepo } = buildService({ leagueIsActive: false });

      await expect(service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('refuses to open a field contest while a team of the slot it starts at waits for the game feeding it, with 409 CONTEST_FIELD_NOT_DECIDED (#2015)', async () => {
      const reader = createSportEventReader({ slotFieldDecided: false, playsMatches: true, slotDefinitionIds: PLAYOFF_SLOT_DEFINITIONS });
      const { service, contestCoreRepo } = buildService({
        reader,
        coveredSlots: [
          { seasonSlotId: 'divisional-2027', slotDefinitionId: 'divisional', sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-01-17T18:00:00.000Z'), isTestData: false },
          { seasonSlotId: 'conference-2027', slotDefinitionId: 'conference', sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-01-24T18:00:00.000Z'), isTestData: false },
        ],
      });

      await expect(service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'CONTEST_FIELD_NOT_DECIDED' });
      expect(reader.isSlotFieldDecided).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111', 'divisional-2027');
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('never holds a contest picking sides, not from the field, on its first slot\'s teams: a pick can be "winner of"', async () => {
      const reader = createSportEventReader({ slotFieldDecided: false, playsMatches: true, slotDefinitionIds: PLAYOFF_SLOT_DEFINITIONS });
      const { service } = buildService({
        reader,
        contestType: ContestType.PICK_EM,
        coveredSlots: [{ seasonSlotId: 'divisional-2027', slotDefinitionId: 'divisional', sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-01-17T18:00:00.000Z'), isTestData: false }],
      });

      await service.openContest('league-1', 'contest-1').catch(() => undefined);

      expect(reader.isSlotFieldDecided).not.toHaveBeenCalled();
    });

    it.each([
      ['starts at the event\'s first slot', true, 'wild-card'],
      ['is played as a field, not as games', false, 'divisional'],
    ])('reads no games to open a field contest that %s, since no game feeds its teams', async (_case, playsMatches, slotDefinitionId) => {
      const reader = createSportEventReader({ slotFieldDecided: false, playsMatches, slotDefinitionIds: PLAYOFF_SLOT_DEFINITIONS });
      const { service } = buildService({
        reader,
        coveredSlots: [{ seasonSlotId: `${slotDefinitionId}-2027`, slotDefinitionId, sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-01-10T18:00:00.000Z'), isTestData: false }],
      });

      await service.openContest('league-1', 'contest-1').catch(() => undefined);

      expect(reader.isSlotFieldDecided).not.toHaveBeenCalled();
    });

    it('reads a two-event contest\'s events together and their tiers in one read when opening it, not once per event (#1355)', async () => {
      const masters = '11111111-1111-1111-1111-111111111111';
      const pga = '22222222-2222-2222-2222-222222222222';
      const reader = createSportEventReader();
      const event = await (reader.findById as jest.Mock<Promise<object>, [string]>)(masters);
      reader.findById.mockImplementation(async (id: string) => ({ ...event, id }));
      const { service, tiers } = buildService({ reader, sportEventIds: [masters, pga], tierCount: 6 });

      const opened = await service.openContest('league-1', 'contest-1');

      expect(opened.status).toBe(ContestStatus.OPEN);
      expect(reader.findByIds).toHaveBeenCalledTimes(1);
      expect(reader.findByIds).toHaveBeenCalledWith([masters, pga]);
      expect(tiers.tierSizes).toHaveBeenCalledTimes(1);
      expect(jest.mocked(tiers.tierSizes).mock.calls[0]?.[0].map((ask) => ask.sportEventId)).toEqual([masters, pga]);
    });

    it('moves a DRAFT contest to OPEN with a compare-and-set from DRAFT, records when it opened, has the reminder sweep look at it next (#1170), and returns it open with every active team yet to enter and nobody entered', async () => {
      const { service, contestCoreRepo, squadsYetToEnter } = buildService();
      const waiting = [{ squadId: 'squad-a', name: 'Ants', hasUnsubmittedEntry: false }];
      squadsYetToEnter.ofContestJustOpened.mockResolvedValue({ squadsYetToEnter: waiting, nobodyHasEntered: true });

      const opened = await service.openContest('league-1', 'contest-1');

      expect(opened).toMatchObject({ squadsYetToEnter: waiting, nobodyHasEntered: true });
      expect(squadsYetToEnter.ofContestJustOpened).toHaveBeenCalledWith('league-1');
      expect(squadsYetToEnter.ofContest).not.toHaveBeenCalled();
      expect(contestCoreRepo.moveStatus).toHaveBeenCalledWith(['contest-1'], expect.objectContaining({
        from: [ContestStatus.DRAFT],
        to: ContestStatus.OPEN,
        openedAt: CONTEST_MANAGEMENT_TEST_NOW,
        nextReminderAt: CONTEST_MANAGEMENT_TEST_NOW,
      }));
      // The move carries only its event's go-live job (#2927): the new contest email is told apart, and a read computes its board (#1973, #3114).
      const jobsOf = expectDefined(jest.mocked(contestCoreRepo.moveStatus).mock.calls[0]?.[1].jobs);
      expect(jobsOf(['contest-1'])).toEqual([expect.objectContaining({ type: 'ACTIVATE_EVENT_CONTESTS', sportEventId: TOURNAMENT_SLOT.sportEventId })]);
      expect(opened.status).toBe(ContestStatus.OPEN);
    });

    it('asks for the new contest email once the contest is open, and not when another press already opened it (#845)', async () => {
      const contestOpened = { contestOpened: jest.fn().mockResolvedValue(undefined) };
      const opening = buildService({ contestOpened });
      await opening.service.openContest('league-1', 'contest-1');
      // Handed what the opening read to judge the contest: its configuration and its event's tiers.
      const { rules, scoring, maxEntriesPerSquad = null } = expectDefined(await opening.configurations.findForEditByContest('contest-1'));
      expect(contestOpened.contestOpened.mock.calls).toEqual([['contest-1', { settings: { rules, scoring, maxEntriesPerSquad }, tierSizes: new Map([['11111111-1111-1111-1111-111111111111', [8, 8, 8, 8, 8, 8]]]) }]]);

      const raced = { contestOpened: jest.fn().mockResolvedValue(undefined) };
      await expect(buildService({ transitioned: false, contestOpened: raced }).service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: CONTEST_NOT_DRAFT });
      expect(raced.contestOpened).not.toHaveBeenCalled();
    });

    it('answers an opened contest with its configuration read once, and as not found when the contest was deleted the moment it opened', async () => {
      const opened = buildService();
      const detail = await opened.service.openContest('league-1', 'contest-1');
      expect(detail).toMatchObject({ status: ContestStatus.OPEN, squadsYetToEnter: [] });
      expect(opened.configurations.findForEditByContest).toHaveBeenCalledTimes(1);

      const deleted = buildService();
      const draft = await deleted.contestCoreRepo.findWithDrawById('contest-1');
      jest.mocked(deleted.contestCoreRepo.findWithDrawById).mockReset().mockResolvedValueOnce(draft).mockResolvedValueOnce(null);
      await expect(deleted.service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    });

    it('still opens the contest when the new contest email cannot be queued', async () => {
      const contestOpened = { contestOpened: jest.fn().mockRejectedValue(new Error('database unavailable')) };

      const opened = await buildService({ contestOpened }).service.openContest('league-1', 'contest-1');

      expect(opened.status).toBe(ContestStatus.OPEN);
    });

    it.each([
      ContestStatus.OPEN,
      ContestStatus.ACTIVE,
      ContestStatus.COMPLETED,
    ])('refuses a %s contest with 409 CONTEST_NOT_DRAFT and moves nothing', async (status) => {
      const { service, contestCoreRepo } = buildService({ status });

      expect([canOpenContest({ status: ContestStatus.DRAFT }), canOpenContest({ status })]).toEqual([true, false]);
      await expect(service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: CONTEST_NOT_DRAFT });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('answers 409 CONTEST_NOT_DRAFT when a concurrent press already moved the contest', async () => {
      const { service } = buildService({ transitioned: false });

      await expect(service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: CONTEST_NOT_DRAFT });
    });

    it('refuses a contest from another league as not found, so one league\'s commissioner cannot open another\'s', async () => {
      const { service, contestCoreRepo } = buildService({ leagueId: 'league-2' });

      await expect(service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('says on the manage page that a squares contest fixes one entry per team and a tiered contest leaves the limit to the commissioner (#2629)', async () => {
      await expect(buildService({ contestType: ContestType.SQUARES }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ fixedEntryLimit: 1 });
      await expect(buildService().service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ fixedEntryLimit: null });
    });

    it('bounds a pick\'em\'s top N on the manage page by its league\'s poll size, and reads no poll size for another contest type', async () => {
      const pickEm = buildService({ contestType: ContestType.PICK_EM, seasonPollRankCount: 25 });
      await expect(pickEm.service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ rulesLimits: { rankedTopNMax: 25 } });

      const tiered = buildService({ seasonPollRankCount: 25 });
      await expect(tiered.service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ rulesLimits: { rankedTopNMax: null } });
      expect(tiered.polls.seasonRead).not.toHaveBeenCalled();
    });

    it('names the teams an Open contest is still waiting on and says nobody has entered, as its reader answers them, so the manage page shows who is yet to enter (#3437)', async () => {
      const waiting = [
        { squadId: 'squad-a', name: 'Absent Ants', hasUnsubmittedEntry: false },
        { squadId: 'squad-s', name: 'Started Sharks', hasUnsubmittedEntry: true },
      ];
      const { service, squadsYetToEnter } = buildService({ status: ContestStatus.OPEN });
      squadsYetToEnter.ofContest.mockResolvedValue({ squadsYetToEnter: waiting, nobodyHasEntered: true });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ squadsYetToEnter: waiting, nobodyHasEntered: true });
      expect(squadsYetToEnter.ofContest).toHaveBeenCalledWith(expect.objectContaining({ id: 'contest-1', leagueId: 'league-1' }));
    });

    it.each([ContestStatus.DRAFT, ContestStatus.ACTIVE, ContestStatus.COMPLETED])('names no team yet to enter a %s contest and does not say nobody has entered it, since nobody can enter, and reads none', async (status) => {
      const { service, squadsYetToEnter } = buildService({ status });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ squadsYetToEnter: [], nobodyHasEntered: false });
      expect(squadsYetToEnter.ofContest).not.toHaveBeenCalled();
    });

    it('tells the manage page its rules can be edited only in Set up, by the rule updateContestConfiguration applies (#2873)', async () => {
      await expect(buildService().service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canEditRules: true });
      await expect(buildService({ status: ContestStatus.OPEN }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canEditRules: false });
      await expect(buildService({ status: ContestStatus.ACTIVE }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canEditRules: false });
    });

    it('tells the manage page Change event is offered only for a contest in Set up that is not squares, by the rule setContestCoverage applies (#2634)', async () => {
      await expect(buildService().service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeCoverage: true });
      await expect(buildService({ status: ContestStatus.OPEN }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeCoverage: false });
      await expect(buildService({ contestType: ContestType.SQUARES }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeCoverage: false });
    });

    it('offers no box limit change on a contest in Set up, where Edit contest changes every setting, nor on a contest that is not squares', async () => {
      await expect(buildService({ contestType: ContestType.SQUARES }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeBoxLimit: false });
      await expect(buildService({ status: ContestStatus.OPEN }).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeBoxLimit: false });
    });

    it('tells the manage page a draft opens now, with openBlockedBy null, when Open would succeed (#2015)', async () => {
      const { service } = buildService();

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ status: ContestStatus.DRAFT, openBlockedBy: null });
    });

    it('answers a draft whose event is gone 404 SPORT_EVENT_NOT_FOUND, as Open does, rather than judging it on the events it finds (#2302)', async () => {
      const reader = createSportEventReader();
      reader.findById.mockResolvedValue(null);
      const { service } = buildService({ reader });

      await expect(service.getContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
    });

    it('tells the manage page a draft past its cutoff cannot open, with openBlockedBy EVENT_STARTED, as Open refuses it (#2015)', async () => {
      const { service } = buildService({ reader: createSportEventReader({ startDate: new Date('2026-04-23T11:59:59.000Z') }) });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: 'EVENT_STARTED' });
    });

    it.each([
      ['an event not released yet', { status: SportEventStatus.DRAFT }, 'EVENT_NOT_RELEASED', 'SPORT_EVENT_NOT_RELEASED'],
      ['an event with no field loaded', { participantCount: 0 }, 'FIELD_NOT_LOADED', 'SPORT_EVENT_FIELD_NOT_LOADED'],
    ] as const)('tells the manage page a draft on %s cannot open, with its reason as openBlockedBy, and Open refuses it with 409 and that reason\'s code', async (_case, event, reason, code) => {
      const { service, contestCoreRepo } = buildService({ reader: createSportEventReader(event) });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: reason });
      await expect(service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('tells the manage page a field draft waits for the games feeding its first slot, with openBlockedBy FIELD_NOT_DECIDED, as Open refuses it (#2015)', async () => {
      const { service } = buildService({
        reader: createSportEventReader({ slotFieldDecided: false, playsMatches: true, slotDefinitionIds: PLAYOFF_SLOT_DEFINITIONS }),
        coveredSlots: [{ seasonSlotId: 'divisional-2027', slotDefinitionId: 'divisional', sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-01-17T18:00:00.000Z'), isTestData: false }],
      });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: 'FIELD_NOT_DECIDED' });
    });

    it('tells the manage page a Clutch Card draft waits for its first slot\'s player tiers, with openBlockedBy PICKS_NOT_TIERED, and Open refuses it with 409 CONTEST_PICKS_NOT_TIERED (#2030)', async () => {
      const reader = createSportEventReader({ slotDefinitionIds: PLAYOFF_SLOT_DEFINITIONS });
      const { service, contestCoreRepo, tiers } = buildService({
        contestType: ContestType.CLUTCH_CARD,
        configuration: { rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }, scoring: GOLF_TEMPLATE_SCORING },
        tierCount: 0,
        reader,
        coveredSlots: [{ seasonSlotId: 'wild-card-2027', slotDefinitionId: 'wild-card', sportEventId: '11111111-1111-1111-1111-111111111111', status: SeasonSlotStatus.SCHEDULED, startsAt: new Date('2027-01-10T18:00:00.000Z'), isTestData: false }],
      });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: 'PICKS_NOT_TIERED' });
      await expect(service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'CONTEST_PICKS_NOT_TIERED' });
      expect(tiers.tierSizes).toHaveBeenCalledWith([{ sportEventId: '11111111-1111-1111-1111-111111111111', coveredSlotDefinitionIds: ['wild-card'], setKind: TierSetKind.PLAYER }]);
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it('tells the manage page a Clutch Card draft whose first slot is on no event yet waits for player tiers, asking about no slot', async () => {
      const reader = createSportEventReader({ playerSetBuilt: true, slotDefinitionIds: PLAYOFF_SLOT_DEFINITIONS });
      const { service } = buildService({
        contestType: ContestType.CLUTCH_CARD,
        configuration: { rules: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 3 }, scoring: GOLF_TEMPLATE_SCORING },
        reader,
        coveredSlots: [{ seasonSlotId: 'wild-card-2027', slotDefinitionId: 'wild-card', sportEventId: null, status: SeasonSlotStatus.SCHEDULED, startsAt: null, isTestData: false }],
      });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: 'PICKS_NOT_TIERED' });
      expect(reader.isPlayerSetBuilt).not.toHaveBeenCalled();
    });

    it('judges a contest picking teams by its field set\'s tiers, never a player set (#2030)', async () => {
      const { service, tiers } = buildService();

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: null });
      expect(tiers.tierSizes).toHaveBeenCalledWith([
        { sportEventId: '11111111-1111-1111-1111-111111111111', coveredSlotDefinitionIds: ['tournament'], setKind: TierSetKind.FIELD },
        // The event's own team set, which the preview picks from (#4376), counted in the same read.
        { sportEventId: '11111111-1111-1111-1111-111111111111', coveredSlotDefinitionIds: [], setKind: TierSetKind.FIELD },
      ]);
      expect(tiers.tierSizes).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['one of its tiers has nobody left in it', [8, 8, 0, 8, 8, 8]],
      ['every tier is empty', [0, 0, 0, 0, 0, 0]],
      ['its event has no tiers', []],
    ])('refuses to open a tiered contest with 409 CONTEST_PICKS_NOT_TIERED when %s, since nobody could complete an entry, and the manage page says so first (#4337)', async (_case, tierSizes) => {
      const { service, contestCoreRepo } = buildService({ tierSizes });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: 'PICKS_NOT_TIERED', sportEvents: [{ tieredRosterChoices: [] }] });
      await expect(service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'CONTEST_PICKS_NOT_TIERED' });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it.each([
      ['counted scores', { picksPerTier: 1, countedScores: 4 }, [8, 8, 8]],
      ['picks per tier', { picksPerTier: 3, countedScores: 4 }, [8, 2, 8]],
    ])('refuses to open a draft whose %s stopped fitting once its tiers were filled, with 422 CONTEST_TIER_FIELD_OUT_OF_RANGE, and the manage page says RULES_DO_NOT_FIT_TIERS first (#4337)', async (_case, rules, tierSizes) => {
      const { service, contestCoreRepo } = buildService({ tierSizes, configuration: { rules: { contestType: ContestType.TIERED, ...rules }, scoring: GOLF_TEMPLATE_SCORING } });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: 'RULES_DO_NOT_FIT_TIERS' });
      await expect(service.openContest('league-1', 'contest-1')).rejects.toMatchObject({ code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE' });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it.each([
      ['a tiered contest whose field is tiered', {}, null],
      ['a tiered contest whose event has no tiers yet', { tierSizes: [] }, 'PICKS_NOT_TIERED'],
      ['a tiered contest whose event has no field yet', { reader: createSportEventReader({ participantCount: 0 }) }, 'FIELD_NOT_LOADED'],
      ['a budget contest whose field is not priced yet', { contestType: ContestType.BUDGET_PICK, configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, scoring: GOLF_TEMPLATE_SCORING } }, 'FIELD_NOT_PRICED'],
      ['a budget contest whose field is priced', { contestType: ContestType.BUDGET_PICK, salaryCaps: { '11111111-1111-1111-1111-111111111111': 50000 }, configuration: { rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 }, scoring: GOLF_TEMPLATE_SCORING } }, null],
      ['a draw, which deals its picks', { contestType: ContestType.RANDOM_DRAW, configuration: { rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 }, scoring: GOLF_TEMPLATE_SCORING } }, 'PICKS_DEALT'],
      ['a squares contest, whose entries claim boxes', { contestType: ContestType.SQUARES }, 'BOXES_CLAIMED'],
    ] as const)('tells the commissioner why the picks of %s can or cannot be previewed, as Create contest\'s offerings do (#4376)', async (_case, options, previewRefusal) => {
      await expect(buildService(options).service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ previewRefusal });
    });

    it('reads no team set for a preview of a contest type whose picks are never by tier or price, nor for any contest past Set up (#4376)', async () => {
      const squares = buildService({ contestType: ContestType.SQUARES });
      await squares.service.getContest('league-1', 'contest-1');
      expect(squares.tiers.tierSizes).toHaveBeenCalledWith([]);
      expect(squares.tiers.salaryCapOfEach).toHaveBeenCalledWith([]);

      const open = buildService({ status: ContestStatus.OPEN });
      await expect(open.service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ previewRefusal: null });
      expect(open.tiers.tierSizes).toHaveBeenCalledTimes(1);
      expect(jest.mocked(open.tiers.tierSizes).mock.calls[0]?.[0]).toHaveLength(1);
      expect(open.tiers.salaryCapOfEach).not.toHaveBeenCalled();
    });

    it('reads nothing for openBlockedBy once a contest is open, which has nothing left to open', async () => {
      const reader = createSportEventReader({ startDate: new Date('2026-04-23T11:59:59.000Z') });
      const { service, contestCoreRepo } = buildService({ reader });
      (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue({ ...(await contestCoreRepo.findWithDrawById('contest-1')), status: ContestStatus.OPEN });

      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ openBlockedBy: null });
      expect(reader.findCutoffTimings).not.toHaveBeenCalled();
    });

    it('refuses with 409 CONTEST_EVENT_ALREADY_STARTED once the event start time has passed, even while it is still SCHEDULED', async () => {
      const { service, contestCoreRepo } = buildService({
        reader: createSportEventReader({ startDate: new Date('2026-04-23T11:59:59.000Z') }),
      });

      await expect(service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: CONTEST_EVENT_ALREADY_STARTED });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });

    it.each([
      SportEventStatus.IN_PROGRESS,
      SportEventStatus.COMPLETED,
      SportEventStatus.CANCELLED,
    ])('refuses with 409 CONTEST_EVENT_ALREADY_STARTED when the event is %s, even before its start time', async (status) => {
      const { service, contestCoreRepo } = buildService({ reader: createSportEventReader({ status }), coveredSlots: [] });

      await expect(service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: CONTEST_EVENT_ALREADY_STARTED });
      expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    });
  });

  it('updates the persisted typed contest configuration shape, keeping its scoring when the change sends none', async () => {
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.updateContestConfiguration('league-1', 'contest-1', {
      maxEntriesPerSquad: 2,
      contestType: ContestType.TIERED,
      picksPerTier: 2,
      countedScores: 5,
    });

    // rules stores only GolfContestConfig's two fields; maxEntriesPerSquad has its own
    // column, so a JSON copy could only drift from it (#416).
    const storedConfigJson = {
      countedScores: 5,
      contestType: ContestType.TIERED,
      picksPerTier: 2,
    };
    // #245 — an update never rewrites contestType: it is fixed at create, and the
    // mapContestType echo that re-derived it on every save is gone.
    expect(contestConfigurationRepo.editSettings).toHaveBeenCalledWith('config-1', {
      rules: storedConfigJson,
      maxEntriesPerSquad: 2,
    });
    expect(result.configuration).toMatchObject({ contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 5 });
    // pool-master-41t — the refreshed detail carries the read-only
    // effectiveTiers echo (plans/124 §5.3).
    expect(result.sportEvents[0]?.effectiveTiers).toEqual([]);
  });

  it('renames the contest in the same write as its rules and unlimited entries when the edit sends a name (#2626)', async () => {
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.updateContestConfiguration('league-1', 'contest-1', {
      maxEntriesPerSquad: null,
      contestType: ContestType.TIERED,
      picksPerTier: 2,
      countedScores: 5,
      name: 'Masters Best Five',
    });

    expect(contestConfigurationRepo.editSettings).toHaveBeenCalledTimes(1);
    expect(contestConfigurationRepo.editSettings).toHaveBeenCalledWith('config-1', {
      rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 5 },
      maxEntriesPerSquad: null,
      contestName: 'Masters Best Five',
    });
    expect(result.name).toBe('Masters Best Five');
  });

  it('refuses a tiered contest update whose countedScores exceeds the event\'s tier count times picksPerTier, writing nothing', async () => {
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(2, false, {}, [8, 8]),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({
        participantCount: 80,
      }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(
      service.updateContestConfiguration('league-1', 'contest-1', {
        maxEntriesPerSquad: 2,
        contestType: ContestType.TIERED,
        picksPerTier: 1,
        countedScores: 3,
      }),
    ).rejects.toMatchObject({
      code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE',
      message: 'countedScores (3) cannot exceed the roster of 2 (2 tier(s) × 1 pick(s) per tier).',
    });
    expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();
  });

  it('accepts a tiered contest update whose countedScores equals the event\'s tier count times picksPerTier', async () => {
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(2),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({
        participantCount: 80,
      }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.updateContestConfiguration('league-1', 'contest-1', {
      maxEntriesPerSquad: 2,
      contestType: ContestType.TIERED,
      picksPerTier: 3,
      countedScores: 6,
    });

    expect(contestConfigurationRepo.editSettings).toHaveBeenCalledWith(
      'config-1',
      expect.objectContaining({ rules: { contestType: ContestType.TIERED, picksPerTier: 3, countedScores: 6 } }),
    );
    expect(result.configuration).toMatchObject({ contestType: ContestType.TIERED, picksPerTier: 3, countedScores: 6 });
  });

  it('returns contest management detail by contest id', async () => {
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.getContest('league-1', 'contest-1');

    expect(result.id).toBe('contest-1');
    expect(result.configuration.id).toBe('config-1');
    expect(result.configuration).toMatchObject({ contestType: ContestType.TIERED, countedScores: 4 });
    // pool-master-41t — the detail response always carries the read-only
    // effectiveTiers echo (plans/124 §5.3); empty here because this event
    // has no tiers defined.
    expect(result.sportEvents[0]?.effectiveTiers).toEqual([]);
    // With no tiers yet the contest has no roster to count.
    expect(result).toMatchObject({ tierCount: 0, rosterSize: null });
  });

  it('pool-master-41t echoes the linked event\'s effective tiers read-only on the management detail, with the contest\'s tier count and roster size, and no budget salary on a tier assignment', async () => {
    const golfTierService = createSportEventTierServiceStub(2, true);
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: golfTierService,
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.getContest('league-1', 'contest-1');

    expect(golfTierService.getEffectiveTiersForSportEvents).toHaveBeenCalledTimes(1);
    expect(golfTierService.getEffectiveTiersForSportEvents).toHaveBeenCalledWith(
      ['11111111-1111-1111-1111-111111111111'],
      // The set the contest picks from is its covered slots' (#2014).
      { coveredSlotDefinitionIds: ['definition-event-slot'], setKind: TierSetKind.FIELD },
    );
    // The contest's tier count is its first event's, and its roster that many tiers times its picks per tier.
    expect(result).toMatchObject({ tierCount: 2, rosterSize: 2, byeCountsAsWin: true });
    expect(result.sportEvents[0]?.effectiveTiers).toEqual([
      {
        tierKey: 'tier-1',
        tierNumber: 1,
        assignments: [
          {
            sportEventParticipantId: 'sep-1',
            participantId: 'golfer-1',
            tierOrderIndex: 1,
          },
        ],
      },
      {
        tierKey: 'tier-2',
        tierNumber: 2,
        assignments: [
          {
            sportEventParticipantId: 'sep-2',
            participantId: 'golfer-2',
            tierOrderIndex: 2,
          },
        ],
      },
    ]);
  });

  it('reads no tiers for a contest that does not pick by tier, and echoes an empty tier list for each of its events', async () => {
    const contests = createContestRepo();
    const contest = await contests.findWithDrawById('contest-1');
    (contests.findWithDrawById as jest.Mock).mockResolvedValue(withTypeDefinition({
      ...contest,
      contestType: ContestType.PICK_EM,
      sportEventIds: ['week-1', 'week-2', 'week-3'],
    }));
    const tiers = createSportEventTierServiceStub(2, true);
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers,
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.getContest('league-1', 'contest-1');

    expect(tiers.getEffectiveTiersForSportEvents).not.toHaveBeenCalled();
    // A pick'em scores picks, so a bye is no win.
    expect(result).toMatchObject({ tierCount: 0, rosterSize: null, byeCountsAsWin: false });
    expect(result.sportEvents).toEqual([
      { sportEventId: 'week-1', effectiveTiers: [], tieredRosterChoices: [] },
      { sportEventId: 'week-2', effectiveTiers: [], tieredRosterChoices: [] },
      { sportEventId: 'week-3', effectiveTiers: [], tieredRosterChoices: [] },
    ]);
  });

  it('creates a contest from a seeded template and stores template provenance, with the template\'s tiebreaker copied to the contest', async () => {
    const contestCoreRepo = createContestRepo();
    const contestConfigTemplateRepo = createContestConfigTemplateRepo(GOLF_TEMPLATE_SCORING, TEMPLATE_TIEBREAKER);
    const contestConfigurationRepo = createContestConfigurationRepo();

    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: contestConfigTemplateRepo,
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ scoringFamily: ScoringFamily.STROKE_PLAY }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    const result = await service.createContest(
      { leagueId: 'league-1' },
      {
        name: 'Masters Template Contest',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        templateId: '11111111-1111-4111-8111-111111111111',
      },
    );

    expect(contestConfigTemplateRepo.findSetupById).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: '11111111-1111-4111-8111-111111111111',
      }),
      TEMPLATE_TIEBREAKER,
    );
    // With no configuration supplied, the template's configuration is the contest's.
    expect(configurationWrites).toHaveBeenCalledWith(
      expect.objectContaining({
        rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
        maxEntriesPerSquad: 1,
      }),
      TEMPLATE_TIEBREAKER,
    );
    expect(result).toBe('contest-1');
  });

  it('refuses a template whose tiebreaker kind the contest\'s ranking does not read, writing nothing, so ties are never silently shared', async () => {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(GOLF_TEMPLATE_SCORING, { kind: TiebreakerKind.GAME_TOTAL_POINTS, min: 0, max: 999 }),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ scoringFamily: ScoringFamily.STROKE_PLAY }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(service.createContest({ leagueId: 'league-1' }, {
      name: 'Masters Template Contest',
      sportEventIds: ['11111111-1111-1111-1111-111111111111'],
      contestType: 'TIERED',
      templateId: '11111111-1111-4111-8111-111111111111',
    })).rejects.toThrow('GAME_TOTAL_POINTS tiebreaker is not read by a TIERED contest');
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
    expect(configurationWrites).not.toHaveBeenCalled();
  });

  // #245 — template and configuration together: the template is provenance, the supplied
  // configuration replaces the template's whole.
  it('creates from a template with a supplied configuration replacing the template configuration', async () => {
    const contestConfigTemplateRepo = createContestConfigTemplateRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: contestConfigTemplateRepo,
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await service.createContest(
      { leagueId: 'league-1' },
      {
        name: 'Masters Template Override',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        templateId: '11111111-1111-4111-8111-111111111111',
        configuration: {
          contestType: ContestType.TIERED,
          maxEntriesPerSquad: null,
          picksPerTier: 2,
          countedScores: 8,
        },
      },
    );

    // Replaced whole, not merged: the template's maxEntriesPerSquad does not survive.
    expect(configurationWrites).toHaveBeenNthCalledWith(1, expect.objectContaining({
      templateId: '11111111-1111-4111-8111-111111111111',
      rules: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 8 },
    }), null);
  });

  // #245 — neither a template nor a configuration: the service holds the rule even without the
  // route's refine in front of it.
  it('refuses a create naming no template, even with a configuration, with 400 CONTEST_CONFIGURATION_REQUIRED: every contest is made from one (#2014)', async () => {
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(
      service.createContest(
        { leagueId: 'league-1' },
        {
          name: 'Empty create',
          sportEventIds: ['11111111-1111-1111-1111-111111111111'],
          contestType: 'TIERED',
          configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null },
        },
      ),
    ).rejects.toMatchObject({ code: CONTEST_CONFIGURATION_REQUIRED });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  // #245 — the request's contestType is authoritative; a template of another selection
  // type is refused rather than silently winning.
  it('rejects a template whose contest type differs from the request', async () => {
    const contestConfigTemplateRepo = createContestConfigTemplateRepo();
    const template = await contestConfigTemplateRepo.findSetupById('any');
    (contestConfigTemplateRepo.findSetupById as jest.Mock).mockResolvedValueOnce({
      ...template,
      contestType: 'BUDGET_PICK',
    });
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: contestConfigTemplateRepo,
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(
      service.createContest(
        { leagueId: 'league-1' },
        {
          name: 'Mismatched template',
          sportEventIds: ['11111111-1111-1111-1111-111111111111'],
          contestType: 'TIERED',
          templateId: '11111111-1111-4111-8111-111111111111',
        },
      ),
    ).rejects.toMatchObject({
      code: 'CONTEST_CONFIGURATION_INVALID',
      message: 'Contest configuration template does not match the requested contest type',
    });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('throws when a seeded template cannot be found', async () => {
    const contestConfigTemplateRepo = createContestConfigTemplateRepo();
    (contestConfigTemplateRepo.findSetupById as jest.Mock).mockResolvedValueOnce(null);

    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: contestConfigTemplateRepo,
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    let thrown: unknown;
    try {
      await service.createContest(
        { leagueId: 'league-1' },
        {
          name: 'Missing Template Contest',
          sportEventIds: ['11111111-1111-1111-1111-111111111111'],
          contestType: 'TIERED',
          templateId: 'missing-template-id',
        },
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({ code: expect.any(String) as unknown });
    expect(instanceOf(thrown, Error).message).toBe('Contest configuration template not found');
  });

  it('answers an internal error, not a 404, for a contest with no configuration, a state its one-transaction create rules out (#2626)', async () => {
    const contestConfigurationRepo = createContestConfigurationRepo();
    (contestConfigurationRepo.findForEditByContest as jest.Mock).mockResolvedValueOnce(null);

    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: createContestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    let thrown: unknown;
    try {
      await service.getContest('league-1', 'contest-1');
    } catch (error) {
      thrown = error;
    }

    // An invariant break, not a refusal: it states no status for a caller.
    expect(thrown).not.toHaveProperty('statusCode');
    expect(instanceOf(thrown, Error).message).toBe('Contest contest-1 has no configuration: a contest is created with its configuration');
  });

  it('rejects contest creation when the sporting event field has not loaded yet', async () => {
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({
        participantCount: 0,
      }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(service.createContest(
      { leagueId: 'league-1' },
      {
        templateId: templateIdFor('TIERED'),
        name: 'Missing Field Contest',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        configuration: {
          maxEntriesPerSquad: 3,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 4,
        },
      },
    )).rejects.toMatchObject({
      code: 'SPORT_EVENT_FIELD_NOT_LOADED',
      message: 'Selected sporting event field has not loaded yet.',
    });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'refuses with SPORT_EVENT_NOT_RELEASED while the event is still a draft',
      event: { status: SportEventStatus.DRAFT },
      code: 'SPORT_EVENT_NOT_RELEASED',
      message: 'Selected sporting event is not released for contest creation yet.',
    },
    {
      name: 'refuses with CONTEST_FIRST_GAME_STARTED once the event\'s start time has passed',
      event: { startDate: new Date('2026-04-23T12:00:00.000Z') },
      code: 'CONTEST_FIRST_GAME_STARTED',
      message: 'Selected sporting event has already started, so contests can no longer be created on it.',
    },
  ])('createContest $name, creating nothing', async ({ event, code, message }) => {
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ ...event, participantCount: 72 }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await expect(service.createContest(
      { leagueId: 'league-1' },
      {
        templateId: templateIdFor('TIERED'),
        name: 'Unavailable Event Contest',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        configuration: {
          maxEntriesPerSquad: 3,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 4,
        },
      },
    )).rejects.toMatchObject({ code, message });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a contest on an event the feed already calls in progress while its covered slot\'s lock is still ahead, as the feed\'s status never locks (#3078)', async () => {
    const contestCoreRepo = createContestRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ status: SportEventStatus.IN_PROGRESS, participantCount: 72 }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
      now: () => new Date(),
    }), COMMISSIONER_ROUTES);

    await expect(service.createContest(
      { leagueId: 'league-1' },
      {
        templateId: templateIdFor('TIERED'),
        name: 'Unavailable Event Contest',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        configuration: {
          maxEntriesPerSquad: 3,
          contestType: ContestType.TIERED,
          picksPerTier: 1,
          countedScores: 4,
        },
      },
    )).resolves.toBeDefined();
    expect(contestCoreRepo.create).toHaveBeenCalledTimes(1);
  });

  describe('createContest follows the one opening rule (#1932)', () => {
    const PAST = new Date('2026-04-20T12:00:00.000Z');
    const AHEAD = new Date('2026-05-20T12:00:00.000Z');
    /** The code Create contest refuses with for each reason the opening rule gives. */
    const CODE_FOR_REASON: Readonly<Record<string, string>> = {
      [ContestOpeningReason.EVENT_NOT_RELEASED]: 'SPORT_EVENT_NOT_RELEASED',
      [ContestOpeningReason.FIELD_NOT_LOADED]: 'SPORT_EVENT_FIELD_NOT_LOADED',
      [ContestOpeningReason.EVENT_STARTED]: 'CONTEST_FIRST_GAME_STARTED',
    };
    const EVENTS: Array<[string, Parameters<typeof createSportEventReader>[0]]> = [
      ['ready', { startDate: AHEAD, participantCount: 72 }],
      ['a draft', { status: SportEventStatus.DRAFT, startDate: AHEAD, participantCount: 72 }],
      ['without its field', { startDate: AHEAD, participantCount: 0 }],
      ['past its start', { startDate: PAST, participantCount: 72 }],
      ['in progress', { status: SportEventStatus.IN_PROGRESS, startDate: PAST, participantCount: 72 }],
      ['a draft past its start', { status: SportEventStatus.DRAFT, startDate: PAST, participantCount: 0 }],
      ['over', { status: SportEventStatus.COMPLETED, startDate: PAST, participantCount: 72 }],
    ];

    it.each(EVENTS)('for an event %s, refuses exactly when contestOpening is not OPEN, with the code of its reason', async (_name, event) => {
      const reader = createSportEventReader(event);
      const window = await contestOpening(
        { ...reader, nextSquaresLock: jest.fn().mockResolvedValue(null) },
        '11111111-1111-1111-1111-111111111111',
        withTypeDefinition({ contestType: ContestType.TIERED, scoring: PICK_EM_SCORING, coverage: { slotDefinitionIds: [] } }),
        CONTEST_MANAGEMENT_TEST_NOW,
      );
      const contestCoreRepo = createContestRepo();
      const service = calledVia(new ContestManagementService({
        contestTypeDefinitions,
        scoringFamilyDefinitions,
        offeringParticipants: NO_OFFERING_PARTICIPANTS,
        domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
        contests: contestCoreRepo,
        contestSetups: createContestConfigTemplateRepo(),
        configurations: createContestConfigurationRepo(),
        tiers: createSportEventTierServiceStub(),
        seasons: coverableSeasons(),
        sportEventReader: reader,
        cups: createCupKeeper(),
        planEntitlements: platinumEntitlements(),
        closedYears: noClosedYears,
        leagues: leaguesOf(),
        eventLists: eventLists(),
        now: () => CONTEST_MANAGEMENT_TEST_NOW,
      }), COMMISSIONER_ROUTES);

      const refusal = await service.createContest({ leagueId: 'league-1' }, {
        templateId: templateIdFor('TIERED'),
        name: 'One Rule Contest',
        sportEventIds: ['11111111-1111-1111-1111-111111111111'],
        contestType: 'TIERED',
        configuration: { maxEntriesPerSquad: 3, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
      }).then(() => null, (error: unknown) => codeOf(error) ?? 'no code');

      expect(refusal).toBe(window.opening === ContestOpening.OPEN ? null : CODE_FOR_REASON[window.reason ?? 'none']);
    });

    it.each([
      ['creates it while only an earlier slot is under way, its own slot still ahead', SeasonSlotStatus.SCHEDULED, AHEAD, null],
      ['refuses it with CONTEST_FIRST_GAME_STARTED once its own slot has started', SeasonSlotStatus.IN_PROGRESS, PAST, 'CONTEST_FIRST_GAME_STARTED'],
    ] as const)('on an event under way, judges by the slot the contest covers, not the event, and agrees with contestOpening: %s (#2639)', async (_name, slotStatus, slotStart, expected) => {
      const EVENT_ID = '11111111-1111-1111-1111-111111111111';
      const coveredSlot = { id: `season-slot-${EVENT_SLOT_DEFINITION_ID}`, status: slotStatus, locksAt: slotStart };
      const reader = createSportEventReader({ status: SportEventStatus.IN_PROGRESS, startDate: PAST, participantCount: 72 });
      reader.findSlots.mockResolvedValue(new Map([[EVENT_ID, [coveredSlot]]]));
      const seasons = coverableSeasons({ status: slotStatus, startsAt: slotStart });
      const window = await contestOpening(
        { ...reader, nextSquaresLock: jest.fn().mockResolvedValue(null) },
        EVENT_ID,
        withTypeDefinition({ contestType: ContestType.TIERED, scoring: PICK_EM_SCORING, coverage: { slotDefinitionIds: [] }, startSlot: { seasonSlotId: coveredSlot.id, slotDefinitionId: EVENT_SLOT_DEFINITION_ID } }),
        CONTEST_MANAGEMENT_TEST_NOW,
      );
      const contestCoreRepo = createContestRepo();
      const service = calledVia(new ContestManagementService({
        contestTypeDefinitions,
        scoringFamilyDefinitions,
        offeringParticipants: NO_OFFERING_PARTICIPANTS,
        domainEvents: testDomainEvents(),
        clutchCardOffering: offeringLeagues(),
        squadsYetToEnter: noneYetToEnter(),
        pollSizes: pollRankCounts(),
        contests: contestCoreRepo,
        contestSetups: createContestConfigTemplateRepo(),
        configurations: createContestConfigurationRepo(),
        tiers: createSportEventTierServiceStub(),
        seasons,
        sportEventReader: reader,
        cups: createCupKeeper(),
        planEntitlements: platinumEntitlements(),
        closedYears: noClosedYears,
        leagues: leaguesOf(),
        eventLists: eventLists(),
        now: () => CONTEST_MANAGEMENT_TEST_NOW,
      }), COMMISSIONER_ROUTES);

      const refusal = await service.createContest({ leagueId: 'league-1' }, {
        templateId: templateIdFor('TIERED'),
        name: 'Later Round Contest',
        sportEventIds: [EVENT_ID],
        contestType: 'TIERED',
        configuration: { maxEntriesPerSquad: 3, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
      }).then(() => null, (error: unknown) => codeOf(error) ?? 'no code');

      expect([refusal, window.opening]).toEqual([expected, expected === null ? ContestOpening.OPEN : ContestOpening.CLOSED]);
    });
  });

  describe('refusals and legacy rows', () => {
    const EVENT_ID = '11111111-1111-1111-1111-111111111111';
    const CREATE: CreateContestRequest = {
      templateId: templateIdFor('TIERED'),
      name: 'Masters Pool',
      sportEventIds: [EVENT_ID],
      contestType: 'TIERED',
      configuration: { maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
    };

    function build(options: {
      reader?: ReturnType<typeof createSportEventReader>;
      contestRepo?: ContestRepository;
      configurationRepo?: ContestConfigurationRepository;
      templateRepo?: ContestSetupRepository;
      closedYears?: ContestManagementServiceDeps['closedYears'];
    } = {}) {
      const contestRepo = options.contestRepo ?? createContestRepo();
      const configurationRepo = options.configurationRepo ?? createContestConfigurationRepo();
      const service = calledVia(new ContestManagementService({
        contestTypeDefinitions,
        scoringFamilyDefinitions,
        offeringParticipants: NO_OFFERING_PARTICIPANTS,
        domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
        contests: contestRepo,
        contestSetups: options.templateRepo ?? createContestConfigTemplateRepo(),
        configurations: configurationRepo,
        tiers: createSportEventTierServiceStub(),
        seasons: coverableSeasons(),
        sportEventReader: options.reader ?? createSportEventReader(),
        now: () => CONTEST_MANAGEMENT_TEST_NOW,
        cups: createCupKeeper(),
        planEntitlements: platinumEntitlements(),
        closedYears: options.closedYears ?? noClosedYears,
        leagues: leaguesOf(),
        eventLists: eventLists(),
      }), COMMISSIONER_ROUTES);
      return { service, contestRepo, configurationRepo };
    }

    it('refuses creating on an event an admin has not released, with SPORT_EVENT_NOT_RELEASED and no contest stored', async () => {
      const { service, contestRepo } = build({ reader: createSportEventReader({ status: SportEventStatus.DRAFT }) });

      await expect(service.createContest({ leagueId: 'league-1' }, CREATE))
        .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_RELEASED' });
      expect(contestRepo.create).not.toHaveBeenCalled();
    });

    it('refuses creating on an event that has already started, with CONTEST_FIRST_GAME_STARTED', async () => {
      const { service, contestRepo } = build({
        reader: createSportEventReader({ startDate: new Date('2026-04-23T08:00:00.000Z') }),
      });

      await expect(service.createContest({ leagueId: 'league-1' }, CREATE))
        .rejects.toMatchObject({ code: 'CONTEST_FIRST_GAME_STARTED' });
      expect(contestRepo.create).not.toHaveBeenCalled();
    });

    it('refuses creating on an unknown event with 404 SPORT_EVENT_NOT_FOUND', async () => {
      const reader = createSportEventReader();
      reader.findById.mockResolvedValue(null);
      const { service } = build({ reader });

      await expect(service.createContest({ leagueId: 'league-1' }, CREATE))
        .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
    });

    it('refuses an inactive template as not found', async () => {
      const templateRepo = createContestConfigTemplateRepo();
      const template = await templateRepo.findSetupById('any');
      (templateRepo.findSetupById as jest.Mock).mockResolvedValue({ ...template, active: false });
      const { service, contestRepo } = build({ templateRepo });

      await expect(service.createContest({ leagueId: 'league-1' }, { ...CREATE, templateId: expectDefined(template).id }))
        .rejects.toThrow('Contest configuration template not found');
      expect(contestRepo.create).not.toHaveBeenCalled();
    });

    it('answers 404 CONTEST_NOT_FOUND reading a contest that does not exist', async () => {
      const contestRepo = createContestRepo();
      (contestRepo.findWithDrawById as jest.Mock).mockResolvedValue(null);
      const { service } = build({ contestRepo });

      await expect(service.getContest('league-1', 'missing')).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    });

    it('refuses a settings change on an open contest with 409 CONTEST_CONFIGURATION_LOCKED and stores nothing', async () => {
      const contestRepo = createContestRepo();
      const contest = await contestRepo.findWithDrawById('contest-1');
      (contestRepo.findWithDrawById as jest.Mock).mockResolvedValue({ ...contest, status: ContestStatus.OPEN });
      const { service, configurationRepo } = build({ contestRepo });

      await expect(service.updateContestConfiguration('league-1', 'contest-1', { maxEntriesPerSquad: 2, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 3 }))
        .rejects.toMatchObject({ code: CONTEST_CONFIGURATION_LOCKED });
      expect(configurationRepo.editSettings).not.toHaveBeenCalled();
    });

    it('answers 404 CONTEST_NOT_FOUND changing settings of a contest with no contest row, and an internal error for one with no configuration', async () => {
      const configurationRepo = createContestConfigurationRepo();
      (configurationRepo.findForEditByContest as jest.Mock).mockResolvedValueOnce(null);
      await expect(build({ configurationRepo }).service.updateContestConfiguration('league-1', 'contest-1', expectDefined(CREATE.configuration)))
        .rejects.toThrow('has no configuration');

      const contestRepo = createContestRepo();
      (contestRepo.findWithDrawById as jest.Mock).mockResolvedValue(null);
      await expect(build({ contestRepo }).service.updateContestConfiguration('league-1', 'contest-1', expectDefined(CREATE.configuration)))
        .rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    });

    it('lists each championship year not yet closed with its sports leagues, oldest first, leaving a closed year out, so the Plan page never reads the clock (#2021)', async () => {
      const contestRepo = createContestRepo();
      (contestRepo.findSportLeagueIdsOfEveryYear as jest.Mock).mockResolvedValue(new Map([
        [2026, [PGA_TOUR_LEAGUE_ID]],
        [2024, [LPGA_TOUR_LEAGUE_ID]],
        [2025, [PGA_TOUR_LEAGUE_ID, LPGA_TOUR_LEAGUE_ID]],
      ]));
      const closedYears = { findYearNumbers: jest.fn().mockResolvedValue([2024]) };

      await expect(build({ contestRepo, closedYears }).service.listOpenYearSportLeagues('league-1')).resolves.toEqual([
        { championshipYear: 2025, sportLeagueIds: [PGA_TOUR_LEAGUE_ID, LPGA_TOUR_LEAGUE_ID] },
        { championshipYear: 2026, sportLeagueIds: [PGA_TOUR_LEAGUE_ID] },
      ]);
      expect(closedYears.findYearNumbers).toHaveBeenCalledWith('league-1');
    });

    it('refuses a settings change on a contest with no sport event, with 404 SPORT_EVENT_NOT_FOUND and nothing stored', async () => {
      const contestRepo = createContestRepo();
      const contest = await contestRepo.findWithDrawById('contest-1');
      (contestRepo.findWithDrawById as jest.Mock).mockResolvedValue({ ...contest, sportEventIds: [] });
      const { service, configurationRepo } = build({ contestRepo });

      await expect(service.updateContestConfiguration('league-1', 'contest-1', expectDefined(CREATE.configuration)))
        .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
      expect(configurationRepo.editSettings).not.toHaveBeenCalled();
    });

    it('answers 404 opening a draft whose event is gone', async () => {
      const reader = createSportEventReader();
      reader.findById.mockResolvedValue(null);
      await expect(build({ reader }).service.openContest('league-1', 'contest-1'))
        .rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND' });
    });

    it('answers an internal error opening a draft with no configuration, a state its one-transaction create rules out', async () => {
      const configurationRepo = createContestConfigurationRepo();
      (configurationRepo.findForEditByContest as jest.Mock).mockResolvedValue(null);

      await expect(build({ configurationRepo }).service.openContest('league-1', 'contest-1'))
        .rejects.toThrow('has no configuration');
    });
  });
});

describe('ContestManagementService whole-Season tiered and budget pools (#3075)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  /** The golf tiered setup made to cover a whole Season, with the tier service answering its pool as given. */
  function seasonService(pool: Array<{ valued: boolean; unvaluedParticipantIds: readonly string[]; outsideSeasonParticipantIds: readonly string[] }>) {
    const contests = createContestRepo();
    const templates = createContestConfigTemplateRepo();
    const seeded = createContestConfigTemplateRepo();
    jest.mocked(templates.findSetupById).mockImplementation(async (id: string) => {
      const template = expectDefined(await seeded.findSetupById(id));
      return { ...template, coverageMode: TemplateCoverageMode.SEASON };
    });
    const tiers = createSportEventTierServiceStub();
    const seasonPoolValues = jest.fn(async <Request,>(requests: readonly Request[]) => pool.map((value, index) => ({ ...value, request: expectDefined(requests[index]) })));
    Object.assign(tiers, { seasonPoolValues });
    const logger = fakeLogger();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests,
      contestSetups: templates,
      configurations: createContestConfigurationRepo(),
      tiers,
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
      logger,
    }), COMMISSIONER_ROUTES);
    const create = () => service.createContest({ leagueId: 'league-1' }, {
      templateId: templateIdFor('TIERED'),
      name: 'Full tournament tiers',
      sportEventIds: ['11111111-1111-1111-1111-111111111111'],
      contestType: 'TIERED',
      configuration: { maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
    });
    return { contests, create, seasonPoolValues, logger };
  }

  it('creates a whole-Season tiered contest once every Season team holds a tier in its first covered slot\'s set, asking about its event, covered slots and type', async () => {
    const { contests, create, seasonPoolValues } = seasonService([{ valued: true, unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] }]);

    await expect(create()).resolves.toBe('contest-1');

    expect(seasonPoolValues).toHaveBeenCalledWith([{ sportEventId: '11111111-1111-1111-1111-111111111111', coveredSlotDefinitionIds: [EVENT_SLOT_DEFINITION_ID], typeDefinition: typeDefinitionOf(ContestType.TIERED) }]);
    expect(contests.create).toHaveBeenCalledTimes(1);
  });

  it('refuses a whole-Season tiered contest with 409 CONTEST_SEASON_TEAMS_NOT_VALUED when a Season team holds no tier there or the set values a team outside the Season, logging the teams and writing nothing', async () => {
    const { contests, create, logger } = seasonService([{ valued: false, unvaluedParticipantIds: ['team-unplaced'], outsideSeasonParticipantIds: ['team-outside'] }]);

    await expect(create()).rejects.toMatchObject({ code: 'CONTEST_SEASON_TEAMS_NOT_VALUED' });

    expect(contests.create).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ unvaluedParticipantIds: ['team-unplaced'], outsideSeasonParticipantIds: ['team-outside'] });
  });

  it('refuses it the same way when the pool answer holds no value for it, naming no team', async () => {
    const { contests, create, logger } = seasonService([]);

    await expect(create()).rejects.toMatchObject({ code: 'CONTEST_SEASON_TEAMS_NOT_VALUED' });

    expect(contests.create).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ unvaluedParticipantIds: [], outsideSeasonParticipantIds: [] });
  });
});

describe('ContestManagementService budget rules (#93)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const budgetRequest = (configuration: { rosterSize: number; countedScores: number }): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.BUDGET_PICK),
    name: 'Masters Budget',
    sportEventIds: ['11111111-1111-1111-1111-111111111111'],
    contestType: ContestType.BUDGET_PICK,
    configuration: { contestType: ContestType.BUDGET_PICK, maxEntriesPerSquad: 1, ...configuration },
  });

  /** The event `createSportEventReader` answers. */
  const BUDGET_EVENT_ID = '11111111-1111-1111-1111-111111111111';

  /** The service over `reader`'s event, whose covered slot is priced against `salaryCap` (#2050). */
  function budgetService(reader: ReturnType<typeof createSportEventReader>, salaryCap: number | null) {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(0, false, { [BUDGET_EVENT_ID]: salaryCap }),
      seasons: coverableSeasons(),
      sportEventReader: reader,
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, contestConfigurationRepo, service };
  }

  it('creates a budget contest under its event\'s salary cap, storing only the commissioner\'s rules, never the cap (#2050)', async () => {
    const { service } = budgetService(createSportEventReader({
      activeFieldPrices: [12_000, 9_400, 7_700, 6_400, 6_000, 6_000, 6_000],
    }), 50_000);

    await service.createContest({ leagueId: 'league-1' }, budgetRequest({ rosterSize: 6, countedScores: 4 }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      templateId: templateIdFor(ContestType.BUDGET_PICK),
      rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 },
      maxEntriesPerSquad: 1,
    }), null);
  });

  it.each([
    ['a budget contest', ContestType.BUDGET_PICK, 50_000],
    ['a tiered contest', ContestType.TIERED, null],
  ])('answers %s\'s salary cap from its first covered slot, which its rules never carry', async (_case, contestType, expected) => {
    const { contestCoreRepo, contestConfigurationRepo, service } = budgetService(createSportEventReader(), 50_000);
    (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue(withTypeDefinition({
      id: 'contest-1',
      leagueId: 'league-1',
      leagueStatus: LeagueStatus.ACTIVE,
      sportEventIds: [BUDGET_EVENT_ID],
      name: 'Masters Budget',
      status: ContestStatus.DRAFT,
      contestType,
      coveredSeasonSlotIds: ['season-slot-1'],
      coveredSlots: [buildCoveredSlot({ seasonSlotId: 'season-slot-1', slotDefinitionId: EVENT_SLOT_DEFINITION_ID, sportEventId: BUDGET_EVENT_ID })],
      coveredSlotDefinitionIds: [EVENT_SLOT_DEFINITION_ID],
      createdAt: new Date('2026-04-07T12:00:00.000Z'),
      updatedAt: new Date('2026-04-07T12:00:00.000Z'),
    }));
    (contestConfigurationRepo.findForEditByContest as jest.Mock).mockResolvedValue({
      scoring: GOLF_TEMPLATE_SCORING,
      id: 'config-1',
      contestId: 'contest-1',
      contestType,
      rules: contestType === ContestType.BUDGET_PICK
        ? { contestType, rosterSize: 2, countedScores: 2 }
        : { contestType, picksPerTier: 1, countedScores: 2 },
      maxEntriesPerSquad: 1,
      createdAt: new Date('2026-04-07T12:00:01.000Z'),
      updatedAt: new Date('2026-04-07T12:00:01.000Z'),
    });

    const detail = await service.getContest('league-1', 'contest-1');

    expect(detail.salaryCap).toBe(expected);
    expect(detail.configuration).not.toHaveProperty('salaryCap');
  });

  it('refuses budget rules on an event whose field was never priced with 409 CONTEST_EVENT_NOT_PRICED, writing nothing', async () => {
    const { contestCoreRepo, service } = budgetService(createSportEventReader(), null);

    await expect(service.createContest({ leagueId: 'league-1' }, budgetRequest({ rosterSize: 6, countedScores: 6 })))
      .rejects.toMatchObject({ code: CONTEST_EVENT_NOT_PRICED });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it.each([
    ['the cheapest roster costs more than the cap', [40, 40, 30, 20], 3],
    ['the field has fewer priced golfers than the roster holds', [10, 10], 3],
  ])('refuses a budget roster nobody could afford when %s, with 409 CONTEST_BUDGET_UNFILLABLE', async (_case, prices, rosterSize) => {
    const { contestCoreRepo, service } = budgetService(createSportEventReader({ activeFieldPrices: prices }), 80);

    await expect(service.createContest({ leagueId: 'league-1' }, budgetRequest({ rosterSize, countedScores: 1 })))
      .rejects.toMatchObject({ code: CONTEST_BUDGET_UNFILLABLE });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('accepts a roster whose cheapest golfers fit the cap to the cent', async () => {
    const { service } = budgetService(createSportEventReader({
      activeFieldPrices: [33.34, 33.33, 33.33],
    }), 100);

    await service.createContest({ leagueId: 'league-1' }, budgetRequest({ rosterSize: 3, countedScores: 3 }));

    expect(configurationWrites).toHaveBeenCalled();
  });

  it('refuses more counted scores than the roster holds with 422 CONTEST_BUDGET_FIELD_OUT_OF_RANGE', async () => {
    const { contestCoreRepo, service } = budgetService(createSportEventReader({ activeFieldPrices: [1, 1, 1, 1, 1, 1] }), 50_000);

    await expect(service.createContest({ leagueId: 'league-1' }, budgetRequest({ rosterSize: 4, countedScores: 5 })))
      .rejects.toMatchObject({ code: CONTEST_BUDGET_FIELD_OUT_OF_RANGE });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses rules of another contest type than the contest\'s, on create and on update', async () => {
    const { contestCoreRepo, contestConfigurationRepo, service } = budgetService(createSportEventReader({
      activeFieldPrices: [1, 1, 1, 1, 1, 1],
    }), 50_000);

    await expect(service.createContest({ leagueId: 'league-1' }, { ...budgetRequest({ rosterSize: 6, countedScores: 6 }), contestType: ContestType.TIERED, templateId: templateIdFor(ContestType.TIERED) }))
      .rejects.toMatchObject({ code: CONTEST_RULES_CONTEST_TYPE_MISMATCH });
    // The stored contest is tiered: budget rules cannot replace its rules.
    await expect(service.updateContestConfiguration('league-1', 'contest-1', {
      contestType: ContestType.BUDGET_PICK,
      maxEntriesPerSquad: null,
      rosterSize: 6,
      countedScores: 6,
    })).rejects.toMatchObject({ code: CONTEST_RULES_CONTEST_TYPE_MISMATCH });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
    expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();
  });
  it('refuses to open a budget draft whose event field, after withdrawals, can no longer fill the roster under the cap, saving nothing', async () => {
    const { contestCoreRepo, contestConfigurationRepo, service } = budgetService(createSportEventReader({
      activeFieldPrices: [60, 50],
    }), 100);
    (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue(withTypeDefinition({
      id: 'contest-1',
      leagueId: 'league-1',
      leagueStatus: LeagueStatus.ACTIVE,
      sportEventIds: ['11111111-1111-1111-1111-111111111111'],
      name: 'Masters Budget',
      status: ContestStatus.DRAFT,
      contestType: ContestType.BUDGET_PICK,
      coveredSlots: [],
      createdAt: new Date('2026-04-07T12:00:00.000Z'),
      updatedAt: new Date('2026-04-07T12:00:00.000Z'),
    }));
    (contestConfigurationRepo.findForEditByContest as jest.Mock).mockResolvedValue({
      scoring: GOLF_TEMPLATE_SCORING,
      id: 'config-1',
      contestId: 'contest-1',
      contestType: ContestType.BUDGET_PICK,
      rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
      maxEntriesPerSquad: 1,
      createdAt: new Date('2026-04-07T12:00:01.000Z'),
      updatedAt: new Date('2026-04-07T12:00:01.000Z'),
    });

    await expect(service.openContest('league-1', 'contest-1'))
      .rejects.toMatchObject({ code: CONTEST_BUDGET_UNFILLABLE });
    expect(contestCoreRepo.moveStatus).not.toHaveBeenCalled();
    expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();
  });
});

describe('ContestManagementService random-draw rules (#601)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const drawRequest = (configuration: { picksPerEntry: number; countedScores: number }): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.RANDOM_DRAW),
    name: 'Masters Sweepstake',
    sportEventIds: ['11111111-1111-1111-1111-111111111111'],
    contestType: ContestType.RANDOM_DRAW,
    configuration: { contestType: ContestType.RANDOM_DRAW, maxEntriesPerSquad: 1, ...configuration },
  });

  function drawService() {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, contestConfigurationRepo, service };
  }

  it('creates a golf random-draw contest storing how many golfers the draw deals each entry, with no prices or tiers needed', async () => {
    const { service } = drawService();

    await service.createContest({ leagueId: 'league-1' }, drawRequest({ picksPerEntry: 3, countedScores: 2 }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      templateId: templateIdFor(ContestType.RANDOM_DRAW),
      rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 3, countedScores: 2 },
      maxEntriesPerSquad: 1,
    }), null);
  });

  it('refuses more counted scores than the draw deals an entry with 422 CONTEST_DRAW_FIELD_OUT_OF_RANGE, writing nothing', async () => {
    const { contestCoreRepo, service } = drawService();

    await expect(service.createContest({ leagueId: 'league-1' }, drawRequest({ picksPerEntry: 2, countedScores: 3 })))
      .rejects.toMatchObject({ code: CONTEST_DRAW_FIELD_OUT_OF_RANGE });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });
});

describe('ContestManagementService finish-position scoring (#622)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const WIN_PLACE_SHOW: ContestScoringSettings = {
    scoringDefinition: 'FINISH_POSITION_POINTS',
    settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 },
  };
  const drawRules = { contestType: ContestType.RANDOM_DRAW, maxEntriesPerSquad: 1, picksPerEntry: 1, countedScores: 1 } as const;
  // The draft the stub configuration repository holds is a tiered one.
  const tieredRules = { contestType: ContestType.TIERED, maxEntriesPerSquad: 1, picksPerTier: 1, countedScores: 3 } as const;
  const raceRequest = (overrides: Partial<CreateContestRequest> = {}): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.RANDOM_DRAW),
    name: 'Derby Sweepstake',
    sportEventIds: ['11111111-1111-1111-1111-111111111111'],
    contestType: ContestType.RANDOM_DRAW,
    configuration: drawRules,
    ...overrides,
  });

  /** A horse racing draft scored by `storedScoring`, made from a random draw template scored by Win / Place / Show. */
  function raceService(storedScoring: ContestScoringSettings = WIN_PLACE_SHOW) {
    const contestCoreRepo = createContestRepo();
    const templateRepo = createContestConfigTemplateRepo(WIN_PLACE_SHOW);
    jest.mocked(templateRepo.findSetupById).mockResolvedValue(withTypeDefinition({
      id: '99999999-9999-4999-8999-999999999999',
      sportLeagueId: PGA_TOUR_LEAGUE_ID,
      coverageMode: TemplateCoverageMode.ONE_SLOT,
      tiebreaker: null,
      scoring: WIN_PLACE_SHOW,
      slots: [EVENT_SLOT],
      contestType: ContestType.RANDOM_DRAW,
      templateKey: 'horse-racing-random-draw-win-place-show',
      name: 'Random draw, Win/Place/Show',
      description: 'Horse racing random draw',
      sortOrder: 3,
      isDefault: false,
      active: true,
      rules: drawRules,
      maxEntriesPerSquad: null,
      createdAt: new Date('2026-04-07T12:00:00.000Z'),
      updatedAt: new Date('2026-04-07T12:00:00.000Z'),
    }));
    const configurations = createContestConfigurationRepo(storedScoring);
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: templateRepo,
      configurations,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ sport: Sport.HORSE_RACING, playsMatches: false }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, configurations, service, templateRepo };
  }

  it('creates a horse racing contest scored by the place points it was sent', async () => {
    const { service } = raceService();
    const scoring: ContestScoringSettings = {
      scoringDefinition: 'FINISH_POSITION_POINTS',
      settings: { places: [{ place: 1, points: 10 }, { place: 2, points: 6 }, { place: 3, points: 3 }, { place: 4, points: 1 }], didNotFinishPoints: 0 },
    };

    await service.createContest({ leagueId: 'league-1' }, raceRequest({ configuration: { ...drawRules, scoring } }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring }), null);
  });

  it('creates a horse racing contest from a template scored by the template\'s place points when no scoring is sent', async () => {
    const { service } = raceService();

    await service.createContest({ leagueId: 'league-1' }, raceRequest({
      templateId: '99999999-9999-4999-8999-999999999999',
      configuration: { ...drawRules, countedScores: 1 },
    }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring: WIN_PLACE_SHOW }), null);
  });

  it('refuses golf\'s to-par scoring on a horse racing contest with 422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED, writing nothing', async () => {
    const { contestCoreRepo, service } = raceService();

    await expect(service.createContest({ leagueId: 'league-1' }, raceRequest({
      configuration: { ...drawRules, scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } },
    }))).rejects.toMatchObject({ code: CONTEST_SCORING_DEFINITION_NOT_ALLOWED });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses to create a roster contest from a setup that scores no participant, an invariant every migration and write keeps, writing nothing', async () => {
    const { contestCoreRepo, service, templateRepo } = raceService();
    const template = expectDefined(await templateRepo.findSetupById('99999999-9999-4999-8999-999999999999'), 'the race template');
    jest.mocked(templateRepo.findSetupById).mockResolvedValue({ ...template, scoring: CORRECT_PICK_SCORING });

    await expect(service.createContest({ leagueId: 'league-1' }, raceRequest({
      templateId: '99999999-9999-4999-8999-999999999999',
      configuration: { ...drawRules, countedScores: 1 },
    }))).rejects.toThrow('scores by CORRECT_PICK, which scores no participant');
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  /** A basketball random draw, its template scored by knockout round points doubling each round. */
  function basketballService(bracketProblem: string | null = null, knockoutProblem: string | null = bracketProblem) {
    const contestCoreRepo = createContestRepo();
    const configurations = createContestConfigurationRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 })),
      configurations,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader({ sport: Sport.BASKETBALL, playsMatches: true, bracketProblem, knockoutProblem }),
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, configurations, service };
  }

  const FLAT_KNOCKOUT = knockoutScoring({ pointsPerWin: 1, roundMultiplier: 1, upsetBonusPerSeed: 0 });

  // #715: a regular-season week's games form no bracket, so there are no rounds to score a team by.
  it('refuses knockout round points on an event whose games form no bracket (a regular-season week) with 422 CONTEST_EVENT_NOT_A_BRACKET, writing nothing', async () => {
    const { contestCoreRepo, service } = basketballService('its last round has 16 games, not one final');

    await expect(service.createContest({ leagueId: 'league-1' }, raceRequest({
      name: 'Week Pool',
      configuration: { ...drawRules, scoring: FLAT_KNOCKOUT },
    }))).rejects.toMatchObject({ code: CONTEST_EVENT_NOT_A_BRACKET });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a random draw scored by knockout round points on a slate of one-off games (a season\'s bowls), though its games form no bracket (#2225)', async () => {
    const { contestCoreRepo, service } = basketballService('its final has 0 games, not one', null);

    await service.createContest({ leagueId: 'league-1' }, raceRequest({ name: 'Bowl Sweepstakes', configuration: { ...drawRules, scoring: FLAT_KNOCKOUT } }));

    expect(contestCoreRepo.create).toHaveBeenCalled();
    // The setup's setting a request leaves out is kept: this setup scores no win before the knockout rounds.
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring: { ...FLAT_KNOCKOUT, settings: { ...FLAT_KNOCKOUT.settings, nonKnockoutPointsPerWin: null } } }), null);
  });

  it('creates a basketball contest scored by the points per win, round multiplier and upset bonus sent, whatever rounds its event has', async () => {
    const { service } = basketballService();
    const scoring = knockoutScoring({ pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 3 });

    await service.createContest({ leagueId: 'league-1' }, raceRequest({ name: 'Bracket Pool', configuration: { ...drawRules, scoring } }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring: { ...scoring, settings: { ...scoring.settings, nonKnockoutPointsPerWin: null } } }), null);
  });

  it('creates a basketball contest sent no scoring with its template\'s knockout settings', async () => {
    const { service } = basketballService();

    await service.createContest({ leagueId: 'league-1' }, raceRequest({ name: 'Bracket Pool' }));

    expect(configurationWrites).toHaveBeenCalledWith(
      expect.objectContaining({ scoring: knockoutScoring({ pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 }) }),
      null,
    );
  });

  it('keeps a draft\'s place points when a rules update sends no scoring, writing no scoring', async () => {
    const kept: ContestScoringSettings = {
      scoringDefinition: 'FINISH_POSITION_POINTS',
      settings: { places: [{ place: 1, points: 7 }, { place: 2, points: 2 }], didNotFinishPoints: 0 },
    };
    const { configurations, service } = raceService(kept);

    const result = await service.updateContestConfiguration('league-1', 'contest-1', tieredRules);

    expect(jest.mocked(configurations.editSettings).mock.calls[0]?.[1]).not.toHaveProperty('scoring');
    expect(result.configuration.scoring).toEqual(kept);
  });

  it('replaces a draft\'s place points with the ones a rules update sends', async () => {
    const { configurations, service } = raceService();
    const scoring: ContestScoringSettings = {
      scoringDefinition: 'FINISH_POSITION_POINTS',
      settings: { places: [{ place: 1, points: 3 }, { place: 2, points: 2 }, { place: 3, points: 1 }], didNotFinishPoints: 0 },
    };

    await service.updateContestConfiguration('league-1', 'contest-1', { ...tieredRules, scoring });

    expect(configurations.editSettings).toHaveBeenCalledWith('config-1', expect.objectContaining({ scoring }));
  });

  it('refuses a rules update sending scoring of another definition than the draft\'s with 422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED, writing nothing', async () => {
    const { configurations, service } = raceService();

    await expect(service.updateContestConfiguration('league-1', 'contest-1', { ...tieredRules, scoring: FLAT_KNOCKOUT }))
      .rejects.toMatchObject({ code: CONTEST_SCORING_DEFINITION_NOT_ALLOWED });
    expect(configurations.editSettings).not.toHaveBeenCalled();
  });
});

// #713: a contest covers one or more events of one sport league, kept in start-date order.
describe('ContestManagementService — a contest of several events', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const MASTERS = '22222222-2222-4222-8222-222222222222';
  const PGA = '33333333-3333-4333-8333-333333333333';
  const US_OPEN = '44444444-4444-4444-8444-444444444444';
  const LPGA_MAJOR = '55555555-5555-4555-8555-555555555555';

  interface ReaderEvent {
    status: SportEventStatus;
    sportLeagueId: string;
    championshipYear: number;
  }

  /** A reader over several events, each the default eligible PGA Tour event unless overridden. */
  function multiEventReader(events: Array<{ id: string; startDate: string } & Partial<ReaderEvent>>) {
    const byId = new Map(events.map((event) => [event.id, {
      status: SportEventStatus.SCHEDULED,
      sport: Sport.GOLF,
      sportLeagueId: PGA_TOUR_LEAGUE_ID,
      playsMatches: false,
      participantCount: 72,
      rounds: 4,
      championshipYear: 2026,
      ...event,
      sportLeagueSeasonId: `season-${String(event.championshipYear ?? 2026)}`,
      startDate: new Date(event.startDate),
    }]));
    return {
      findById: jest.fn().mockImplementation(async (id: string) => byId.get(id) ?? null),
      findByIds: jest.fn().mockImplementation(async (ids: readonly string[]) => ids.flatMap((id) => byId.get(id) ?? [])),
      findSlots: jest.fn(async () => new Map()),
      findActiveFieldPrices: jest.fn(async (asks: readonly unknown[]) => asks.map(() => [10, 10, 10])),
      countEventGames: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, gamesOnEverySlot({ games: 0 })]))),
      findBracketProblems: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, null]))),
      isSlotFieldDecided: jest.fn().mockResolvedValue(true),
      isPlayerSetBuilt: jest.fn().mockResolvedValue(true),
      areSetsPriced: jest.fn(async (asks: readonly unknown[]) => asks.map(() => true)),
      findKnockoutProblems: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, null]))),
      countCoveredRounds: jest.fn().mockResolvedValue(4),
      findCutoffTimings: mockFn<ContestCreateSportEventReader['findCutoffTimings']>(async (sportEvents, cutoff) => sportEvents.map((sportEvent) => cutoffTiming(testSlotsLockedAtStart(cutoff, sportEvent), sportEvent, []))),
      findSquaresGameSlot: jest.fn().mockResolvedValue(null),
      findSquaresGameIdsInSlot: jest.fn().mockResolvedValue([]),
      findSquaresGameChoices: jest.fn().mockResolvedValue([]),
      findFieldTeamNames: jest.fn().mockResolvedValue(new Map()),
      findEventShapes: jest.fn(async () => []),
    };
  }

  const NEXT_MASTERS = '66666666-6666-4666-8666-666666666666';
  /** Each event's one Season slot. */
  const slotOf = (sportEventId: string) => `season-slot-${sportEventId}`;
  /** Every event's Season slot, playing the definition the template lists. */
  const eachEventsSlot = (): Pick<SeasonSlotEventsReads, 'findCoverableSlots' | 'findCurrentSeasonSlots'> => ({
    findCurrentSeasonSlots: jest.fn(async () => []),
    findCoverableSlots: jest.fn(async (_seasonId: string, slotDefinitionIds: readonly string[]) => [MASTERS, PGA, US_OPEN, LPGA_MAJOR, NEXT_MASTERS]
      .flatMap((sportEventId) => slotDefinitionIds.map((slotDefinitionId) => ({
        // Test slots, standing on their events' timing.
        id: slotOf(sportEventId), slotDefinitionId, seasonCompetitionId: 'season-competition-regular', sportEventId, isTestData: true, status: SeasonSlotStatus.SCHEDULED, startsAt: null, locksAt: null, label: null,
      })))),
  });
  /** The fixture templates, covering all their listed slots: every slot of the chosen events. */
  const allListedTemplates = () => {
    const templates = createContestConfigTemplateRepo();
    const one = jest.mocked(templates.findSetupById).getMockImplementation();
    jest.mocked(templates.findSetupById).mockImplementation(async (id: string) => {
      const template = await expectDefined(one)(id);
      return template && { ...template, coverageMode: TemplateCoverageMode.ALL_LISTED };
    });
    return templates;
  };

  const READER_EVENTS = [
    { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
    { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
    { id: US_OPEN, startDate: '2026-06-18T12:00:00.000Z' },
    { id: LPGA_MAJOR, startDate: '2026-06-25T12:00:00.000Z', sportLeagueId: LPGA_TOUR_LEAGUE_ID },
  ];

  function build(options: {
    reader?: ReturnType<typeof multiEventReader>;
    contest?: Record<string, unknown>;
    planEntitlements?: ContestManagementServiceDeps['planEntitlements'];
    leagueStatus?: LeagueStatus;
    storedConfigJson?: { contestType: typeof ContestType.BUDGET_PICK; rosterSize: number; countedScores: number };
    /** Each event's salary cap, its covered slot's own (#2050). */
    salaryCaps?: Readonly<Record<string, number | null>>;
    contestSetups?: ContestManagementServiceDeps['contestSetups'];
    seasons?: Pick<SeasonSlotEventsReads, 'findCoverableSlots' | 'findCurrentSeasonSlots'>;
    clutchCardOffering?: ReturnType<typeof offeringLeagues>;
  } = {}) {
    const contestRepo = createContestRepo();
    const cupsAsked: string[] = [];
    if (options.contest) {
      const contest = withTypeDefinition({
        id: 'contest-1',
        leagueId: 'league-1',
        leagueStatus: LeagueStatus.ACTIVE,
        sportEventIds: [MASTERS],
        name: 'Majors Pool',
        status: ContestStatus.DRAFT,
        contestType: ContestType.TIERED,
        sportLeagueSeasonId: 'season-2026',
        championshipYear: 2026,
        createdAt: new Date('2026-04-07T12:00:00.000Z'),
        updatedAt: new Date('2026-04-07T12:00:00.000Z'),
        ...options.contest,
      });
      const sportEventIds = contest.sportEventIds;
      (contestRepo.findRowById as jest.Mock).mockResolvedValue(contest);
      (contestRepo.findWithDrawById as jest.Mock).mockResolvedValue(withTypeDefinition({
        ...contest,
        coveredSeasonSlotIds: sportEventIds.map(slotOf),
        coveredSlotDefinitionIds: sportEventIds.map(() => EVENT_SLOT_DEFINITION_ID),
        coveredSlots: [],
      }));
    }
    const configurationRepo = createContestConfigurationRepo();
    const logger = fakeLogger();
    if (options.storedConfigJson) {
      (configurationRepo.findForEditByContest as jest.Mock).mockResolvedValue({
        scoring: GOLF_TEMPLATE_SCORING,
        id: 'config-1',
        contestId: 'contest-1',
        templateId: templateIdFor(options.storedConfigJson.contestType),
        contestType: options.storedConfigJson.contestType,
        rules: options.storedConfigJson,
        maxEntriesPerSquad: 1,
        createdAt: new Date('2026-04-07T12:00:00.000Z'),
        updatedAt: new Date('2026-04-07T12:00:00.000Z'),
      });
    }
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      domainEvents: testDomainEvents(),
      clutchCardOffering: options.clutchCardOffering ?? offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestRepo,
      contestSetups: options.contestSetups ?? allListedTemplates(),
      configurations: configurationRepo,
      tiers: createSportEventTierServiceStub(0, false, options.salaryCaps),
      seasons: options.seasons ?? eachEventsSlot(),
      sportEventReader: options.reader ?? multiEventReader(READER_EVENTS),
      now: () => CONTEST_MANAGEMENT_TEST_NOW,
      cups: createCupKeeper(cupsAsked),
      planEntitlements: options.planEntitlements ?? platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(options.leagueStatus),
      eventLists: eventLists(),
      logger,
    }), COMMISSIONER_ROUTES);
    return { service, contestRepo, configurationRepo, cupsAsked, logger };
  }

  const tiered = (sportEventIds: string[]): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.TIERED),
    name: 'Majors Pool',
    sportEventIds,
    contestType: 'TIERED',
    configuration: { maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
  });

  it('creates a contest on several events of one sport league, covering each event\'s slot in play order whatever order they were sent in', async () => {
    const { service, contestRepo } = build();

    await service.createContest({ leagueId: 'league-1' }, tiered([US_OPEN, MASTERS, PGA]));

    expect(contestRepo.create).toHaveBeenCalledWith(expect.objectContaining({ seasonSlotIds: [MASTERS, PGA, US_OPEN].map(slotOf) }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
  });

  it('refuses a contest on events of two Seasons with 422 CONTEST_EVENTS_SEASON_MISMATCH, creating nothing', async () => {
    const { service, contestRepo } = build({
      reader: multiEventReader([...READER_EVENTS, { id: NEXT_MASTERS, startDate: '2027-04-08T12:00:00.000Z', championshipYear: 2027 }]),
    });

    await expect(service.createContest({ leagueId: 'league-1' }, tiered([MASTERS, NEXT_MASTERS])))
      .rejects.toMatchObject({ code: 'CONTEST_EVENTS_SEASON_MISMATCH' });
    expect(contestRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a contest on an event holding no slot its template lists with 422 CONTEST_COVERAGE_NO_LISTED_SLOT, creating nothing', async () => {
    const { service, contestRepo } = build({ seasons: { findCurrentSeasonSlots: jest.fn(async () => []), findCoverableSlots: jest.fn().mockResolvedValue([]) } });

    await expect(service.createContest({ leagueId: 'league-1' }, tiered([MASTERS])))
      .rejects.toMatchObject({ code: 'CONTEST_COVERAGE_NO_LISTED_SLOT' });
    expect(contestRepo.create).not.toHaveBeenCalled();
  });

  it('refuses changing the event of a contest whose template is gone with 404 CONTEST_CONFIG_TEMPLATE_NOT_FOUND, changing nothing', async () => {
    const contestSetups = createContestConfigTemplateRepo();
    jest.mocked(contestSetups.findSetupById).mockResolvedValue(null);
    const { service, contestRepo } = build({ contest: { status: ContestStatus.DRAFT }, contestSetups });

    await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
      .rejects.toMatchObject({ code: 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND' });
    expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
  });

  it('refuses a contest mixing two sport leagues\' events with CONTEST_EVENTS_LEAGUE_MISMATCH, creating nothing', async () => {
    const { service, contestRepo } = build();

    await expect(service.createContest({ leagueId: 'league-1' }, tiered([MASTERS, LPGA_MAJOR])))
      .rejects.toMatchObject({ code: 'CONTEST_EVENTS_LEAGUE_MISMATCH' });
    expect(contestRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a random-draw contest on more than one event with CONTEST_DRAW_SINGLE_EVENT, creating nothing', async () => {
    const { service, contestRepo } = build();

    await expect(service.createContest({ leagueId: 'league-1' }, {
      templateId: templateIdFor(ContestType.RANDOM_DRAW),
      name: 'Draw',
      sportEventIds: [MASTERS, PGA],
      contestType: ContestType.RANDOM_DRAW,
      configuration: { contestType: ContestType.RANDOM_DRAW, maxEntriesPerSquad: 1, picksPerEntry: 1, countedScores: 1 },
    })).rejects.toMatchObject({ code: 'CONTEST_DRAW_SINGLE_EVENT' });
    expect(contestRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a Clutch Card on a sport league that cannot score or tier players with 422 CONTEST_CLUTCH_CARD_NOT_OFFERED, creating nothing (#2030)', async () => {
    const { service, contestRepo } = build({ clutchCardOffering: offeringLeagues(false) });

    await expect(service.createContest({ leagueId: 'league-1' }, {
      templateId: templateIdFor(ContestType.CLUTCH_CARD),
      name: 'Clutch',
      sportEventIds: [MASTERS],
      contestType: ContestType.CLUTCH_CARD,
      configuration: { contestType: ContestType.CLUTCH_CARD, maxEntriesPerSquad: 1, picksPerTier: 1, countedScores: 1 },
    })).rejects.toMatchObject({ code: 'CONTEST_CLUTCH_CARD_NOT_OFFERED' });
    expect(contestRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a budget contest whose events were priced against different salary caps with 409 CONTEST_BUDGET_SALARY_CAP_MISMATCH', async () => {
    const { service, contestRepo } = build({
      reader: multiEventReader([
        { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
        { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
      ]),
      salaryCaps: { [MASTERS]: 100, [PGA]: 200 },
    });

    await expect(service.createContest({ leagueId: 'league-1' }, {
      templateId: templateIdFor(ContestType.BUDGET_PICK),
      name: 'Budget Majors',
      sportEventIds: [MASTERS, PGA],
      contestType: ContestType.BUDGET_PICK,
      configuration: { contestType: ContestType.BUDGET_PICK, maxEntriesPerSquad: 1, rosterSize: 2, countedScores: 2 },
    })).rejects.toMatchObject({ code: 'CONTEST_BUDGET_SALARY_CAP_MISMATCH' });
    expect(contestRepo.create).not.toHaveBeenCalled();
  });

  describe('changing the event and starting slot of a contest in Set up', () => {
    it('answers an internal error changing the event of a contest with no configuration, changing nothing', async () => {
      const { service, contestRepo, configurationRepo } = build({ contest: { status: ContestStatus.DRAFT } });
      jest.mocked(configurationRepo.findForEditByContest).mockResolvedValue(null);

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toThrow('has no configuration');
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('moves a draft to another event, covering that event\'s slot', async () => {
      const { service, contestRepo } = build({ contest: { status: ContestStatus.DRAFT } });

      await service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] });

      expect(contestRepo.replaceCoveredSlots).toHaveBeenCalledWith('contest-1', 'league-1', [PGA].map(slotOf), [ContestStatus.DRAFT], expect.any(Date), []);
    });

    it('refuses a change once the contest has left Set up with 409 CONTEST_EVENTS_LOCKED, changing nothing', async () => {
      for (const status of [ContestStatus.OPEN, ContestStatus.ACTIVE, ContestStatus.COMPLETED]) {
        const { service, contestRepo, configurationRepo } = build({ contest: { status } });

        await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
          .rejects.toMatchObject({ code: CONTEST_EVENTS_LOCKED });
        expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
        expect(configurationRepo.editSettings).not.toHaveBeenCalled();
      }
    });

    it('refuses a contest that opened after it was read with 409 CONTEST_EVENTS_LOCKED, its rules unchanged, since the write checks Set up again under the contest row lock', async () => {
      const { service, contestRepo, configurationRepo } = build({
        reader: multiEventReader([
          { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
          { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
        ]),
        salaryCaps: { [MASTERS]: 100, [PGA]: 200 },
        contest: { status: ContestStatus.DRAFT, contestType: ContestType.BUDGET_PICK },
        storedConfigJson: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
      });
      jest.mocked(contestRepo.replaceCoveredSlots).mockResolvedValue({ status: 'notInStatus' });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toMatchObject({ code: CONTEST_EVENTS_LOCKED });
      expect(configurationRepo.editSettings).not.toHaveBeenCalled();
    });

    it('refuses moving a contest onto the slots the league already runs another contest of its type on with 409 CONTEST_ALREADY_RUNNING naming that contest, changing nothing', async () => {
      const { service, contestRepo, configurationRepo } = build({
        reader: multiEventReader([
          { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
          { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
        ]),
        salaryCaps: { [MASTERS]: 100, [PGA]: 200 },
        contest: { status: ContestStatus.DRAFT, contestType: ContestType.BUDGET_PICK },
        storedConfigJson: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
      });
      const moving = await contestRepo.findWithDrawById('contest-1');
      if (moving === null) throw new Error('the contest under test is read');
      jest.mocked(contestRepo.replaceCoveredSlots).mockResolvedValue({ status: 'alreadyRunning', contest: { ...moving, id: 'contest-2', name: 'Majors Budget' } });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toMatchObject({ code: CONTEST_ALREADY_RUNNING, message: expect.stringContaining('"Majors Budget"') as unknown });
      expect(configurationRepo.editSettings).not.toHaveBeenCalled();
    });

    it('passes the confirmed contests of other presets to the move, and refuses with 409 CONTEST_SAME_FORMAT_RUNNING naming one it has not confirmed', async () => {
      const { service, contestRepo, configurationRepo } = build({
        reader: multiEventReader([
          { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
          { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
        ]),
        salaryCaps: { [MASTERS]: 100, [PGA]: 200 },
        contest: { status: ContestStatus.DRAFT, contestType: ContestType.BUDGET_PICK },
        storedConfigJson: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
      });
      const moving = await contestRepo.findWithDrawById('contest-1');
      if (moving === null) throw new Error('the contest under test is read');
      jest.mocked(contestRepo.replaceCoveredSlots).mockResolvedValue({ status: 'sameFormatRunning', contests: [{ ...moving, id: 'contest-3', name: 'Majors Best Four' }] });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA], confirmedSameFormatContestIds: ['contest-2'] }))
        .rejects.toMatchObject({ code: CONTEST_SAME_FORMAT_RUNNING, message: expect.stringContaining('"Majors Best Four"') as unknown });
      expect(contestRepo.replaceCoveredSlots).toHaveBeenCalledWith('contest-1', 'league-1', expect.any(Array), [ContestStatus.DRAFT], expect.any(Date), ['contest-2']);
      expect(configurationRepo.editSettings).not.toHaveBeenCalled();
    });

    it('refuses moving a squares contest, whose game was chosen with its event, with 409 CONTEST_EVENTS_LOCKED, changing nothing', async () => {
      const { service, contestRepo } = build({
        contest: { status: ContestStatus.DRAFT, contestType: ContestType.SQUARES, squaresGame: squaresGameOf('game-1') },
      });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toMatchObject({ code: CONTEST_EVENTS_LOCKED });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('keeps a contest in the Season it was created in: an event of another Season is refused with 422 CONTEST_EVENTS_SEASON_MISMATCH, its coverage and cups unchanged', async () => {
      const { service, contestRepo, cupsAsked } = build({
        reader: multiEventReader([...READER_EVENTS, { id: NEXT_MASTERS, startDate: '2027-04-08T12:00:00.000Z', championshipYear: 2027 }]),
        contest: { status: ContestStatus.DRAFT },
      });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [NEXT_MASTERS] }))
        .rejects.toMatchObject({ code: 'CONTEST_EVENTS_SEASON_MISMATCH' });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
      expect(cupsAsked).toEqual([]);
    });

    it('refuses another sport league\'s event with CONTEST_EVENTS_LEAGUE_MISMATCH, changing nothing', async () => {
      const { service, contestRepo } = build({ contest: { status: ContestStatus.DRAFT } });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [LPGA_MAJOR] }))
        .rejects.toMatchObject({ code: 'CONTEST_EVENTS_LEAGUE_MISMATCH' });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('refuses a second event on a bracket contest with 422 CONTEST_BRACKET_SINGLE_EVENT, changing nothing', async () => {
      const { service, contestRepo } = build({ contest: { contestType: ContestType.BRACKET } });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [MASTERS, PGA] }))
        .rejects.toMatchObject({ code: CONTEST_BRACKET_SINGLE_EVENT });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('refuses a second event on a random-draw contest with CONTEST_DRAW_SINGLE_EVENT', async () => {
      const { service, contestRepo } = build({ contest: { contestType: ContestType.RANDOM_DRAW } });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [MASTERS, PGA] }))
        .rejects.toMatchObject({ code: 'CONTEST_DRAW_SINGLE_EVENT' });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('moves a budget draft to another event once its roster fits under that event\'s cap, leaving its rules as they were, since the cap is read from the slot (#2050)', async () => {
      const { service, contestRepo, configurationRepo } = build({
        reader: multiEventReader([
          { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
          { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
        ]),
        salaryCaps: { [MASTERS]: 100, [PGA]: 200 },
        contest: { status: ContestStatus.DRAFT, contestType: ContestType.BUDGET_PICK },
        storedConfigJson: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
      });

      await service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] });

      expect(configurationRepo.editSettings).not.toHaveBeenCalled();
      expect(contestRepo.replaceCoveredSlots).toHaveBeenCalledWith('contest-1', 'league-1', [PGA].map(slotOf), [ContestStatus.DRAFT], expect.any(Date), []);
    });

    it('refuses moving a budget draft to an event whose slot is not priced with 409 CONTEST_EVENT_NOT_PRICED, changing nothing', async () => {
      const { service, contestRepo } = build({
        reader: multiEventReader([
          { id: MASTERS, startDate: '2026-05-01T12:00:00.000Z' },
          { id: PGA, startDate: '2026-05-14T12:00:00.000Z' },
        ]),
        salaryCaps: { [MASTERS]: 100, [PGA]: null },
        contest: { status: ContestStatus.DRAFT, contestType: ContestType.BUDGET_PICK },
        storedConfigJson: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 2 },
      });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toMatchObject({ code: CONTEST_EVENT_NOT_PRICED });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('refuses a coverage change in an inactive league with LEAGUE_READ_ONLY, changing nothing', async () => {
      const { service, contestRepo } = build({ contest: {}, leagueStatus: LeagueStatus.INACTIVE });

      await expect(service.setContestCoverage('league-1', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toMatchObject({ code: LEAGUE_READ_ONLY.code });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });

    it('answers 404 CONTEST_NOT_FOUND for another league\'s contest, changing nothing', async () => {
      const { service, contestRepo } = build({ contest: {} });

      await expect(service.setContestCoverage('league-2', 'contest-1', { sportEventIds: [PGA] }))
        .rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
      expect(contestRepo.replaceCoveredSlots).not.toHaveBeenCalled();
    });
  });

});

// #716: a pick'em contest is a PREDICTION contest on an event with games to pick.
describe('ContestManagementService pick\'em rules (#716)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const pickEmRules = { contestType: ContestType.PICK_EM, maxEntriesPerSquad: 1, mode: PickEmMode.CONFIDENCE } as const;
  const pickEmRequest = (overrides: Partial<CreateContestRequest> = {}): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.PICK_EM),
    name: 'Week 1 Confidence',
    sportEventIds: ['11111111-1111-1111-1111-111111111111'],
    contestType: ContestType.PICK_EM,
    configuration: pickEmRules,
    ...overrides,
  });

  function pickEmService(options: {
    gameCount: number;
    undecidedGameCount?: number;
    gamesWithoutSpreadCount?: number;
    sport?: Sport;
    playsMatches?: boolean;
    pollRankCount?: number;
  }) {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const reader = createSportEventReader({
      sport: options.sport ?? Sport.FOOTBALL,
      playsMatches: options.playsMatches ?? true,
      gameCount: options.gameCount,
      undecidedGameCount: options.undecidedGameCount,
      gamesWithoutSpreadCount: options.gamesWithoutSpreadCount,
    });
    const templateRepo = createContestConfigTemplateRepo();
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(options.pollRankCount === undefined ? {} : { [PGA_TOUR_LEAGUE_ID]: options.pollRankCount }),
      contests: contestCoreRepo,
      contestSetups: templateRepo,
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: reader,
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, contestConfigurationRepo, reader, service, templateRepo };
  }

  it.each([
    ['no games stated yet', { gameCount: 0 }, undefined],
    ['its games stated', { gameCount: 3 }, undefined],
    ['its games stated, one without a spread, against the spread', { gameCount: 3, gamesWithoutSpreadCount: 1 }, PICK_EM_ATS_TEMPLATE_ID],
    ['its games stated with their spreads, against the spread', { gameCount: 3 }, PICK_EM_ATS_TEMPLATE_ID],
  ] as const)('on a released week with %s, refuses a pick\'em exactly when the opening rule the offerings and event pages ask is not OPEN', async (_name, games, templateId) => {
    const { reader, service, templateRepo } = pickEmService(games);
    const template = expectDefined(await templateRepo.findSetupById(templateId ?? templateIdFor(ContestType.PICK_EM)), 'the pick\'em template');
    const window = await contestOpening(
      { ...reader, nextSquaresLock: jest.fn().mockResolvedValue(null) },
      '11111111-1111-1111-1111-111111111111',
      withTypeDefinition({ contestType: ContestType.PICK_EM, scoring: template.scoring, coverage: { slotDefinitionIds: template.slots.map((slot) => slot.id) } }),
      CONTEST_MANAGEMENT_TEST_NOW,
    );

    const refusal = await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ ...(templateId !== undefined && { templateId }), configuration: pickEmRules }))
      .then(() => null, (error: unknown) => codeOf(error) ?? 'no code');

    expect([window.opening, refusal]).toEqual(window.opening === ContestOpening.OPEN ? [ContestOpening.OPEN, null] : [ContestOpening.NOT_YET, expect.any(String)]);
    expect(refusal === null).toBe(window.opening === ContestOpening.OPEN);
  });

  // A pick'em takes its setup's correct-pick settings when it is sent none (#2018).
  it('creates a pick\'em contest scored by its setup\'s correct-pick settings when it is sent none', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest());

    expect(contestCoreRepo.create).toHaveBeenCalled();
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring: PICK_EM_SCORING }), null);
  });

  it('creates a pick\'em contest with the correct-pick settings it is sent, in place of its setup\'s', async () => {
    const { service } = pickEmService({ gameCount: 3 });
    const scoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: 3, pickBasis: GamePickBasis.STRAIGHT_UP } } as const;

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: { ...pickEmRules, scoring } }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring }), null);
  });

  it('refuses to create a pick\'em contest from a setup with no pick\'em settings, an invariant every migration and write keeps, writing nothing', async () => {
    const { contestCoreRepo, service, templateRepo } = pickEmService({ gameCount: 3 });
    const template = expectDefined(await templateRepo.findSetupById(templateIdFor(ContestType.PICK_EM)), 'the pick\'em template');
    jest.mocked(templateRepo.findSetupById).mockResolvedValue({ ...template, scoring: CORRECT_PICK_SCORING });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest())).rejects.toThrow('with no pick\'em settings');
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a pick\'em contest sent participant scoring settings, since it scores correct picks, with 422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({
      configuration: { ...pickEmRules, scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } },
    }))).rejects.toMatchObject({ code: 'CONTEST_SCORING_DEFINITION_NOT_ALLOWED' });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('makes a pick\'em contest in any sport whose league has a pick\'em template (baseball here): the league\'s templates say what it offers, never the sport', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3, sport: Sport.BASEBALL });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: pickEmRules }));

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({ contestType: ContestType.PICK_EM }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
  });

  it('stores a ranked pick\'em\'s top N when the league\'s weekly poll ranks at least that many teams', async () => {
    const { service } = pickEmService({ gameCount: 3, pollRankCount: 25 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: { ...pickEmRules, rankedTopN: 25 } }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: 25 },
    }), null);
  });

  it('refuses a ranked pick\'em on a league whose feed sends no weekly poll with 422 PICK_EM_RANKED_TOP_N_UNAVAILABLE, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: { ...pickEmRules, rankedTopN: 25 } })))
      .rejects.toMatchObject({ code: 'PICK_EM_RANKED_TOP_N_UNAVAILABLE' });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a ranked pick\'em whose top N is more than the teams the league\'s poll ranks with 422 PICK_EM_RANKED_TOP_N_UNAVAILABLE', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3, pollRankCount: 25 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: { ...pickEmRules, rankedTopN: 26 } })))
      .rejects.toMatchObject({ code: 'PICK_EM_RANKED_TOP_N_UNAVAILABLE' });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a PREDICTION pick\'em contest on an event with games, storing its contest type, mode and a top N of null (every game) when the request leaves it out', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest());

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      contestType: ContestType.PICK_EM,
    }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null },
    }), null);
  });

  it('refuses a pick\'em contest on an event with no games with 409 CONTEST_EVENT_HAS_NO_GAMES, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 0 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest()))
      .rejects.toMatchObject({ code: CONTEST_EVENT_HAS_NO_GAMES });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a pick\'em contest on a playoff whose opening round\'s teams are known while its later rounds\' still wait on the results, as a playoff survivor is (#2971)', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 7 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest());

    expect(contestCoreRepo.create).toHaveBeenCalledTimes(1);
  });

  it('fails to create a pick\'em contest on an event whose opening round has a game with a team still to be decided, which release never lets an event have, as a broken invariant (a 500) and not a refusal, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3, undecidedGameCount: 1 });

    const failure = service.createContest({ leagueId: 'league-1' }, pickEmRequest());
    await expect(failure).rejects.toThrow('opening round has 1 game(s) with a team still to be decided');
    await expect(failure).rejects.not.toHaveProperty('statusCode');
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  // #720: picks against the spread need every game's spread before the week joins the contest.
  it('creates a pick\'em contest against the spread from its setup\'s scoring on a released week whose games all have a spread, storing the pick basis', async () => {
    const { reader, service } = pickEmService({ gameCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ templateId: PICK_EM_ATS_TEMPLATE_ID, configuration: pickEmRules }));

    expect(reader.countEventGames).toHaveBeenCalledWith(['11111111-1111-1111-1111-111111111111']);
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.CONFIDENCE, rankedTopN: null },
      scoring: PICK_EM_ATS_SCORING,
    }), null);
  });

  it('creates a straight-up pick\'em contest from a setup against the spread when it is sent straight-up settings, though its games have no spread', async () => {
    const { service } = pickEmService({ gameCount: 3, gamesWithoutSpreadCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ templateId: PICK_EM_ATS_TEMPLATE_ID, configuration: { ...pickEmRules, scoring: PICK_EM_SCORING } }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({ scoring: PICK_EM_SCORING }), null);
  });

  it('refuses a pick\'em contest against the spread on a released week with a game lacking a spread with 409 CONTEST_EVENT_SPREAD_MISSING, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3, gamesWithoutSpreadCount: 1 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({ templateId: PICK_EM_ATS_TEMPLATE_ID, configuration: pickEmRules })))
      .rejects.toMatchObject({ code: CONTEST_EVENT_SPREAD_MISSING });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  // Whether a spread is offered is the template's config (#2016), whatever the sport: a football
  // setup that is not against the spread cannot be turned into one.
  it('refuses a pick\'em contest against the spread from a template that does not offer the spread with 422 CONTEST_SPREAD_NOT_OFFERED, never counting games or writing anything', async () => {
    const { contestCoreRepo, reader, service } = pickEmService({ gameCount: 3 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: { ...pickEmRules, scoring: PICK_EM_ATS_SCORING } })))
      .rejects.toMatchObject({ code: CONTEST_SPREAD_NOT_OFFERED });
    expect(reader.countEventGames).not.toHaveBeenCalled();
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a straight-up soccer pick\'em contest, since only the spread is refused', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3, sport: Sport.SOCCER });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: pickEmRules }));

    expect(contestCoreRepo.create).toHaveBeenCalled();
  });

  it('creates a straight-up pick\'em contest on a week with no spreads', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3, gamesWithoutSpreadCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: pickEmRules }));

    expect(contestCoreRepo.create).toHaveBeenCalled();
  });

  it('refuses a PREDICTION contest on a golf event, whose slots are all FIELD so it plays no matches, with 422 CONTEST_FORMAT_NOT_ALLOWED', async () => {
    const { contestCoreRepo, service } = pickEmService({
      gameCount: 3, sport: Sport.GOLF, playsMatches: false,
    });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({ configuration: pickEmRules })))
      .rejects.toMatchObject({ code: 'CONTEST_FORMAT_NOT_ALLOWED' });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });
  it('creates a PREDICTION survivor contest on a week with games, storing its contest type and, left out, that teams can be picked again once all are used and one life', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({
      name: 'Office Survivor',
      contestType: ContestType.SURVIVOR,
      templateId: templateIdFor(ContestType.SURVIVOR),
      configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: 1 },
    }));

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      contestType: ContestType.SURVIVOR,
    }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: true, lives: 1 },
    }), null);
  });

  it('stores a survivor contest whose teams can never be picked again as reuseTeamsOnceAllUsed false, with the two lives it was given', async () => {
    const { service } = pickEmService({ gameCount: 3 });

    await service.createContest({ leagueId: 'league-1' }, pickEmRequest({
      name: 'Office Survivor',
      contestType: ContestType.SURVIVOR,
      templateId: templateIdFor(ContestType.SURVIVOR),
      configuration: { contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: false, lives: 2, maxEntriesPerSquad: 1 },
    }));

    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.SURVIVOR, reuseTeamsOnceAllUsed: false, lives: 2 },
    }), null);
  });

  it('refuses a survivor contest on a week with no games with 409 CONTEST_EVENT_HAS_NO_GAMES, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 0 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({
      contestType: ContestType.SURVIVOR,
      templateId: templateIdFor(ContestType.SURVIVOR),
      configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: 1 },
    }))).rejects.toMatchObject({ code: CONTEST_EVENT_HAS_NO_GAMES });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });
  // A survivor contest has no scoring settings (#2018): it scores correct picks, one a week.
  it('refuses a survivor contest sent pick\'em scoring settings with 422 CONTEST_SCORING_DEFINITION_NOT_ALLOWED, writing nothing', async () => {
    const { contestCoreRepo, service } = pickEmService({ gameCount: 3 });

    await expect(service.createContest({ leagueId: 'league-1' }, pickEmRequest({
      contestType: ContestType.SURVIVOR,
      templateId: templateIdFor(ContestType.SURVIVOR),
      configuration: { contestType: ContestType.SURVIVOR, maxEntriesPerSquad: 1, scoring: PICK_EM_SCORING },
    }))).rejects.toMatchObject({ code: CONTEST_SCORING_DEFINITION_NOT_ALLOWED });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });
});

// #721: a bracket contest is a PREDICTION contest on one knockout event whose every game can be picked.
describe('ContestManagementService bracket rules (#721)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const EVENT_ID = '11111111-1111-1111-1111-111111111111';
  const bracketRequest = (overrides: Partial<CreateContestRequest> = {}): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.BRACKET),
    name: 'March bracket',
    sportEventIds: [EVENT_ID],
    contestType: ContestType.BRACKET,
    configuration: {
      contestType: ContestType.BRACKET,
      maxEntriesPerSquad: 2,
      scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } },
    },
    ...overrides,
  });

  function bracketService(options: { bracketProblem?: string | null } = {}) {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo();
    const reader = createSportEventReader({
      sport: Sport.BASKETBALL,
      playsMatches: true,
      gameCount: 15,
      bracketProblem: options.bracketProblem ?? null,
    });
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: reader,
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, contestConfigurationRepo, service };
  }

  it('creates a PREDICTION bracket contest on a knockout whose games fill in as a bracket, storing only its contest type', async () => {
    const { contestCoreRepo, service } = bracketService();

    await service.createContest({ leagueId: 'league-1' }, bracketRequest());

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      contestType: ContestType.BRACKET,
      seasonSlotIds: [`season-slot-${EVENT_SLOT_DEFINITION_ID}`],
    }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.BRACKET },
      maxEntriesPerSquad: 2,
    }), null);
  });

  it('refuses a bracket on an event whose games cannot be filled in with 422 CONTEST_EVENT_NOT_A_BRACKET naming why, writing nothing', async () => {
    const { contestCoreRepo, service } = bracketService({ bracketProblem: 'game 3 of round 1 has a team that no pick can decide' });

    const refusal = service.createContest({ leagueId: 'league-1' }, bracketRequest());

    await expect(refusal).rejects.toMatchObject({ code: CONTEST_EVENT_NOT_A_BRACKET });
    await expect(refusal).rejects.toThrow(/game 3 of round 1 has a team that no pick can decide/);
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a bracket over two events with 422 CONTEST_BRACKET_SINGLE_EVENT, writing nothing', async () => {
    const { contestCoreRepo, service } = bracketService();

    await expect(service.createContest({ leagueId: 'league-1' }, bracketRequest({
      sportEventIds: [EVENT_ID, '22222222-2222-2222-2222-222222222222'],
    }))).rejects.toMatchObject({ code: CONTEST_BRACKET_SINGLE_EVENT });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

});

describe('ContestManagementService — a bracket on a knockout already under way', () => {
  // Over the real event reader (the wiring's), so its bracket check and its cutoff read the event's
  // games: an eight-team, three-round knockout that tipped off two days before the clock.
  const NOW = CONTEST_MANAGEMENT_TEST_NOW;
  const HOUR = 60 * 60 * 1000;
  const at = (offsetHours: number) => new Date(NOW.getTime() + offsetHours * HOUR);
  /** Round 1 two days ago; round 2's first game (5) two hours from the clock, its second (6) five. */
  const KICKOFF_HOURS = new Map([[1, -48], [2, -48], [3, -46], [4, -46], [5, 2], [6, 5], [7, 50]]);

  function underWay(options: { roundOnePlayed?: boolean; eventStatus?: SportEventStatus; eventStartHours?: number } = {}) {
    const store = new InMemorySportEvents();
    const sport = store.addSport(Sport.BASKETBALL);
    // The test event coverage resolves on, in the template's league.
    const event = store.addEvent({
      id: '11111111-1111-1111-1111-111111111111',
      sportLeagueId: PGA_TOUR_LEAGUE_ID,
      sport: Sport.BASKETBALL,
      status: options.eventStatus ?? SportEventStatus.IN_PROGRESS,
      startDate: at(options.eventStartHours ?? -48),
    });
    for (const [team, seed] of EIGHT_SEEDS) {
      const participant = store.addParticipant(sport.id, `Team ${team}`);
      store.addToField(event.id, participant.id, { id: team, seedNumber: seed ?? undefined });
    }
    // Round 1 played as chalk, and the results placing round 2: T1-T4 and T2-T3.
    const bracket = options.roundOnePlayed === false ? eightTeamBracket(event.id) : withResults(eightTeamBracket(event.id), new Map([
      [1, { winner: MatchSide.HOME }], [2, { winner: MatchSide.HOME }], [3, { winner: MatchSide.HOME }], [4, { winner: MatchSide.HOME }],
      [5, { home: 'T1', away: 'T4', winner: MatchSide.HOME }], [6, { home: 'T2', away: 'T3', winner: MatchSide.HOME }],
    ])).map((match) => (match.roundNumber === 2 ? withHomeAway(match, { status: MatchStatus.SCHEDULED, winnerSide: null }) : match));
    store.matchRows.push(...bracket.map((match) => ({ ...match, scheduledDate: at(expectDefined(KICKOFF_HOURS.get(match.matchNumber))) })));

    const world = new InMemoryContestWorld();
    const configurationRepo = createContestConfigurationRepo();
    let now = NOW;
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: world.contestRepo(),
      contestSetups: createContestConfigTemplateRepo(),
      configurations: configurationRepo,
      tiers: createSportEventTierServiceStub(),
      // The covered slot, locked at the event's start (#3078).
      seasons: coverableSeasons({ status: SeasonSlotStatus.SCHEDULED, startsAt: event.startDate }),
      sportEventReader: createContestSportEventReader({
        sportEvents: store.sportEventRepo(),
        field: store.fieldRepo(),
        tiers: store.tierRepo(), setSlots: store.setSlots(),
        valuations: store.valuationRepo(),
        playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
        eventGames: new EventGamesReader({ matches: store.matchRepo(), games: store.gameRepo() }),
        rounds: store.roundRepo(),
        seats: NO_EVENT_SEATS,
      }),
      now: () => now,
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    const request = (): CreateContestRequest => ({
      templateId: templateIdFor(ContestType.BRACKET),
      name: 'Late bracket',
      sportEventIds: [event.id],
      contestType: ContestType.BRACKET,
      configuration: {
        contestType: ContestType.BRACKET,
        maxEntriesPerSquad: 1,
        scoring: { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } },
      },
    });
    return {
      service, world, configurationRepo, request, event,
      setNow: (when: Date) => { now = when; },
      create: () => service.createContest({ leagueId: 'league-1' }, request()),
    };
  }

  async function refusal(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(() => undefined, (caught: unknown) => caught);
  }

  it('refuses a bracket on the event under way, whose covered slot is no later one still to start, with 409 CONTEST_FIRST_GAME_STARTED, creating nothing', async () => {
    const context = underWay();

    expect(await refusal(context.create())).toMatchObject({ code: 'CONTEST_FIRST_GAME_STARTED' });
    expect(context.world.contests.size).toBe(0);
  });

});

describe('ContestManagementService squares rules (#711)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  const EVENT_ID = '11111111-1111-1111-1111-111111111111';
  const GAME_ID = '22222222-2222-2222-2222-222222222222';
  const squaresRequest = (overrides: Partial<CreateContestRequest> = {}): CreateContestRequest => ({
    templateId: templateIdFor(ContestType.SQUARES),
    name: 'Super Bowl Squares',
    sportEventIds: [EVENT_ID],
    sportEventRoundMatchGameId: GAME_ID,
    contestType: ContestType.SQUARES,
    configuration: { contestType: ContestType.SQUARES, maxEntriesPerSquad: 1, maxSquaresPerEntry: 10 },
    ...overrides,
  });

  function squaresService(
    gameStatus: MatchStatus | null = MatchStatus.SCHEDULED,
    { squaresEligible = true, gameSlotDefinitionId = EVENT_SLOT_DEFINITION_ID, contestSetups = createContestConfigTemplateRepo() }: {
      /** Whether the Game's slot takes squares: a two-legged tie's does not. */
      squaresEligible?: boolean;
      gameSlotDefinitionId?: string;
      contestSetups?: ContestSetupRepository;
    } = {},
  ) {
    const contestCoreRepo = createContestRepo();
    const contestConfigurationRepo = createContestConfigurationRepo(SQUARES_SCORING, { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 });
    const reader = createSportEventReader({ sport: Sport.FOOTBALL, playsMatches: true, gameCount: 1 });
    // The event's one match, its Game 1 the game sent, read through the shared rule for a squares Game.
    const match = legacyMatch({
      id: 'match-1',
      status: gameStatus ?? MatchStatus.SCHEDULED,
      scheduledDate: new Date('2099-02-07T23:30:00.000Z'),
      slot: roundSlot(SlotKind.FINAL, { seasonSlotId: `season-slot-${gameSlotDefinitionId}`, squaresEligible }),
    });
    const withGame = { ...match, games: match.games.map((game) => ({ ...game, id: gameStatus === null ? 'another-game' : GAME_ID })) };
    reader.findSquaresGameSlot.mockImplementation(async (sportEventIds: readonly string[], gameId: string, now: Date) =>
      gameReadersOver(inMemoryMatchReads(async () => [{ ...withGame, sportEventId: EVENT_ID }])).eventGames.squaresGameSlot(sportEventIds, gameId, now));
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests: contestCoreRepo,
      contestSetups,
      configurations: contestConfigurationRepo,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: reader,
      cups: createCupKeeper(),
      planEntitlements: platinumEntitlements(),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { contestCoreRepo, contestConfigurationRepo, reader, service };
  }

  it('creates a squares contest on one of the event\'s games, storing the game and the box limit per entry', async () => {
    const { contestCoreRepo, service } = squaresService();

    await service.createContest({ leagueId: 'league-1' }, squaresRequest());

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      contestType: ContestType.SQUARES,
      squaresGameId: GAME_ID,
    }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
    expect(configurationWrites).toHaveBeenCalledWith(expect.objectContaining({
      rules: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 10 },
      maxEntriesPerSquad: 1,
    }), null);
  });

  it('covers the slot its game is played in when its event holds several slots its one-slot template lists, so no starting slot need be chosen', async () => {
    const contestSetups = createContestConfigTemplateRepo();
    const finalSlot = { ...EVENT_SLOT, id: 'definition-final', key: 'FINAL', slotKind: SlotKind.FINAL };
    const listed = await contestSetups.findSetupById(templateIdFor(ContestType.SQUARES));
    contestSetups.findSetupById = jest.fn().mockResolvedValue({ ...expectDefined(listed), coverageMode: TemplateCoverageMode.ONE_SLOT, slots: [EVENT_SLOT, finalSlot] });
    const { contestCoreRepo, service } = squaresService(MatchStatus.SCHEDULED, { gameSlotDefinitionId: finalSlot.id, contestSetups });

    await service.createContest({ leagueId: 'league-1' }, squaresRequest());

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({ seasonSlotIds: ['season-slot-definition-final'] }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
  });

  it('covers its game\'s slot, not a different starting slot the commissioner sent, so a squares contest never covers a slot its game is not in', async () => {
    const contestSetups = createContestConfigTemplateRepo();
    const finalSlot = { ...EVENT_SLOT, id: 'definition-final', key: 'FINAL', slotKind: SlotKind.FINAL };
    const listed = await contestSetups.findSetupById(templateIdFor(ContestType.SQUARES));
    contestSetups.findSetupById = jest.fn().mockResolvedValue({ ...expectDefined(listed), coverageMode: TemplateCoverageMode.ONE_SLOT, slots: [EVENT_SLOT, finalSlot] });
    const { contestCoreRepo, service } = squaresService(MatchStatus.SCHEDULED, { gameSlotDefinitionId: finalSlot.id, contestSetups });

    await service.createContest({ leagueId: 'league-1' }, squaresRequest({ startingSlotId: `season-slot-${EVENT_SLOT.id}` }));

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({ seasonSlotIds: ['season-slot-definition-final'] }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
  });

  it('refuses a squares contest on a Game of a slot its template does not list with 422, so a squares Game is always in a covered slot', async () => {
    const { contestCoreRepo, service } = squaresService(MatchStatus.SCHEDULED, { gameSlotDefinitionId: 'definition-not-listed' });

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest()))
      .rejects.toMatchObject({ code: 'CONTEST_COVERAGE_SLOT_NOT_COVERABLE' });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'two entries per squad', maxEntriesPerSquad: 2 },
    { name: 'no entry limit', maxEntriesPerSquad: null },
  ])('refuses a squares contest sent $name with 422 CONTEST_ENTRY_LIMIT_FIXED, since squares fixes one entry per squad, writing nothing', async ({ maxEntriesPerSquad }) => {
    const { contestCoreRepo, service } = squaresService();

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest({
      configuration: { contestType: ContestType.SQUARES, maxEntriesPerSquad, maxSquaresPerEntry: 10 },
    }))).rejects.toMatchObject({ code: CONTEST_ENTRY_LIMIT_FIXED });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a draft squares contest\'s settings sent another entry limit with 422 CONTEST_ENTRY_LIMIT_FIXED, storing nothing', async () => {
    const { contestCoreRepo, contestConfigurationRepo, service } = squaresService();
    await service.createContest({ leagueId: 'league-1' }, squaresRequest());
    (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue(withTypeDefinition({
      ...(await contestCoreRepo.findWithDrawById('contest-1')),
      contestType: ContestType.SQUARES,
      squaresGame: squaresGameOf(GAME_ID),
    }));

    await expect(service.updateContestConfiguration('league-1', 'contest-1', { contestType: ContestType.SQUARES, maxEntriesPerSquad: 2, maxSquaresPerEntry: 10 }))
      .rejects.toMatchObject({ code: CONTEST_ENTRY_LIMIT_FIXED });
    expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();
  });

  describe('an open squares contest before its draw', () => {
    async function openSquares() {
      const built = squaresService();
      await built.service.createContest({ leagueId: 'league-1' }, squaresRequest());
      (built.contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue(withTypeDefinition({
        ...(await built.contestCoreRepo.findWithDrawById('contest-1')),
        status: ContestStatus.OPEN,
        contestType: ContestType.SQUARES,
        squaresGame: squaresGameOf(GAME_ID),
      }));
      return built;
    }

    it('tells the manage page the box limit can change until the draw, by the rule the configuration update applies, and not once the digits are drawn', async () => {
      const { contestCoreRepo, service } = await openSquares();
      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeBoxLimit: true });

      (contestCoreRepo.findWithDrawById as jest.Mock).mockResolvedValue({ ...(await contestCoreRepo.findWithDrawById('contest-1')), drawnAt: new Date('2026-12-01T00:00:00Z') });
      await expect(service.getContest('league-1', 'contest-1')).resolves.toMatchObject({ canChangeBoxLimit: false });
    });

    it('takes a box limit change sent with the fixed entry limit, as the web sends it, and refuses one sent unlimited with 422 CONTEST_ENTRY_LIMIT_FIXED (#2629)', async () => {
      const { contestConfigurationRepo, service } = await openSquares();

      await expect(service.updateContestConfiguration('league-1', 'contest-1', { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: null }))
        .rejects.toMatchObject({ code: CONTEST_ENTRY_LIMIT_FIXED });
      expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();

      await service.updateContestConfiguration('league-1', 'contest-1', { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1 });
      expect(contestConfigurationRepo.editSettings).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ maxEntriesPerSquad: 1, rules: expect.objectContaining({ maxSquaresPerEntry: 5 }) }));
    });

    it('refuses a rename with CONTEST_CONFIGURATION_LOCKED, writing nothing, since only its box limit can change until the draw', async () => {
      const { contestConfigurationRepo, service } = await openSquares();

      await expect(service.updateContestConfiguration('league-1', 'contest-1', { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 1, name: 'A new name' }))
        .rejects.toMatchObject({ code: CONTEST_CONFIGURATION_LOCKED });
      expect(contestConfigurationRepo.editSettings).not.toHaveBeenCalled();
    });
  });

  it('refuses a squares contest sent no game with CONTEST_SQUARES_GAME_REQUIRED, writing nothing', async () => {
    const { contestCoreRepo, service } = squaresService();
    const withoutGame = { ...squaresRequest(), sportEventRoundMatchGameId: undefined };

    await expect(service.createContest({ leagueId: 'league-1' }, withoutGame))
      .rejects.toMatchObject({ code: CONTEST_SQUARES_GAME_REQUIRED });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a game that is not the event\'s', status: null },
    { name: 'a cancelled game', status: MatchStatus.CANCELLED },
  ])('refuses a squares contest on $name with CONTEST_SQUARES_GAME_INVALID, writing nothing', async ({ status }) => {
    const { contestCoreRepo, service } = squaresService(status);

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest()))
      .rejects.toMatchObject({ code: CONTEST_SQUARES_GAME_INVALID });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a squares contest on a Game of a slot that takes no squares (a two-legged tie) with CONTEST_SQUARES_GAME_INVALID, writing nothing', async () => {
    const { contestCoreRepo, service } = squaresService(MatchStatus.SCHEDULED, { squaresEligible: false });

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest()))
      .rejects.toMatchObject({ code: CONTEST_SQUARES_GAME_INVALID });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('creates a squares contest on a Game of a slot that takes squares (the Champions League final), storing that Game', async () => {
    const { contestCoreRepo, service } = squaresService(MatchStatus.SCHEDULED);

    await service.createContest({ leagueId: 'league-1' }, squaresRequest());

    expect(contestCoreRepo.create).toHaveBeenCalledWith(expect.objectContaining({ squaresGameId: GAME_ID }), PLATINUM_SEASON_LIMIT, expect.any(Date), []);
  });

  it('refuses a game sent for a contest that is not squares with CONTEST_SQUARES_GAME_INVALID', async () => {
    const { contestCoreRepo, service } = squaresService();

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest({
      contestType: ContestType.PICK_EM,
      templateId: templateIdFor(ContestType.PICK_EM),
      configuration: { contestType: ContestType.PICK_EM, maxEntriesPerSquad: 1, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null },
    }))).rejects.toMatchObject({ code: CONTEST_SQUARES_GAME_INVALID });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a squares contest over more than one event with CONTEST_SQUARES_SINGLE_EVENT', async () => {
    const { contestCoreRepo, service } = squaresService();

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest({ sportEventIds: [EVENT_ID, '33333333-3333-3333-3333-333333333333'] })))
      .rejects.toMatchObject({ code: CONTEST_SQUARES_SINGLE_EVENT });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });

  it('refuses a squares contest whose Game\'s lock has passed with CONTEST_SQUARES_GAME_STARTED, though its event started long before', async () => {
    const { contestCoreRepo, reader, service } = squaresService(MatchStatus.SCHEDULED);
    const live = legacyMatch({ id: 'match-1', roundNumber: 4, status: MatchStatus.IN_PROGRESS });
    const liveMatch = { ...live, games: live.games.map((game) => ({ ...game, id: GAME_ID, locksAt: new Date(CONTEST_MANAGEMENT_TEST_NOW.getTime() - 60_000) })) };
    reader.findCutoffTimings.mockImplementation(async (sportEvents: Parameters<ContestCreateSportEventReader['findCutoffTimings']>[0], cutoff: Parameters<ContestCreateSportEventReader['findCutoffTimings']>[1]) =>
      sportEvents.map((sportEvent) => cutoffTiming(cutoff, sportEvent, liveMatch.games.map((game) => ({ ...game, sportEventId: sportEvent.id })))));

    await expect(service.createContest({ leagueId: 'league-1' }, squaresRequest()))
      .rejects.toMatchObject({ code: 'CONTEST_SQUARES_GAME_STARTED' });
    expect(contestCoreRepo.create).not.toHaveBeenCalled();
  });
});

describe('ContestManagementService sports leagues a year (#947)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(CONTEST_MANAGEMENT_TEST_NOW);
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  /**
   * A Free league (1 sports league a year). Its repository answers each create as the adapter
   * would for a season already full of another sports league; the count itself is the adapter's.
   */
  function serviceForFullFreeLeague(closedYears = noClosedYears) {
    const contests = createContestRepo();
    const configurations = createContestConfigurationRepo();
    const cupsAsked: string[] = [];
    contests.create = jest.fn().mockResolvedValue({ status: 'sportsLeagueLimitReached', sportLeaguesPerYear: 5, sportLeagueCount: 5 });
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests,
      contestSetups: createContestConfigTemplateRepo(),
      configurations,
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(cupsAsked),
      planEntitlements: planEntitlementsOver({ findById: async (id) => buildLeague({ id, plan: LeaguePlan.FREE }) }),
      closedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);
    return { service, contests, configurations, cupsAsked };
  }

  const MASTERS_CONTEST: Parameters<ContestManagementService['createContest']>[1] = {
    templateId: templateIdFor(ContestType.TIERED),
    name: 'Masters Pick 6',
    sportEventIds: ['11111111-1111-1111-1111-111111111111'],
    contestType: ContestType.TIERED,
    configuration: { maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
  };

  it('asks the repository to create the contest within the plan\'s five sports leagues for its event\'s season, and refuses with 403 PLAN_SPORTS_LEAGUE_LIMIT_REACHED when it has no room, writing no rules or cup', async () => {
    const { service, contests, cupsAsked } = serviceForFullFreeLeague();

    await expect(service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST))
      .rejects.toMatchObject({ code: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED', details: { offers: RefusalOffer.SEE_PLANS } });
    expect(contests.create).toHaveBeenCalledWith(
      expect.objectContaining({ leagueId: 'league-1', championshipYear: 2026 }),
      { sportLeaguesPerYear: 5, sportLeagueId: PGA_TOUR_LEAGUE_ID }, expect.any(Date), [],
    );
    expect(configurationWrites).not.toHaveBeenCalled();
    expect(cupsAsked).toEqual([]);
  });

  it('creates a contest in a championship year the league has closed, filed in that year, never refusing it for its year (#2657)', async () => {
    const closedYear = { findYearNumbers: jest.fn().mockResolvedValue([2026]) };
    const { service, contests } = serviceForFullFreeLeague(closedYear);
    const createsContests = createContestRepo();
    contests.create = createsContests.create.bind(createsContests);
    const create = jest.spyOn(contests, 'create');

    await expect(service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST)).resolves.toEqual(expect.any(String));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ leagueId: 'league-1', championshipYear: 2026 }), expect.anything(), expect.any(Date), []);
    expect(configurationWrites).toHaveBeenCalledTimes(1);
    expect(closedYear.findYearNumbers).not.toHaveBeenCalled();
  });

  it('names a plan of one sports league a year in the singular when it refuses', async () => {
    const { service, contests } = serviceForFullFreeLeague();
    jest.mocked(contests.create).mockResolvedValue({ status: 'sportsLeagueLimitReached', sportLeaguesPerYear: 1, sportLeagueCount: 1 });

    await expect(service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST))
      .rejects.toMatchObject({ code: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED', message: expect.stringContaining('allows 1 sports league a year') });
  });

  it('refuses with 409 CONTEST_ALREADY_RUNNING naming the league\'s contest when the repository finds the league already runs one of its type on the same slots, writing no cup', async () => {
    const { service, contests, cupsAsked } = serviceForFullFreeLeague();
    jest.mocked(contests.create).mockResolvedValue({ status: 'alreadyRunning', contest: buildContest({ id: 'contest-running', name: 'Masters Pool', contestType: ContestType.TIERED }) });

    await expect(service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST))
      .rejects.toMatchObject({ code: CONTEST_ALREADY_RUNNING, message: expect.stringContaining('"Masters Pool"') as unknown });
    expect(cupsAsked).toEqual([]);
  });

  it('refuses with 409 CONTEST_SAME_FORMAT_RUNNING naming the league\'s contest of another preset on the same slots that the commissioner has not confirmed, writing no cup', async () => {
    const { service, contests, cupsAsked } = serviceForFullFreeLeague();
    jest.mocked(contests.create).mockResolvedValue({ status: 'sameFormatRunning', contests: [buildContest({ id: 'contest-other', name: 'Masters Best Four', contestType: ContestType.TIERED })] });

    await expect(service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST))
      .rejects.toMatchObject({ code: CONTEST_SAME_FORMAT_RUNNING, message: expect.stringContaining('"Masters Best Four"') as unknown });
    expect(cupsAsked).toEqual([]);
  });

  it('passes the contests of other presets the commissioner confirmed to the create, and none when the request confirms none', async () => {
    const { service, contests } = serviceForFullFreeLeague();
    jest.mocked(contests.create).mockResolvedValue({ status: 'alreadyRunning', contest: buildContest({ id: 'contest-running', contestType: ContestType.TIERED }) });

    await service.createContest({ leagueId: 'league-1' }, { ...MASTERS_CONTEST, confirmedSameFormatContestIds: ['contest-other'] }).catch(() => undefined);
    await service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST).catch(() => undefined);

    expect(jest.mocked(contests.create).mock.calls.map((call) => call[3])).toEqual([['contest-other'], []]);
  });

  it('asks the repository for no sports league check when the league\'s plan has no yearly limit', async () => {
    const contests = createContestRepo();
    const defaults = PLAN_SETTINGS.defaults('test');
    const service = calledVia(new ContestManagementService({
      contestTypeDefinitions,
      scoringFamilyDefinitions,
      offeringParticipants: NO_OFFERING_PARTICIPANTS,
      now: () => new Date(),
      domainEvents: testDomainEvents(),
      clutchCardOffering: offeringLeagues(),
      squadsYetToEnter: noneYetToEnter(),
      pollSizes: pollRankCounts(),
      contests,
      contestSetups: createContestConfigTemplateRepo(),
      configurations: createContestConfigurationRepo(),
      tiers: createSportEventTierServiceStub(),
      seasons: coverableSeasons(),
      sportEventReader: createSportEventReader(),
      cups: createCupKeeper(),
      planEntitlements: planEntitlementsOver(
        { findById: async (id) => buildLeague({ id, plan: LeaguePlan.PLATINUM }) },
        () => ({ ...defaults, caps: { ...defaults.caps, SPORTS_LEAGUES_PER_YEAR: { ...defaults.caps.SPORTS_LEAGUES_PER_YEAR, PLATINUM: null } } }),
      ),
      closedYears: noClosedYears,
      leagues: leaguesOf(),
      eventLists: eventLists(),
    }), COMMISSIONER_ROUTES);

    await service.createContest({ leagueId: 'league-1' }, MASTERS_CONTEST);

    expect(contests.create).toHaveBeenCalledWith(expect.objectContaining({ leagueId: 'league-1' }), { sportLeaguesPerYear: null }, expect.any(Date), []);
  });
});

describe('createContestSportEventReader.findByIds (#1355, #2008)', () => {
  it('reads whether each event plays matches from its own slots, a golf tournament and a tennis draw read together', async () => {
    const store = new InMemorySportEvents();
    const golf = store.addEvent({ sport: Sport.GOLF });
    const tennis = store.addEvent({ sport: Sport.TENNIS });
    const reader = createContestSportEventReader({
      sportEvents: store.sportEventRepo(),
      field: store.fieldRepo(),
      tiers: store.tierRepo(), setSlots: store.setSlots(),
      valuations: store.valuationRepo(),
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: store.matchRepo(), games: store.gameRepo() }),
      rounds: store.roundRepo(),
      seats: NO_EVENT_SEATS,
    });

    const states = await reader.findByIds([golf.id, tennis.id]);

    expect(states.map(({ id, playsMatches }) => [id, playsMatches])).toEqual([
      [golf.id, false],
      [tennis.id, true],
    ]);
  });
});

describe('createContestSportEventReader field, game and price reads', () => {
  const EVENT = 'event-1';

  function readerOver(ports: { entries?: Array<Pick<SportEventParticipant, 'id' | 'status'>>; prices?: RosterSizePrice[]; games?: SportEventRoundMatchResults[]; builtPlayerSetSlotIds?: readonly string[]; salaryCap?: number; findSlotPrices?: (asks: readonly SlotPriceAsk[]) => Promise<SlotPrice[]> }) {
    const store = new InMemorySportEvents();
    const entries = (ports.entries ?? []).map((entry) => buildSportEventParticipant({ sportEventId: EVENT, ...entry }));
    return createContestSportEventReader({
      sportEvents: store.sportEventRepo(),
      field: fakeSportEventParticipantRepo({ findBySportEvent: async () => entries, findBySportEvents: async () => entries }),
      setSlots: {
        findContestSetSlots: async (ids) => new Map(ids.filter((id) => id === EVENT).map((id) => [id, { id: 'event-slot-1', sportEventId: id, seasonSlotId: 'season-slot-1', salaryCap: null }])),
        findSetSlotOfEach: async (asks) => asks.map(({ sportEventId }) => (sportEventId === EVENT ? { id: 'event-slot-1', sportEventId, seasonSlotId: 'season-slot-1', salaryCap: ports.salaryCap ?? null } : undefined)),
      },
      tiers: {
        findSlotId: async (sportEventId, seasonSlotId) => (sportEventId === EVENT && seasonSlotId === 'season-slot-1' ? 'event-slot-1' : null),
      },
      valuations: {
        // The event's one slot, priced for each number of picks asked.
        findSlotPrices: ports.findSlotPrices ?? (async (asks) => (ports.prices ?? [])
          .filter((price) => asks.some((ask) => ask.sportEventSlotId === 'event-slot-1' && ask.rosterSize === price.rosterSize))
          .map((price) => ({ sportEventSlotId: 'event-slot-1', ...price }))),
      },
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids.filter((id) => ports.builtPlayerSetSlotIds?.includes(id) ?? true)) },
      eventGames: gameReadersOver({
        ...inMemoryMatchReads(async () => (ports.games ?? []).map((game) => ({ ...game, sportEventId: EVENT, games: game.games.map((played) => ({ ...played, sportEventId: EVENT })) }))),
      }).eventGames,
      rounds: { findBySportEvents: async () => [] },
      seats: NO_EVENT_SEATS,
    });
  }

  it('answers null for an event it cannot find', async () => {
    await expect(readerOver({}).findById('missing')).resolves.toBeNull();
  });

  it('says a slot\'s player set is built only when the event\'s slot for that Season slot holds a built one (#2030)', async () => {
    await expect(readerOver({}).isPlayerSetBuilt(EVENT, 'season-slot-1')).resolves.toBe(true);
    await expect(readerOver({ builtPlayerSetSlotIds: [] }).isPlayerSetBuilt(EVENT, 'season-slot-1')).resolves.toBe(false);
    await expect(readerOver({}).isPlayerSetBuilt(EVENT, 'season-slot-elsewhere')).resolves.toBe(false);
    await expect(readerOver({}).isPlayerSetBuilt('event-elsewhere', 'season-slot-1')).resolves.toBe(false);
  });

  it('says a set is priced only when its slot holds a salary cap, answering each ask in its place, false for an event with no set, and reading nothing for no ask', async () => {
    const asks = [{ sportEventId: 'event-elsewhere', coveredSlotDefinitionIds: ['week-1'] }, { sportEventId: EVENT, coveredSlotDefinitionIds: ['week-1'] }];
    await expect(readerOver({ salaryCap: 50_000 }).areSetsPriced(asks)).resolves.toEqual([false, true]);
    await expect(readerOver({}).areSetsPriced(asks)).resolves.toEqual([false, false]);
    await expect(readerOver({ salaryCap: 50_000 }).areSetsPriced([])).resolves.toEqual([]);
  });

  const priceAsk = (sportEventId: string, rosterSize = 3) => ({ sportEventId, coveredSlotDefinitionIds: ['week-1'], setKind: TierSetKind.FIELD, rosterSize });

  it('lists the prices of the active field only, leaving out a withdrawn golfer and an unpriced one', async () => {
    const reader = readerOver({
      entries: [{ id: 'in', status: 'ACTIVE' }, { id: 'out', status: 'WITHDRAWN' }, { id: 'unpriced', status: 'ACTIVE' }],
      prices: [
        { sportEventParticipantId: 'in', rosterSize: 3, price: 9000 },
        { sportEventParticipantId: 'out', rosterSize: 3, price: 8000 },
      ],
    });

    await expect(reader.findActiveFieldPrices([priceAsk(EVENT)])).resolves.toEqual([[9000]]);
  });

  it('gives two contests on one event the prices of their own number of picks, from one read of the event\'s prices (#4428)', async () => {
    const findSlotPrices = jest.fn(async (asks: readonly SlotPriceAsk[]): Promise<SlotPrice[]> => asks.map((ask) => ({ ...ask, sportEventParticipantId: 'in', price: 30_000 - ask.rosterSize * 1000 })));
    const reader = readerOver({ entries: [{ id: 'in', status: 'ACTIVE' }], findSlotPrices });

    await expect(reader.findActiveFieldPrices([priceAsk(EVENT, 3), priceAsk(EVENT, 4)])).resolves.toEqual([[27_000], [26_000]]);
    expect(findSlotPrices).toHaveBeenCalledTimes(1);
  });

  it('gives each event its own active prices, an empty list to an event with no tier slot, and asks for no slot\'s prices when no event has one (#3738)', async () => {
    const reader = readerOver({ entries: [{ id: 'in', status: 'ACTIVE' }], prices: [{ sportEventParticipantId: 'in', rosterSize: 3, price: 9000 }] });

    await expect(reader.findActiveFieldPrices([priceAsk('event-untiered'), priceAsk(EVENT)])).resolves.toEqual([[], [9000]]);
    const findSlotPrices = jest.fn(async (_asks: readonly SlotPriceAsk[]): Promise<SlotPrice[]> => []);
    await expect(readerOver({ findSlotPrices }).findActiveFieldPrices([priceAsk('event-untiered')])).resolves.toEqual([[]]);
    expect(findSlotPrices.mock.calls).toEqual([[[]]]);
  });

  it('counts nothing and reads no games for no events, and gives an event with no games all zeros (#3738)', async () => {
    const reader = readerOver({});

    await expect(reader.countEventGames([])).resolves.toEqual(new Map());
    const counts = await reader.countEventGames([EVENT]);
    expect(counts.get(EVENT)).toEqual({ bySlotDefinition: new Map(), undecidedOpeningRound: 0 });
  });

  it('times a squares cutoff by its Game\'s own lock, and a first-covered-game cutoff by the event without reading games (#3738)', async () => {
    const games = [legacyMatch({ id: 'g1', status: MatchStatus.SCHEDULED, roundNumber: 1, scheduledDate: new Date('2026-06-03T00:00:00.000Z') })];
    const reader = readerOver({ games });
    const event = expectDefined(await (createSportEventReader({ startDate: new Date('2026-06-01T00:00:00.000Z') }).findById as ContestCreateSportEventReader['findById'])(EVENT));
    const squares: ContestCutoff = { kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: 'g1-g1' };
    const firstGame: ContestCutoff = { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] };

    const locks = games.flatMap((match) => match.games.map((game) => ({ id: game.id, sportEventId: event.id, locksAt: game.locksAt })));
    await expect(reader.findCutoffTimings([event], squares)).resolves.toEqual([cutoffTiming(squares, event, locks)]);
    await expect(reader.findCutoffTimings([event], firstGame)).resolves.toEqual([cutoffTiming(firstGame, event, [])]);
    expect(cutoffTiming(squares, event, locks).startDate).not.toEqual(event.startDate);
  });

  it('counts the games without a spread, leaving out a cancelled one, and names the slot of a squares Game, but of none with no lock yet', async () => {
    const games = [
      legacyMatch({ id: 'g1', status: MatchStatus.SCHEDULED, roundNumber: 1, homeSpread: null, scheduledDate: new Date('2026-01-03T00:00:00.000Z') }),
      legacyMatch({ id: 'g2', status: MatchStatus.SCHEDULED, roundNumber: 2, homeSpread: -3.5, scheduledDate: new Date('2026-01-03T00:00:00.000Z') }),
      legacyMatch({ id: 'g3', status: MatchStatus.CANCELLED, roundNumber: 1, homeSpread: null, scheduledDate: new Date('2026-01-03T00:00:00.000Z') }),
      // A later round's game with no lock yet: no grid can be played on it (#3078).
      legacyMatch({ id: 'g4', status: MatchStatus.SCHEDULED, roundNumber: 3, homeSpread: -1.5 }),
    ];
    const reader = readerOver({ games });
    const everyRound = { slotDefinitionIds: games.map((game) => game.slot.slotDefinitionId) };

    await expect(reader.countEventGames([EVENT]).then((counts) => countedOver(counts.get(EVENT), everyRound).withoutSpread)).resolves.toBe(1);
    const now = new Date('2026-01-01T00:00:00.000Z');
    await expect(reader.findSquaresGameSlot([EVENT], 'g2-g1', now)).resolves.toBe(games[1].slot.seasonSlotId);
    await expect(reader.findSquaresGameSlot([EVENT], 'g4-g1', now)).resolves.toBeNull();
  });
});

describe('createContestSportEventReader knockout reads over a tournament with group matchdays (#2241)', () => {
  const EVENT = 'event-tournament';
  /** Three group matchdays, then a semifinal, a third-place play-off and the final: a round per slot. */
  const ROUNDS = [weekRoundSlot(1), weekRoundSlot(2), weekRoundSlot(3), roundSlot(SlotKind.SEMIFINAL), roundSlot(SlotKind.THIRD_PLACE), roundSlot(SlotKind.FINAL)]
    .map((slot, index): SportEventRound => ({
      id: `round-${String(index + 1)}`, sportEventId: EVENT, roundNumber: index + 1, scheduledDate: new Date('2026-06-01T00:00:00.000Z'), scheduledEndAt: null, slot,
      createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }));
  const GROUP_GAMES = bracketMatches(EVENT, [
    { matchNumber: 1, round: 1, home: 'T1', away: 'T2' },
    { matchNumber: 2, round: 2, home: 'T3', away: 'T4' },
  ], (round) => weekRoundSlot(round));
  const KNOCKOUT_GAMES = bracketMatches(EVENT, [
    { matchNumber: 3, round: 4, home: 'T1', away: 'T2', advancesTo: { matchNumber: 5, side: MatchSide.HOME } },
    { matchNumber: 4, round: 4, home: 'T3', away: 'T4', advancesTo: { matchNumber: 5, side: MatchSide.AWAY } },
    { matchNumber: 5, round: 6, home: null, away: null },
  ], (round) => round === 4 ? roundSlot(SlotKind.SEMIFINAL) : roundSlot(SlotKind.FINAL));
  const THIRD_PLACE_GAME = bracketMatches(EVENT, [{ matchNumber: 6, round: 5, home: null, away: null }], () => roundSlot(SlotKind.THIRD_PLACE));

  function readerOver(games: SportEventRoundMatchResults[], rounds: SportEventRound[] = ROUNDS) {
    const findRounds = jest.fn(async (_sportEventIds: readonly string[]) => rounds);
    const store = new InMemorySportEvents();
    const reader = createContestSportEventReader({
      sportEvents: store.sportEventRepo(),
      field: fakeSportEventParticipantRepo(),
      tiers: { findSlotId: async () => null },
      setSlots: { findContestSetSlots: async () => new Map(), findSetSlotOfEach: async (asks) => asks.map(() => undefined) },
      valuations: { findSlotPrices: async () => [] },
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: { ...store.matchRepo(), findShapesBySportEvents: async () => shapesOf(games), countWeekGamesBySportEvents: async (ids) => countWeekGames(games, ids) }, games: store.gameRepo() }),
      rounds: { findBySportEvents: findRounds },
      seats: NO_EVENT_SEATS,
    });
    return { reader, findRounds };
  }

  it('lets knockout round points take the event with only group games, reading its rounds to see it plays a knockout', async () => {
    const { reader, findRounds } = readerOver(GROUP_GAMES);

    await expect(reader.findKnockoutProblems([EVENT])).resolves.toEqual(new Map([[EVENT, null]]));
    expect(findRounds).toHaveBeenCalledTimes(1);
  });

  it('judges no knockout and reads no rounds for no events', async () => {
    const { reader, findRounds } = readerOver(KNOCKOUT_GAMES);

    await expect(reader.findKnockoutProblems([])).resolves.toEqual(new Map());
    expect(findRounds).not.toHaveBeenCalled();
  });

  it('refuses knockout round points on an event whose rounds are all weeks', async () => {
    await expect(readerOver(GROUP_GAMES, ROUNDS.slice(0, 3)).reader.findKnockoutProblems([EVENT])).resolves.toEqual(new Map([[EVENT, 'it plays no knockout round']]));
  });

  it('counts a matchday pick\'em\'s games in its covered matchday alone, and the undecided games of the event\'s opening round only, so a final whose teams come from the results is no undecided game', async () => {
    const { reader } = readerOver([...GROUP_GAMES, ...KNOCKOUT_GAMES, ...THIRD_PLACE_GAME]);
    const matchday1 = { slotDefinitionIds: [weekRoundSlot(1).slotDefinitionId] };
    const final = { slotDefinitionIds: [roundSlot(SlotKind.FINAL).slotDefinitionId] };

    await expect(reader.countEventGames([EVENT]).then((counts) => countedOver(counts.get(EVENT), matchday1))).resolves.toMatchObject({ games: 1, undecidedOpeningRound: 0, withoutSpread: 1 });
    await expect(reader.countEventGames([EVENT]).then((counts) => countedOver(counts.get(EVENT), final))).resolves.toMatchObject({ games: 1, undecidedOpeningRound: 0 });
  });

  it('judges a placed knockout from its games alone, without reading the rounds, and fills it in as a bracket with the group and third-place games left out', async () => {
    const { reader, findRounds } = readerOver([...GROUP_GAMES, ...KNOCKOUT_GAMES, ...THIRD_PLACE_GAME]);

    await expect(reader.findKnockoutProblems([EVENT])).resolves.toEqual(new Map([[EVENT, null]]));
    await expect(reader.findBracketProblems([EVENT])).resolves.toEqual(new Map([[EVENT, null]]));
    expect(findRounds).not.toHaveBeenCalled();
  });
});

describe('createContestSportEventReader bracket check after a play-in', () => {
  const EVENT = 'event-bracket';
  const PLAY_IN = roundSlot(SlotKind.PLAY_IN);
  // Before the play-in, game 1's away side holds no team: its seat is the play-in winner's.
  const OPENING = eightTeamBracket(EVENT).map((match) => (match.matchNumber === 1 ? withHomeAway(match, { awaySportEventParticipantId: null }) : match));
  const PLAY_IN_GAME = { ...withHomeAway(OPENING[0], { homeSportEventParticipantId: 'T8a', awaySportEventParticipantId: 'T8b' }), id: 'pi-1', slot: PLAY_IN, advancesToMatchId: null, advancesToSideNumber: null };
  const FIELD = [...EIGHT_SEEDS].map(([id, seedNumber]) => buildSportEventParticipant({ id, sportEventId: EVENT, seedNumber: seedNumber ?? undefined }));
  const SEATS = {
    rounds: [],
    seats: [{ seatId: 'seat-8', slotId: OPENING[0].slot.seasonSlotId, seedGroupId: null, seed: 8, matchNumber: 1, startingSideNumber: sideNumberOfMatchSide(MatchSide.AWAY), participantId: null, teamSetAt: null }],
    seedGroups: [],
    fieldSource: CompetitionFieldSource.SEATS,
    playInLinks: [{ slotId: PLAY_IN.seasonSlotId, matchNumber: 1, outcome: PlayInOutcome.WINNER, target: { kind: PlayInLinkTargetKind.SEAT, seatId: 'seat-8' } }],
  };

  function readerOver(eventSeats: typeof SEATS | null) {
    const findForEvents = jest.fn(async (_sportEventIds: readonly string[]) => new Map(eventSeats === null ? [] : [[EVENT, eventSeats]]));
    const store = new InMemorySportEvents();
    const reader = createContestSportEventReader({
      sportEvents: store.sportEventRepo(),
      field: fakeSportEventParticipantRepo({ findBySportEvent: async () => FIELD, findBySportEvents: async () => FIELD }),
      tiers: { findSlotId: async () => null },
      setSlots: { findContestSetSlots: async () => new Map(), findSetSlotOfEach: async (asks) => asks.map(() => undefined) },
      valuations: { findSlotPrices: async () => [] },
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: { ...store.matchRepo(), findShapesBySportEvents: async () => shapesOf([PLAY_IN_GAME, ...OPENING]) }, games: store.gameRepo() }),
      rounds: { findBySportEvents: async () => [] },
      seats: { findForEvents },
    });
    return { reader, findForEvents };
  }

  it('finds a bracket in the games after a play-in, once the seat the play-in feeds is read with its links, and leaves the play-in\'s own game out', async () => {
    const { reader, findForEvents } = readerOver(SEATS);

    await expect(reader.findBracketProblems([EVENT])).resolves.toEqual(new Map([[EVENT, null]]));
    expect(findForEvents).toHaveBeenCalledTimes(1);
  });

  it('still refuses the bracket when the event has no seats to say who fills the side after the play-in', async () => {
    await expect(readerOver(null).reader.findBracketProblems([EVENT])).resolves.toEqual(new Map([[EVENT, 'game 1 of round 1 has a team that no pick can decide']]));
  });

  it('reads no seats for an event whose games alone fill in as a bracket, so a plain bracket costs no seats read', async () => {
    const findForEvents = jest.fn(async (_sportEventIds: readonly string[]) => new Map());
    const store = new InMemorySportEvents();
    const plain = eightTeamBracket(EVENT);
    const reader = createContestSportEventReader({
      sportEvents: store.sportEventRepo(),
      field: fakeSportEventParticipantRepo({ findBySportEvents: async () => FIELD }),
      tiers: { findSlotId: async () => null },
      setSlots: { findContestSetSlots: async () => new Map(), findSetSlotOfEach: async (asks) => asks.map(() => undefined) },
      valuations: { findSlotPrices: async () => [] },
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: { ...store.matchRepo(), findShapesBySportEvents: async () => shapesOf(plain) }, games: store.gameRepo() }),
      rounds: { findBySportEvents: async () => [] },
      seats: { findForEvents },
    });

    await expect(reader.findBracketProblems([EVENT])).resolves.toEqual(new Map([[EVENT, null]]));
    expect(findForEvents).not.toHaveBeenCalled();
  });
});

describe('createContestSportEventReader event and game counts', () => {
  function readerOn(store: InMemorySportEvents, countParticipants?: () => Promise<Map<string, number>>) {
    const sportEvents = store.sportEventRepo();
    return createContestSportEventReader({
      sportEvents: countParticipants ? { ...sportEvents, countParticipants } : sportEvents,
      field: store.fieldRepo(),
      tiers: store.tierRepo(), setSlots: store.setSlots(),
      valuations: store.valuationRepo(),
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: store.matchRepo(), games: store.gameRepo() }),
      rounds: store.roundRepo(),
      seats: NO_EVENT_SEATS,
    });
  }

  function addGame(store: InMemorySportEvents, sportEventId: string, game: {
    id: string; roundNumber: number; status?: MatchStatus; scheduledDate?: Date | null; home?: string | null; away?: string | null;
  }) {
    const [row] = bracketMatches(sportEventId, [{
      matchNumber: store.matchRows.length + 1,
      round: game.roundNumber,
      home: game.home === undefined ? 'home' : game.home,
      away: game.away === undefined ? 'away' : game.away,
    }]);
    store.matchRows.push({ ...expectDefined(row, 'game row'), id: game.id, status: game.status ?? MatchStatus.SCHEDULED, scheduledDate: game.scheduledDate ?? null });
  }

  it('reads an event the participant count leaves out as having no loaded field', async () => {
    const store = new InMemorySportEvents();
    store.addSport(Sport.GOLF);
    const golf = store.addEvent({ sport: Sport.GOLF });

    const state = await readerOn(store, async () => new Map()).findById(golf.id);

    expect(state?.participantCount).toBe(0);
  });

  it('counts the games that are not cancelled, and the undecided ones in the whole event or its opening round only', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({});
    addGame(store, event.id, { id: 'set', roundNumber: 1 });
    addGame(store, event.id, { id: 'no-home', roundNumber: 1, home: null });
    addGame(store, event.id, { id: 'no-away', roundNumber: 2, away: null });
    addGame(store, event.id, { id: 'cancelled', roundNumber: 1, home: null, status: MatchStatus.CANCELLED });
    const reader = readerOn(store);
    const everyRound = { slotDefinitionIds: (await store.matchRepo().findResultsBySportEvent(event.id)).map((match) => match.slot.slotDefinitionId) };

    await expect(reader.countEventGames([event.id]).then((counts) => countedOver(counts.get(event.id), everyRound))).resolves.toEqual({ games: 3, undecidedOpeningRound: 1, withoutSpread: 3 });
  });
});

describe('createBatchedContestOpeningReader', () => {
  const NOW = new Date('2026-09-10T12:00:00Z');

  function openingReaderOn(store: InMemorySportEvents, overrides: { countParticipants?: () => Promise<Map<string, number>> } = {}) {
    const sportEvents = store.sportEventRepo();
    return {
      reader: createBatchedContestOpeningReader({
        sportEvents: { ...sportEvents, ...overrides },
        field: store.fieldRepo(),
        tiers: store.tierRepo(), setSlots: store.setSlots(),
        valuations: store.valuationRepo(),
        playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
        eventGames: new EventGamesReader({ matches: store.matchRepo(), games: store.gameRepo() }),
        rounds: store.roundRepo(),
        seats: NO_EVENT_SEATS,
      }),
    };
  }

  function addGame(store: InMemorySportEvents, sportEventId: string, id: string, roundNumber: number, scheduledDate: Date, status: MatchStatus = MatchStatus.SCHEDULED, squaresEligible = true) {
    const [row] = bracketMatches(sportEventId, [{ matchNumber: store.matchRows.length + 1, round: roundNumber, home: 'home', away: 'away' }]);
    const match = expectDefined(row, 'game row');
    // Its Game 1 keeps the match's kickoff and status, as the sync writes them.
    store.matchRows.push({
      ...match,
      id,
      status,
      scheduledDate,
      slot: { ...match.slot, squaresEligible },
      games: match.games.map((game) => ({ ...game, id: `${id}-g1`, sportEventRoundMatchId: id, status, scheduledDate, locksAt: scheduledDate })),
    });
  }

  it('reads an event the participant count leaves out as having no loaded field', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({});
    const { reader } = openingReaderOn(store, { countParticipants: async () => new Map() });

    await expect(reader.findById(event.id)).resolves.toEqual(expect.objectContaining({ participantCount: 0 }));
  });

  it('finds the earliest squares kickoff still to come, leaving out cancelled and started games and those of a slot that takes no squares', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({ startDate: new Date('2026-09-09T00:00:00Z') });
    addGame(store, event.id, 'two-legged-tie', 1, new Date('2026-09-11T00:00:00Z'), MatchStatus.SCHEDULED, false);
    addGame(store, event.id, 'cancelled', 2, new Date('2026-09-11T01:00:00Z'), MatchStatus.CANCELLED);
    addGame(store, event.id, 'started', 2, new Date('2026-09-10T11:00:00Z'));
    addGame(store, event.id, 'later', 3, new Date('2026-09-13T00:00:00Z'));
    addGame(store, event.id, 'next', 2, new Date('2026-09-12T00:00:00Z'));
    const { reader } = openingReaderOn(store);
    const state = expectDefined(await reader.findById(event.id), 'event state');

    await expect(reader.nextSquaresLock(state, NOW)).resolves.toEqual(new Date('2026-09-12T00:00:00Z'));
  });

  it('answers the bracket and knockout checks of events asked one at a time side by side from one read of all their matches\' shape with no slot team, each event its own answer', async () => {
    const store = new InMemorySportEvents();
    const [first, second] = [store.addEvent({}), store.addEvent({})];
    addGame(store, first.id, 'first-final', 1, new Date('2026-09-12T00:00:00Z'));
    const matches = store.matchRepo();
    const findParticipantsInSeasonSlots = jest.fn(matches.findParticipantsInSeasonSlots.bind(matches));
    const findShapesBySportEvents = jest.fn(matches.findShapesBySportEvents.bind(matches));
    const reader = createBatchedContestOpeningReader({
      sportEvents: store.sportEventRepo(),
      field: store.fieldRepo(),
      tiers: store.tierRepo(), setSlots: store.setSlots(),
      valuations: store.valuationRepo(),
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: { ...matches, findParticipantsInSeasonSlots, findShapesBySportEvents }, games: store.gameRepo() }),
      rounds: store.roundRepo(),
      seats: NO_EVENT_SEATS,
    });

    const [firstBracket, secondBracket] = await Promise.all([reader.findBracketProblems([first.id]), reader.findBracketProblems([second.id])]);
    expect([firstBracket.get(first.id), secondBracket.get(second.id)]).toEqual([null, 'it has no games']);
    expect(findShapesBySportEvents).toHaveBeenCalledTimes(1);

    findShapesBySportEvents.mockClear();
    const [firstKnockout, secondKnockout] = await Promise.all([reader.findKnockoutProblems([first.id]), reader.findKnockoutProblems([second.id])]);
    expect(firstKnockout.get(first.id)).toBeNull();
    expect(secondKnockout.get(second.id)).toBe('it plays no knockout round');
    expect(findShapesBySportEvents).toHaveBeenCalledTimes(1);
    // No check reads who is in the slots (#3955).
    expect(findParticipantsInSeasonSlots).not.toHaveBeenCalled();
  });

  it('answers the bracket and knockout checks from the match shapes a caller already read, and the game counts from the database\'s count, reading no games itself (#3953, #3956)', async () => {
    const store = new InMemorySportEvents();
    const [first, second] = [store.addEvent({}), store.addEvent({})];
    addGame(store, first.id, 'first-final', 1, new Date('2026-09-12T00:00:00Z'));
    const matches = store.matchRepo();
    const shapes = await matches.findShapesBySportEvents([first.id, second.id]);
    const findShapesBySportEvents = jest.fn(matches.findShapesBySportEvents.bind(matches));
    const reader = createBatchedContestOpeningReader({
      sportEvents: store.sportEventRepo(),
      field: store.fieldRepo(),
      tiers: store.tierRepo(), setSlots: store.setSlots(),
      valuations: store.valuationRepo(),
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: new EventGamesReader({ matches: { ...matches, findShapesBySportEvents }, games: store.gameRepo() }),
      rounds: store.roundRepo(),
      seats: NO_EVENT_SEATS,
    });

    const [bracket, knockout, games] = await Promise.all([
      reader.findBracketProblems([first.id, second.id], shapes),
      reader.findKnockoutProblems([first.id, second.id], shapes),
      reader.countEventGames([first.id, second.id]),
    ]);

    expect([bracket.get(first.id), bracket.get(second.id)]).toEqual([null, 'it has no games']);
    expect([knockout.get(first.id), knockout.get(second.id)]).toEqual([null, 'it plays no knockout round']);
    expect([games.get(first.id)?.bySlotDefinition.size, games.get(second.id)?.bySlotDefinition.size]).toEqual([1, 0]);
    expect(findShapesBySportEvents).not.toHaveBeenCalled();
  });

  it('reads the salary cap of every set asked about at the same time once, each ask getting its own answer', async () => {
    const store = new InMemorySportEvents();
    const slotlessId = store.addEvent({}).id;
    const unpricedId = store.addSlottedEvent({}).id;
    const setSlots = store.setSlots();
    const readSlots = jest.spyOn(setSlots, 'findSetSlotOfEach').mockImplementation(async (asks) => asks.map(({ sportEventId }) => (
      sportEventId === slotlessId ? undefined : { id: `slot-${sportEventId}`, sportEventId, seasonSlotId: 'season-slot-1', salaryCap: sportEventId === unpricedId ? null : 50_000 })));
    const reader = createBatchedContestOpeningReader({
      sportEvents: store.sportEventRepo(),
      field: store.fieldRepo(),
      tiers: store.tierRepo(), setSlots,
      valuations: store.valuationRepo(),
      playerSets: { findBuiltSlotIds: async (ids: readonly string[]) => new Set(ids) },
      eventGames: store.eventGames(),
      rounds: store.roundRepo(),
      seats: NO_EVENT_SEATS,
    });
    const priced = (sportEventId: string) => reader.areSetsPriced([{ sportEventId, coveredSlotDefinitionIds: [] }]);

    await expect(Promise.all([priced('priced-event'), priced(unpricedId), priced(slotlessId)])).resolves.toEqual([[true], [false], [false]]);
    expect(readSlots).toHaveBeenCalledTimes(1);
  });

  it('answers no squares kickoff when every game has started', async () => {
    const store = new InMemorySportEvents();
    const event = store.addEvent({ startDate: new Date('2026-09-09T00:00:00Z') });
    addGame(store, event.id, 'started', 1, new Date('2026-09-10T11:00:00Z'));
    const { reader } = openingReaderOn(store);
    const state = expectDefined(await reader.findById(event.id), 'event state');

    await expect(reader.nextSquaresLock(state, NOW)).resolves.toBeNull();
  });
});
