/**
 * Switched-on leagues' committed sets that no sport's own row plays to its end (test code, #3864):
 * each set this file declares in `rows.ts` is sent on a fresh site of its own, as the QA load sends
 * it, every event it makes is released by the root admin, as every test event is (#3290), and the
 * set is played through its last due moment. `playCommittedSet` then checks every event of the
 * league is final and no finding of it is open. The declaration drives the play: a set listed here
 * is played here, and nothing else is. What the set's documents mean for contests is each sport's
 * own row's.
 */
import path from 'node:path';
import { releaseEvent } from '@poolmaster/contract/sdk';
import { dueMomentsOf, loadCommittedSet, playCommittedSet } from './committed-set';
import { must } from './harness';
import { ROWS } from './rows';
import { SeasonRun } from './run';

const DECLARED = Object.hasOwn(ROWS, path.basename(__filename)) ? (ROWS[path.basename(__filename)].sets ?? []) : [];

let run: SeasonRun | undefined;

afterEach(async () => {
  await run?.stop();
  run = undefined;
});

test.each(DECLARED.map((set) => [set.folder] as const))('the committed %s set, loaded and released on a fresh site, plays to its last due moment with every event final and no finding open', async (folder) => {
  run = await SeasonRun.start([], () => ({}));
  const { admin } = run;
  const { committed, eventIds } = await loadCommittedSet(admin, folder);
  expect(eventIds.length).toBeGreaterThan(0);
  for (const eventId of eventIds) await must(releaseEvent({ client: admin, path: { eventId } }), `Release ${folder}'s event ${eventId}`);
  await playCommittedSet(admin, committed, dueMomentsOf(committed).slice(-1));
});
