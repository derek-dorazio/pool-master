/**
 * The season suite's harness (test code): a fresh database, the season server child, the fake
 * BALLDONTLIE it reads over https, the mail the app sends, and SDK clients. Everything a journey
 * does goes through the generated SDK; the only other ways in are the sweeps `sweeps.ts` runs while
 * the server is stopped, and `moveSeasonToNow`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient, createConfig, listActivity, loginUser, type Client, type CreateContestData } from '@poolmaster/contract/sdk';
import { noteCreatedContest } from './declared-setups';
import { PrismaClient } from '@prisma/client';
import { startSmtpSinkServer, type CapturedMail, type SmtpSinkServer } from '../support/smtp-sink';
import { z } from 'zod';
import { fetchWaitingOutRateLimit } from '@poolmaster/test-data-documents';
import { automaticResettlesDueNow } from '../support/automatic-resettle';
import { LOG_LEVELS, unitDurations } from './unit-durations';

const ROOT = path.resolve(__dirname, '..', '..');
const CORE_API = path.join(ROOT, 'packages', 'core-api');

/** The suite's own database: emptied and migrated at the start of every run. */
export const SEASON_DATABASE_URL = process.env['SEASON_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5432/poolmaster_season_test';

/** The root admin the server makes when it starts on the empty database, as a rebuilt QA's API does (#3293). */
export const ROOT_ADMIN = { email: 'season-admin@season.test', username: 'season-admin', password: 'season-admin-password' };

/** The key the fake vendor takes; the adapter sends it as BALLDONTLIE_API_KEY. */
export const FAKE_VENDOR_API_KEY = 'season-suite-key';

const SERVER_START_BUDGET_MS = 120_000;

function run(command: string, args: string[], env: NodeJS.ProcessEnv, input?: string): void {
  const result = spawnSync(command, args, { cwd: CORE_API, env: { ...process.env, ...env }, input, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${String(result.status)}):\n${result.stdout}\n${result.stderr}`);
}

/**
 * Empties the suite's database and applies every migration, exactly what a new environment gets:
 * the baseline schema and its reference data. The server makes the root admin when it starts.
 */
export function freshDatabase(): void {
  const url = new URL(SEASON_DATABASE_URL);
  const name = url.pathname.replace(/^\//, '');
  if (!name.endsWith('_test') || !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error(`The season suite only empties a local *_test database, not ${name} on ${url.hostname}`);
  }
  const server = new URL(SEASON_DATABASE_URL);
  server.pathname = '/postgres';
  // A database that is already there is emptied below.
  spawnSync('npx', ['prisma', 'db', 'execute', '--stdin', '--url', server.href], { cwd: CORE_API, input: `CREATE DATABASE ${name};`, encoding: 'utf8' });
  run('npx', ['prisma', 'db', 'execute', '--stdin', '--schema', 'prisma/schema.prisma'], { DATABASE_URL: SEASON_DATABASE_URL }, 'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  run('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], { DATABASE_URL: SEASON_DATABASE_URL });
}

/** A self-signed certificate for 127.0.0.1, which the fake vendor serves and the server child trusts. */
export interface TestCertificate { key: string; cert: string; certPath: string }

export function makeCertificate(): TestCertificate {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'season-tls-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', keyPath, '-out', certPath], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`openssl failed: ${result.stderr}`);
  return { key: fs.readFileSync(keyPath, 'utf8'), cert: fs.readFileSync(certPath, 'utf8'), certPath };
}

export interface SeasonServer {
  baseUrl: string;
  stop(): Promise<void>;
}

/**
 * Starts the season server child. Without `apiKey` the BALLDONTLIE adapter is not built, so
 * nothing calls a vendor: the first boot, before the Provider row points at the fake.
 */
export async function startSeasonServer(options: { apiKey?: string; certPath: string; smtpPort: number; port?: number }): Promise<SeasonServer> {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'season-server-')), 'state.json');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: SEASON_DATABASE_URL,
    SEASON_SERVER_STATE_FILE: stateFile,
    NODE_EXTRA_CA_CERTS: options.certPath,
    JWT_SECRET: 'season-suite-jwt-secret-for-every-run',
    FIRST_ROOT_ADMIN_EMAIL: ROOT_ADMIN.email,
    FIRST_ROOT_ADMIN_USERNAME: ROOT_ADMIN.username,
    FIRST_ROOT_ADMIN_PASSWORD: ROOT_ADMIN.password,
    POOLMASTER_ENVIRONMENT: 'test',
    POOLMASTER_DISABLE_AUTO_START: 'true',
    // Jobs a sweep queues from the test process wake no runner: the poll finds them.
    SYSTEM_CONFIG_CHECK_EVERY_QUEUE_MS: '500',
    OPENAPI_EXPORT: 'false',
    // Info, so the unit durations are read (#3071); only lines at `SEASON_LOG_LEVEL` are shown.
    LOG_LEVEL: 'info',
    APP_BASE_URL: 'http://app.season.test',
    EMAIL_PROVIDER: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(options.smtpPort),
    SEASON_SERVER_PORT: String(options.port ?? 0),
    SMTP_SECURE: 'false',
    SMTP_FROM: 'noreply@season.test',
    // Every seeded member signs in from one address; no limit may exceed the one before it (#4468).
    SYSTEM_CONFIG_REQUEST_LIMITS_MACHINE_PER_MINUTE: '10000',
    SYSTEM_CONFIG_REQUEST_LIMITS_OPEN_PER_MINUTE: '10000',
    SYSTEM_CONFIG_REQUEST_LIMITS_MEMBER_PER_MINUTE: '10000',
    SYSTEM_CONFIG_REQUEST_LIMITS_GUARDED_PER_MINUTE: '10000',
    SYSTEM_CONFIG_REQUEST_LIMITS_PER_ADDRESS_PER_MINUTE: '10000',
    SYSTEM_CONFIG_REQUEST_LIMITS_SENSITIVE_PER_MINUTE: '10000',
    TS_NODE_PROJECT: path.join(ROOT, 'tests', 'tsconfig.json'),
  };
  delete env['BALLDONTLIE_API_KEY'];
  if (options.apiKey !== undefined) env['BALLDONTLIE_API_KEY'] = options.apiKey;
  const child: ChildProcess = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', path.join(__dirname, 'server.ts')], { cwd: ROOT, env, stdio: ['inherit', 'pipe', 'inherit'] });
  const shownFrom = LOG_LEVELS.get(process.env['SEASON_LOG_LEVEL'] ?? 'warn') ?? 40;
  if (child.stdout) {
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      unitDurations.record(line);
      // The app writes its level by name ("level":"INFO").
      const level = /^\{"level":"(\w+)"/.exec(line)?.[1];
      if (level === undefined || (LOG_LEVELS.get(level.toLowerCase()) ?? 0) >= shownFrom) process.stdout.write(`${line}\n`);
    });
  }
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));

  const started = Date.now();
  while (Date.now() - started < SERVER_START_BUDGET_MS) {
    if (child.exitCode !== null) throw new Error(`The season server exited with ${String(child.exitCode)}`);
    if (fs.existsSync(stateFile)) {
      const state = z.object({ baseUrl: z.string() }).parse(JSON.parse(fs.readFileSync(stateFile, 'utf8')));
      return {
        ...state,
        async stop() {
          if (child.exitCode === null) child.kill('SIGTERM');
          await exited;
        },
      };
    }
    await sleep(250);
  }
  child.kill('SIGKILL');
  throw new Error('The season server did not start in time');
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** An SDK client on the server, signed in to nothing. */
export function sdkClient(baseUrl: string): Client {
  return createClient(createConfig({ baseUrl, throwOnError: true }));
}

/** The call's answer; a refusal (the client throws it) is rethrown naming the step and the error envelope. */
export async function must<T>(call: Promise<{ data: T }>, what: string): Promise<T> {
  try {
    return (await call).data;
  } catch (error) {
    throw new Error(`${what} failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`, { cause: error });
  }
}

/** The create-contest route, as the SDK names it: each contest made there is held to `rows.ts`. */
const CREATE_CONTEST_URL: CreateContestData['url'] = '/api/v1/leagues/{id}/contests/';

/** How long a sign-in's access token is used before signing in again: under the app's token lifetime. */
const SESSION_REFRESH_MS = 10 * 60 * 1000;

/**
 * A client signed in as `identifier`. A run outlasts an access token, so the client signs in again
 * before its token gets old, as a person whose session lapsed would. A request the API turns away
 * for its request limit (a root admin's is counted per user) is sent again once the limit's window
 * has passed, as the document loader's are, so a row that sends whole sets back to back slows down
 * on a fast runner rather than failing.
 */
export async function signIn(baseUrl: string, identifier: string, password: string): Promise<{ client: Client; userId: string }> {
  const login = () => must(loginUser({ client: sdkClient(baseUrl), body: { identifier, password } }), `Sign in as ${identifier}`);
  let session = await login();
  let signedInAt = Date.now();
  const client = createClient(createConfig({ baseUrl, throwOnError: true, fetch: fetchWaitingOutRateLimit() }));
  client.interceptors.request.use(async (request: Request) => {
    if (Date.now() - signedInAt > SESSION_REFRESH_MS) {
      session = await login();
      signedInAt = Date.now();
    }
    request.headers.set('Authorization', `Bearer ${session.tokens.accessToken}`);
    return request;
  });
  client.interceptors.response.use(async (response: Response, request: Request, options: { url: string; body?: unknown }) => {
    if (request.method === 'POST' && options.url === CREATE_CONTEST_URL && response.status === 201) await noteCreatedContest(client, options.body);
    return response;
  });
  return { client, userId: session.user.id };
}

/** The mail the app sends, kept across server restarts. */
export async function startMailSink(): Promise<SmtpSinkServer> {
  return startSmtpSinkServer();
}

export function mailTo(sink: SmtpSinkServer, address: string): CapturedMail[] {
  return sink.messages.filter((mail) => mail.to.some((to) => to.toLowerCase() === address.toLowerCase()));
}

/** The first email to `address` that `matches`, waiting for the outbox to send it; undefined after a minute. */
export async function awaitMail(sink: SmtpSinkServer, address: string, matches: (mail: CapturedMail) => boolean): Promise<CapturedMail | undefined> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const found = mailTo(sink, address).find(matches);
    if (found !== undefined || Date.now() >= deadline) return found;
    await sleep(250);
  }
}

/**
 * Waits until no background job is queued to run now or running, reading every job on Activity as a root
 * admin. Fails, naming them, when a job queued since `since` failed, or when work is still
 * waiting after `timeoutMs`.
 */
export async function awaitJobsIdle(admin: Client, since: Date, timeoutMs = 300_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    const { jobs } = await must(listActivity({ client: admin, query: { from: since.toISOString(), view: 'ALL' } }), 'Read Activity');
    const failed = jobs.filter((job) => job.status === 'FAILED');
    if (failed.length > 0) throw new Error(`Background jobs failed: ${failed.map((job) => `${job.type} ${job.id}`).join(', ')}`);
    const now = Date.now();
    // A running job whose items all wait for later (the API says until when) has nothing to run now, as a job queued for later has not.
    const waiting = jobs.filter((job) => (job.status === 'RUNNING' && (job.waitingUntil === null || new Date(job.waitingUntil).getTime() <= now)) || (job.status === 'QUEUED' && new Date(job.runAt).getTime() <= now));
    if (waiting.length === 0) return;
    if (now - started > timeoutMs) throw new Error(`Background jobs still waiting: ${waiting.map((job) => `${job.type} (${job.status})`).join(', ')}`);
    await sleep(500);
  }
}

/**
 * The suite's first write past the API: it moves a Season it added to the dates around now, as if
 * its year were happening today, and ends the league's earlier Seasons just before it, so the run's
 * Season is the one under way. Those ends move only because pulling a later year's Season back to
 * today makes it overlap the current one, which production never does: it is the harness's state to
 * undo, not a rule of the app. A root admin can only add a Season after the league's latest
 * (SEASON_NOT_AFTER_LATEST), and the sync places only games inside a Season's dates
 * (SLOT_OUTSIDE_SEASON), so a Season the suite can play on real time cannot be entered through the
 * API. Everything the Seasons hold is still written by the app.
 */
export async function moveSeasonToNow(sportLeagueSeasonId: string, startsAt: Date, endsAt: Date): Promise<void> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    const season = await prisma.sportLeagueSeason.update({ where: { id: sportLeagueSeasonId }, data: { startsAt, endsAt }, select: { sportLeagueId: true } });
    await prisma.sportLeagueSeason.updateMany({
      where: { sportLeagueId: season.sportLeagueId, id: { not: sportLeagueSeasonId }, startsAt: { lt: startsAt }, endsAt: { gte: startsAt } },
      data: { endsAt: new Date(startsAt.getTime() - 1) },
    });
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * The suite's second write past the API: a correction's automatic Re-settle (#3060) is due half an
 * hour after the correction, which a run on real time cannot wait. This is that half hour passing:
 * the waiting Re-settle of the slot made due now and asked for as of now, so the contests it
 * settles count as since. Everything the Re-settle does is still the app's.
 */
export async function automaticResettleDueNow(seasonSlotId: string): Promise<void> {
  const prisma = new PrismaClient({ datasourceUrl: SEASON_DATABASE_URL });
  try {
    if (await automaticResettlesDueNow(prisma, { seasonSlotId }) !== 1) throw new Error(`No one automatic Re-settle waits for slot ${seasonSlotId}`);
  } finally {
    await prisma.$disconnect();
  }
}
