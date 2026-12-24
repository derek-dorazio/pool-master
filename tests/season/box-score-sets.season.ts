/**
 * The committed sets' box scores (test code, #2031, #3290 slice H, #3291): a set that carries
 * BOX_SCORES documents is sent to a fresh site as the QA load sends it and played to its last
 * document, and each of its Games then holds exactly the lines its documents state, every player
 * the participant of the id the set's roster gives them. The sets here are the ones no other row
 * plays; a row that plays its set to the end makes the same check with `loadedBoxScoreLines`.
 */
import { getEvent, releaseEvent } from '@poolmaster/contract/sdk';
import { loadCommittedSet, loadedBoxScoreLines, openFindingsLeft, playCommittedSet, statedBoxScoreLines } from './committed-set';
import { must } from './harness';
import { SeasonRun } from './run';

const LIMIT_MS = 15 * 60 * 1000;

let run: SeasonRun | undefined;

beforeAll(async () => {
  run = await SeasonRun.start([], () => ({}));
}, LIMIT_MS);

afterAll(async () => {
  await run?.stop();
});

test.each([
  ['MLB postseason', 'baseball-2026-mlb-postseason/mlb'],
  ['NHL playoffs', 'hockey-2026-nhl-playoffs/nhl'],
])('the played %s set: every Game holds the box score lines its documents state, each on the participant of its id', async (_name, folder) => {
  if (run === undefined) throw new Error('The site did not start');
  const a = run.admin;
  const { committed, sportLeagueId, eventIds } = await loadCommittedSet(a, folder);
  for (const eventId of eventIds) await must(releaseEvent({ client: a, path: { eventId } }), 'Release the event');
  const stated = statedBoxScoreLines(committed);
  expect(stated.length).toBeGreaterThan(0);
  expect(await loadedBoxScoreLines(sportLeagueId)).toEqual([]);

  await playCommittedSet(a, committed, new Date(Date.now() - 60_000));
  expect(await openFindingsLeft(a)).toEqual([]);
  for (const eventId of eventIds) expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the event')).event.status).toBe('COMPLETED');
  expect(await loadedBoxScoreLines(sportLeagueId)).toEqual(stated);
}, LIMIT_MS);

test('the fake vendor was never asked for anything', () => {
  expect([run?.vendor.unscripted, run?.vendor.violations, run?.vendor.failures]).toEqual([[], [], []]);
});
