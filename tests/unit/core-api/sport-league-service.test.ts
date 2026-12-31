import { sportPlay } from '../../support/sport-play';
import { NAMED_PLACE_OWNERS } from '../../support/standing-overrides';
import { expect } from '@jest/globals';
import type { SportLeagueRepository, SportLeagueSeasonRepository, SportLeagueUses } from '@poolmaster/shared/db';
import type { UnfinishedPlayerPickContests } from '../../../packages/core-api/src/modules/sport-catalog/clutch-card-offering-reader';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, AdminOverrideSubject, BackgroundJobStatus, BackgroundJobType, JobTrigger, type AdminOverrideLocation, FieldOrderBasis, ProviderCode, ProviderSyncFindingSeverity, ProviderSyncKind, Sport, ProviderSyncStart, SyncProviderChangeBlocker, SyncProviderChangeState, SyncSwitchNewProviderValue, SyncSwitchOverrideOutcome, StartPrecision } from '@poolmaster/shared/domain';
import { SlotKind, TierProfileType, type PlayoffFieldSeat, type TierRange } from '@poolmaster/shared/domain';
import type { SportLeagueParticipant, SportLeague, SportLeagueSeasonSlot } from '@poolmaster/shared/domain';
import { buildSportConfig } from '../../factories';
import { AdminOverridePlaces } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-places';
import { SportLeagueService, type SportDataProviderLookup } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import {
  fakeParticipantRepo,
  fakeSportEventRepo,
  fakeSportLeagueRepo,
  fakeSportRepo,
} from '../../support/repo-fakes';
import { syncedBy } from '../../support/selected-mapping';
import { testDomainEvents } from '../../support/domain-events';
import { withTestJobStart } from '../../support/in-memory-background-jobs';
import { toStrandedClutchCards } from '../../../packages/core-api/src/mappers/sport-catalog.mapper';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { sportLeagueReadsOf, type SportLeagueReads, type WholeSportLeague } from '../../support/sport-league-reads';
import { expectDefined } from '../../support/expect-defined';

const NO_CONTESTS: UnfinishedPlayerPickContests = { contests: [], total: 0 };

/** A PGA Tour's unfinished player-pick contests, every one listed. */
function unfinishedOf(contests: Array<{ id: string; name: string }>): UnfinishedPlayerPickContests {
  return { contests: contests.map((contest) => ({ ...contest, sportLeagueId: 'sl-pga', sportLeagueName: 'PGA Tour' })), total: contests.length };
}

// SportLeagueService's own logic: resolving the sport, merging counts, the duplicate
// guards, and resolving upload rows. What the repositories do with a write (atomicity,
// ordering, scoping) is asserted against Postgres in sport-catalog-repositories.integration.

const GOLF = buildSportConfig({ id: 'sport-golf', sport: Sport.GOLF });
const BASKETBALL = buildSportConfig({ id: 'sport-basketball', sport: Sport.BASKETBALL });

/** Every league read, answered from the one league a test holds; with none, from no league. */
function leagueHeld(league?: WholeSportLeague): SportLeagueReads {
  return sportLeagueReadsOf(league === undefined ? [] : [league]);
}

function sportLeague(overrides: Partial<WholeSportLeague> = {}): WholeSportLeague {
  return {
    id: 'sl-pga',
    sportId: 'sport-golf',
    name: 'PGA Tour',
    urlSegment: 'pga-tour',
    platformTierProfileId: 'tier-profile-1',
    platformPricingProfileId: 'pricing-profile-1',
    platformScoringProfileId: null,
    platformRatingProfileId: null,
    platformLockProfileId: 'lock-standard',
    playerPlatformTierProfileId: null,
    ...sportPlay(Sport.GOLF),
    noun: null,
    displayOrder: null,
    currentSeasonId: null,
    timeZone: 'America/New_York',
    isActive: true,
    syncProviders: [],
    autoReleaseDaysBeforeStart: 7,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    ...overrides,
  };
}

/** A provider league the test's providers list: its id, its sport and whether it and its provider are on. */
interface TestProviderLeague { id: string; code: string; sport: Sport; isEnabled?: boolean; providerEnabled?: boolean; hasPlayerStats?: boolean; listsPlayers?: boolean }

/**
 * The providers for the test: the provider leagues their rows list, and which provider leagues the
 * adapters running here read, by Provider code and league code.
 */
function registeredProviders(readLeagues: Partial<Record<ProviderCode, readonly string[]>>, leagues: TestProviderLeague[] = []): SportDataProviderLookup {
  const withProvider = (league: TestProviderLeague) => ({
    provider: { id: 'provider-balldontlie', code: ProviderCode.BALLDONTLIE, name: 'BALLDONTLIE', isEnabled: league.providerEnabled ?? true, hasPlayerStats: league.hasPlayerStats ?? false },
    league: { id: league.id, name: league.code.toUpperCase(), code: league.code, sport: league.sport, isEnabled: league.isEnabled ?? true, listsPlayers: league.listsPlayers ?? true },
  });
  const findLeague = (providerLeagueId: string) => {
    const league = leagues.find((candidate) => candidate.id === providerLeagueId);
    return Promise.resolve(league === undefined ? null : withProvider(league));
  };
  return {
    enabledLeagues: () => Promise.resolve(leagues.map(withProvider)),
    findLeague,
    hasReaderFor: (providerCode, providerLeagueCode) => readLeagues[providerCode]?.includes(providerLeagueCode) ?? false,
  };
}

/** A league mapped to BALLDONTLIE's PGA TOUR and syncing from it. */
const SYNCED_TO_PGA = {
  id: 'mapping-pga', providerLeagueId: 'pl-pga', providerLeagueCode: 'pga', providerLeagueName: 'PGA TOUR',
  providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', providerRowId: 'provider-bdl', providerIsEnabled: true, providerHasPlayerStats: false, providerLeagueListsPlayers: false, providerSyncStart: ProviderSyncStart.SCHEDULED, providerLeagueStatCorrectionHours: 72,
};

function participant(id: string, name: string): SportLeagueParticipant {
  return { id, name } as SportLeagueParticipant;
}

/** A lock profile with no lead before a start, as the seeded EARLY_START. */
const EARLY_START = { id: 'lock-early-start', code: 'EARLY_START', description: 'Closes at the start.', leadMinutes: 0, fallbackDaysBefore: 0, fallbackMinuteOfDay: 0 };
/** What the new profile moves, as the lock-time service reads it: two events, one hand-set lock taken over. */
const PROFILE_CHANGE = { sportEventIds: ['event-1', 'event-2'], consequence: { events: 2, adminLocksMovedEarlier: 1 } };

function buildService(overrides: {
  sports?: Parameters<typeof fakeSportRepo>[0];
  sportLeagues?: Partial<SportLeagueRepository & SportLeagueReads>;
  sportEvents?: Parameters<typeof fakeSportEventRepo>[0];
  participants?: Parameters<typeof fakeParticipantRepo>[0];
  providers?: SportDataProviderLookup;
  seasons?: Partial<Pick<SportLeagueSeasonRepository, 'createTestSlot' | 'findTestSlotFacts'>>;
  /** The event on the league's test slot; none unless a test says so. */
  eventOnSlot?: string;
  /** How many contests are on that event; none unless a test says so. */
  contestsOnEvent?: number;
  allowsTestData?: boolean;
  platformTierProfiles?: { findById: jest.Mock; findBySportLeague?: jest.Mock };
  platformPricingProfiles?: { findById: jest.Mock; findBySportLeague?: jest.Mock };
  platformScoringProfiles?: { exists: jest.Mock };
  platformRatingProfiles?: { exists: jest.Mock };
  platformLockProfiles?: { findById: jest.Mock };
  lockTimes?: { lockProfileChange: jest.Mock };
  findings?: { countOpen: jest.Mock; resolveOpenBelowError?: jest.Mock };
  remapRuns?: { findLatestRemap: jest.Mock };
  /** The provider league's mapping names position codes and the league offers a player-pick contest, so it can be synced for everything. */
  offersEverySync?: boolean;
  /** What still uses the league, of the kinds counted beside its events and participants. */
  uses?: Partial<Pick<SportLeagueUses, 'contestTemplateCount' | 'eventPageCount' | 'cupCount'>>;
  polls?: { findPollRankCounts?: jest.Mock; findUnfinishedRankedContests?: jest.Mock };
  overrides?: { standingOverridesOfLeague: jest.Mock };
  /** The published seats of each playoff the league's tiered templates play in; none unless a test says so. */
  playoffSeats?: ReadonlyMap<string, PlayoffFieldSeat[]>;
  clutchCards?: { holdUnfinishedPlayerPickContests: jest.Mock; findUnfinishedPlayerPickContests?: jest.Mock; holdStatsProviderOf?: jest.Mock };
} = {}) {
  const held = { ...leagueHeld(sportLeague()), ...overrides.sportLeagues };
  const deps = {
    years: OPEN_CHAMPIONSHIP_YEARS,
    now: () => new Date(),
    allowsTestData: overrides.allowsTestData ?? true,
    sports: fakeSportRepo({ findBySport: jest.fn().mockResolvedValue(GOLF), findAll: jest.fn().mockResolvedValue([GOLF, BASKETBALL]), ...overrides.sports }),
    sportLeagues: fakeSportLeagueRepo({
      ...leagueHeld(sportLeague()),
      // A real update returns the whole row, sport included.
      edit: jest.fn().mockImplementation(async (id: string, updates: Partial<SportLeague>) => sportLeague({ id, ...updates })),
      setActive: jest.fn().mockImplementation(async (id: string, isActive: boolean) => sportLeague({ id, isActive })),
      setSyncProviders: jest.fn().mockResolvedValue(undefined),
      ...overrides.sportLeagues,
    }),
    sportLeagueSyncs: { findSyncProviders: held.findSyncProviders, findSyncProvidersOf: held.findSyncProvidersOf },
    sportEvents: fakeSportEventRepo(overrides.sportEvents),
    participants: fakeParticipantRepo(overrides.participants),
    // The provider league names no positions, and the league offers no player-pick contest, unless a test says so.
    templates: { findContestTypesOfSetups: jest.fn().mockResolvedValue(new Map()), findSlotDefinitionIdsOfTieredSetups: jest.fn().mockResolvedValue(['definition-final']), hasSetupPickingPlayers: jest.fn().mockResolvedValue(overrides.offersEverySync ?? false), countSetupsOfSportLeague: jest.fn().mockResolvedValue(overrides.uses?.contestTemplateCount ?? 0) },
    bracketSeats: { findPublishedSeatsOfCompetitions: jest.fn().mockResolvedValue(overrides.playoffSeats ?? new Map()) },
    // Nothing uses the league unless a test says so.
    eventPages: { countOfSportLeague: jest.fn().mockResolvedValue(overrides.uses?.eventPageCount ?? 0) },
    cups: { countOfSportLeague: jest.fn().mockResolvedValue(overrides.uses?.cupCount ?? 0) },
    definitionMappings: { namesPosition: jest.fn().mockResolvedValue(overrides.offersEverySync ?? false) },
    sportEventContests: { countAllOnEvent: jest.fn().mockResolvedValue(overrides.contestsOnEvent ?? 0) },
    seasons: { createTestSlot: jest.fn(), deleteTestSlot: jest.fn().mockResolvedValue(undefined), findTestSlotFacts: jest.fn().mockResolvedValue(null), ...overrides.seasons },
    slotPlays: { findEventIdOnSlot: jest.fn().mockResolvedValue(overrides.eventOnSlot ?? null) },
    providers: overrides.providers ?? registeredProviders({}),
    platformTierProfiles: {
      findById: jest.fn().mockImplementation(async (id: string) => ({ id, name: '6 tiers of 10', sources: [FieldOrderBasis.ODDS] })),
      findBySportLeague: jest.fn().mockResolvedValue({ id: 'tier-profile-1', name: '6 tiers of 10', sources: [FieldOrderBasis.ODDS] }),
      ...overrides.platformTierProfiles,
    },
    platformPricingProfiles: {
      findById: jest.fn().mockImplementation(async (id: string) => ({ id, name: 'Standard', sources: [FieldOrderBasis.ODDS] })),
      findBySportLeague: jest.fn().mockResolvedValue({ id: 'pricing-profile-1', name: 'Standard', sources: [FieldOrderBasis.ODDS] }),
      ...overrides.platformPricingProfiles,
    },
    platformScoringProfiles: { exists: jest.fn().mockResolvedValue(true), ...overrides.platformScoringProfiles },
    platformRatingProfiles: { exists: jest.fn().mockResolvedValue(true), ...overrides.platformRatingProfiles },
    platformLockProfiles: { findById: jest.fn().mockImplementation(async (id: string) => (id === EARLY_START.id ? EARLY_START : null)), ...overrides.platformLockProfiles },
    lockTimes: { lockProfileChange: jest.fn().mockResolvedValue(PROFILE_CHANGE), ...overrides.lockTimes },
    domainEvents: testDomainEvents(),
    findings: { countOpen: jest.fn().mockResolvedValue(0), resolveOpenBelowError: jest.fn().mockResolvedValue(0), ...overrides.findings },
    // The newest re-map onto the provider league a switch picks has finished, unless a test says not.
    remapRuns: {
      findLatestRemap: overrides.remapRuns?.findLatestRemap ?? jest.fn().mockResolvedValue({ status: BackgroundJobStatus.SUCCEEDED, kickoffOverrides: [] }),
    },
    // No ranked pick'em is set up, open or live, unless a test says so.
    rankedContests: { findUnfinishedRankedContests: overrides.polls?.findUnfinishedRankedContests ?? jest.fn().mockResolvedValue([]) },
    // No provider league sends a poll unless a test says so.
    providerPollSizes: { findPollRankCounts: overrides.polls?.findPollRankCounts ?? jest.fn().mockResolvedValue(new Map()) },
    // No admin override stands on the league's Games unless a test says so.
    overrides: { standingOverridesOfLeague: jest.fn().mockResolvedValue([]), deleteOfSportLeague: jest.fn().mockResolvedValue(undefined), ...overrides.overrides },
    overridePlaces: new AdminOverridePlaces(NAMED_PLACE_OWNERS),
    // No Clutch Card is set up, open or live, unless a test says so.
    clutchCards: {
      findUnfinishedPlayerPickContests: overrides.clutchCards?.findUnfinishedPlayerPickContests ?? overrides.clutchCards?.holdUnfinishedPlayerPickContests ?? jest.fn().mockResolvedValue(NO_CONTESTS),
      holdUnfinishedPlayerPickContests: overrides.clutchCards?.holdUnfinishedPlayerPickContests ?? jest.fn().mockResolvedValue(NO_CONTESTS),
      holdStatsProviderOf: overrides.clutchCards?.holdStatsProviderOf ?? jest.fn().mockResolvedValue(undefined),
    },
  };
  return { service: new SportLeagueService(deps), deps };
}

describe('SportLeagueService — sport leagues', () => {
  it('lists the sport\'s sport leagues with their sport and their participant and event counts, zero where there are none', async () => {
    const { service } = buildService({
      sportLeagues: { findAll: jest.fn().mockResolvedValue([sportLeague({ displayOrder: 1 }), sportLeague({ id: 'sl-champions', name: 'Champions Tour', urlSegment: 'champions-tour', displayOrder: 2 })]) },
      participants: { countBySportLeagues: jest.fn().mockResolvedValue(new Map([['sl-pga', 144]])) },
      sportEvents: { countBySportLeagues: jest.fn().mockResolvedValue(new Map([['sl-pga', 3]])) },
    });

    const result = await service.listSportLeagues({ sport: Sport.GOLF });

    expect(result.map((row) => [row.name, row.sport, row.participantCount, row.sportEventCount])).toEqual([
      ['PGA Tour', Sport.GOLF, 144, 3],
      ['Champions Tour', Sport.GOLF, 0, 0],
    ]);
  });

  it('lists sport leagues in the order the repository reads them, the platform\'s order, re-sorting nothing', async () => {
    const { service } = buildService({
      sports: { findAll: jest.fn().mockResolvedValue([{ ...GOLF, displayOrder: 2 }, { ...BASKETBALL, displayOrder: 1 }]) },
      sportLeagues: {
        // The repository answers the platform's order (SPORT_LEAGUE_ORDER, proven against Postgres).
        findAll: jest.fn().mockResolvedValue([
          sportLeague({ id: 'sl-nba', name: 'NBA', sportId: BASKETBALL.id, displayOrder: 1 }),
          sportLeague({ id: 'sl-wnba', name: 'WNBA', sportId: BASKETBALL.id, displayOrder: 2 }),
          sportLeague({ id: 'sl-pga', name: 'PGA Tour', displayOrder: 1 }),
          sportLeague({ id: 'sl-zeta', name: 'Zeta Tour', displayOrder: null }),
          sportLeague({ id: 'sl-alpha', name: 'Alpha Tour', displayOrder: null }),
        ]),
      },
    });

    const result = await service.listSportLeagues();

    expect(result.map((row) => row.id)).toEqual(['sl-nba', 'sl-wnba', 'sl-pga', 'sl-zeta', 'sl-alpha']);
  });

  it('fails as a fault (a 500) when the sport has no Sport row', async () => {
    const { service } = buildService({ sports: { findBySport: jest.fn().mockResolvedValue(null) } });

    await expect(service.listSportLeagues({ sport: Sport.GOLF })).rejects.toThrow(/No Sport row exists/);
  });

});

describe('SportLeagueService — tier and pricing profiles', () => {
  it('refuses a move to an unknown tier profile with 404 PLATFORM_TIER_PROFILE_NOT_FOUND, updating nothing', async () => {
    const { service, deps } = buildService({ platformTierProfiles: { findById: jest.fn().mockResolvedValue(null) } });

    await expect(service.updateSportLeague('sl-pga', { platformTierProfileId: 'tier-profile-gone' }))
      .rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_NOT_FOUND', statusCode: 404 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('refuses a move to an unknown pricing profile with 404 PLATFORM_PRICING_PROFILE_NOT_FOUND, updating nothing', async () => {
    const { service, deps } = buildService({ platformPricingProfiles: { findById: jest.fn().mockResolvedValue(null) } });

    await expect(service.updateSportLeague('sl-pga', { platformPricingProfileId: 'pricing-profile-gone' }))
      .rejects.toMatchObject({ code: 'PLATFORM_PRICING_PROFILE_NOT_FOUND', statusCode: 404 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('moves a sport league to another tier profile, checking it against the pricing profile the league already names rather than one it was not sent', async () => {
    const { service, deps } = buildService();

    await expect(service.updateSportLeague('sl-pga', { platformTierProfileId: 'tier-profile-2' })).resolves.toMatchObject({ sportLeague: { platformTierProfileId: 'tier-profile-2' } });
    expect(deps.platformPricingProfiles.findById).not.toHaveBeenCalled();
    expect(deps.platformPricingProfiles.findBySportLeague).toHaveBeenCalledWith('sl-pga');
  });

  it('refuses (422 PROFILE_FIRST_SOURCES_DIFFER) a tier profile that starts with seed for a league whose pricing profile starts with odds, updating nothing', async () => {
    const { service, deps } = buildService({
      platformTierProfiles: { findById: jest.fn().mockResolvedValue({ id: 'seed-ranges', name: 'Playoff seeds', sources: [FieldOrderBasis.SEED, FieldOrderBasis.ODDS] }) },
    });

    await expect(service.updateSportLeague('sl-pga', { platformTierProfileId: 'seed-ranges' }))
      .rejects.toMatchObject({ code: 'PROFILE_FIRST_SOURCES_DIFFER', statusCode: 422 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('accepts a tier and a pricing profile sent together that both start with seed, though the league\'s current pricing profile starts with odds', async () => {
    const seedFirst = [FieldOrderBasis.SEED, FieldOrderBasis.ODDS];
    const { service, deps } = buildService({
      platformTierProfiles: { findById: jest.fn().mockResolvedValue({ id: 'seed-ranges', name: 'Playoff seeds', sources: seedFirst }) },
      platformPricingProfiles: { findById: jest.fn().mockResolvedValue({ id: 'standard-by-seed', name: 'Standard by seed', sources: seedFirst }) },
    });

    await expect(service.updateSportLeague('sl-pga', { platformTierProfileId: 'seed-ranges', platformPricingProfileId: 'standard-by-seed' })).resolves.toBeDefined();
    expect(deps.sportLeagues.edit).toHaveBeenCalled();
  });

  /** A profile of seed ranges, ordered by the odds-first source the league's pricing profile starts with. */
  const rangesProfile = (ranges: TierRange[]) => ({ findById: jest.fn().mockResolvedValue({ id: 'ranges', name: 'Ranges', sources: [FieldOrderBasis.ODDS], type: TierProfileType.RANGES, ranges }) });
  /** Two seed groups of eight, as a 16-team, two-conference playoff publishes. */
  const TWO_CONFERENCES = ['east', 'west'].flatMap((seedGroupId) => [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => ({ slotKind: SlotKind.ROUND_OF_16, seedGroupId, seed })));

  it('refuses (422 PLATFORM_TIER_PROFILE_TIER_TOO_SMALL) a tier profile that would leave a playoff tier with two teams, its details naming the tier, its team count and the least a tier holds, updating nothing', async () => {
    const { service, deps } = buildService({
      playoffSeats: new Map([['playoffs', TWO_CONFERENCES]]),
      platformTierProfiles: rangesProfile([{ tierNumber: 1, fromValue: 1, toValue: 1 }, { tierNumber: 2, fromValue: 2, toValue: null }]),
    });

    await expect(service.updateSportLeague('sl-pga', { platformTierProfileId: 'ranges' }))
      .rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', statusCode: 422, details: { tierNumber: 1, teamCount: 2, minTeamCount: 4 } });
    expect(deps.bracketSeats.findPublishedSeatsOfCompetitions).toHaveBeenCalledWith(['definition-final']);
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('takes a tier profile that gives every tier of each of the league\'s playoffs four teams, and refuses it once one of two playoffs is too small for it', async () => {
    const platformTierProfiles = rangesProfile([{ tierNumber: 1, fromValue: 1, toValue: 2 }, { tierNumber: 2, fromValue: 3, toValue: null }]);
    const fits = buildService({ playoffSeats: new Map([['playoffs', TWO_CONFERENCES]]), platformTierProfiles });
    const oneTooSmall = buildService({ playoffSeats: new Map([['playoffs', TWO_CONFERENCES], ['finals', TWO_CONFERENCES.filter((seat) => seat.seedGroupId === 'east')]]), platformTierProfiles });

    await expect(fits.service.updateSportLeague('sl-pga', { platformTierProfileId: 'ranges' })).resolves.toMatchObject({ sportLeague: { platformTierProfileId: 'ranges' } });
    await expect(oneTooSmall.service.updateSportLeague('sl-pga', { platformTierProfileId: 'ranges' })).rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL' });
  });

  it('reads no playoff seats when only the pricing profile changes, which moves no tier', async () => {
    const { service, deps } = buildService();

    await service.updateSportLeague('sl-pga', { platformPricingProfileId: 'pricing-profile-2' });

    expect(deps.templates.findSlotDefinitionIdsOfTieredSetups).not.toHaveBeenCalled();
    expect(deps.bracketSeats.findPublishedSeatsOfCompetitions).not.toHaveBeenCalled();
  });

  it('reads no profile when the update names neither', async () => {
    const { service, deps } = buildService();

    await service.updateSportLeague('sl-pga', { autoReleaseDaysBeforeStart: 3 });

    expect(deps.platformTierProfiles.findBySportLeague).not.toHaveBeenCalled();
    expect(deps.platformPricingProfiles.findBySportLeague).not.toHaveBeenCalled();
  });
});

describe('SportLeagueService — the player tier profile a league lays its player sets out by (#2030)', () => {
  const byRating = { id: 'clutch-card-stars', name: '6 tiers of 5, by rating', sources: [FieldOrderBasis.RATING] };

  it('names a player tier profile that orders by rating first, leaving the team tier profile as it was', async () => {
    const { service, deps } = buildService({ platformTierProfiles: { findById: jest.fn().mockResolvedValue(byRating) } });

    await service.updateSportLeague('sl-pga', { playerPlatformTierProfileId: 'clutch-card-stars' });

    expect(deps.sportLeagues.edit).toHaveBeenCalledWith('sl-pga', expect.objectContaining({ playerPlatformTierProfileId: 'clutch-card-stars', platformTierProfileId: undefined }), { jobs: [] });
  });

  it('refuses (422 PLAYER_TIER_PROFILE_NOT_BY_RATING) a player tier profile that orders by odds first, updating nothing', async () => {
    const { service, deps } = buildService({ platformTierProfiles: { findById: jest.fn().mockResolvedValue({ id: 'odds-first', name: 'By odds', sources: [FieldOrderBasis.ODDS, FieldOrderBasis.RATING] }) } });

    await expect(service.updateSportLeague('sl-pga', { playerPlatformTierProfileId: 'odds-first' }))
      .rejects.toMatchObject({ code: 'PLAYER_TIER_PROFILE_NOT_BY_RATING', statusCode: 422 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('refuses an unknown player tier profile with 404 PLATFORM_TIER_PROFILE_NOT_FOUND, and clears one with null without reading any', async () => {
    const { service, deps } = buildService({ platformTierProfiles: { findById: jest.fn().mockResolvedValue(null) } });

    await expect(service.updateSportLeague('sl-pga', { playerPlatformTierProfileId: 'profile-gone' }))
      .rejects.toMatchObject({ code: 'PLATFORM_TIER_PROFILE_NOT_FOUND', statusCode: 404 });
    await service.updateSportLeague('sl-pga', { playerPlatformTierProfileId: null });

    expect(deps.platformTierProfiles.findById).toHaveBeenCalledTimes(1);
    expect(deps.sportLeagues.edit).toHaveBeenCalledWith('sl-pga', expect.objectContaining({ playerPlatformTierProfileId: null }), { jobs: [] });
  });
});

describe('SportLeagueService — the scoring profile a league scores its players by (#2027)', () => {
  it('names a scoring profile for a sport league that had none, checking it exists and leaving the tier and pricing profiles unread', async () => {
    const { service, deps } = buildService();

    await expect(service.updateSportLeague('sl-pga', { platformScoringProfileId: 'scoring-profile-1' })).resolves.toMatchObject({ sportLeague: { platformScoringProfileId: 'scoring-profile-1' } });
    expect(deps.platformScoringProfiles.exists).toHaveBeenCalledWith('scoring-profile-1');
    expect(deps.platformTierProfiles.findBySportLeague).not.toHaveBeenCalled();
  });

  it('clears a sport league\'s scoring profile with null, without looking one up', async () => {
    const { service, deps } = buildService({ sportLeagues: leagueHeld(sportLeague({ platformScoringProfileId: 'scoring-profile-1' })) });

    await expect(service.updateSportLeague('sl-pga', { platformScoringProfileId: null })).resolves.toMatchObject({ sportLeague: { platformScoringProfileId: null } });
    expect(deps.platformScoringProfiles.exists).not.toHaveBeenCalled();
    expect(deps.sportLeagues.edit).toHaveBeenCalledWith('sl-pga', expect.objectContaining({ platformScoringProfileId: null }), { jobs: [] });
  });

  it('refuses an unknown scoring profile with 404 PLATFORM_SCORING_PROFILE_NOT_FOUND, updating nothing', async () => {
    const { service, deps } = buildService({ platformScoringProfiles: { exists: jest.fn().mockResolvedValue(false) } });

    await expect(service.updateSportLeague('sl-pga', { platformScoringProfileId: 'scoring-profile-gone' }))
      .rejects.toMatchObject({ code: 'PLATFORM_SCORING_PROFILE_NOT_FOUND', statusCode: 404 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });
});

describe('SportLeagueService — a running Clutch Card keeps the profiles it needs (#3520)', () => {
  /** A league that offers the Clutch Card: its box scores come from a provider with player stats, and it names all three profiles. */
  const offering = sportLeague({
    platformScoringProfileId: 'scoring-profile-1',
    platformRatingProfileId: 'rating-standard',
    playerPlatformTierProfileId: 'clutch-card-stars',
    syncProviders: [
      { syncKind: ProviderSyncKind.ROSTER, mapping: { ...SYNCED_TO_PGA, providerLeagueListsPlayers: true } },
      { syncKind: ProviderSyncKind.BOX_SCORES, mapping: { ...SYNCED_TO_PGA, providerHasPlayerStats: true } },
    ],
  });
  const byRating = { id: 'clutch-card-stars', name: '6 tiers of 5, by rating', sources: [FieldOrderBasis.RATING] };
  const running = unfinishedOf([{ id: 'contest-clutch', name: 'Masters Clutch Card' }]);

  function withLeague(league: WholeSportLeague, unfinished: UnfinishedPlayerPickContests) {
    return buildService({
      sportLeagues: leagueHeld(league),
      platformTierProfiles: { findById: jest.fn().mockResolvedValue(byRating) },
      clutchCards: { holdUnfinishedPlayerPickContests: jest.fn().mockResolvedValue(unfinished) },
    });
  }

  it('refuses (409 SPORT_LEAGUE_CLUTCH_CARD_RUNNING) clearing the rating profile of a league with an unfinished Clutch Card, naming the contest in its message and details, and the profile stays', async () => {
    const { service, deps } = withLeague(offering, running);

    await expect(service.updateSportLeague('sl-pga', { platformRatingProfileId: null }))
      .rejects.toMatchObject({
        code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', statusCode: 409, message: expect.stringContaining('Masters Clutch Card'),
        details: { strandedClutchCards: [{ contestId: 'contest-clutch', name: 'Masters Clutch Card', sportLeagueId: 'sl-pga', sportLeagueName: 'PGA Tour' }], strandedClutchCardTotal: 1 },
      });
    expect(deps.clutchCards.holdUnfinishedPlayerPickContests).toHaveBeenCalledWith('sl-pga');
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it.each([
    ['scoring', { platformScoringProfileId: null }],
    ['player tier', { playerPlatformTierProfileId: null }],
  ] as const)('refuses clearing the %s profile of a league with an unfinished Clutch Card the same way', async (_profile, edit) => {
    const { service, deps } = withLeague(offering, running);

    await expect(service.updateSportLeague('sl-pga', edit)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', statusCode: 409 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('takes clearing the rating profile of a league with no unfinished Clutch Card', async () => {
    const { service, deps } = withLeague(offering, NO_CONTESTS);

    await expect(service.updateSportLeague('sl-pga', { platformRatingProfileId: null })).resolves.toMatchObject({ sportLeague: { platformRatingProfileId: null } });
    expect(deps.sportLeagues.edit).toHaveBeenCalledWith('sl-pga', expect.objectContaining({ platformRatingProfileId: null }), { jobs: [] });
  });

  it('takes swapping a profile for another while a Clutch Card runs, since the league still offers it', async () => {
    const { service, deps } = withLeague(offering, running);

    await expect(service.updateSportLeague('sl-pga', { platformRatingProfileId: 'rating-other' })).resolves.toMatchObject({ sportLeague: { platformRatingProfileId: 'rating-other' } });
    expect(deps.sportLeagues.edit).toHaveBeenCalled();
  });

  it('takes an edit of a field the offer does not read while a Clutch Card runs, without holding the league for the check', async () => {
    const { service, deps } = withLeague(offering, running);

    await expect(service.updateSportLeague('sl-pga', { autoReleaseDaysBeforeStart: 3 })).resolves.toBeDefined();
    expect(deps.clutchCards.holdUnfinishedPlayerPickContests).not.toHaveBeenCalled();
  });

  it('takes an edit on a league that did not offer it before, so a league is repaired one profile at a time', async () => {
    const { service, deps } = withLeague(sportLeague({ ...offering, playerPlatformTierProfileId: null }), running);

    await expect(service.updateSportLeague('sl-pga', { platformRatingProfileId: null })).resolves.toBeDefined();
    expect(deps.sportLeagues.edit).toHaveBeenCalled();
  });
});

describe('SportLeagueService — the lock profile a league locks by (#3080)', () => {
  it('names another lock profile, has the lock-time service work out what it moves under its numbers, queues one lock refresh per event it moves with the edit, and answers the consequence', async () => {
    const { service, deps } = buildService();

    // The save as its route runs it, under a root admin's request.
    await expect(withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: 'admin-1' }, () => service.updateSportLeague('sl-pga', { platformLockProfileId: EARLY_START.id }))).resolves.toMatchObject({ lockProfileChange: { events: 2, adminLocksMovedEarlier: 1 } });

    expect(deps.lockTimes.lockProfileChange).toHaveBeenCalledWith('sl-pga', EARLY_START);
    const [, details, options] = jest.mocked(deps.sportLeagues.edit).mock.calls[0];
    expect(details).toMatchObject({ platformLockProfileId: EARLY_START.id });
    expect((options?.jobs ?? []).map(({ type, payload }) => [type, payload])).toEqual([
      [BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId: 'event-1' }],
      [BackgroundJobType.REFRESH_EVENT_LOCKS, { sportEventId: 'event-2' }],
    ]);
  });

  it('refuses an unknown lock profile with 404 PLATFORM_LOCK_PROFILE_NOT_FOUND, working out and writing nothing', async () => {
    const { service, deps } = buildService();

    await expect(service.updateSportLeague('sl-pga', { platformLockProfileId: 'lock-gone' })).rejects.toMatchObject({ code: 'PLATFORM_LOCK_PROFILE_NOT_FOUND', statusCode: 404 });
    expect(deps.lockTimes.lockProfileChange).not.toHaveBeenCalled();
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('answers no lock profile change, reading no profile and queuing nothing, for a save that names the profile the league already has or none', async () => {
    const { service, deps } = buildService();

    await expect(service.updateSportLeague('sl-pga', { platformLockProfileId: 'lock-standard' })).resolves.toMatchObject({ lockProfileChange: null });
    await expect(service.updateSportLeague('sl-pga', { name: 'PGA Tour' })).resolves.toMatchObject({ lockProfileChange: null });

    expect(deps.platformLockProfiles.findById).not.toHaveBeenCalled();
    expect(deps.lockTimes.lockProfileChange).not.toHaveBeenCalled();
    expect(jest.mocked(deps.sportLeagues.edit).mock.calls.map(([, , options]) => options)).toEqual([{ jobs: [] }, { jobs: [] }]);
  });
});

describe('SportLeagueService — event sync', () => {
  const leagues: TestProviderLeague[] = [
    { id: 'pl-pga', code: 'pga', sport: Sport.GOLF },
    { id: 'pl-epl', code: 'epl', sport: Sport.SOCCER },
    { id: 'pl-off', code: 'lpga', sport: Sport.GOLF, isEnabled: false },
    { id: 'pl-provider-off', code: 'pga', sport: Sport.GOLF, providerEnabled: false },
    { id: 'pl-lpga', code: 'lpga', sport: Sport.GOLF },
  ];
  const golfProviders = registeredProviders({ [ProviderCode.BALLDONTLIE]: ['pga', 'nba'] }, leagues);
  const golfSport = { findById: jest.fn().mockResolvedValue(GOLF) };

  const EVERY_KIND = Object.values(ProviderSyncKind);
  /** The league syncing every kind from LPGA, by another provider row than the one the provider leagues offered here belong to. */
  const syncedToLpga = () => leagueHeld(sportLeague({ syncProviders: syncedBy({ ...SYNCED_TO_PGA, providerLeagueId: 'pl-lpga' }) }));

  it('refuses turning on a league with no feed with 422 SPORT_LEAGUE_NOT_SYNCED and saves nothing, since every active league is provider-synced (#2624)', async () => {
    const off = leagueHeld(sportLeague({ isActive: false }));
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: off });

    await expect(service.updateSportLeague('sl-pga', { isActive: true }))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
    expect(deps.sportLeagues.setActive).not.toHaveBeenCalled();
  });

  it('switching a sport league on writes it through setActive and nothing else changes', async () => {
    const chosen = leagueHeld(sportLeague({ isActive: false, syncProviders: syncedBy(SYNCED_TO_PGA) }));
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: chosen });

    await expect(service.updateSportLeague('sl-pga', { isActive: true })).resolves.toMatchObject({ sportLeague: { isActive: true } });

    expect(deps.sportLeagues.setActive).toHaveBeenCalledWith('sl-pga', true);
    expect(deps.sportLeagues.edit).not.toHaveBeenCalled();
  });

  it('switching a sport league off while renaming it writes the name as a detail and the switch through setActive', async () => {
    const { service, deps } = buildService();

    await expect(service.updateSportLeague('sl-pga', { name: 'PGA Tour (paused)', isActive: false })).resolves.toMatchObject({ sportLeague: { isActive: false } });

    expect(deps.sportLeagues.edit).toHaveBeenCalledWith('sl-pga', expect.objectContaining({ name: 'PGA Tour (paused)' }), { jobs: [] });
    expect(deps.sportLeagues.edit).not.toHaveBeenCalledWith('sl-pga', expect.objectContaining({ isActive: expect.anything() }));
    expect(deps.sportLeagues.setActive).toHaveBeenCalledWith('sl-pga', false);
  });

  it('refuses turning an active league\'s events sync off with 422 SPORT_LEAGUE_NOT_SYNCED and saves nothing; an inactive one turns off (#2624)', async () => {
    const synced = leagueHeld(sportLeague({ syncProviders: syncedBy(SYNCED_TO_PGA) }));
    const refused = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: synced });

    await expect(refused.service.selectSyncProviders('sl-pga', { providerLeagueId: null }))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
    expect(refused.deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();

    const inactive = leagueHeld(sportLeague({ isActive: false, syncProviders: syncedBy(SYNCED_TO_PGA) }));
    const off = buildService({ providers: registeredProviders({}), sports: golfSport, sportLeagues: inactive });
    await expect(off.service.selectSyncProviders('sl-pga', { providerLeagueId: null })).resolves.toEqual({ covered: [], uncovered: EVERY_KIND });
    expect(off.deps.sportLeagues.setSyncProviders).toHaveBeenCalledWith('sl-pga', { syncKinds: EVERY_KIND, providerLeagueId: null });
  });

  it('turns on every sync a provider league offers when no kinds are asked (N3): events, field and scores, plus roster where its mapping names positions and box scores where the league offers player picks', async () => {
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: leagueHeld(sportLeague({ isActive: false })) });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' })).resolves.toEqual({
      covered: [ProviderSyncKind.FIELD, ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES].sort((a, b) => EVERY_KIND.indexOf(a) - EVERY_KIND.indexOf(b)),
      uncovered: [ProviderSyncKind.ROSTER, ProviderSyncKind.BOX_SCORES].sort((a, b) => EVERY_KIND.indexOf(a) - EVERY_KIND.indexOf(b)),
    });
    expect(deps.definitionMappings.namesPosition).toHaveBeenCalledWith('sl-pga', 'pl-pga');
    expect(deps.templates.hasSetupPickingPlayers).toHaveBeenCalledWith('sl-pga');

    const offersAll = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: leagueHeld(sportLeague({ isActive: false })), offersEverySync: true });
    await expect(offersAll.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' })).resolves.toEqual({ covered: EVERY_KIND, uncovered: [] });
  });

  it('refuses a sync the provider league does not offer the league with 422 SYNC_KIND_NOT_OFFERED and saves nothing', async () => {
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport });
    await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.EVENTS, ProviderSyncKind.ROSTER], providerLeagueId: 'pl-pga' }))
      .rejects.toMatchObject({ code: 'SYNC_KIND_NOT_OFFERED', statusCode: 422 });
    expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
  });

  it('refuses another sync for a league with no events provider with 422 SYNC_PROVIDER_EVENTS_REQUIRED, unless the same change chooses its events provider', async () => {
    const unsynced = leagueHeld(sportLeague({ isActive: false }));
    const refused = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: unsynced });
    await expect(refused.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: 'pl-pga' }))
      .rejects.toMatchObject({ code: 'SYNC_PROVIDER_EVENTS_REQUIRED', statusCode: 422 });
    expect(refused.deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();

    const both = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: unsynced });
    await expect(both.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES, ProviderSyncKind.EVENTS], providerLeagueId: 'pl-pga' }))
      .resolves.toEqual({ covered: [ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES], uncovered: [ProviderSyncKind.FIELD, ProviderSyncKind.ROSTER, ProviderSyncKind.BOX_SCORES].sort((a, b) => EVERY_KIND.indexOf(a) - EVERY_KIND.indexOf(b)) });
  });

  it('turns every sync off when the events sync is turned off, since every other needs it, and turns one other sync off alone', async () => {
    const inactive = leagueHeld(sportLeague({ isActive: false, syncProviders: syncedBy(SYNCED_TO_PGA) }));
    const events = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: inactive });
    await events.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: null });
    expect(events.deps.sportLeagues.setSyncProviders).toHaveBeenCalledWith('sl-pga', { syncKinds: EVERY_KIND, providerLeagueId: null });

    const synced = leagueHeld(sportLeague({ syncProviders: syncedBy(SYNCED_TO_PGA) }));
    const scores = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: synced });
    await expect(scores.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: null }))
      .resolves.toEqual({ covered: EVERY_KIND.filter((kind) => kind !== ProviderSyncKind.SCORES), uncovered: [ProviderSyncKind.SCORES] });
  });

  it('refuses a provider league that does not exist with 404 PROVIDER_LEAGUE_NOT_FOUND and saves nothing', async () => {
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'nobody' }))
      .rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_NOT_FOUND', statusCode: 404 });
    expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
  });

  it('refuses a provider league of another sport with 422 PROVIDER_SPORT_MISMATCH', async () => {
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-epl' }))
      .rejects.toMatchObject({ code: 'PROVIDER_SPORT_MISMATCH', statusCode: 422 });
    expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
  });

  it('refuses a provider league that is switched off, or whose provider is, with 422 PROVIDER_NOT_FOUND', async () => {
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-off' }))
      .rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 422 });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-provider-off' }))
      .rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 422 });
    expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
  });

  it('maps a league to the provider league a re-map targets through the one mapping writer, refused as choosing it for a sync is, and maps nothing on a refusal (#3288)', async () => {
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport });
    const league = sportLeague({ syncProviders: syncedBy(SYNCED_TO_PGA) });

    await service.mapForRemap(league, 'pl-pga');
    await expect(service.mapForRemap(league, 'nobody')).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_NOT_FOUND', statusCode: 404 });
    await expect(service.mapForRemap(league, 'pl-epl')).rejects.toMatchObject({ code: 'PROVIDER_SPORT_MISMATCH', statusCode: 422 });
    await expect(service.mapForRemap(league, 'pl-off')).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 422 });

    expect(deps.sportLeagues.ensureMapping).toHaveBeenCalledTimes(1);
    expect(deps.sportLeagues.ensureMapping).toHaveBeenCalledWith(league.id, 'pl-pga');
    expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
  });

  it('refuses a provider league whose provider is not running here, as when its key is not set, with 422 PROVIDER_NOT_FOUND', async () => {
    const { service } = buildService({ providers: registeredProviders({}, leagues), sports: golfSport });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' }))
      .rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 422 });
  });
  it('lists as syncable exactly the provider leagues the write would accept: of the league\'s sport, switched on, with a provider on and running that reads them (#2064)', async () => {
    const { service } = buildService({ providers: golfProviders, sports: golfSport });

    await expect(service.listSyncableProviderLeagues('sl-pga')).resolves.toEqual([
      { providerLeagueId: 'pl-pga', providerLeagueName: 'PGA', providerName: 'BALLDONTLIE', remapTarget: false },
    ]);
  });

  it('marks as a re-map target every listed provider league the synced league does not sync from, mapped to it or not, since the re-map maps it first (#3288), and none for a league no provider syncs, which has nothing to switch from', async () => {
    const bothGolfProviders = registeredProviders({ [ProviderCode.BALLDONTLIE]: ['pga', 'lpga'] }, leagues);
    const synced = buildService({ providers: bothGolfProviders, sports: golfSport, sportLeagues: leagueHeld(sportLeague({ syncProviders: syncedBy(SYNCED_TO_PGA) })) });
    const unsynced = buildService({ providers: bothGolfProviders, sports: golfSport, sportLeagues: leagueHeld(sportLeague({ syncProviders: [] })) });

    const targetsOf = async (service: typeof synced.service) => (await service.listSyncableProviderLeagues('sl-pga'))
      .map((league) => [league.providerLeagueId, league.remapTarget]);
    await expect(targetsOf(synced.service)).resolves.toEqual(expect.arrayContaining([['pl-pga', false], ['pl-lpga', true]]));
    await expect(targetsOf(unsynced.service)).resolves.toEqual(expect.arrayContaining([['pl-pga', false], ['pl-lpga', false]]));
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND when listing syncable provider leagues for an unknown sport league', async () => {
    const { service } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: leagueHeld() });

    await expect(service.listSyncableProviderLeagues('nobody')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });

  it('refuses a provider league its running adapter does not read, as one enabled since the task started, with 422 PROVIDER_NOT_FOUND', async () => {
    const { service, deps } = buildService({ providers: registeredProviders({ [ProviderCode.BALLDONTLIE]: ['nba'] }, leagues), sports: golfSport });
    await expect(service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' }))
      .rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 422 });
    expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
  });

  it('refuses to switch a synced league to another provider league with 409 PROVIDER_SWITCH_NOT_READY while it has an open ERROR finding, and switches once none is open, closing the open warnings and notices of the provider no sync reads any more', async () => {
    const blocked = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), findings: { countOpen: jest.fn().mockResolvedValue(2) } });
    await expect(blocked.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' }))
      .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409 });
    expect(blocked.deps.findings.countOpen).toHaveBeenCalledWith({ sportLeagueId: 'sl-pga', severity: ProviderSyncFindingSeverity.ERROR });
    expect(blocked.deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();

    // Only the syncs the new provider league offers, so after the switch no sync reads the old provider.
    const offeredOnly = syncedBy({ ...SYNCED_TO_PGA, providerLeagueId: 'pl-lpga' }).filter((row) => row.syncKind !== ProviderSyncKind.ROSTER && row.syncKind !== ProviderSyncKind.BOX_SCORES);
    const clear = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: leagueHeld(sportLeague({ syncProviders: offeredOnly })) });
    await clear.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' });
    expect(clear.deps.sportLeagues.setSyncProviders).toHaveBeenCalledWith('sl-pga', { syncKinds: [ProviderSyncKind.FIELD, ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES].sort((a, b) => EVERY_KIND.indexOf(a) - EVERY_KIND.indexOf(b)), providerLeagueId: 'pl-pga' });
    expect(clear.deps.findings.resolveOpenBelowError).toHaveBeenCalledWith({ sportLeagueId: 'sl-pga', providers: [{ id: 'provider-bdl', code: ProviderCode.BALLDONTLIE }] }, expect.any(Date));
    expect(blocked.deps.findings.resolveOpenBelowError).not.toHaveBeenCalled();
  });

  it('previews a switch as CHECKING while the newest re-map onto the provider league is queued or running, and BLOCKED by REMAP_NOT_FINISHED when none finished, refusing the change with 409 in each', async () => {
    const expected = [
      [null, SyncProviderChangeState.BLOCKED],
      [BackgroundJobStatus.QUEUED, SyncProviderChangeState.CHECKING],
      [BackgroundJobStatus.RUNNING, SyncProviderChangeState.CHECKING],
      [BackgroundJobStatus.FAILED, SyncProviderChangeState.BLOCKED],
    ] as const;
    for (const [status, state] of expected) {
      const remapRuns = { findLatestRemap: jest.fn().mockResolvedValue(status === null ? null : { status, kickoffOverrides: [] }) };
      const { service, deps } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), remapRuns });

      const preview = await service.previewSyncProviderChange('sl-pga', { syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: 'pl-pga' });
      expect(preview).toMatchObject({ state, switching: [ProviderSyncKind.EVENTS], blockers: state === SyncProviderChangeState.BLOCKED ? [SyncProviderChangeBlocker.REMAP_NOT_FINISHED] : [] });
      await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.EVENTS], providerLeagueId: 'pl-pga' })).rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409 });
      expect(remapRuns.findLatestRemap).toHaveBeenCalledWith('sl-pga', 'pl-pga');
      expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
    }
  });

  it('refuses with 409 PROVIDER_SWITCH_NOT_READY, naming the contests, an events switch to a provider league whose poll is missing or smaller than a ranked pick\'em\'s top N, and switches when the poll covers every one', async () => {
    const findUnfinishedRankedContests = jest.fn().mockResolvedValue([
      { id: 'contest-top-25', name: 'Top 25 Pick\'em', rankedTopN: 25 },
      { id: 'contest-top-10', name: 'Top 10 Pick\'em', rankedTopN: 10 },
    ]);

    const noPoll = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), polls: { findUnfinishedRankedContests } });
    const noPollRefusal = noPoll.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' });
    await expect(noPollRefusal).rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409 });
    await expect(noPollRefusal).rejects.toThrow(/Top 25 Pick'em \(top 25\), Top 10 Pick'em \(top 10\)/);
    expect(noPoll.deps.providerPollSizes.findPollRankCounts).toHaveBeenCalledWith(['pl-pga']);
    expect(findUnfinishedRankedContests).toHaveBeenCalledWith('sl-pga');
    expect(noPoll.deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();

    const smaller = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), polls: { findUnfinishedRankedContests, findPollRankCounts: jest.fn().mockResolvedValue(new Map([['pl-pga', 10]])) } });
    const preview = await smaller.service.previewSyncProviderChange('sl-pga', { providerLeagueId: 'pl-pga' });
    expect(preview).toMatchObject({ state: SyncProviderChangeState.BLOCKED, blockers: [SyncProviderChangeBlocker.RANKED_POLL_TOO_SHORT], strandedRankedContests: [{ id: 'contest-top-25', name: 'Top 25 Pick\'em', rankedTopN: 25 }] });

    const covers = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), polls: { findUnfinishedRankedContests, findPollRankCounts: jest.fn().mockResolvedValue(new Map([['pl-pga', 25]])) } });
    await covers.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' });
    expect(covers.deps.sportLeagues.setSyncProviders).toHaveBeenCalled();
  });

  describe('a running Clutch Card keeps its box scores\' player stats (#3536)', () => {
    /** Provider leagues for the Clutch Card cases: one whose provider sends player stats, one whose provider does not. */
    const statsLeagues: TestProviderLeague[] = [
      { id: 'pl-pga-stats', code: 'pga', sport: Sport.GOLF, hasPlayerStats: true },
      { id: 'pl-pga-plain', code: 'pga', sport: Sport.GOLF, hasPlayerStats: false },
      { id: 'pl-pga-unlisted', code: 'pga', sport: Sport.GOLF, hasPlayerStats: true, listsPlayers: false },
    ];
    const statsProviders = registeredProviders({ [ProviderCode.BALLDONTLIE]: ['pga'] }, statsLeagues);
    /** A league offering the Clutch Card: every sync from a provider sending player stats, and all three profiles named. */
    const offering = () => ({ ...leagueHeld(sportLeague({
      platformScoringProfileId: 'scoring-profile-1',
      platformRatingProfileId: 'rating-standard',
      playerPlatformTierProfileId: 'clutch-card-stars',
      syncProviders: syncedBy({ ...SYNCED_TO_PGA, providerLeagueId: 'pl-pga-stats', providerHasPlayerStats: true, providerLeagueListsPlayers: true }),
    })) });
    const running = unfinishedOf([{ id: 'contest-clutch', name: 'Masters Clutch Card' }]);
    const strandedClutchCards = toStrandedClutchCards(running);
    const withCards = (unfinished: UnfinishedPlayerPickContests) => buildService({
      providers: statsProviders,
      sports: golfSport,
      sportLeagues: offering(), offersEverySync: true,
      clutchCards: { holdUnfinishedPlayerPickContests: jest.fn().mockResolvedValue(unfinished), findUnfinishedPlayerPickContests: jest.fn().mockResolvedValue(unfinished) },
    });

    it('refuses with 409 PROVIDER_SWITCH_NOT_READY (CLUTCH_CARD_RUNNING) a box scores switch to a provider with no player stats while a Clutch Card is unfinished, the preview and the refusal\'s details listing it alike', async () => {
      const { service, deps } = withCards(running);

      const preview = await service.previewSyncProviderChange('sl-pga', { syncKinds: [ProviderSyncKind.BOX_SCORES], providerLeagueId: 'pl-pga-plain' });
      expect(preview).toMatchObject({ state: SyncProviderChangeState.BLOCKED, blockers: [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING], strandedClutchCards: running });
      await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.BOX_SCORES], providerLeagueId: 'pl-pga-plain' }))
        .rejects.toMatchObject({
          code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409, message: expect.stringContaining('Masters Clutch Card'),
          details: { state: SyncProviderChangeState.BLOCKED, blockers: [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING], ...strandedClutchCards },
        });
      expect(deps.clutchCards.holdStatsProviderOf).toHaveBeenCalledWith('pl-pga-plain');
      expect(deps.clutchCards.holdUnfinishedPlayerPickContests).toHaveBeenCalledWith('sl-pga');
      expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
    });

    it('refuses turning the box scores sync off while a Clutch Card is unfinished the same way', async () => {
      const { service, deps } = withCards(running);

      const preview = await service.previewSyncProviderChange('sl-pga', { syncKinds: [ProviderSyncKind.BOX_SCORES], providerLeagueId: null });
      expect(preview).toMatchObject({ state: SyncProviderChangeState.BLOCKED, blockers: [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING], strandedClutchCards: running });
      await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.BOX_SCORES], providerLeagueId: null }))
        .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409 });
      expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
    });

    it('refuses with 409 PROVIDER_SWITCH_NOT_READY (CLUTCH_CARD_RUNNING) a roster switch to a provider league that lists no players, or turning the roster sync off, while a Clutch Card is unfinished (#3878)', async () => {
      const { service, deps } = withCards(running);

      const preview = await service.previewSyncProviderChange('sl-pga', { syncKinds: [ProviderSyncKind.ROSTER], providerLeagueId: 'pl-pga-unlisted' });
      expect(preview).toMatchObject({ state: SyncProviderChangeState.BLOCKED, blockers: [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING], strandedClutchCards: running });
      await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.ROSTER], providerLeagueId: 'pl-pga-unlisted' }))
        .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409, details: { blockers: [SyncProviderChangeBlocker.CLUTCH_CARD_RUNNING] } });
      await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.ROSTER], providerLeagueId: null }))
        .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY', statusCode: 409 });
      expect(deps.clutchCards.holdUnfinishedPlayerPickContests).toHaveBeenCalledWith('sl-pga');
      expect(deps.sportLeagues.setSyncProviders).not.toHaveBeenCalled();
    });

    it('takes a box scores switch to another provider that sends player stats while a Clutch Card runs, and any switch on a league with none unfinished', async () => {
      const keeps = withCards(running);
      await keeps.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.BOX_SCORES], providerLeagueId: 'pl-pga-stats' });
      expect(keeps.deps.sportLeagues.setSyncProviders).toHaveBeenCalled();

      const none = withCards(NO_CONTESTS);
      await none.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.BOX_SCORES], providerLeagueId: null });
      expect(none.deps.sportLeagues.setSyncProviders).toHaveBeenCalled();
    });

    it('holds the league for the check only when the change writes the box scores or roster sync', async () => {
      const { service, deps } = withCards(running);

      await service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: 'pl-pga-plain' }).catch(() => undefined);
      expect(deps.clutchCards.holdUnfinishedPlayerPickContests).not.toHaveBeenCalled();
      expect(deps.clutchCards.holdStatsProviderOf).not.toHaveBeenCalled();
    });
  });

  it('closes no provider\'s warnings on a switch that leaves another sync reading its provider league, and closes them on a move of every sync to another league of the same provider, since the old one raised them', async () => {
    const scoresOnly = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga() });
    await scoresOnly.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: 'pl-pga' });
    expect(scoresOnly.deps.sportLeagues.setSyncProviders).toHaveBeenCalled();
    expect(scoresOnly.deps.findings.resolveOpenBelowError).not.toHaveBeenCalled();

    const lpga = sportLeague({ syncProviders: syncedBy({ ...SYNCED_TO_PGA, providerLeagueId: 'pl-lpga', providerRowId: 'provider-balldontlie' }) });
    // The roster and box scores the new provider league does not offer stay on the old one, which is still read.
    const partly = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: leagueHeld(lpga) });
    await partly.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' });
    expect(partly.deps.sportLeagues.setSyncProviders).toHaveBeenCalled();
    expect(partly.deps.findings.resolveOpenBelowError).not.toHaveBeenCalled();

    const sameVendor = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: leagueHeld(lpga), offersEverySync: true });
    await sameVendor.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' });
    expect(sameVendor.deps.sportLeagues.setSyncProviders).toHaveBeenCalled();
    expect(sameVendor.deps.findings.resolveOpenBelowError).toHaveBeenCalledWith({ sportLeagueId: 'sl-pga', providers: [{ id: 'provider-balldontlie', code: ProviderCode.BALLDONTLIE }] }, expect.any(Date));
  });

  it('switches a sync other than events whatever the poll, since only the events sync reads the poll', async () => {
    const findUnfinishedRankedContests = jest.fn().mockResolvedValue([{ id: 'contest-top-25', name: 'Top 25', rankedTopN: 25 }]);
    const { service, deps } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), polls: { findUnfinishedRankedContests } });

    await expect(service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: 'pl-pga' }))
      .resolves.toEqual({ covered: EVERY_KIND, uncovered: [] });
    expect(findUnfinishedRankedContests).not.toHaveBeenCalled();
    expect(deps.sportLeagues.setSyncProviders).toHaveBeenCalledWith('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: 'pl-pga' });
  });

  it('lists the standing overrides of the facts the switching syncs write, each with what the first sync from the new provider does to it by its kind (a fill of a correctable fact gives way too), and reads none for a change that switches nothing', async () => {
    const NAME = { name: 'Divisional', weekName: null };
    const standing = (id: string, fact: AdminOverrideFact, kind: AdminOverrideKind, where: AdminOverrideLocation) => ({
      id, fact, kind, status: AdminOverrideStatus.OPEN, subjectId: `subject-${id}`, where,
      enteredByUserId: 'admin', enteredAt: new Date('2026-12-01'), note: 'Entered by hand', keptAgainstFeedValue: null, heldFeedValue: null, heldFeedValueAt: null,
    });
    const atGame = (gameId: string) => ({ subject: AdminOverrideSubject.GAME, sportEventId: 'event-1', gameId }) as const;
    const atSide = (gameId: string, sideNumber: number) => ({ subject: AdminOverrideSubject.GAME_SIDE, sportEventId: 'event-1', gameId, sideNumber }) as const;
    const atRow = { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: 'event-1', sportEventParticipantId: 'row-1' } as const;
    const atSeason = { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'sl-pga', sportLeagueSeasonId: 'season-2026' } as const;
    const standingOverridesOfLeague = jest.fn().mockResolvedValue([
      standing('kickoff', AdminOverrideFact.GAME_KICKOFF, AdminOverrideKind.FILL, atGame('game-kickoff')),
      standing('scores', AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideKind.CORRECTION, atSide('game-scores', 1)),
      standing('filled', AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideKind.FILL, atSide('game-filled', 2)),
      standing('schedule', AdminOverrideFact.SEASON_SCHEDULE_STATE, AdminOverrideKind.FILL, atSeason),
    ]);
    // The newest finished re-map compared the kickoff with the new feed's: they differ (#3288).
    const findLatestRemap = jest.fn().mockResolvedValue({ status: BackgroundJobStatus.SUCCEEDED, kickoffOverrides: [{ adminOverrideId: 'kickoff', agrees: false }] });
    const { service } = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), overrides: { standingOverridesOfLeague }, remapRuns: { findLatestRemap } });

    const preview = await service.previewSyncProviderChange('sl-pga', { syncKinds: [ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES], providerLeagueId: 'pl-pga' });

    expect(standingOverridesOfLeague).toHaveBeenCalledWith('sl-pga', [AdminOverrideFact.GAME_KICKOFF, AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideFact.STROKE_PLAY_ROUND, AdminOverrideFact.RACE_RESULT, AdminOverrideFact.FIELD_ROW_PLACE, AdminOverrideFact.SEASON_SCHEDULE_STATE, AdminOverrideFact.SEASON_SLOT_START, AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS, AdminOverrideFact.EVENT_NAME, AdminOverrideFact.EVENT_VENUE, AdminOverrideFact.EVENT_LOCATION, AdminOverrideFact.GAME_STATUS, AdminOverrideFact.WEEK_POLL]);
    expect(preview.overrides).toEqual([
      { adminOverrideId: 'kickoff', fact: AdminOverrideFact.GAME_KICKOFF, named: { ...atGame('game-kickoff'), sportEventName: NAME }, outcome: SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.DIFFERS },
      { adminOverrideId: 'scores', fact: AdminOverrideFact.GAME_PERIOD_SCORES, named: { ...atSide('game-scores', 1), sportEventName: NAME }, outcome: SyncSwitchOverrideOutcome.CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.NOT_READ },
      { adminOverrideId: 'filled', fact: AdminOverrideFact.GAME_PERIOD_SCORES, named: { ...atSide('game-filled', 2), sportEventName: NAME }, outcome: SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.NOT_READ },
      // A Season's stated schedule is an events-sync fact (#2644): a fill, named by its Season.
      { adminOverrideId: 'schedule', fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, named: { ...atSeason, sportLeagueSeasonName: '2026' }, outcome: SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.NOT_READ },
    ]);

    // A field sync's switch reaches the field rows' overrides (#3286).
    standingOverridesOfLeague.mockResolvedValueOnce([standing('status', AdminOverrideFact.FIELD_ROW_STATUS, AdminOverrideKind.CORRECTION, atRow)]);
    const field = await service.previewSyncProviderChange('sl-pga', { syncKinds: [ProviderSyncKind.FIELD], providerLeagueId: 'pl-pga' });
    // The field sync's valuation run follows it, so a hand tier or price is listed too (#3287).
    expect(standingOverridesOfLeague).toHaveBeenLastCalledWith('sl-pga', [AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, AdminOverrideFact.FIELD_ROW_STATUS, AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS, AdminOverrideFact.SLOT_VALUATION_TIER, AdminOverrideFact.SLOT_VALUATION_PRICE]);
    expect(field.overrides).toEqual([
      { adminOverrideId: 'status', fact: AdminOverrideFact.FIELD_ROW_STATUS, named: { ...atRow, sportEventName: NAME }, outcome: SyncSwitchOverrideOutcome.CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE, newProviderValue: SyncSwitchNewProviderValue.NOT_READ },
    ]);

    const same = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: syncedToLpga(), overrides: { standingOverridesOfLeague: jest.fn() } });
    await expect(same.service.previewSyncProviderChange('sl-pga', { providerLeagueId: 'pl-lpga' })).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND' });
  });

  it('counts and closes no findings and reads no re-map for a first turn-on, a turn-off or the same provider league, which are no switch', async () => {
    const findings = { countOpen: jest.fn().mockResolvedValue(3), resolveOpenBelowError: jest.fn().mockResolvedValue(0) };
    const first = buildService({ providers: golfProviders, sports: golfSport, findings, sportLeagues: leagueHeld(sportLeague({ isActive: false })) });
    await first.service.selectSyncProviders('sl-pga', { providerLeagueId: 'pl-pga' });
    const synced = leagueHeld(sportLeague({ syncProviders: syncedBy(SYNCED_TO_PGA) }));
    const same = buildService({ providers: golfProviders, sports: golfSport, sportLeagues: synced, findings });
    await same.service.selectSyncProviders('sl-pga', { providerLeagueId: SYNCED_TO_PGA.providerLeagueId });
    await same.service.selectSyncProviders('sl-pga', { syncKinds: [ProviderSyncKind.SCORES], providerLeagueId: null });
    expect(findings.countOpen).not.toHaveBeenCalled();
    expect(findings.resolveOpenBelowError).not.toHaveBeenCalled();
    expect(same.deps.remapRuns.findLatestRemap).not.toHaveBeenCalled();
  });

  it('leaves a synced league\'s provider unchecked by an edit that changes only its name', async () => {
    const { service, deps } = buildService({
      providers: registeredProviders({}),
      sportLeagues: leagueHeld(sportLeague({ syncProviders: syncedBy(SYNCED_TO_PGA) })),
    });
    await service.updateSportLeague('sl-pga', { name: 'PGA TOUR' });
    expect(deps.sportLeagues.edit).toHaveBeenCalled();
  });
});

describe('SportLeagueService — no sport league made outside a migration (#2075)', () => {
  it('offers no way to add a sport league, so no league gains a Season except by migration', () => {
    const { deps } = buildService();

    // A test slot is the one thing the service makes; leagues and their Seasons come from migrations.
    expect(Object.getOwnPropertyNames(SportLeagueService.prototype).filter((name) => name.startsWith('create'))).toEqual(['createTestSlot']);
    expect(Object.keys(deps.sportLeagues).filter((name) => name.startsWith('create'))).toEqual([]);
  });
});

describe('SportLeagueService — the sport league\'s participants', () => {
  it('lists the sport league\'s own participants, and 404s an unknown sport league', async () => {
    const roster = [participant('p-rory', 'Rory McIlroy')];
    const findBySportLeague = jest.fn().mockResolvedValue(roster);
    const { service } = buildService({ participants: { findBySportLeague } });

    await expect(service.listParticipants('sl-pga')).resolves.toEqual(roster);
    expect(findBySportLeague).toHaveBeenCalledWith('sl-pga');

    const { service: missing } = buildService({ sportLeagues: leagueHeld() });
    await expect(missing.listParticipants('missing')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });

  it('sets rankings on the sport league\'s participants and answers with the re-read roster', async () => {
    const { service, deps } = buildService();

    await service.updateRankings('sl-pga', [{ participantId: 'p-rory', ranking: 2 }]);

    expect(deps.participants.updateRankings).toHaveBeenCalledWith('sl-pga', [{ participantId: 'p-rory', ranking: 2 }]);
    expect(deps.participants.findBySportLeague).toHaveBeenCalledWith('sl-pga');
  });
});

describe('SportLeagueService — rankings come from the feed (#2008)', () => {
  it('offers no ranking upload: a root admin sets one ranking at a time, and a participant is never matched by name', () => {
    const methods = Object.getOwnPropertyNames(SportLeagueService.prototype);

    expect(methods.filter((name) => /upload/i.test(name))).toEqual([]);
    expect(methods).toContain('updateRankings');
  });
});

describe('SportLeagueService — deleting a sport league (#1400)', () => {
  it('locks and deletes a sport league nothing uses, and the root admin overrides on its rows, whose keys would refuse the delete', async () => {
    const { service, deps } = buildService();

    await expect(service.deleteSportLeague('sl-pga')).resolves.toBeUndefined();

    expect(deps.sportLeagues.lockForDelete).toHaveBeenCalledWith('sl-pga');
    expect(deps.overrides.deleteOfSportLeague).toHaveBeenCalledWith('sl-pga');
    expect(deps.sportLeagues.delete).toHaveBeenCalledWith('sl-pga');
  });

  it('refuses with 409 SPORT_LEAGUE_IN_USE naming every use the locked count found', async () => {
    const { service, deps } = buildService({
      sportEvents: { countBySportLeagues: jest.fn().mockResolvedValue(new Map([['sl-pga', 3]])) },
      participants: { countBySportLeagues: jest.fn().mockResolvedValue(new Map([['sl-pga', 144]])) },
      uses: { contestTemplateCount: 1, eventPageCount: 2, cupCount: 1 },
    });

    await expect(service.deleteSportLeague('sl-pga')).rejects.toMatchObject({
      code: 'SPORT_LEAGUE_IN_USE',
      statusCode: 409,
      message: 'PGA Tour still has 3 events, 1 contest setup, 2 event pages, 1 league cup, 144 participants, so it cannot be deleted.',
    });
    expect(deps.overrides.deleteOfSportLeague).not.toHaveBeenCalled();
    expect(deps.sportLeagues.delete).not.toHaveBeenCalled();
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND for an unknown sport league and deletes nothing', async () => {
    const { service, deps } = buildService({ sportLeagues: leagueHeld() });

    await expect(service.deleteSportLeague('sl-missing')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
    expect(deps.sportLeagues.delete).not.toHaveBeenCalled();
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND when another delete took the sport league before the lock', async () => {
    const { service } = buildService({ sportLeagues: { lockForDelete: jest.fn().mockResolvedValue(false) } });

    await expect(service.deleteSportLeague('sl-pga')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('SportLeagueService — adding a test slot (#2004)', () => {
  const input = { slotDefinitionId: 'def-1', label: 'QA 1', start: { at: new Date('2026-06-01T12:00:00Z'), precision: StartPrecision.DATE_TIME }, end: null };
  const slot = { id: 'slot-1', label: 'QA 1', isTestData: true } as SportLeagueSeasonSlot;
  const inSeason = leagueHeld(sportLeague({ currentSeasonId: 'season-2026' }));

  it('adds the slot to the league\'s current Season and answers it', async () => {
    const createTestSlot = jest.fn().mockResolvedValue({ outcome: 'CREATED', slot });
    const { service } = buildService({ sportLeagues: inSeason, seasons: { createTestSlot } });
    await expect(service.createTestSlot('sl-pga', input)).resolves.toBe(slot);
    expect(createTestSlot).toHaveBeenCalledWith({ ...input, sportLeagueId: 'sl-pga', sportLeagueSeasonId: 'season-2026' });
  });

  it('refuses with 403 TEST_DATA_NOT_ALLOWED where the environment allows no test data (#3282), reading no league and adding nothing', async () => {
    const createTestSlot = jest.fn();
    const findCurrentSeason = jest.fn();
    const { service } = buildService({ sportLeagues: { findCurrentSeason }, seasons: { createTestSlot }, allowsTestData: false });
    await expect(service.createTestSlot('sl-pga', input)).rejects.toMatchObject({ code: 'TEST_DATA_NOT_ALLOWED', statusCode: 403 });
    expect(findCurrentSeason).not.toHaveBeenCalled();
    expect(createTestSlot).not.toHaveBeenCalled();
  });

  it('refuses an unknown league with 404 SPORT_LEAGUE_NOT_FOUND', async () => {
    const { service } = buildService({ sportLeagues: leagueHeld() });
    await expect(service.createTestSlot('sl-none', input)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });

  it('refuses a league with no current Season with 422 SPORT_LEAGUE_HAS_NO_SEASON', async () => {
    const { service } = buildService({ sportLeagues: leagueHeld(sportLeague({ currentSeasonId: null })) });
    await expect(service.createTestSlot('sl-pga', input)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_HAS_NO_SEASON', statusCode: 422 });
  });

  it('refuses a slot that ends before it starts with 422 TEST_SLOT_ENDS_BEFORE_START, adding nothing', async () => {
    const createTestSlot = jest.fn();
    const { service } = buildService({ sportLeagues: inSeason, seasons: { createTestSlot } });
    await expect(service.createTestSlot('sl-pga', { ...input, end: { at: new Date('2026-05-31T12:00:00Z'), precision: StartPrecision.DATE_TIME } })).rejects.toMatchObject({ code: 'TEST_SLOT_ENDS_BEFORE_START', statusCode: 422 });
    expect(createTestSlot).not.toHaveBeenCalled();
  });

  it('takes a slot of one game, which ends when it starts, to the Season as the model lets a synced slot, refusing nothing itself (#3290)', async () => {
    const createTestSlot = jest.fn().mockResolvedValue({ outcome: 'LABEL_TAKEN' });
    const { service } = buildService({ sportLeagues: inSeason, seasons: { createTestSlot } });
    await expect(service.createTestSlot('sl-pga', { ...input, end: input.start })).rejects.toMatchObject({ code: 'TEST_SLOT_LABEL_TAKEN' });
    expect(createTestSlot).toHaveBeenCalledWith(expect.objectContaining({ start: input.start, end: input.start }));
  });

  it('refuses a label the Season already has on that definition with 409 TEST_SLOT_LABEL_TAKEN', async () => {
    const taken = buildService({ sportLeagues: inSeason, seasons: { createTestSlot: jest.fn().mockResolvedValue({ outcome: 'LABEL_TAKEN' }) } });
    await expect(taken.service.createTestSlot('sl-pga', input)).rejects.toMatchObject({ code: 'TEST_SLOT_LABEL_TAKEN', statusCode: 409 });
  });

  it('refuses a definition that is not the league\'s with 404 SLOT_DEFINITION_NOT_FOUND', async () => {
    const { service } = buildService({ sportLeagues: inSeason, seasons: { createTestSlot: jest.fn().mockResolvedValue({ outcome: 'DEFINITION_NOT_FOUND' }) } });
    await expect(service.createTestSlot('sl-pga', input)).rejects.toMatchObject({ code: 'SLOT_DEFINITION_NOT_FOUND', statusCode: 404 });
  });

  it('refuses a definition whose phase the current Season lacks with 422 SLOT_COMPETITION_NOT_IN_SEASON', async () => {
    const { service } = buildService({ sportLeagues: inSeason, seasons: { createTestSlot: jest.fn().mockResolvedValue({ outcome: 'COMPETITION_NOT_IN_SEASON' }) } });
    await expect(service.createTestSlot('sl-pga', input)).rejects.toMatchObject({ code: 'SLOT_COMPETITION_NOT_IN_SEASON', statusCode: 422 });
  });
});

describe('SportLeagueService — removing a test slot (#2075)', () => {
  const TEST_SLOT = { sportLeagueId: 'sl-pga', isTestData: true };

  it('removes the slot\'s event and then the slot, each by its owner', async () => {
    const { service, deps } = buildService({
      seasons: { findTestSlotFacts: jest.fn().mockResolvedValue(TEST_SLOT) },
      eventOnSlot: 'event-1',
      contestsOnEvent: 0,
    });

    await service.deleteTestSlot('sl-pga', 'slot-1');

    expect(deps.sportEvents.delete).toHaveBeenCalledWith('event-1', []);
    expect(deps.seasons.deleteTestSlot).toHaveBeenCalledWith('slot-1');
    expect(jest.mocked(deps.sportEvents.delete).mock.invocationCallOrder[0]).toBeLessThan(expectDefined(jest.mocked(deps.seasons.deleteTestSlot).mock.invocationCallOrder[0]));
  });

  it('removes a free test slot, with no event to remove', async () => {
    const { service, deps } = buildService({ seasons: { findTestSlotFacts: jest.fn().mockResolvedValue(TEST_SLOT) } });

    await service.deleteTestSlot('sl-pga', 'slot-1');

    expect(deps.seasons.deleteTestSlot).toHaveBeenCalledWith('slot-1');
    expect(deps.sportEvents.delete).not.toHaveBeenCalled();
    expect(deps.sportEventContests.countAllOnEvent).not.toHaveBeenCalled();
  });

  it('refuses a slot the sync keeps with 422 SEASON_SLOT_NOT_TEST, removing nothing', async () => {
    const { service, deps } = buildService({ seasons: { findTestSlotFacts: jest.fn().mockResolvedValue({ ...TEST_SLOT, isTestData: false }) } });

    await expect(service.deleteTestSlot('sl-pga', 'slot-1')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_TEST', statusCode: 422 });
    expect(deps.seasons.deleteTestSlot).not.toHaveBeenCalled();
  });

  it('refuses an unknown slot, and another league\'s, with 404 SEASON_SLOT_NOT_FOUND', async () => {
    const unknown = buildService();
    const elsewhere = buildService({ seasons: { findTestSlotFacts: jest.fn().mockResolvedValue({ ...TEST_SLOT, sportLeagueId: 'sl-other' }) } });

    await expect(unknown.service.deleteTestSlot('sl-pga', 'slot-1')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    await expect(elsewhere.service.deleteTestSlot('sl-pga', 'slot-1')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
    expect(elsewhere.deps.seasons.deleteTestSlot).not.toHaveBeenCalled();
  });

  it('refuses while a contest still covers the slot\'s event with 409 EVENT_HAS_CONTESTS, removing nothing', async () => {
    const { service, deps } = buildService({
      seasons: { findTestSlotFacts: jest.fn().mockResolvedValue(TEST_SLOT) },
      eventOnSlot: 'event-1',
      contestsOnEvent: 2,
    });

    await expect(service.deleteTestSlot('sl-pga', 'slot-1')).rejects.toMatchObject({ code: 'EVENT_HAS_CONTESTS', statusCode: 409 });
    expect(deps.seasons.deleteTestSlot).not.toHaveBeenCalled();
  });
});
