/**
 * Roster contests on a played tennis draw (test code, #748, #3290 slice D2): the committed 2026 US
 * Open men's draw is sent to a fresh site as the QA load sends it and released, a tiered, a budget
 * and a random draw contest from the ATP's setups are entered and picked by two teams
 * (`roster-journeys.ts`), and the draw is then played to its last document in one send. Each
 * contest settles and ranks its two entries by the sum of each one's best counting picks. The
 * draw's own load and results are checked in `tennis-us-open.functional.ts`.
 */
import { releaseEvent } from '@poolmaster/contract/sdk';
import { Sport } from '@poolmaster/shared/domain';
import { dueMomentsOf, loadCommittedSet, playCommittedSet } from './committed-set';
import { must } from './harness';
import { ROSTER_CONTEST_TYPES, rosterJourneysOn, type RosterJourneys } from './roster-journeys';
import { SeasonRun } from './run';

const LIMIT_MS = 15 * 60 * 1000;

let run: SeasonRun | undefined;
let rosters: RosterJourneys | undefined;

beforeAll(async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const a = started.admin;
  const { committed, sportLeagueId, eventIds } = await loadCommittedSet(a, 'tennis-2026-us-open/atp');
  for (const eventId of eventIds) await must(releaseEvent({ client: a, path: { eventId } }), 'Release the draw');
  const [eventId] = eventIds;
  rosters = await rosterJourneysOn(started, Sport.TENNIS, sportLeagueId, eventId, 'US Open ATP');
  // The whole draw in one send, from its latest document.
  await playCommittedSet(a, committed, dueMomentsOf(committed).slice(-1));
}, LIMIT_MS);

afterAll(async () => {
  await run?.stop();
});

test.each(ROSTER_CONTEST_TYPES.map((contestType) => [Sport.TENNIS, contestType] as const))(
  '%s, %s: a contest from the league preset enters two teams, settles when the event completes and ranks them by the sum of each one\'s best counting picks',
  async (_sport, contestType) => {
    if (rosters === undefined) throw new Error('The draw did not play');
    await rosters.expectSettled(contestType);
  },
);

test('the fake vendor was never asked for anything', () => {
  expect([run?.vendor.unscripted, run?.vendor.violations, run?.vendor.failures]).toEqual([[], [], []]);
});
