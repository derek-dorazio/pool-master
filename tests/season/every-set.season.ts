/**
 * Every committed test data set loads on a fresh site (test code, #3290): each set under
 * `packages/test-data-documents/sets` is sent as it is by the sender, on a freshly migrated
 * database with no other setup, as the QA load sends it. A set stating something its league does
 * not offer (a sync kind, seats no definition has), or a sender step a league's setup refuses,
 * stops the row naming the set. No finding is left open. Then every switched-on league's sets play
 * to their end on that site (#3864): each set sent as played through its last due moment, after
 * which every event of every switched-on league is final and still no finding is open. What a
 * set's documents do along the way (seeds, picks, standings) is each sport's own row's.
 */
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { SportEventStatus } from '@poolmaster/contract';
import { readDocumentSet, sendDocumentSet, SendOutcome } from '@poolmaster/test-data-documents';
import { listEvents, listSportLeagues } from '@poolmaster/contract/sdk';
import { dueMomentsOf, openFindingsLeft, playCommittedSet } from './committed-set';
import { must } from './harness';
import { openFindings, SCHEDULE_AHEAD_MS } from './journey';
import { SeasonRun } from './run';

const SETS = join(__dirname, '..', '..', 'packages', 'test-data-documents', 'sets');

/** Each committed set's folder: a folder of a set family that holds a manifest. */
const FOLDERS = readdirSync(SETS).flatMap((family) => readdirSync(join(SETS, family)).map((league) => join(SETS, family, league))).filter((folder) => existsSync(join(folder, 'manifest.json'))).sort();

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('every committed test data set loads through the sender on a fresh site: each document is loaded or not yet due, and no finding is left open', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const startedAt = Date.now();
  const refused: string[] = [];
  const notLoaded: string[] = [];

  for (const folder of FOLDERS) {
    const name = folder.slice(SETS.length + 1);
    try {
      const rows = await sendDocumentSet(readDocumentSet(folder), { client: started.admin, now: () => new Date(startedAt), firstStartAfterMs: SCHEDULE_AHEAD_MS });
      for (const row of rows) if (row.outcome !== SendOutcome.LOADED && row.outcome !== SendOutcome.NOT_DUE) notLoaded.push(`${name}: ${row.kind} ${row.outcome}`);
    } catch (error) {
      refused.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  expect({ refused, notLoaded }).toEqual({ refused: [], notLoaded: [] });
  expect((await openFindings(started.admin)).map((finding) => `${finding.kind} ${finding.sportLeague.name}`)).toEqual([]);
  // Nothing was read from a vendor: every fact came in as a document.
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
});

test('every switched-on league\'s committed sets play to their end: every event of every switched-on league is final, and no finding is left open', async () => {
  if (run === undefined) throw new Error('The sets did not load');
  const { admin } = run;
  const active = (await must(listSportLeagues({ client: admin }), 'List the sport leagues')).sportLeagues.filter((league) => league.isActive);
  const refused: string[] = [];
  for (const folder of FOLDERS) {
    const committed = readDocumentSet(folder);
    if (!active.some((league) => league.urlSegment === committed.manifest.sportLeagueUrlSegment)) continue;
    try {
      await playCommittedSet(admin, committed, dueMomentsOf(committed).slice(-1));
    } catch (error) {
      refused.push(`${folder.slice(SETS.length + 1)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const unfinished: string[] = [];
  for (const league of active) {
    const { events } = await must(listEvents({ client: admin, query: { sportLeagueId: league.id } }), `List ${league.name}'s events`);
    unfinished.push(...events.filter((event) => event.status !== SportEventStatus.COMPLETED).map((event) => `${league.name} ${event.name ?? event.id} ${event.status}`));
  }
  expect({ refused, unfinished }).toEqual({ refused: [], unfinished: [] });
  expect(await openFindingsLeft(admin)).toEqual([]);
});
