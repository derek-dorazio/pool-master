/**
 * A synced best-of-series postseason's contests (test code): the WNBA (seeds sent in its standings), played by
 * `series-postseason.ts` from its fake vendor's world. One file a series league, so each is its
 * own job in the season workflow. See `season.season.ts` for what the suite proves and `README.md`
 * for how a run is built.
 */
import type { SeasonRun } from './run';
import { playSeriesPostseason } from './series-postseason';
import { WNBA_DIALECT } from './world/series-world';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('the WNBA\'s synced best-of-series postseason: its bracket, playoff survivor, random draw, Clutch Cards and Clutch Cup are set up in two leagues, picked round by round, played and settled through the API', async () => {
  // Enough teams for every seat, and the opening night of each reference Season it has begun, as the vendor lists it.
  run = await playSeriesPostseason({ dialect: WNBA_DIALECT, teamCount: 12, referenceOpeners: [[2025, '2025-05-16T23:00:00Z'], [2026, '2026-05-15T23:00:00Z']], rosterSetups: [],
    clutchCards: { SEMIFINAL: 'wnba-clutch-card-semifinals', FINAL: 'wnba-clutch-card-finals' },
  });
});
