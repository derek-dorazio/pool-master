/**
 * Loads a test data file (sport-data-file.ts) into a running PoolMaster as a root admin.
 *
 * Usage:
 *   POOLMASTER_SEED_BASE_URL=http://localhost:3000 \
 *   POOLMASTER_SEED_ADMIN_IDENTIFIER=poolmaster-admin \
 *   POOLMASTER_SEED_ADMIN_PASSWORD=... \
 *   npm run seed:golf -- [--file american-football-2026-nfl-playoffs-test.json] [--mode dry-run|apply] [--report report.md]
 *                        [--event "<event name>"] [--replace-field] [--all-test-data] [--with-participants]
 *                        [--events-per-league 2]
 *
 * Every file is test data (#1850), so every run first reads the site's environment from /version
 * and refuses anything that is not a local or QA test target. Real events and fields come from
 * the provider sync, never from a file.
 *
 * --file is a path inside this folder (default american-football-2026-nfl-playoffs-test.json). --mode defaults to dry-run,
 * which reads the site and reports what applying would change without writing anything.
 * --report also writes the run's markdown report to that path.
 *
 * --event names the event a test slate fills; only a slate takes it, and a
 * slate needs it. --replace-field removes field rows the slate does not list instead of
 * withdrawing them.
 *
 * --all-test-data loads every test data file in this folder (not the test slates) in one run,
 * in place of --file; a file that fails is reported and the rest still load. --with-participants
 * also loads each test data file's test players, leagues, contests and entries
 * (test-participants.ts). Every run is re-entrant, so running again after a failure fills in
 * what is missing.
 *
 * A test seed (a test data file that is not a slate) loads only a few events of each sport
 * league, named "Test- ...", with dates rolled from the run: --events-per-league of them
 * (default 2), and only for a league with no test event still to start. Running it again
 * later loads the next ones (selectTestSeedEvents in seed-golf.ts, #1524).
 *
 * A test seed's results go in as its games are played (#1720): a load enters only the games whose
 * kickoff has passed, so the rest stay open for picks and squares. Each later run first catches up
 * the test events earlier runs loaded (catchUpTestEvents in seed-golf.ts): it enters the results of
 * the games played since, moves an event that has started to In Progress, and moves one with every
 * result in (a match event) or past its end (any other) to Completed, which settles its contests.
 *
 * The base URL is the site root that serves /api/v1 (the API itself locally, the site on QA).
 * QA runs this through the "Load test data" workflow, never on deploy.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createClient, createConfig, getVersion, loginUser, type Client } from '@poolmaster/contract/sdk';
import { fetchWaitingOutRateLimit } from '@poolmaster/test-data-documents';
import { formatLoadReport, LoadAction, LoadMode, type LoadRow, LoadSubject, withoutRepeatedRows } from './load-report';
import { catchUpTestEvents, loadSportData, selectTestSeedEventsOnSite } from './seed-golf';
import { errorMessage } from '../../src/core/error-message';
import { isTestSlate, parseSportDataFile, type SportDataFile } from './sport-data-file';
import { loadTestParticipants, refuseUnlessTestTarget } from './test-participants';

// Access tokens last 15 minutes; sign in again well before that.
const SIGN_IN_AGAIN_AFTER_MS = 10 * 60 * 1000;

// Named, not `string`, so each read is a variable declared in types/process-env.d.ts.
type SeedEnvName =
  | 'POOLMASTER_SEED_BASE_URL'
  | 'POOLMASTER_SEED_ADMIN_IDENTIFIER'
  | 'POOLMASTER_SEED_ADMIN_PASSWORD';

function requireEnv(name: SeedEnvName): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is required.`);
    process.exit(1);
  }
  return value;
}

/** Signs in and returns a client that sends the session's access token. */
async function signIn(baseUrl: string, identifier: string, password: string): Promise<{ client: Client; isRootAdmin: boolean }> {
  const login = await loginUser({ client: createClient(createConfig({ baseUrl, throwOnError: true })), body: { identifier, password } })
    .catch((error: unknown) => {
      throw new Error(`Sign-in as ${identifier} failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`);
    });
  const { accessToken } = login.data.tokens;
  // A 429 from the request limit waits and sends again (#3227).
  const client = createClient(createConfig({ baseUrl, fetch: fetchWaitingOutRateLimit(), throwOnError: true }));
  client.interceptors.request.use((request: Request) => {
    request.headers.set('Authorization', `Bearer ${accessToken}`);
    return request;
  });
  return { client, isRootAdmin: login.data.user.isRootAdmin };
}

/** The site's environment, from its public /version. */
async function siteEnvironment(baseUrl: string): Promise<string> {
  const version = await getVersion({ client: createClient(createConfig({ baseUrl, throwOnError: true })) })
    .catch((error: unknown) => {
      throw new Error(`Reading ${baseUrl}/api/v1/version failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`);
    });
  return version.data.environment;
}

/** Every data file in the folder (test slates sit in their own folder, so none is listed), by name. */
function allDataFiles(dataDir: string): string[] {
  return readdirSync(dataDir).filter((name) => name.endsWith('.json')).sort();
}

async function main(): Promise<void> {
  const baseUrl = requireEnv('POOLMASTER_SEED_BASE_URL').replace(/\/$/, '');
  const identifier = requireEnv('POOLMASTER_SEED_ADMIN_IDENTIFIER');
  const password = requireEnv('POOLMASTER_SEED_ADMIN_PASSWORD');
  const { values } = parseArgs({
    options: {
      file: { type: 'string' },
      mode: { type: 'string', default: 'dry-run' },
      report: { type: 'string' },
      event: { type: 'string' },
      'replace-field': { type: 'boolean', default: false },
      'all-test-data': { type: 'boolean', default: false },
      'with-participants': { type: 'boolean', default: false },
      'events-per-league': { type: 'string', default: '2' },
    },
  });
  const mode = values.mode === 'apply' ? LoadMode.APPLY : values.mode === 'dry-run' ? LoadMode.DRY_RUN : null;
  if (mode === null) throw new Error(`--mode is ${values.mode}; use dry-run or apply.`);
  const eventsPerLeague = Number(values['events-per-league']);
  if (!Number.isInteger(eventsPerLeague) || eventsPerLeague < 1) throw new Error(`--events-per-league is ${values['events-per-league']}; give a whole number of 1 or more.`);
  const allTestData = values['all-test-data'];
  const withParticipants = values['with-participants'];
  if (allTestData && (values.file !== undefined || values.event !== undefined || values['replace-field'])) {
    throw new Error('--all-test-data loads every test data file; it takes no --file, --event or --replace-field.');
  }
  refuseUnlessTestTarget(await siteEnvironment(baseUrl), 'Loading test data');

  const dataDir = dirname(fileURLToPath(import.meta.url));
  const names = allTestData ? allDataFiles(dataDir) : [values.file ?? 'american-football-2026-nfl-playoffs-test.json'];
  /** The file to load, or null for a test slate, which a load-every-test-file run passes over. */
  const readFile = (name: string): SportDataFile | null => {
    const path = resolve(dataDir, name);
    const inside = relative(dataDir, path);
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`--file ${name} is outside ${dataDir}.`);
    const file = parseSportDataFile(JSON.parse(readFileSync(path, 'utf8')) as unknown);
    if (allTestData && isTestSlate(file)) return null;
    if (withParticipants && isTestSlate(file)) throw new Error(`--with-participants goes with a test seed, and ${name} is a test slate.`);
    return file;
  };

  let signedIn: { client: Client; at: number } | null = null;
  const getClient = async (): Promise<Client> => {
    if (signedIn && Date.now() - signedIn.at < SIGN_IN_AGAIN_AFTER_MS) return signedIn.client;
    const admin = await signIn(baseUrl, identifier, password);
    if (!admin.isRootAdmin) throw new Error(`${identifier} is not a root admin.`);
    signedIn = { client: admin.client, at: Date.now() };
    return admin.client;
  };
  const signInPlayer = async (player: string, playerPassword: string): Promise<Client> => (await signIn(baseUrl, player, playerPassword)).client;

  const reports: string[] = [];
  const failed: string[] = [];
  for (const name of names) {
    try {
      // Read inside the try, so a malformed file in a load-every-test-file run is listed as failed.
      const file = readFile(name);
      if (file === null) continue;
      console.log(`${mode === LoadMode.APPLY ? 'Loading' : 'Dry run of'} ${name} into ${baseUrl}.`);
      const log = (line: string): void => console.log(line);
      const participants = { getClient, signIn: signInPlayer, mode, log };
      let rows: LoadRow[];
      if (!isTestSlate(file)) {
        // A test seed: a few "Test-" events per sport league, each loaded with its own rolled dates.
        const now = new Date();
        // First the events earlier runs loaded: the games played since, and In Progress or Completed (#1720).
        rows = await catchUpTestEvents(file, { getClient, now, mode, log });
        const selection = await selectTestSeedEventsOnSite(file, getClient, eventsPerLeague, now);
        for (const league of selection.waiting) {
          rows.push({ sportLeague: league.name, subject: LoadSubject.EVENT, action: LoadAction.SKIP, name: 'Next test events', detail: 'a test event of this league has not started yet' });
          log(`${league.name}: a test event has not started yet, so no new ones.`);
          // Its test pool still gets built, or finished, on the event to come: an earlier run may
          // have stopped before it (#2696).
          if (withParticipants) rows.push(...await loadTestParticipants(league.file, participants));
        }
        for (const league of selection.leagues) {
          for (const event of league.events) {
            rows.push(...await loadSportData(event.file, { getClient, now, mode, log, offsetDays: event.offsetDays, release: event.release }));
          }
          if (withParticipants) rows.push(...await loadTestParticipants(league.file, participants));
        }
        rows = withoutRepeatedRows(rows);
      } else {
        rows = await loadSportData(file, {
          getClient,
          now: new Date(),
          mode,
          log,
          ...(values.event ? { event: values.event } : {}),
          replaceField: values['replace-field'],
        });
        if (withParticipants) rows.push(...await loadTestParticipants(file, participants));
      }
      const report = formatLoadReport(file, mode, rows);
      console.log(report);
      reports.push(allTestData ? `## ${name}\n\n${report}` : report);
    } catch (error: unknown) {
      // One file's failure stops only that file when loading them all; a rerun fills it in.
      if (!allTestData) throw error;
      const reason = errorMessage(error);
      console.error(`${name} failed: ${reason}`);
      failed.push(name);
      reports.push(`## ${name}\n\n### Load test data failed\n\n\`\`\`\n${reason}\n\`\`\`\n`);
    }
  }
  if (values.report) writeFileSync(values.report, reports.join('\n'));
  if (failed.length > 0) throw new Error(`${failed.length} file${failed.length === 1 ? '' : 's'} failed: ${failed.join(', ')}. Run again to fill in the rest.`);
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
