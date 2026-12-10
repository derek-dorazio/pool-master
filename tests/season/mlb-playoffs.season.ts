/**
 * A synced best-of-series postseason's contests (test code): MLB (seeds keyed in, the top seeds on byes), played by
 * `series-postseason.ts` from its fake vendor's world. One file a series league, so each is its
 * own job in the season workflow. See `season.season.ts` for what the suite proves and `README.md`
 * for how a run is built.
 */
import type { SeasonRun } from './run';
import { playSeriesPostseason } from './series-postseason';
import { MLB_DIALECT } from './world/series-world';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('the MLB\'s synced best-of-series postseason: its bracket, playoff survivor, random draw, team rosters, Clutch Cards and Clutch Cup are set up in two leagues, picked round by round, played and settled through the API', async () => {
  // Enough teams for every seat, and the opening night of each reference Season it has begun, as the vendor lists it.
  run = await playSeriesPostseason({ dialect: MLB_DIALECT, teamCount: 14, referenceOpeners: [[2025, '2025-03-27T17:00:00Z'], [2026, '2026-03-26T17:00:00Z']], rosterSetups: ['mlb-tiered-pick-3', 'mlb-budget-pick-3'],
    clutchCards: { SEMIFINAL: 'mlb-clutch-card-lcs', FINAL: 'mlb-clutch-card-world-series' },
  });
});
