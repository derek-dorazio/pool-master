/**
 * A synced best-of-series postseason's contests (test code): the NHL (seeds keyed in by the root admin), played by
 * `series-postseason.ts` from its fake vendor's world. One file a series league, so each is its
 * own job in the season workflow. See `season.season.ts` for what the suite proves and `README.md`
 * for how a run is built.
 */
import type { SeasonRun } from './run';
import { playSeriesPostseason } from './series-postseason';
import { NHL_DIALECT } from './world/series-world';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('the NHL\'s synced best-of-series postseason: its bracket, playoff survivor, random draw, team rosters, Clutch Cards and Clutch Cup are set up in two leagues, picked round by round, played and settled through the API', async () => {
  // Enough teams for every seat, and the opening night of each reference Season it has begun, as the vendor lists it.
  run = await playSeriesPostseason({ dialect: NHL_DIALECT, teamCount: 18, referenceOpeners: [[2025, '2025-10-07T23:00:00Z'], [2026, '2026-10-06T23:00:00Z']], rosterSetups: ['nhl-tiered-pick-3', 'nhl-budget-pick-3'],
    clutchCards: { SEMIFINAL: 'nhl-clutch-card-conference-finals', FINAL: 'nhl-clutch-card-stanley-cup-final' },
  });
});
