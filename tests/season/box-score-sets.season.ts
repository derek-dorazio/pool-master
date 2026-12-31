/**
 * The committed sets' box scores (test code, #2031, #3290 slice H, #3291): a set that carries
 * BOX_SCORES documents is sent to a fresh site as the QA load sends it and played to its last
 * document, and each of its Games then holds exactly the lines its documents state, every player
 * the participant of the id the set's roster gives them. The sets here are the ones no other row
 * plays; a row that plays its set to the end makes the same check with `loadedBoxScoreLines`.
 * Each postseason also runs a tiered, a budget and a random draw contest from its league's setups
 * (`roster-journeys.ts`), set up before the set plays and settled by it.
 */
import { getEvent, releaseEvent } from '@poolmaster/contract/sdk';
import { Sport } from '@poolmaster/shared/domain';
import { fieldTierCounts, loadCommittedSet, loadedBoxScoreLines, openFindingsLeft, playCommittedSet, statedBoxScoreLines } from './committed-set';
import { must } from './harness';
import { ROSTER_CONTEST_TYPES, rosterJourneysOn, type RosterJourneys } from './roster-journeys';
import { SeasonRun } from './run';

const LIMIT_MS = 15 * 60 * 1000;

let run: SeasonRun | undefined;
/** Each set's roster contests, by its name below. */
const rosters = new Map<string, RosterJourneys>();

beforeAll(async () => {
  run = await SeasonRun.start([], () => ({}));
}, LIMIT_MS);

afterAll(async () => {
  await run?.stop();
});

const SETS = [
  ['MLB postseason', 'baseball-2026-mlb-postseason/mlb', Sport.BASEBALL, [[1, 4], [2, 4], [3, 4]]],
  ['NHL playoffs', 'hockey-2026-nhl-playoffs/nhl', Sport.HOCKEY, [[1, 4], [2, 4], [3, 8]]],
] as const;

test.each(SETS)('the played %s set: every Game holds the box score lines its documents state, each on the participant of its id, and its teams tiered four or more to a tier by seed', async (name, folder, sport, tierCounts) => {
  if (run === undefined) throw new Error('The site did not start');
  const a = run.admin;
  const { committed, sportLeagueId, eventIds } = await loadCommittedSet(a, folder);
  for (const eventId of eventIds) await must(releaseEvent({ client: a, path: { eventId } }), 'Release the event');
  const stated = statedBoxScoreLines(committed);
  expect(stated.length).toBeGreaterThan(0);
  expect(await loadedBoxScoreLines(sportLeagueId)).toEqual([]);
  const [eventId] = eventIds;
  expect(await fieldTierCounts(eventId)).toEqual(tierCounts);
  rosters.set(name, await rosterJourneysOn(run, sport, sportLeagueId, eventId, name));

  await playCommittedSet(a, committed);
  expect(await openFindingsLeft(a)).toEqual([]);
  for (const eventId of eventIds) expect((await must(getEvent({ client: a, path: { eventId } }), 'Read the event')).event.status).toBe('COMPLETED');
  expect(await loadedBoxScoreLines(sportLeagueId)).toEqual(stated);
}, LIMIT_MS);

test.each(SETS.flatMap(([name,, sport]) => ROSTER_CONTEST_TYPES.map((contestType) => [sport, contestType, name] as const)))(
  '%s, %s: a contest from the league preset enters two teams, settles when the event completes and ranks them by the sum of each one\'s best counting picks (%s)',
  async (_sport, contestType, name) => {
    const journeys = rosters.get(name);
    if (journeys === undefined) throw new Error(`The ${name} set did not play`);
    await journeys.expectSettled(contestType);
  },
);

test('the fake vendor was never asked for anything', () => {
  expect([run?.vendor.unscripted, run?.vendor.violations, run?.vendor.failures]).toEqual([[], [], []]);
});
