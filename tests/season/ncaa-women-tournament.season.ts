/**
 * A synced single-game tournament's contests (test code): the women's NCAA basketball tournament,
 * played by `ncaa-tournament.ts` from its fake vendor's world. One file a tournament league, so
 * each is its own job in the season workflow. See `season.season.ts` for what the suite proves and
 * `README.md` for how a run is built.
 */
import { NCAA_WOMEN, playNcaaTournament } from './ncaa-tournament';
import type { SeasonRun } from './run';

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('the women\'s NCAA tournament, a synced single-game tournament with play-ins and named regions, is seated, set up in two leagues with every contest it offers, picked round by round, played, settled, corrected and re-settled through the API', async () => {
  await playNcaaTournament(NCAA_WOMEN, (active) => { run = active; });
});
