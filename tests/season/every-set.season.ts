/**
 * Every committed test data set loads on a fresh site (test code, #3290): each set under
 * `packages/test-data-documents/sets` is sent as it is by the sender, on a freshly migrated
 * database with no other setup, as the QA load sends it. A set stating something its league does
 * not offer (a sync kind, seats no definition has), or a sender step a league's setup refuses,
 * stops the row naming the set. No finding is left open. What a set's documents then do is each
 * sport's own row's.
 *
 * A set of real events as played (one naming the PoolMaster provider) is left out. It is never
 * moved in time, so once its first event starts it can no longer load on a fresh site, and a site
 * holds one source per league, which here is that league's test-data sets.
 * `tests/functional/as-played-documents.functional.ts` loads an as-played set on its own.
 */
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readDocumentSet, sendDocumentSet, SendOutcome, SetProvider } from '@poolmaster/test-data-documents';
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
      const set = readDocumentSet(folder);
      if (set.provider !== SetProvider.TEST_DATA) continue;
      const rows = await sendDocumentSet(set, { client: started.admin, now: () => new Date(startedAt), firstStartAfterMs: SCHEDULE_AHEAD_MS });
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
