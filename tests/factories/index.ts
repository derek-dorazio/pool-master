/**
 * Test data factories — helper functions for creating domain objects in tests.
 *
 * Usage:
 *   import { buildLeague, buildMembership } from '../factories';
 *   const league = buildLeague({ name: 'My League' });
 */

import type {
  Contest,
  ContestCoveredSlot,
  Cup,
  EmailMessage,
  SportLeagueParticipant,
  ProviderSyncRun,
  Squad,
  SquadOwnerInvitation,
  League,
  LeagueMembership,
  PayoutConfig,
  SportConfig,
  User,
} from '@poolmaster/shared/domain/types';
import { contestTypeDefinitions, typeDefinitionOf, withTypeDefinition } from '../support/contest-type-definitions';
import type { EventSyncedLeague, OpenCupContest, ProviderLeaguePace, SentLeagueInvitation, SportEventParticipantView } from '@poolmaster/shared/db';
import type { BracketBoard } from '../../packages/core-api/src/mappers/bracket-leaderboard.mapper';
import type { PickEmBoard } from '../../packages/core-api/src/mappers/pick-em-leaderboard.mapper';
import type { SurvivorBoard } from '../../packages/core-api/src/mappers/survivor-leaderboard.mapper';
import type { LineupBoard } from '../../packages/core-api/src/mappers/lineup-leaderboard.mapper';
import type { LeagueContestOffering } from '../../packages/core-api/src/modules/contest-management/offerings';
import type { SportEventTierGroup } from '../../packages/core-api/src/modules/events/sport-event-tier-service';
import type {
  ContestEntryDetailDto,
  ContestConfigTemplateDto,
  ContestManagementDetailDto,
  SquadDto,
  SquadMembershipDto,
  TeamOwnerInvitationDto,
} from '@poolmaster/shared/dto';
import { LeagueStatus, contestRulesLimits, contestScoringBounds, ProviderSyncKind, SquadChangeRefusal, SquadStatus } from '@poolmaster/shared/domain';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from '../support/points-profiles';
import { sportPlay, sportEventSlots } from '../support/sport-play';
import type { WholeSportEvent } from '../support/sport-event-reads';
import { sportLeagueSyncProvidersOf, type WholeSportLeague } from '../support/sport-league-reads';
import { sportRowKeys } from '../support/sport-rows';
import {
  ParticipantType,
  PricingProfile,
  ScoringFamily,
  LeaguePlan,
  ContestStatus,
  EventEmailDelivery,
  LeagueFeatureSwitch,
  InvitationStatus,
  LeagueIconKey,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
  ContestType,
  ContestFormat,
  TemplateCoverageMode,
  SeasonSlotStatus,
  SeriesFormat,
  SlotKind,
  ProviderCode,
  ProviderSyncStart,
  ProviderWebhookEventSet,
  ContestEntryStatus,
  PickEmMode,
  ContestOpening,
  CupStatus,
  ParticipantStatus,
  SportEventParticipantStatus,
  EmailMessageStatus,
  EmailSubjectKind,
  EmailTemplateKey,
  InvitationState,
  SquadMembershipStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
  Sport,
  SportEventStatus,
  type ContestConfiguration,
  type SportEventParticipant,
  type SportEventSyncDetail,
  type SportLeagueProviderMapping,
} from '@poolmaster/shared/domain';

let counter = 0;
function nextId(): string {
  counter += 1;
  return `00000000-0000-0000-0000-${String(counter).padStart(12, '0')}`;
}

export function buildUser(overrides: Partial<User> = {}): User {
  const id = nextId();
  return {
    id,
    email: `user-${id}@example.com`,
    username: `user-${id}`.toLowerCase(),
    firstName: 'User',
    lastName: id,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/**
 * A sport league's selected mapping to a provider's league (#1997): BALLDONTLIE's, by its
 * provider id, unless the overrides say otherwise.
 */
export function buildProviderMapping(overrides: Partial<SportLeagueProviderMapping> = {}): SportLeagueProviderMapping {
  const id = nextId();
  return {
    id,
    providerLeagueId: `provider-league-${id}`,
    providerLeagueCode: 'nba',
    providerLeagueName: 'NBA',
    providerCode: ProviderCode.BALLDONTLIE,
    providerName: 'BALLDONTLIE',
    providerRowId: 'provider-bdl',
    providerIsEnabled: true,
    providerSyncStart: ProviderSyncStart.SCHEDULED,
    providerHasPlayerStats: true,
    providerLeagueListsPlayers: true,
    providerLeagueStatCorrectionHours: 72,
    ...overrides,
  };
}

/** A sport league with everything any league read answers; `sportLeagueReadsOf` cuts each named read from it. */
export function buildSportLeague(overrides: Partial<WholeSportLeague> = {}): WholeSportLeague {
  const id = nextId();
  return {
    id,
    sportId: 'sport-golf',
    name: `Sport League ${id}`,
    urlSegment: `sport-league-${id}`,
    displayOrder: null,
    currentSeasonId: null,
    timeZone: 'UTC',
    isActive: true,
    syncProviders: [],
    autoReleaseDaysBeforeStart: 7,
    platformTierProfileId: '00000000-0000-4000-8000-0000000000a1',
    pricingProfile: PricingProfile.STANDARD,
    platformScoringProfileId: null,
    platformRatingProfileId: null,
    platformLockProfileId: 'lock-profile-standard',
    playerPlatformTierProfileId: null,
    noun: null,
    participantType: ParticipantType.INDIVIDUAL,
    scoringFamily: ScoringFamily.STROKE_PLAY,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** A provider league's pace as its row holds it (#3384): a game's quiet window and length, webhooks on, a clock-started provider with stats. */
export function buildProviderLeaguePace(overrides: Partial<ProviderLeaguePace> = {}): ProviderLeaguePace {
  return {
    isEnabled: true,
    webhookEventSet: ProviderWebhookEventSet.GAME_PERIODS,
    quietAfterMinutes: 20,
    typicalGameMinutes: 180,
    statCorrectionHours: 120,
    loadExpectations: [],
    provider: { syncStart: ProviderSyncStart.SCHEDULED, hasPlayerStats: true },
    ...overrides,
  };
}

/**
 * An active sport league synced from a provider's league (#1997) as `findEventSynced` reads it,
 * with that provider league's pace (#3384).
 */
export function buildEventSyncedLeague(
  overrides: Partial<WholeSportLeague> & { eventsMapping?: SportLeagueProviderMapping } = {},
  pace: Partial<ProviderLeaguePace> = {},
): EventSyncedLeague {
  const eventsMapping = overrides.eventsMapping ?? buildProviderMapping();
  return {
    ...sportLeagueSyncProvidersOf(buildSportLeague(overrides)),
    // One mapping for every kind (#3288), as the league settings Save sets it, unless the test names the rows.
    syncProviders: overrides.syncProviders ?? Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, mapping: eventsMapping })),
    eventsMapping,
    providerLeaguePace: buildProviderLeaguePace(pace),
  };
}

export function buildLeague(overrides: Partial<League> = {}): League {
  const id = nextId();
  return {
    id,
    leagueCode: `LEAGUE${id.slice(-4)}`,
    name: `League ${id}`,
    cupName: `League ${id} Cup`,
    platformPointsProfileId: STANDARD_PROFILE.id,
    platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
    hallOfLameVisible: true,
    plan: LeaguePlan.PLATINUM,
    planRenewsAt: new Date('2027-04-24T12:00:00.000Z'),
    eventEmailDelivery: EventEmailDelivery.PER_EVENT,
    championshipSwitch: LeagueFeatureSwitch.ON,
    cupsSwitch: LeagueFeatureSwitch.ON,
    status: LeagueStatus.ACTIVE,
    iconKey: LeagueIconKey.TROPHY,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

export function buildMembership(overrides: Partial<LeagueMembership> = {}): LeagueMembership {
  return {
    id: nextId(),
    leagueId: 'league-1',
    userId: 'user-1',
    role: LeagueRole.MEMBER,
    status: LeagueMembershipStatus.ACTIVE,
    joinedAt: new Date('2026-01-01'),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

export function buildInvitation(overrides: Partial<SentLeagueInvitation> = {}): SentLeagueInvitation {
  return {
    id: nextId(),
    leagueId: 'league-1',
    email: 'invitee@example.com',
    inviteCode: `code-${nextId()}`,
    inviteType: InviteType.EMAIL,
    status: InvitationStatus.PENDING,
    maxUses: 1,
    currentUses: 0,
    invitedBy: 'owner-1',
    sender: null,
    expiresAt: new Date('2026-02-01'),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** One Season slot a contest covers: a scheduled tournament slot of the REGULAR competition, unless overridden. */
/** Covered slots built one after another play in that order, unless a test gives its own. */
let coveredSlotsBuilt = 0;

export function buildCoveredSlot(overrides: Partial<ContestCoveredSlot> = {}): ContestCoveredSlot {
  const slotDefinitionId = overrides.slotDefinitionId ?? nextId();
  const seasonSlotId = overrides.seasonSlotId ?? `season-slot-${slotDefinitionId}`;
  return {
    // The contest's own row for the Season slot: what an entry's slot rows point at (#2016).
    contestSeasonSlotId: `contest-slot-${seasonSlotId}`,
    seasonSlotId,
    slotDefinitionId,
    key: 'TOURNAMENT',
    name: null,
    slotKind: SlotKind.TOURNAMENT,
    seriesFormat: SeriesFormat.SINGLE_GAME,
    canEndTied: false,
    periods: null,
    weekNumber: null,
    status: SeasonSlotStatus.SCHEDULED,
    startsAt: null,
    endsAt: null,
    isTestData: false,
    sportEventId: null,
    gamesSettled: false,
    isAfterEnd: false,
    competitionCode: 'REGULAR',
    competitionName: null,
    playOrder: coveredSlotsBuilt++,
    ...overrides,
    // Locked at its start unless the test says otherwise, as a lock profile with no lead places it (#3078).
    locksAt: overrides.locksAt !== undefined ? overrides.locksAt : overrides.startsAt ?? null,
  };
}

export function buildContest(overrides: Partial<Omit<Contest, 'typeDefinition'>> = {}): Contest {
  // Its type's definition always follows its contest type, as the adapter attaches it (#4419).
  return withTypeDefinition({
    id: nextId(),
    leagueId: 'league-1',
    leagueStatus: LeagueStatus.ACTIVE,
    sportEventIds: [],
    coveredSeasonSlotIds: [],
    coveredSlotDefinitionIds: [],
    coveredSlots: [],
    name: 'Masters Pool 2026',
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    status: ContestStatus.DRAFT,
    contestType: ContestType.TIERED,
    sport: Sport.GOLF,
    sportUrlSegment: sportRowKeys(Sport.GOLF).urlSegment,
    seasonName: '2026',
    sportLeagueName: 'PGA Tour',
    coverageMode: null,
    drawnAt: undefined,
    squaresGame: undefined,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  });
}

export function buildPayoutConfig(overrides: Partial<PayoutConfig> = {}): PayoutConfig {
  return {
    entryFee: 5000,
    prizePool: 50000,
    payoutStructure: [
      { rank: 1, percentage: 60 },
      { rank: 2, percentage: 25 },
      { rank: 3, percentage: 15 },
    ],
    intermediatePrizes: [],
    ...overrides,
  };
}

/**
 * A sport event with everything the event reads return (`WholeSportEvent`): a scheduled golf event on its Season, with the
 * sport's play and one slot unless the test gives its own. Derived fields (`roundCount`,
 * `slotDefinitions`) take what a fresh synced event reads with. An event given a `syncProviderCode`
 * and no `kindSyncProviders` reads every sync kind from that provider, as a league whose syncs all
 * read one provider does (#3288).
 */
export function buildSportEvent(overrides: Partial<WholeSportEvent> = {}): WholeSportEvent {
  const sport = overrides.sport ?? Sport.GOLF;
  return {
    kindSyncProviders: eventSyncedBy(overrides.syncProviderCode),
    holdsUndecidedGame: false,
    id: nextId(),
    providerMappings: [],
    sport,
    sportUrlSegment: sportRowKeys(sport).urlSegment,
    name: 'The Masters',
    weekName: null,
    status: SportEventStatus.SCHEDULED,
    startDate: new Date('2026-04-09T12:00:00.000Z'),
    slotDefinitions: sportEventSlots(sport),
    roundCount: 0,
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    sportLeagueId: 'sport-league-1',
    sportLeagueName: 'PGA Tour',
    autoLifecycleEnabled: true,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...sportPlay(sport),
    ...overrides,
  };
}

/** An event's provider of every sync kind (#3288): one provider for them all, or none. */
export function eventSyncedBy(providerCode: ProviderCode | undefined): SportEventSyncDetail['kindSyncProviders'] {
  return providerCode === undefined ? [] : Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, providerCode, syncStart: ProviderSyncStart.SCHEDULED }));
}

/** A sport row: its URL segment and display order are the sport's own, as its reference row has them. */
export function buildSportConfig(overrides: Partial<SportConfig> = {}): SportConfig {
  const sport = overrides.sport ?? Sport.GOLF;
  return {
    id: `sport-${sport.toLowerCase()}`,
    sport,
    ...sportRowKeys(sport),
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** One contest entry whole, as the one-entry read and the entry writes return it: a draft with no picks, on no slots. */
export function buildContestEntryDto(overrides: Partial<ContestEntryDetailDto> = {}): ContestEntryDetailDto {
  return {
    id: nextId(),
    contestId: 'contest-1',
    squad: { id: 'squad-1', name: 'The Squad' },
    currentPick: null,
    currentSlotStatus: null,
    name: 'Entry 1',
    slots: [],
    shownSlotId: null,
    resultSlotIds: [],
    tiebreakerValue: null,
    picksCount: 0,
    lineups: [],
    lineupValue: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** An entry's DRAFT status on one covered slot. */
export function buildContestEntrySlotDto(contestSeasonSlotId: string): ContestEntryDetailDto['slots'][number] {
  return { contestSeasonSlotId, status: ContestEntryStatus.DRAFT, editRefusal: 'LOCKED' as const };
}

/** A golf contest's kept leaderboard before any entry submits. */
export function buildContestLeaderboard(overrides: Partial<LineupBoard> = {}): LineupBoard {
  return {
    contestId: 'contest-1',
    contestStatus: ContestStatus.ACTIVE,
    events: [{ sportEventId: 'event-1', name: 'The Masters', weekName: null, startDate: '2026-04-09T11:40:00.000Z', status: SportEventStatus.IN_PROGRESS, isRevealed: true }],
    entryCount: overrides.entries?.length ?? 0,
    sportEventId: 'event-1',
    contestSeasonSlotId: 'contest-slot-event-1',
    standsLevel: false,
    countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
    currentRound: null,
    entries: [],
    ...overrides,
  };
}

/** A bracket contest's kept leaderboard before any entry submits. */
export function buildBracketLeaderboard(overrides: Partial<BracketBoard> = {}): BracketBoard {
  return {
    contestId: 'contest-1', contestStatus: ContestStatus.ACTIVE, entryCount: overrides.entries?.length ?? 0, standsLevel: true,
    events: [{ sportEventId: 'event-1', name: 'March Madness', weekName: null, startDate: '2026-03-19T16:15:00.000Z', status: SportEventStatus.IN_PROGRESS, isRevealed: true }],
    eventCancelled: false, finalTotalPoints: null, tiebreakerSeriesFormat: SeriesFormat.SINGLE_GAME, entries: [], ...overrides,
  };
}

/** A straight-up pick'em contest's kept leaderboard with no weeks and no entries. */
export function buildPickEmLeaderboard(overrides: Partial<PickEmBoard> = {}): PickEmBoard {
  return { contestId: 'contest-1', contestStatus: ContestStatus.ACTIVE, entryCount: overrides.entries?.length ?? 0, standsLevel: false, currentWeekId: null, mode: PickEmMode.STRAIGHT_UP, againstTheSpread: false, rankedTopN: null, weeks: [], entries: [], ...overrides };
}

/** A survivor contest's kept leaderboard with no weeks and no entries. */
export function buildSurvivorLeaderboard(overrides: Partial<SurvivorBoard> = {}): SurvivorBoard {
  return { contestId: 'contest-1', contestStatus: ContestStatus.ACTIVE, rules: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true }, entryCount: overrides.entries?.length ?? 0, stillInCount: 0, standsLevel: false, currentWeekId: null, weeks: [], entries: [], ...overrides };
}

/** A league's squad (shown as a team): active, with the first team icon. */
export function buildSquad(overrides: Partial<Squad> = {}): Squad {
  return {
    id: nextId(),
    leagueId: 'league-1',
    createdBy: 'user-1',
    name: 'The Squad',
    iconKey: TeamIconKey.CAPTAIN_SMILE_SUNSET,
    status: SquadStatus.ACTIVE,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** An active, unranked individual participant of a sport league, not test data. */
export function buildParticipant(overrides: Partial<SportLeagueParticipant> = {}): SportLeagueParticipant {
  return {
    id: nextId(),
    sportLeagueId: 'sport-league-1',
    ranking: null,
    name: 'Participant',
    participantType: ParticipantType.INDIVIDUAL,
    status: ParticipantStatus.ACTIVE,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** A league's OPEN cup for one Season. */
export function buildCup(overrides: Partial<Cup> = {}): Cup {
  return {
    id: nextId(),
    leagueId: 'league-1',
    sportLeagueId: 'sport-league-1',
    sportLeagueSeasonId: 'season-1',
    cupDefinitionId: 'cup-definition-1',
    status: CupStatus.OPEN,
    crownedAt: null,
    createdAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** A league's tiered contest as an open cup reads it: completed, counting in cups, covering no slots. */
export function buildCupContest(overrides: Partial<OpenCupContest> = {}): OpenCupContest {
  return {
    id: nextId(),
    sportLeagueSeasonId: 'season-1',
    name: 'Masters Pool',
    status: ContestStatus.COMPLETED,
    contestType: ContestType.TIERED,
    countsInCups: true,
    slotDefinitionIds: [],
    firstEventStartsAt: new Date('2026-04-09T12:00:00.000Z'),
    completedAt: new Date('2026-04-12T23:00:00.000Z'),
    ...overrides,
  };
}

/** A provider's scheduled scores sync run, submitted and not yet started, naming no event. */
export function buildProviderSyncRun(overrides: Partial<ProviderSyncRun> = {}): ProviderSyncRun {
  return {
    id: nextId(),
    providerId: 'provider-bdl',
    providerCode: ProviderCode.BALLDONTLIE,
    providerName: 'BALLDONTLIE',
    sport: null,
    eventId: null,
    kind: 'SCORES',
    trigger: 'SCHEDULE',
    sportLeagueId: null,
    sportEventId: null,
    backgroundJobId: null,
    status: 'SUBMITTED',
    startedAt: null,
    completedAt: null,
    createdAt: new Date('2026-01-01'),
    outcomeCode: null,
    errorMessage: null,
    stats: {},
    changedCount: null,
    errorCount: 0,
    ...overrides,
  };
}

/**
 * A tiered golf contest in Set up as the commissioner's contest read answers it: one event with no
 * tiers yet, the rules limits and scoring bounds the API sends for any contest.
 */
export function buildContestManagementDetailDto(overrides: Partial<ContestManagementDetailDto> = {}): ContestManagementDetailDto {
  const id = overrides.id ?? 'contest-1';
  return {
    id,
    leagueId: 'league-1',
    sportEvents: [{ sportEventId: 'event-1', effectiveTiers: [], tieredRosterChoices: [] }],
    picksByTier: true,
    tierCount: 0,
    rosterSize: null,
    games: { canEndTied: false, periods: null },
    name: 'Masters Pool 2026',
    status: ContestStatus.DRAFT,
    configuration: { id: `config-${id}`, contestId: id, maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } },
    rulesLimits: contestRulesLimits(contestTypeDefinitions.allDefinitions(), null),
    fixedEntryLimit: null,
    scoringBounds: contestScoringBounds(),
    byeCountsAsWin: true,
    salaryCap: null,
    openBlockedBy: null,
    previewRefusal: null,
    squadsYetToEnter: [],
    nobodyHasEntered: false,
    canEditRules: true,
    canChangeCoverage: true,
    canChangeBoxLimit: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    templateId: null,
    tiebreaker: null,
    ...overrides,
  };
}

/**
 * An active tiered golf template covering no listed slots yet, as the template reads answer it: its
 * rules limits and scoring bounds as the API sends them, no fixed entry limit and no tiebreaker.
 */
export function buildContestConfigTemplateDto(overrides: Partial<ContestConfigTemplateDto> = {}): ContestConfigTemplateDto {
  return {
    id: 'template-1',
    sportLeagueId: 'sport-league-1',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    slots: [],
    contestFormat: ContestFormat.ROSTER,
    contestType: ContestType.TIERED,
    templateKey: 'golf-tiered',
    name: 'Tiered',
    description: 'Pick one golfer from each tier.',
    sortOrder: 1,
    isDefault: true,
    active: true,
    configuration: { maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } },
    rulesLimits: contestRulesLimits(contestTypeDefinitions.allDefinitions(), null),
    fixedEntryLimit: null,
    scoringBounds: contestScoringBounds(),
    byeCountsAsWin: true,
    tiebreaker: null,
    ...overrides,
  };
}

/**
 * A field row as the field read answers it: an active entrant (`buildSportEventParticipant`) and
 * its participant, with no valuation, standing, results or matches, affiliated with the league.
 * The participant's id is always the entry's `participantId`: set it on `entry`.
 */
export function buildSportEventParticipantView(
  view: { entry?: Partial<SportEventParticipant>; participant?: Partial<Omit<SportLeagueParticipant, 'id'>> } & Partial<Omit<SportEventParticipantView, 'entry' | 'participant'>> = {},
): SportEventParticipantView {
  const { entry, participant, ...rest } = view;
  const row = buildSportEventParticipant(entry);
  return {
    entry: row,
    participant: buildParticipant({ ...participant, id: row.participantId }),
    valuation: null,
    standing: null,
    fieldResults: [],
    affiliatedWithSportLeague: true, holdsSeat: null,
    ...rest,
  };
}

/** A tiered golf contest's configuration as the configuration read answers it: one entry per team, no tiebreaker. */
export function buildContestConfiguration(overrides: Partial<ContestConfiguration> = {}): ContestConfiguration {
  const contestId = overrides.contestId ?? 'contest-1';
  return {
    id: `config-${contestId}`,
    contestId,
    templateId: 'template-1',
    coverageMode: TemplateCoverageMode.ONE_SLOT,
    rules: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4 },
    maxEntriesPerSquad: 1,
    scoring: { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } },
    tiebreaker: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

/** A field row of the golf event as the field read answers it: an active entrant with no rank, odds or seed. */
export function buildSportEventParticipant(overrides: Partial<SportEventParticipant> = {}): SportEventParticipant {
  const id = overrides.id ?? 'sep-1';
  return {
    id,
    sportEventId: 'event-1',
    participantId: `participant-${id}`,
    status: SportEventParticipantStatus.ACTIVE,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

/**
 * A tier of an event slot's set as the tier service answers it: tier 1 of the golf event's one
 * slot, with no field rows placed in it. The tier key follows its number unless given.
 */
export function buildSportEventTierGroup(overrides: Partial<SportEventTierGroup> = {}): SportEventTierGroup {
  const tierNumber = overrides.tierNumber ?? 1;
  return {
    id: `tier-row-${String(tierNumber)}`,
    sportEventSlotId: 'event-slot-1',
    tierKey: `tier-${String(tierNumber)}`,
    tierNumber,
    sportEventId: 'event-1',
    seasonSlotId: 'season-slot-1',
    participants: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

/**
 * A tiered template's offering on one golf slot as the contest pickers list it: open, no teams,
 * scored by its template's default.
 */
/** An offering as one league sees it, running no contest of it unless overridden (#3460). */
export function buildContestOffering(overrides: Partial<LeagueContestOffering> = {}): LeagueContestOffering {
  return {
    templateId: 'template-1',
    contestType: ContestType.TIERED,
    typeDefinition: typeDefinitionOf(overrides.contestType ?? ContestType.TIERED),
    sportLeagueId: 'sport-league-1',
    sportLeagueSeasonId: 'season-2026',
    sportEventId: 'event-1',
    startingSlotId: 'season-slot-1',
    seasonSlotIds: ['season-slot-1'],
    coveredSlotDefinitionIds: ['slot-definition-1'],
    label: 'The Masters',
    suggestedName: 'The Masters Tiered',
    startsAt: null,
    endsAt: null,
    closesAt: null,
    opening: ContestOpening.OPEN,
    openingReason: null,
    isDefault: true,
    needsGame: false,
    previewRefusal: null,
    tierSet: { tierCount: 0, tieredRosterChoices: [] },
    games: { canEndTied: false, periods: null },
    participantCount: null,
    existingContestId: null,
    sameFormatRunning: [],
    ...overrides,
  };
}

/** A league's active squad (shown as a team) as every squad read answers it, with no owners listed. */
export function buildSquadDto(overrides: Partial<SquadDto> = {}): SquadDto {
  return {
    id: nextId(),
    leagueId: 'league-1',
    name: 'The Squad',
    iconKey: TeamIconKey.CAPTAIN_SMILE_SUNSET,
    status: SquadStatus.ACTIVE,
    changeRefusal: overrides.status === SquadStatus.INACTIVE ? SquadChangeRefusal.SQUAD_INACTIVE : null,
    hasCommissioner: false,
    memberCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    members: [],
    ...overrides,
  };
}

/** An active owner of a squad, as a squad owner write answers it. */
export function buildSquadMembershipDto(overrides: Partial<SquadMembershipDto> = {}): SquadMembershipDto {
  const userId = overrides.userId ?? 'user-1';
  return {
    id: nextId(),
    squadId: 'squad-1',
    leagueId: 'league-1',
    userId,
    user: { id: userId, name: 'Ada Lovelace' },
    status: SquadMembershipStatus.ACTIVE,
    joinedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A pending team-owner invitation as the invitation routes answer it. */
export function buildTeamOwnerInvitationDto(overrides: Partial<TeamOwnerInvitationDto> = {}): TeamOwnerInvitationDto {
  const squadId = overrides.squadId ?? 'squad-1';
  return {
    id: nextId(),
    leagueId: 'league-1',
    squadId,
    email: 'invited@example.com',
    inviteCode: 'OWNER123',
    status: InvitationState.PENDING,
    canRevoke: true,
    invitedBy: 'user-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    team: { id: squadId, name: 'The Squad', iconKey: TeamIconKey.CAPTAIN_SMILE_SUNSET },
    ...overrides,
  };
}

/** A pending team-owner invitation row. */
export function buildSquadOwnerInvitation(overrides: Partial<SquadOwnerInvitation> = {}): SquadOwnerInvitation {
  return {
    id: nextId(),
    leagueId: 'league-1',
    squadId: 'squad-1',
    email: 'invited@example.com',
    inviteCode: 'OWNER123',
    status: SquadOwnerInvitationStatus.PENDING,
    invitedBy: 'user-1',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** A queued league invite email to one address, not yet tried. */
export function buildEmailMessage(overrides: Partial<EmailMessage> = {}): EmailMessage {
  return {
    id: nextId(),
    templateKey: EmailTemplateKey.LEAGUE_MEMBER_INVITE,
    recipientEmail: 'member@example.test',
    subjectKind: EmailSubjectKind.NONE,
    recipientKey: 'member@example.test',
    fromName: 'PoolMaster',
    fromAddress: 'noreply@example.test',
    status: EmailMessageStatus.QUEUED,
    attempts: 0,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}
