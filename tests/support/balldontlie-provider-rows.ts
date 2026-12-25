/**
 * BALLDONTLIE's Provider row and its leagues as the migration seeds them (#1997), for tests that
 * build the adapter, its webhooks or its cadence without the database.
 */
import { expect } from '@jest/globals';
import {
  ProviderCode,
  ProviderWebhookEventSet,
  Sport,
  type ProviderLeagueRow,
  type ProviderLeagueSettings,
  type ProviderLeagueWithProvider,
  type ProviderRow,
  ProviderSyncStart,
  type ProviderConnection,
  type ProviderSettings,
} from '../../packages/shared/domain';

/** BALLDONTLIE's Provider row id as the migration seeds it. */
export const BALLDONTLIE_TEST_PROVIDER_ID = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
const PROVIDER_ID = BALLDONTLIE_TEST_PROVIDER_ID;
/** POOLMASTER's Provider row id as the migration seeds it. */
export const POOLMASTER_TEST_PROVIDER_ID = '8c2d4b60-5e1f-4a37-b9c8-2f6a1d3e7b90';

/** The id tests give the test data provider's row, which no migration seeds (#3282). */
export const TEST_DATA_TEST_PROVIDER_ID = '3a9e5c17-2d48-4f6b-8a01-7c5e9b2d4f63';

/** Each Provider row's id and name by its code, for fakes that key mappings and runs to a Provider row (#2040). */
export const TEST_PROVIDER_ROWS: Readonly<Record<ProviderCode, { id: string; name: string }>> = {
  [ProviderCode.BALLDONTLIE]: { id: BALLDONTLIE_TEST_PROVIDER_ID, name: 'BALLDONTLIE' },
  [ProviderCode.POOLMASTER]: { id: POOLMASTER_TEST_PROVIDER_ID, name: 'PoolMaster' },
  [ProviderCode.TEST_DATA]: { id: TEST_DATA_TEST_PROVIDER_ID, name: 'Test data' },
};

/** The leagues whose feed lists no team rosters, as the reference data says (#3878). */
const LEAGUES_LISTING_NO_PLAYERS = ['pga', 'f1'];

function league(code: string, name: string, sport: Sport, webhookEventSet: ProviderWebhookEventSet, quietAfterMinutes: number, typicalGameMinutes: number, pollRankCount: number | null = null): ProviderLeagueSettings {
  // Each league's own id, from its code's bytes, so no two leagues share one.
  return { id: `00000000-0000-4000-8000-${Buffer.from(code).toString('hex').padStart(12, '0').slice(-12)}`, providerId: PROVIDER_ID, code, name, sport, webhookEventSet, quietAfterMinutes, typicalGameMinutes, statCorrectionHours: 120, loadExpectations: [], isEnabled: true, listsPlayers: !LEAGUES_LISTING_NO_PLAYERS.includes(code), pollRankCount };
}

/** Every BALLDONTLIE league, enabled. */
export const BALLDONTLIE_TEST_LEAGUES: readonly ProviderLeagueSettings[] = [
  league('pga', 'PGA TOUR', Sport.GOLF, ProviderWebhookEventSet.GOLF_ROUNDS, 360, 360),
  league('nfl', 'NFL', Sport.FOOTBALL, ProviderWebhookEventSet.GAME_PERIODS, 90, 210),
  // The AP Top 25, as the migration seeds the row (#2165).
  league('ncaaf', 'College Football', Sport.FOOTBALL, ProviderWebhookEventSet.GAME_PERIODS, 110, 210, 25),
  league('nba', 'NBA', Sport.BASKETBALL, ProviderWebhookEventSet.GAME_PERIODS, 75, 150),
  league('ncaab', 'NCAA Men\'s Basketball', Sport.BASKETBALL, ProviderWebhookEventSet.GAME_PERIODS, 90, 150),
  league('ncaaw', 'NCAA Women\'s Basketball', Sport.BASKETBALL, ProviderWebhookEventSet.GAME_PERIODS, 75, 150),
  league('wnba', 'WNBA', Sport.BASKETBALL, ProviderWebhookEventSet.GAME_PERIODS, 75, 150),
  league('nhl', 'NHL', Sport.HOCKEY, ProviderWebhookEventSet.GAME_PERIODS, 90, 150),
  league('mlb', 'MLB', Sport.BASEBALL, ProviderWebhookEventSet.GAME_PERIODS, 210, 180),
  league('epl', 'Premier League', Sport.SOCCER, ProviderWebhookEventSet.GAME_HALVES, 90, 120),
  league('mls', 'MLS', Sport.SOCCER, ProviderWebhookEventSet.GAME_HALVES, 90, 120),
  league('worldcup', 'FIFA World Cup', Sport.SOCCER, ProviderWebhookEventSet.GAME_HALVES, 150, 120),
  league('f1', 'Formula 1', Sport.AUTO_RACING, ProviderWebhookEventSet.NONE, 180, 120),
];

/** BALLDONTLIE's row: on, webhooks switched on, every league enabled; `connection` changes parts of its connection. */
export function balldontlieTestProvider(overrides: Partial<ProviderSettings> = {}, connection: Partial<ProviderConnection> = {}): ProviderSettings {
  return {
    id: PROVIDER_ID,
    code: ProviderCode.BALLDONTLIE,
    name: 'BALLDONTLIE',
    syncStart: ProviderSyncStart.SCHEDULED,
    connection: { baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 600, webhookPollMinutes: 15, webhookRoundPollMinutes: 2, ...connection },
    webhooksEnabled: true,
    hasPlayerStats: false,
    namesOurKeys: false,
    isEnabled: true,
    leagues: [...BALLDONTLIE_TEST_LEAGUES],
    ...overrides,
  };
}

/** POOLMASTER's Provider row as the migration seeds it (#3282): never called, syncing on a load, with no league until one is made. */
export function poolmasterTestProvider(overrides: Partial<ProviderSettings> = {}): ProviderSettings {
  return {
    id: POOLMASTER_TEST_PROVIDER_ID,
    code: ProviderCode.POOLMASTER,
    name: 'PoolMaster',
    syncStart: ProviderSyncStart.ON_LOAD,
    connection: null,
    webhooksEnabled: false,
    hasPlayerStats: false,
    namesOurKeys: true,
    isEnabled: true,
    leagues: [],
    ...overrides,
  };
}

/**
 * One of BALLDONTLIE's leagues with the provider's row, as every adapter read is handed them
 * (#3383): the league the migration seeds under the code, or, for a code it seeds none under, a
 * football league row a test made up (or one of the sport `overrides` names), which the adapter has no reader for. `connection` changes parts of the provider's connection.
 */
export function balldontlieLeague(code: string, overrides: Partial<ProviderLeagueRow> = {}, connection: Partial<ProviderConnection> = {}): ProviderLeagueWithProvider {
  const seeded = BALLDONTLIE_TEST_LEAGUES.find((each) => each.code === code);
  const row = leagueRowOf(seeded ?? league(code, code, overrides.sport ?? Sport.FOOTBALL, ProviderWebhookEventSet.NONE, 90, 180));
  return { provider: providerRowOf(balldontlieTestProvider({}, connection)), league: { ...row, ...overrides } };
}

/** A league's row alone, without its expected gaps between loads. */
function leagueRowOf({ loadExpectations: _expectations, ...row }: ProviderLeagueSettings): ProviderLeagueRow {
  return row;
}

/** A provider's row alone, without its leagues, as a read joins it to one of them. */
export function providerRowOf({ leagues: _leagues, ...row }: ProviderSettings): ProviderRow {
  return row;
}

/**
 * Matches the provider league of this code with BALLDONTLIE's row, both switched on, as a read
 * that joined them from the seeded database hands them to an adapter call (#3383).
 */
export function seededBalldontlieLeague(code: string): ReturnType<typeof expect.objectContaining> {
  return expect.objectContaining({
    league: expect.objectContaining({ code, isEnabled: true }),
    provider: expect.objectContaining({ code: ProviderCode.BALLDONTLIE, isEnabled: true }),
  });
}
