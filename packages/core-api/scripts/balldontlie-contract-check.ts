/**
 * Checks BALLDONTLIE's real API against what PoolMaster's adapter was built from (#1495).
 *
 *   npm run balldontlie:contract-check -- [--season <id>] [--tournament <id>] [--game-league <code> [--season-type <type> [--places <n,n>]]] [--update-spec]
 *   npm run balldontlie:contract-check -- --distinct-path <path> [--distinct-query <name=value,...>] --distinct <field,...>
 *
 * 1. Downloads the vendor's published document for each league the adapter reads (PGA TOUR, NFL,
 *    NCAAF, NCAAB, NCAAW, NBA, EPL and FIFA) and compares it with the vendored copy the contract tests run against
 *    (tests/fixtures/balldontlie/openapi/<league>.yml). A difference fails the check;
 *    `--update-spec` writes the new copy instead, and the contract tests then say whether
 *    anything the adapter reads moved.
 * 2. With BALLDONTLIE_API_KEY set, runs the adapter itself against the live API: with `--season`
 *    (the vendor's id for a season, as a Season's provider mapping holds it: `2025`) every league's
 *    schedule of that season, as the events sync reads it; every league's teams; for
 *    `--tournament` (a finished stroke-play tournament is best) its field and its scores; and for
 *    `--game-league` (a league's code, with `--season`) that season's teams and game scores as a
 *    sync of one of its events reads them: by `--season-type` (`POSTSEASON`) and `--places`
 *    (comma-separated, `2,3`) where its events are read by their slots' places, otherwise by the
 *    whole Season. Every season type is asked for where no `--season-type` is named. Every
 *    response is parsed with the same schemas a sync uses, so a field that drifted fails here with
 *    the path that broke. No season is worked out from today's date.
 * 3. With `--distinct-path`, reads every page of one endpoint as the vendor sends it, with the query
 *    named (`seasons[]=2026`), and prints each distinct combination of the dotted `--distinct`
 *    fields (`stage.name,stage.order`) with how many rows have it. No schema is applied, so it shows
 *    fields the adapter does not read yet: what a slot's provider place can be mapped to, checked on
 *    the live feed before a mapping names it (#2182). Nothing else is checked in this mode.
 *
 * Read-only against the vendor. It needs a network that reaches www.balldontlie.io and
 * api.balldontlie.io, which agent containers may not have.
 */

import { systemClock } from '../src/core/clock';
import { Credential, readSystemTuning } from '../src/core/config';
import { providerCallTuning } from '../src/composition/feed-tuning';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { EventGrouping, ProviderCode, ProviderSeasonType, ProviderSyncStart, ProviderWebhookEventSet, seasonPlace, Sport, type ProviderEventScope, type ProviderLeagueWithProvider } from '@poolmaster/shared/domain';
import { BalldontlieAdapter } from '../src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { z } from 'zod';
import { BalldontlieCalls, BalldontlieContractError, balldontliePaginationSchema } from '../src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import type { FailedSyncRow } from '../src/modules/ingestion/core/sync-write-diagnostics';
import { ProviderPayloadRecorder } from '../src/modules/ingestion/adapters/provider-payload-recorder';
import { countLiveScoreUpdates } from '../src/modules/ingestion/core/live-score-count';
import { errorMessageWithCause } from '../src/core/error-message';

/** Each league the adapter reads, by the name of its vendored document, with the name the vendor gives it. */
const LEAGUES = { pga: 'PGA TOUR', nfl: 'NFL', ncaaf: 'NCAAF', ncaab: 'NCAAB', ncaaw: 'NCAAW', nba: 'NBA', nhl: 'NHL', mlb: 'MLB', wnba: 'WNBA', epl: 'EPL', mls: 'MLS', fifa: 'FIFA', f1: 'Formula 1' } as const;
type League = keyof typeof LEAGUES;
const HEADER_LINES = 3;

const specUrl = (league: League) => `https://www.balldontlie.io/openapi/${league}.yml`;
const vendoredSpec = (league: League) => resolve(import.meta.dirname, `../../../tests/fixtures/balldontlie/openapi/${league}.yml`);

const { values } = parseArgs({
  options: {
    tournament: { type: 'string' },
    season: { type: 'string' },
    'game-league': { type: 'string' },
    'season-type': { type: 'string' },
    places: { type: 'string' },
    'distinct-path': { type: 'string' },
    'distinct-query': { type: 'string' },
    distinct: { type: 'string' },
    'update-spec': { type: 'boolean', default: false },
    'requests-per-minute': { type: 'string', default: '5' },
  },
});

function header(league: League, sha256: string): string {
  return [
    `# Vendored copy of BALLDONTLIE's published ${LEAGUES[league]} OpenAPI document, unchanged below this header.`,
    `# Source: ${specUrl(league)}, fetched ${new Date().toISOString().slice(0, 10)} (sha256 ${sha256}).`,
    '# The contract tests hold the adapter to it. Refresh it with `npm run balldontlie:contract-check -- --update-spec`.',
  ].join('\n');
}

async function checkSpec(league: League): Promise<boolean> {
  const url = specUrl(league);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
  const live = await response.text();
  const vendored = readFileSync(vendoredSpec(league), 'utf8').split('\n').slice(HEADER_LINES).join('\n');
  const name = `${LEAGUES[league]} vendor document`;
  if (live === vendored) {
    console.log(`${name}: unchanged since it was vendored.`);
    return true;
  }
  if (values['update-spec']) {
    const sha256 = createHash('sha256').update(live).digest('hex');
    writeFileSync(vendoredSpec(league), `${header(league, sha256)}\n${live}`);
    console.log(`${name}: CHANGED. Wrote the new copy; run the BALLDONTLIE contract tests next.`);
    return true;
  }
  console.log(`${name}: CHANGED since it was vendored. Re-run with --update-spec, then run the contract tests.`);
  return false;
}

/**
 * The leagues the live check reads: every league the seeded BALLDONTLIE Provider rows list. The
 * check runs without a database, so it names them here; a league the migration adds is added too.
 */
const BALLDONTLIE_CONTRACT_CHECK_LEAGUES = [
  { code: 'pga', sport: Sport.GOLF, name: 'PGA TOUR' },
  { code: 'nfl', sport: Sport.FOOTBALL, name: 'NFL' },
  { code: 'ncaaf', sport: Sport.FOOTBALL, name: 'College Football' },
  { code: 'nba', sport: Sport.BASKETBALL, name: 'NBA' },
  { code: 'ncaab', sport: Sport.BASKETBALL, name: 'NCAA Men\'s Basketball' },
  { code: 'ncaaw', sport: Sport.BASKETBALL, name: 'NCAA Women\'s Basketball' },
  { code: 'wnba', sport: Sport.BASKETBALL, name: 'WNBA' },
  { code: 'nhl', sport: Sport.HOCKEY, name: 'NHL' },
  { code: 'mlb', sport: Sport.BASEBALL, name: 'MLB' },
  { code: 'epl', sport: Sport.SOCCER, name: 'Premier League' },
  { code: 'mls', sport: Sport.SOCCER, name: 'MLS' },
  { code: 'worldcup', sport: Sport.SOCCER, name: 'FIFA World Cup' },
] as const;

/**
 * A league as the adapter is handed it on every read: its row with its provider's (#3383). The
 * check has no database, so it states the rows a read needs: the league's code, sport and name,
 * and the connection named on the command line.
 */
function providerLeagueOf(league: { code: string; sport: Sport; name: string }): ProviderLeagueWithProvider {
  return {
    provider: {
      id: 'balldontlie-contract-check',
      code: ProviderCode.BALLDONTLIE,
      name: 'BALLDONTLIE',
      syncStart: ProviderSyncStart.SCHEDULED,
      connection: { baseUrl: 'https://api.balldontlie.io', requestsPerMinute: Number(values['requests-per-minute']), webhookPollMinutes: 1, webhookRoundPollMinutes: 1 },
      webhooksEnabled: false,
      hasPlayerStats: true,
      namesOurKeys: false,
      isEnabled: true,
    },
    league: {
      id: league.code,
      providerId: 'balldontlie-contract-check',
      code: league.code,
      name: league.name,
      sport: league.sport,
      webhookEventSet: ProviderWebhookEventSet.NONE,
      quietAfterMinutes: 1,
      typicalGameMinutes: 1,
      statCorrectionHours: 1,
      isEnabled: true,
      // The adapter reads the endpoints, never this column: the check asks every league for its roster alike.
      listsPlayers: true,
      pollRankCount: null,
    },
  };
}

/** The league with this code among those the check reads; a code naming none is refused. */
function checkLeagueOf(code: string): ProviderLeagueWithProvider {
  const league = BALLDONTLIE_CONTRACT_CHECK_LEAGUES.find((each) => each.code === code);
  if (league === undefined) throw new Error(`The check reads no league with the code "${code}".`);
  return providerLeagueOf(league);
}

/** Every season type, which the check asks for where none is named. */
const ALL_SEASON_TYPES = Object.values(ProviderSeasonType);

/** The season type named on the command line, refused when it is none of ours. */
function seasonTypeOf(value: string): ProviderSeasonType {
  const seasonType = ALL_SEASON_TYPES.find((each) => each === value);
  if (seasonType === undefined) throw new Error(`--season-type must be one of ${ALL_SEASON_TYPES.join(', ')}; got ${value}.`);
  return seasonType;
}

/** The feed scope a sync of an event hands the adapter, for a league, a season and its slots' places in one season type. */
function feedScope(providerLeague: ProviderLeagueWithProvider, providerSeasonId: string | null, seasonType: ProviderSeasonType | null, places: readonly number[]): ProviderEventScope {
  const slotPlaces = seasonType === null ? [] : (places.length === 0 ? [null] : places).map((place) => ({ seasonSlotId: String(place), place: seasonPlace(seasonType, place) }));
  return {
    providerLeague,
    providerSeasonId,
    slotPlaces,
    seasonTypes: seasonType === null ? ALL_SEASON_TYPES : [seasonType],
    eventGrouping: EventGrouping.ONE_EVENT,
    // The check reads by places or the whole Season, never by a date window (#2155) or a week (26.4d).
    dateWindow: null,
    weeks: [],
    windows: [],
    // A vendor's reads never cut by our Games: the check holds none.
    gameExternalIds: [],
  };
}

/** What a list's check answers when every row read; a sync sets an unread row aside (#4602), and here it is the drift looked for. */
function allRead(count: number, noun: string, failedRows: readonly FailedSyncRow[]): string {
  if (failedRows.length > 0) throw new Error(`${String(failedRows.length)} rows could not be read beside ${String(count)} ${noun}:\n  ${failedRows.map((row) => `${row.externalId ?? 'no id'}: ${row.error}`).join('\n  ')}`);
  return `${String(count)} ${noun}`;
}

async function checkLiveApi(apiKey: string): Promise<boolean> {
  const adapter = new BalldontlieAdapter({ apiKey: new Credential(apiKey), now: systemClock, tuning: providerCallTuning(readSystemTuning(process.env)) });
  const season = values.season;
  // One events read and one participants read per league, by its code (#2005) and the season named.
  const checks: Array<[string, () => Promise<string>]> = season === undefined ? [] : BALLDONTLIE_CONTRACT_CHECK_LEAGUES.flatMap((league): Array<[string, () => Promise<string>]> => [
    [
      `${league.name} events of season ${season}`,
      async () => {
        const slate = await adapter.getUpcomingEvents(league.sport, undefined, { providerLeague: providerLeagueOf(league), providerSeasonId: season, seasonTypes: ALL_SEASON_TYPES });
        return allRead(slate.rows.length, 'events', [...slate.failedRows, ...slate.unreadGames.map((game) => game.failedRow)]);
      },
    ],
    [
      `${league.name} participants of season ${season}`,
      async () => {
        const list = await adapter.getLeagueParticipants(league.sport, { providerLeague: providerLeagueOf(league), providerSeasonId: season });
        return allRead(list.rows.length, 'participants', list.failedRows);
      },
    ],
  ]);
  const tournamentId = values.tournament;
  if (tournamentId) {
    // A tournament is read by the vendor's own id, under its league (10h.3b).
    const scope = feedScope(checkLeagueOf('pga'), null, null, []);
    checks.push(
      [`tournament ${tournamentId} field`, async () => `${String((await adapter.getEventDetails(tournamentId, scope))?.participants.length ?? 'no tournament')} golfers`],
      [`tournament ${tournamentId} scores`, async () => `${String(countLiveScoreUpdates(await adapter.getLiveScores(tournamentId, scope)))} round updates`],
    );
  }

  const gameLeague = values['game-league'];
  if (gameLeague !== undefined && season !== undefined) {
    // A game league's event is read by its Season and, where its slots have places, by those (#2182).
    const seasonType = values['season-type'] === undefined ? null : seasonTypeOf(values['season-type']);
    const scope = feedScope(checkLeagueOf(gameLeague), season, seasonType, values.places?.split(',').map(Number) ?? []);
    const name = `${gameLeague} season ${season}`;
    checks.push(
      [`${name} teams`, async () => `${String((await adapter.getEventDetails(season, scope))?.participants.length ?? 'no games')} teams`],
      [`${name} scores`, async () => `${String(countLiveScoreUpdates(await adapter.getLiveScores(season, scope)))} games`],
    );
  } else if (gameLeague !== undefined) {
    console.log('--game-league needs --season: skipped its checks.');
  }

  let passed = true;
  for (const [name, check] of checks) {
    try {
      console.log(`PASS ${name}: ${await check()}`);
    } catch (error) {
      passed = false;
      if (error instanceof BalldontlieContractError) {
        console.log(`DRIFT ${name}: ${error.path}\n  ${error.issues.join('\n  ')}`);
      } else {
        console.log(`FAIL ${name}: ${errorMessageWithCause(error)}`);
      }
    }
  }
  return passed;
}

/** A row's value at a dotted path (`stage.order`), as the vendor sent it; undefined where any step is missing. */
function valueAt(row: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined), row);
}

/** Prints each distinct combination of the fields across every page of one endpoint, with its row count. */
async function printDistinct(apiKey: string, path: string, query: string | undefined, fields: readonly string[]): Promise<void> {
  const client = new BalldontlieCalls({
    providerCode: ProviderCode.BALLDONTLIE,
    apiKey: new Credential(apiKey),
    payloads: new ProviderPayloadRecorder('balldontlie.contractCheck', systemClock),
    now: systemClock,
    tuning: providerCallTuning(readSystemTuning(process.env)),
  }).clientFor({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: Number(values['requests-per-minute']) });
  const params = new Map<string, string[]>();
  for (const pair of query?.split(',') ?? []) {
    const at = pair.indexOf('=');
    if (at > 0) params.set(pair.slice(0, at), [...(params.get(pair.slice(0, at)) ?? []), pair.slice(at + 1)]);
  }
  const rows = await client.getAllPages(path, Object.fromEntries(params), z.object({ data: z.array(z.unknown()), meta: balldontliePaginationSchema.optional() }));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = fields.map((field) => {
      const value = valueAt(row, field);
      return `${field}=${value === undefined ? 'missing' : JSON.stringify(value)}`;
    }).join('  ');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log(`${path}: ${String(rows.length)} rows`);
  for (const [key, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) console.log(`  ${String(count).padStart(5)}  ${key}`);
}

async function main(): Promise<void> {
  const distinctPath = values['distinct-path'];
  if (distinctPath !== undefined) {
    const apiKey = process.env['BALLDONTLIE_API_KEY']?.trim();
    if (!apiKey || !values.distinct) {
      console.error('--distinct-path needs BALLDONTLIE_API_KEY and --distinct <field,...>.');
      process.exitCode = 1;
      return;
    }
    await printDistinct(apiKey, distinctPath, values['distinct-query'], values.distinct.split(','));
    return;
  }
  let specOk = true;
  for (const league of Object.keys(LEAGUES) as League[]) {
    specOk = await checkSpec(league) && specOk;
  }
  const apiKey = process.env['BALLDONTLIE_API_KEY']?.trim();
  let apiOk = true;
  if (apiKey) {
    apiOk = await checkLiveApi(apiKey);
  } else {
    console.log('BALLDONTLIE_API_KEY is not set: skipped the live API checks.');
  }
  process.exitCode = specOk && apiOk ? 0 : 1;
}

void main();
