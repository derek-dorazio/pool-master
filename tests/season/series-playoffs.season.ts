/**
 * Synced best-of-series postseasons' contests (test code), one test a league: the WNBA (seeds sent
 * in its standings), the NHL (seeds keyed in), MLB (byes for the top seeds) and the NBA (a
 * play-in before its first round, read by its own season type), each played by
 * `series-postseason.ts` from its fake vendor's world. See `season.season.ts` for what the suite
 * proves and `README.md` for how a run is built.
 */
import type { SeasonRun } from './run';
import { playSeriesPostseason, type SeriesPostseason } from './series-postseason';
import { MLB_DIALECT, NBA_DIALECT, NHL_DIALECT, WNBA_DIALECT } from './world/series-world';

/**
 * Each league's world: enough teams for every seat, and the opening night of each reference Season it has begun, as the vendor lists it.
 */
const LEAGUES: ReadonlyArray<readonly [string, SeriesPostseason]> = [
  ['WNBA', { dialect: WNBA_DIALECT, teamCount: 12, referenceOpeners: [[2025, '2025-05-16T23:00:00Z'], [2026, '2026-05-15T23:00:00Z']] }],
  ['NHL', { dialect: NHL_DIALECT, teamCount: 18, referenceOpeners: [[2025, '2025-10-07T23:00:00Z'], [2026, '2026-10-06T23:00:00Z']] }],
  ['MLB', { dialect: MLB_DIALECT, teamCount: 14, referenceOpeners: [[2025, '2025-03-27T17:00:00Z'], [2026, '2026-03-26T17:00:00Z']] }],
  ['NBA', { dialect: NBA_DIALECT, teamCount: 24, referenceOpeners: [[2025, '2025-10-21T23:30:00Z'], [2026, '2026-10-20T23:30:00Z']] }],
];

let run: SeasonRun | undefined;

afterEach(async () => {
  await run?.stop();
  run = undefined;
});

test.each(LEAGUES)('the %s\'s synced best-of-series postseason: its bracket, playoff survivor and random draw are set up, picked round by round, played and settled through the API', async (_league, spec) => {
  run = await playSeriesPostseason(spec);
});
