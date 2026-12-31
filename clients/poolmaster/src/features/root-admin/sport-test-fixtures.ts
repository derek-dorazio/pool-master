import { sportFacts, sportPlay } from '@/test/sport-play';
import { tieredChoices } from '@/test/rules-bounds';
import type {
  SportEventOverviewDto,
  SportLeagueParticipantDto,
  PlatformPricingProfileDto,
  EventReleaseConsequenceDto,
  ReleaseCheckDto,
  SettingsGroup,
  SportDto,
  SportEventDto,
  SportEventParticipantDto,
  SportEventRoundDto,
  SportEventTierDto,
  SportLeagueDto,
  SportLeagueProviderMappingDto,
  SportLeagueSeasonSlotDto,
  ProviderLeagueDto,
  ProviderSettingsDto,
  ProviderSummaryDto, ListSportsResponse
} from '@/lib/api';
import { listSportsQueryKey } from '@/lib/api';
import { QueryClient } from '@tanstack/react-query';
import { EventNameSetBy, SlotKind, TierSetKind } from '@poolmaster/contract';
import { roundSlot } from '@/features/contests/test/round-slots';

/** The Standard pricing profile's id, which `sportLeagueFixture` names. */
export const STANDARD_PLATFORM_PRICING_PROFILE_ID = '00000000-0000-4000-8000-0000000000b2';

/**
 * #236 — fixtures for the golf admin tests, typed by the generated DTOs the screens read.
 * Each builder returns a complete, valid object; a test overrides only what it is about.
 */

/** A Season slot; a labelled test slot unless overridden. */
export function seasonSlotFixture(overrides: Partial<SportLeagueSeasonSlotDto> = {}): SportLeagueSeasonSlotDto {
  return {
    id: 'slot-1', slotDefinitionId: 'def-1', key: 'TEST_EVENT', slotKind: 'TOURNAMENT', weekNumber: null, name: null,
    startsAt: '2026-05-07T12:00:00.000Z', endsAt: '2026-05-10T22:00:00.000Z', status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
    seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED', isTestData: true, label: 'QA 1', window: null, ...overrides,
  };
}

type TierSetDto = SportEventDto['tierSets'][number];

/** One slot's tier set as the event read lists it (#2044): the tier-set slot of the fixture's slot by default. */
export function tierSetFixture(overrides: Partial<TierSetDto> = {}): TierSetDto {
  return { seasonSlotId: 'slot-1', setKind: TierSetKind.FIELD, isTierSetSlot: true, tiersLocked: false, tierCount: 6, pricing: null, tierLayout: null, tieredRosterChoices: null, ...overrides };
}

export function sportEventFixture(overrides: Partial<SportEventDto> = {}): SportEventDto {
  const pricing: SportEventDto['pricing'] = overrides.pricing === undefined
    ? { platformPricingProfileId: STANDARD_PLATFORM_PRICING_PROFILE_ID, salaryCap: 50000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 }
    : overrides.pricing;
  return {
    id: 'event-1',
    providerMappings: [],
    providerName: null,
    sport: 'GOLF',
    sportUrlSegment: 'golf',
    name: 'Rolling Weekend Invitational',
    weekName: null,
    venue: 'Mock Golf Club',
    location: 'Augusta, GA',
    status: 'DRAFT',
    startDate: '2026-05-07T12:00:00.000Z',
    endDate: '2026-05-10T22:00:00.000Z',
    roundCount: 4,
    participantCount: 0,
    pricing,
    tierLayout: null,
    readinessStatus: 'NOT_RELEASED',
    contestEligible: false,
    contestOpenings: [
      { contestType: 'TIERED', opening: 'NOT_YET', tierSetKind: 'FIELD', reason: 'EVENT_NOT_RELEASED' },
      { contestType: 'BUDGET_PICK', opening: 'NOT_YET', tierSetKind: 'FIELD', reason: 'EVENT_NOT_RELEASED' },
      { contestType: 'RANDOM_DRAW', opening: 'NOT_YET', tierSetKind: null, reason: 'EVENT_NOT_RELEASED' },
    ],
    tiersLocked: false,
    // The event's one slot holds its tier set, locked with the event's own tiers.
    tierSets: [tierSetFixture({ tiersLocked: overrides.tiersLocked ?? false, tierCount: overrides.tierCount ?? 6, pricing })],
    sportLeagueSeasonId: 'season-2026',
    slotDefinitionIds: [],
    championshipYear: 2026,
    sportLeagueId: 'league-1',
    sportLeagueName: 'PGA Tour',
    ...sportPlay(overrides.sport ?? 'GOLF'),
    // The API answers it from the sport's definition; a test of a shoot-out sets it.
    playsMatches: false,
    // A test event: one made on a test slot (#2004).
    isTestData: true,
    slots: [seasonSlotFixture()],
    autoLifecycleEnabled: true,
    tierCount: 6,
    tieredRosterChoices: tieredChoices(6, 5),
    adminCounts: { untieredParticipantCount: 0, unpricedParticipantCount: 0, emptyTierNumbers: [], contestCount: 0 },
    releaseChecks: passingReleaseChecks(),
    releaseConsequence: releaseConsequenceFixture(),
    // Made by hand on its test slot and fed by no provider, so its name, venue and location are its admin's (#3870).
    nameSetBy: EventNameSetBy.ADMIN,
    // A hand-made test event's own facts are the admin's alone: no note, and a venue or location may be cleared.
    factEntries: {
      name: { refusal: null, noteRequired: false, clearable: false },
      venue: { refusal: null, noteRequired: false, clearable: true },
      location: { refusal: null, noteRequired: false, clearable: true },
    },
    lastAutoReleaseCheck: null,
    syncKinds: [],
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T11:00:00.000Z',
    ...overrides,
  };
}

/** What releasing a draft does as the server answers it (#3300): a test event of one slot still to start, its tiers locking. */
export function releaseConsequenceFixture(overrides: Partial<EventReleaseConsequenceDto> = {}): EventReleaseConsequenceDto {
  return { eventBecomes: 'SCHEDULED', slotsToStart: 1, slotsStarted: 0, locksTiers: true, locksSeeds: false, undoable: false, ...overrides };
}

/**
 * A draft's ready checks as the server answers them (#1823), every one passing; a test replaces
 * the one it is about with `failingReleaseCheck`.
 */
export function passingReleaseChecks(...replacements: ReleaseCheckDto[]): ReleaseCheckDto[] {
  const passing: ReleaseCheckDto[] = [
    { key: 'ROUNDS_SCHEDULED', passed: true, holds: 'AUTOMATIC_RELEASE', value: 4 },
    { key: 'FIELD_LOADED', passed: true, holds: 'EVERY_RELEASE', value: 120 },
    { key: 'TIERS_ASSIGNED', passed: true, holds: 'EVERY_RELEASE', value: 0 },
    { key: 'TIERS_FILLED', passed: true, holds: 'EVERY_RELEASE', value: [] },
    { key: 'PRICES_ASSIGNED', passed: true, holds: 'EVERY_RELEASE', value: 0 },
    { key: 'CONTEST_SETUPS_ON', passed: true, holds: 'AUTOMATIC_RELEASE', value: 3 },
  ];
  return passing.map((check) => replacements.find((replacement) => replacement.key === check.key) ?? check)
    .concat(replacements.filter((replacement) => !passing.some((check) => check.key === replacement.key)));
}

export function sportEventRoundFixture(overrides: Partial<SportEventRoundDto> = {}): SportEventRoundDto {
  const roundNumber = overrides.roundNumber ?? 1;
  return {
    id: `round-${roundNumber}`,
    sportEventId: 'event-1',
    roundNumber,
    // A tournament's rounds share its one slot, so each reads by number.
    slot: roundSlot(SlotKind.TOURNAMENT, 'The Masters'),
    scheduledDate: `2026-05-0${6 + roundNumber}T12:00:00.000Z`,
    scheduledEndAt: null,
    status: 'SCHEDULED',
    resultCount: 0,
    completedAt: null,
    ...overrides,
  };
}

export function participantFixture(overrides: Partial<SportLeagueParticipantDto> = {}): SportLeagueParticipantDto {
  return {
    id: 'participant-1',
    sportLeagueId: 'league-1',
    ranking: null,
    name: 'Rory McIlroy',
    participantType: 'INDIVIDUAL',
    status: 'ACTIVE',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function fieldEntryFixture(
  overrides: Partial<SportEventParticipantDto> = {},
): SportEventParticipantDto {
  const participantId = overrides.participantId ?? 'participant-1';
  return {
    id: 'sep-1',
    sportEventId: 'event-1',
    participantId,
    status: 'ACTIVE',
    ranking: null,
    oddsToWin: null,
    seedNumber: null,
    participant: participantFixture({ id: participantId }),
    valuation: null,
    standing: null,
    rounds: [],
    race: null,
    affiliatedWithSportLeague: true,
    inField: true,
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T11:00:00.000Z',
    ...overrides,
  };
}

/** A valuation for a field entry: its tier (by id), place in the tier, and price. */
export function valuationFixture(
  overrides: Partial<NonNullable<SportEventParticipantDto['valuation']>> = {},
): NonNullable<SportEventParticipantDto['valuation']> {
  return {
    id: 'valuation-1',
    sportEventTierId: null,
    tierOrderIndex: null,
    tierAssignedSource: null,
    tierOverrideId: null,
    price: null,
    priceAssignedSource: null,
    priceOverrideId: null,
    ...overrides,
  };
}

export function tierFixture(overrides: Partial<SportEventTierDto> = {}): SportEventTierDto {
  const tierNumber = overrides.tierNumber ?? 1;
  return {
    id: `tier-${tierNumber}`,
    seasonSlotId: '00000000-0000-4000-8000-0000000000c1',
    tierKey: `TIER_${tierNumber}`,
    tierNumber,
    ...overrides,
  };
}

/** One of BALLDONTLIE's leagues. */
export function providerLeagueFixture(overrides: Partial<ProviderLeagueDto> = {}): ProviderLeagueDto {
  return {
    id: '00000000-0000-4000-8000-0000000000c1',
    code: 'pga',
    name: 'PGA TOUR',
    sport: 'GOLF',
    webhookEventSet: 'GOLF_ROUNDS',
    quietAfterMinutes: 360,
    typicalGameMinutes: 360,
    statCorrectionHours: 120,
    loadExpectations: [],
    isEnabled: true,
    pollRankCount: null,
    ...overrides,
  };
}

/** BALLDONTLIE's Provider row, with its PGA TOUR, MLB and NBA leagues. */
export function providerSettingsFixture(overrides: Partial<ProviderSettingsDto> = {}): ProviderSettingsDto {
  return {
    id: '00000000-0000-4000-8000-0000000000d1',
    code: 'BALLDONTLIE',
    name: 'BALLDONTLIE',
    syncStart: 'SCHEDULED',
    connection: {
      baseUrl: 'https://api.balldontlie.io',
      requestsPerMinute: 5,
      webhookPollMinutes: 15,
      webhookRoundPollMinutes: 2,
    },
    webhooksEnabled: true,
    webhookSecretSet: true,
    hasPlayerStats: false,
    namesOurKeys: false,
    isEnabled: true,
    leagues: [
      providerLeagueFixture(),
      providerLeagueFixture({ id: '00000000-0000-4000-8000-0000000000c2', code: 'mlb', name: 'MLB', sport: 'BASEBALL', webhookEventSet: 'GAME_PERIODS', quietAfterMinutes: 210, typicalGameMinutes: 180 }),
      providerLeagueFixture({ id: '00000000-0000-4000-8000-0000000000c3', code: 'nba', name: 'NBA', sport: 'BASKETBALL', webhookEventSet: 'GAME_PERIODS', quietAfterMinutes: 75, typicalGameMinutes: 150 }),
    ],
    ...overrides,
  };
}

/** BALLDONTLIE on the provider list, running, with its row. */
export function providerSummaryFixture(overrides: Partial<ProviderSummaryDto> = {}): ProviderSummaryDto {
  return {
    providerCode: 'BALLDONTLIE',
    providerName: 'BALLDONTLIE',
    status: 'HEALTHY',
    errorRate: 0.004,
    lastEventAt: null,
    activeEventCount: 3,
    requestsPerMinute: 5,
    webhooksEnabled: true,
    syncedSportLeagueCount: 16,
    rateLimitedJobsLast24h: 7,
    settings: providerSettingsFixture(),
    ...overrides,
  };
}

/** A sport league's mapping to one of BALLDONTLIE's leagues. */
/** A league's sync rows as the API sends them (#3288): its events, field and scores read the one mapping. */
export function syncProvidersFixture(mapping: SportLeagueProviderMappingDto = providerMappingFixture()): SportLeagueDto['syncProviders'] {
  return (['EVENTS', 'FIELD', 'SCORES'] as const).map((syncKind) => ({ syncKind, mapping }));
}

export function providerMappingFixture(overrides: Partial<SportLeagueProviderMappingDto> = {}): SportLeagueProviderMappingDto {
  return {
    id: '00000000-0000-4000-8000-0000000000b1',
    providerLeagueId: '00000000-0000-4000-8000-0000000000c1',
    providerLeagueCode: 'pga',
    providerLeagueName: 'PGA TOUR',
    providerCode: 'BALLDONTLIE',
    providerName: 'BALLDONTLIE',
    ...overrides,
  };
}


/** The golf sport row `listSports` answers with, for pages that resolve the golf sport id. */
export const GOLF_SPORT_FIXTURE: SportDto = {
  id: 'sport-golf',
  sport: 'GOLF',
  urlSegment: 'golf',
  displayOrder: 5,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

/** The platform's two pricing profiles as the migration made them (#1844), by name. */
export function platformPricingProfilesFixture(): PlatformPricingProfileDto[] {
  const stamps = { sportLeagueCount: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
  return [
    { id: '00000000-0000-4000-8000-0000000000b1', code: 'SMALL', name: 'Small', description: 'Budget prices under a $5,000 cap, in steps of $10.', sources: ['ODDS', 'SEED', 'RANKING'], salaryCap: 5000, unit: 10, topSharePercent: 24, floorSharePercent: 12, steepness: 4, ...stamps, sportLeagueCount: 0 },
    { id: STANDARD_PLATFORM_PRICING_PROFILE_ID, code: 'STANDARD', name: 'Standard', description: 'Budget prices under a $50,000 cap, in steps of $100.', sources: ['ODDS', 'SEED', 'RANKING'], salaryCap: 50000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4, ...stamps },
  ];
}

/** The Plans settings group at its code defaults (the plan matrix, #986), never changed. */
export function planGroupFixture(): Extract<SettingsGroup, { key: 'PLAN_CONFIG' }> {
  const value = {
    caps: {
      ENTRIES_PER_CONTEST: { FREE: 20, PRO: 50, PREMIUM: 100, PLATINUM: 500 },
      SPORTS_LEAGUES_PER_YEAR: { FREE: 5, PRO: 15, PREMIUM: 30, PLATINUM: 50 },
    },
    features: {
      EMAIL_CONTEST_OPENED: 'FREE', EMAIL_CONTEST_ENTRY_COMPLETED: 'FREE', EMAIL_CONTEST_RESULTS: 'FREE',
      EMAIL_CONTEST_EVENT_CHANGED: 'FREE', EMAIL_CONTEST_STARTED_SUMMARY: 'PRO', EMAIL_CONTEST_ENTRY_REMINDER: 'PRO',
      EMAIL_CONTEST_STANDINGS: 'PRO', EMAIL_EVENT_COMING_UP: 'PRO', EMAIL_EVENT_READY_FOR_CONTESTS: 'PRO',
      EMAIL_CONTEST_NOT_OPEN: 'PRO', EMAIL_YEAR_IN_REVIEW: 'PRO', EMAIL_LEAGUE_MEMBER_JOINED: 'PRO', CUP_STANDINGS: 'PRO', CHAMPIONSHIP: 'PRO',
      TROPHY_SHELF: 'PRO', CUP_SETTINGS: 'PRO', PAST_YEARS: 'PRO', ALL_TIME_SUMMARY: 'PREMIUM', RECORD_BOOK: 'PREMIUM',
    },
  } satisfies Extract<SettingsGroup, { key: 'PLAN_CONFIG' }>['value'];
  return {
    key: 'PLAN_CONFIG',
    title: 'Plans',
    description: 'What each league plan allows: its caps, and the plan each feature starts at.',
    source: 'defaults',
    updatedAt: null,
    updatedBy: null,
    value,
    defaults: value,
  };
}

/** Every sport as `listSports` answers, in display order, each with its stored URL segment. */
export const SPORTS_FIXTURE: SportDto[] = ([
  ['FOOTBALL', 'football', 'TEAM'],
  ['BASKETBALL', 'basketball', 'TEAM'],
  ['BASEBALL', 'baseball', 'TEAM'],
  ['HOCKEY', 'hockey', 'TEAM'],
  ['SOCCER', 'soccer', 'TEAM'],
  ['GOLF', 'golf', 'INDIVIDUAL'],
  ['AUTO_RACING', 'auto-racing', 'INDIVIDUAL'],
  ['TENNIS', 'tennis', 'INDIVIDUAL'],
  ['HORSE_RACING', 'horse-racing', 'INDIVIDUAL'],
  ['CYCLING', 'cycling', 'INDIVIDUAL'],
  ['RUNNING', 'running', 'INDIVIDUAL'],
] as const).map(([sport, urlSegment, participantType], displayOrder) => ({
  ...GOLF_SPORT_FIXTURE,
  id: `sport-${urlSegment}`,
  sport,
  urlSegment,
  displayOrder,
  participantType,
}));

/**
 * A test query client that already holds the platform's sports, as the Manage sport route has
 * read them before any page under it renders.
 */
export function sportsQueryClient(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })): QueryClient {
  const answer: ListSportsResponse = { sports: SPORTS_FIXTURE };
  client.setQueryData(listSportsQueryKey(), answer);
  return client;
}

/**
 * A sport league as the API sends it. Its sport's URL segment and display order follow its sport
 * (`SPORTS_FIXTURE`) and its own URL segment its name, unless the test gives them.
 */
export function sportLeagueFixture(overrides: Partial<SportLeagueDto> = {}): SportLeagueDto {
  const sportRow = SPORTS_FIXTURE.find((row) => row.sport === (overrides.sport ?? 'GOLF'));
  const name = overrides.name ?? 'PGA Tour';
  return {
    id: 'league-1',
    sportId: 'sport-golf',
    sport: 'GOLF',
    sportUrlSegment: sportRow?.urlSegment ?? 'golf',
    sportDisplayOrder: sportRow?.displayOrder ?? 5,
    urlSegment: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    name: 'PGA Tour',
    syncProviders: [],
    autoReleaseDaysBeforeStart: 7,
    autoReleaseDaysRange: { min: 1, max: 30 },
    platformTierProfileId: '00000000-0000-4000-8000-0000000000a1',
    platformPricingProfileId: STANDARD_PLATFORM_PRICING_PROFILE_ID,
    platformLockProfileId: 'lock-profile-standard',
    platformScoringProfileId: null,
    platformRatingProfileId: null,
    playerPlatformTierProfileId: null,
    noun: null,
    ...sportPlay(overrides.sport ?? 'GOLF'),
    ...sportFacts(overrides.sport ?? 'GOLF'),
    displayOrder: null,
    currentSeasonId: 'season-2026',
    timeZone: 'America/New_York',
    isActive: true,
    participantCount: 0,
    sportEventCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** An event's overview with nothing synced, its field ordered by odds, the first of the profile's sources (#2160). */
export function sportEventOverviewFixture(overrides: Partial<SportEventOverviewDto> = {}): SportEventOverviewDto {
  return {
    syncHealth: 'OFF',
    syncs: [
      { kind: 'FIELD', health: 'OFF', mode: 'SCHEDULE', offReason: 'NO_PROVIDER', providerName: null, action: null, expectedGapMinutes: null, documentDownloads: [], lastRun: null },
      { kind: 'SCORES', health: 'OFF', mode: 'SCHEDULE', offReason: 'NO_PROVIDER', providerName: null, action: null, expectedGapMinutes: null, documentDownloads: [], lastRun: null },
    ],
    issues: [],
    releaseMode: 'MANUAL',
    releaseAt: null,
    releaseAtKind: null,
    tierOrderBasis: 'ODDS',
    tierOrderCoversField: true,
    tierOrderSources: ['ODDS', 'SEED', 'RANKING'],
    fieldFeed: [],
    eventPagePath: null,
    ...overrides,
  };
}

