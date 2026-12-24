/**
 * Load test data (#3290): sends committed document sets to a running PoolMaster through its API,
 * signed in as a root admin. It is the "Load test data" workflow's step and the local command;
 * docs/PROVIDER-DOCUMENT-LOADING.md *Loading the committed sets* says how to run it.
 *
 *   POOLMASTER_SEED_BASE_URL=http://localhost:3000 \
 *   POOLMASTER_SEED_ADMIN_IDENTIFIER=poolmaster-admin \
 *   POOLMASTER_SEED_ADMIN_PASSWORD=... \
 *   npm run test-data:send -- --set golf-2026 [--set <another>] [--first-start-in-days 3] [--release] [--check] [--report report.md]
 *
 * `--set` is a folder under packages/test-data-documents/sets: a set, or a folder of sets (`.` is
 * every set, refused while two sets name one sport league). `--check` reads and checks the chosen sets against the contract and sends nothing.
 * `--release` releases each event for contests once its field is in, as a root admin's Release does;
 * without it the events stay drafts for a root admin to release by hand.
 * The site decides whether it takes test data: the test data provider's set-up route refuses where
 * test data is not allowed, and the run stops on that answer before it writes anything.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createClient, createConfig, loginUser, type Client } from '@poolmaster/contract/sdk';
import { fetchWaitingOutRateLimit } from './rate-limited-fetch';
import { readDocumentSet } from './read-set';
import { checkReportOf, refuseTwoSetsOfOneLeague, reportOf, setFoldersAt, type ChosenSet, type SetResult } from './send-sets';
import { sendDocumentSet } from './sender';

const SETS_FOLDER = join(__dirname, '..', 'sets');
const DAY_MS = 24 * 60 * 60 * 1000;

function requireEnv(name: 'POOLMASTER_SEED_BASE_URL' | 'POOLMASTER_SEED_ADMIN_IDENTIFIER' | 'POOLMASTER_SEED_ADMIN_PASSWORD'): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is required.`);
  return value;
}

/** Signs in and answers a client that sends the session's access token, waiting out the request limit. */
async function signIn(baseUrl: string, identifier: string, password: string): Promise<Client> {
  const login = await loginUser({ client: createClient(createConfig({ baseUrl, throwOnError: true })), body: { identifier, password } })
    .catch((error: unknown) => {
      throw new Error(`Sign-in as ${identifier} failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`);
    });
  if (!login.data.user.isRootAdmin) throw new Error(`${identifier} is not a root admin; loading test data needs one.`);
  const { accessToken } = login.data.tokens;
  const client = createClient(createConfig({ baseUrl, fetch: fetchWaitingOutRateLimit() }));
  client.interceptors.request.use((request: Request) => {
    request.headers.set('Authorization', `Bearer ${accessToken}`);
    return request;
  });
  return client;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', multiple: true, default: [] },
      'first-start-in-days': { type: 'string', default: '3' },
      check: { type: 'boolean', default: false },
      release: { type: 'boolean', default: false },
      report: { type: 'string' },
    },
  });
  if (values.set.length === 0) throw new Error('Name at least one --set: a folder under packages/test-data-documents/sets, or . for every set.');
  const firstStartInDays = Number(values['first-start-in-days']);
  if (!Number.isFinite(firstStartInDays) || firstStartInDays < 0) throw new Error(`--first-start-in-days is ${values['first-start-in-days']}; give a number of days, 0 or more.`);
  const paths = [...new Set(values.set.flatMap((path) => setFoldersAt(SETS_FOLDER, path)))];
  // Every chosen set is read, and checked against the contract, before anything is sent.
  const chosen: ChosenSet[] = paths.map((path) => ({ path, set: readDocumentSet(join(SETS_FOLDER, path)) }));
  refuseTwoSetsOfOneLeague(chosen);
  const write = (report: string) => {
    console.log(report);
    if (values.report !== undefined) writeFileSync(values.report, `${report}\n`);
  };
  if (values.check) {
    write(checkReportOf(chosen));
    return 0;
  }

  const baseUrl = requireEnv('POOLMASTER_SEED_BASE_URL').replace(/\/$/, '');
  const client = await signIn(baseUrl, requireEnv('POOLMASTER_SEED_ADMIN_IDENTIFIER'), requireEnv('POOLMASTER_SEED_ADMIN_PASSWORD'));
  const results: SetResult[] = [];
  for (const { path, set } of chosen) {
    console.log(`Sending ${path} to ${baseUrl}.`);
    try {
      results.push({ path, rows: await sendDocumentSet(set, { client, now: () => new Date(), firstStartAfterMs: firstStartInDays * DAY_MS, release: values.release }) });
    } catch (error) {
      // One set that stops leaves the others to run; the run fails at the end.
      results.push({ path, failed: error instanceof Error ? error.message : String(error) });
    }
  }
  write(reportOf(`Load test data into ${baseUrl}`, results));
  return results.some((result) => 'failed' in result) ? 1 : 0;
}

main().then(
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
