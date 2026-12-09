/**
 * A synced best-of-series postseason's contests (test code): the NBA (seeds keyed in, a play-in before its first round read by its own season type), played by
 * `series-postseason.ts` from its fake vendor's world. One file a series league, so each is its
 * own job in the season workflow. See `season.season.ts` for what the suite proves and `README.md`
 * for how a run is built.
 */
import type { SeasonRun } from './run';
import { playSeriesPostseason } from './series-postseason';
import { NBA_DIALECT } from './world/series-world';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('the NBA\'s synced best-of-series postseason: its bracket, playoff survivor, random draw, team rosters, Clutch Cards and Clutch Cup are set up in two leagues, picked round by round, played and settled through the API', async () => {
  // Enough teams for every seat, and the opening night of each reference Season it has begun, as the vendor lists it.
  run = await playSeriesPostseason({ dialect: NBA_DIALECT, teamCount: 24, referenceOpeners: [[2025, '2025-10-21T23:30:00Z'], [2026, '2026-10-20T23:30:00Z']], rosterSetups: ['nba-tiered-pick-3', 'nba-budget-pick-3'],
    clutchCards: { SEMIFINAL: 'nba-clutch-card-conference-finals', FINAL: 'nba-clutch-card-finals' },
  });
});
