/**
 * What this process is told by its environment, read once as it starts (#4468).
 *
 * `SystemConfig` holds every system tuning value (how often, how many, how long the process works),
 * every credential, and the deployment's settings (where the process runs and what it is wired to).
 * `readSystemConfig(env)` reads it at the composition root, refuses to start
 * on a bad value, and the root hands each module the part it needs: no module reads the environment
 * or declares a tuning constant (`rules/architecture-rules.md` §5 *System tuning and credentials*).
 *
 * `index.ts` alone reads what only starting the process needs: the port, and the switches that keep
 * it from listening or from starting the provider syncs.
 */

import { BlockList, isIP } from 'node:net';
import { inspect } from 'node:util';
import { EmailInputSchema, NewPasswordInputSchema, UsernameInputSchema } from '@poolmaster/shared/dto/common.dto';
import { RequestLimitProfile } from '../plugins/route-access';
import { readTaskRole, type TaskRole } from './task-role';

// ---------------------------------------------------------------------------
// System tuning
// ---------------------------------------------------------------------------

/** One tuning value: its default, and how an override is read. `parse` answers null for a value it refuses. */
interface TuningValue<Value> {
  readonly defaultValue: Value;
  readonly parse: (raw: string) => Value | null;
  /** What an override must be, for the refusal. */
  readonly expects: string;
}

/** Tuning values by key, in groups as deep as they need. */
interface TuningGroup {
  readonly [key: string]: TuningValue<unknown> | TuningGroup;
}

type TuningOf<Group> = {
  readonly [Key in keyof Group]: Group[Key] extends TuningValue<infer Value> ? Value : TuningOf<Group[Key]>;
};

interface Range {
  readonly min: number;
  readonly max: number;
}

function wholeNumberIn(raw: string, { min, max }: Range): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return value >= min && value <= max ? value : null;
}

/** A whole number from `min` to `max`. */
function wholeNumber(defaultValue: number, range: Range): TuningValue<number> {
  return { defaultValue, parse: (raw) => wholeNumberIn(raw, range), expects: `a whole number from ${String(range.min)} to ${String(range.max)}` };
}

/** One or more whole numbers, each from `min` to `max`; an override lists them with commas. */
function wholeNumbers(defaultValue: readonly number[], range: Range): TuningValue<readonly number[]> {
  return {
    defaultValue,
    parse: (raw) => {
      const values = raw.split(',').map((part) => wholeNumberIn(part.trim(), range));
      return values.every((value) => value !== null) ? values : null;
    },
    expects: `whole numbers from ${String(range.min)} to ${String(range.max)}, separated by commas`,
  };
}

/** A request limit profile's requests a minute, per caller and per core-api task. */
function perMinute(defaultValue: number): { readonly perMinute: TuningValue<number> } {
  return { perMinute: wholeNumber(defaultValue, { min: 1, max: 10_000 }) };
}

/**
 * Every system tuning value: its default, its unit in its name and the range an override may take.
 * How often, how long or how many times the process works is a named profile, a closed set per
 * group: a job, a sender or a client is wired to a profile that exists, and never gets a number of
 * its own. A profile is named for its purpose, never its value. A value only one module can have goes
 * in a group named for that module.
 */
const SYSTEM_TUNING = {
  /**
   * One synchronous call to another system that failed is tried again at once: the wait before each
   * retry, after which the call fails. Derek's two profiles (2026-12-31). A rate-limited call is not
   * tried on these: it waits as long as the other side asks.
   */
  retry: {
    /** A best-effort call, whose work the queue or the next tick makes again. */
    failFastMs: wholeNumbers([100, 200, 400], { min: 10, max: 10_000 }),
    /** A call that must get through: nothing in the app makes it again. */
    tryHardMs: wholeNumbers([500, 1_000, 2_000], { min: 10, max: 10_000 }),
  },
  /**
   * Queued work that failed, such as a background job, is run again later. This is not a retry of a
   * call, which is over in seconds (Derek 2026-12-31).
   */
  rerun: {
    /** The wait after each failed run before the next; once they are spent, the failure is recorded. */
    queuedWorkMs: wholeNumbers([60_000, 5 * 60_000, 30 * 60_000], { min: 1_000, max: 24 * 60 * 60_000 }),
  },
  /** How often a timer looks for work. */
  checkEvery: {
    /**
     * A queue whose own task is woken as work is queued: the check finds retries, lapsed leases and
     * what another task queued. Ten seconds keeps an idle task's cost low (Derek 2026-11-08, #1446).
     */
    queueMs: wholeNumber(10_000, { min: 100, max: 10 * 60_000 }),
    /** Something a person may notice is late, such as a sync that was just switched back on. */
    fastMs: wholeNumber(60_000, { min: 1_000, max: 60 * 60_000 }),
    /** Work that follows the clock, where a few minutes late is fine: contests going live, clock-driven emails. */
    regularMs: wholeNumber(5 * 60_000, { min: 1_000, max: 24 * 60 * 60_000 }),
    /**
     * Upkeep whose own times are days long: releasing events, settling championship years, the
     * nightly cleanup. At most an hour, since the cleanup runs in one hour of the day.
     */
    housekeepingMs: wholeNumber(60 * 60_000, { min: 1_000, max: 60 * 60_000 }),
  },
  /** How long one piece of work may take before it is cut off or given to another task. */
  timeout: {
    /**
     * One try of a call to another system. A try that reaches it ends the call, with no retry: shorter
     * than the 15 seconds SNS waits for our answer, in which we may fetch its certificate.
     */
    outboundCallMs: wholeNumber(10_000, { min: 100, max: 60_000 }),
    /**
     * A write route's transaction: the slowest (a commissioner's bulk invite, a root admin's season
     * import) finishes well inside it. A route that meets a job's lock gives up after 5 seconds
     * rather than hanging to its limit (#3071).
     */
    requestTransaction: {
      timeoutMs: wholeNumber(30_000, { min: 1_000, max: 10 * 60_000 }),
      maxWaitMs: wholeNumber(10_000, { min: 100, max: 60_000 }),
      lockTimeoutMs: wholeNumber(5_000, { min: 100, max: 60_000 }),
    },
    /**
     * A job's or sweep's transaction: a job that writes a whole season or field in one. It waits
     * longer for a lock than a route does: a try that gives up is made again, and nobody watches it.
     */
    jobTransaction: {
      timeoutMs: wholeNumber(120_000, { min: 1_000, max: 60 * 60_000 }),
      maxWaitMs: wholeNumber(10_000, { min: 100, max: 60_000 }),
      lockTimeoutMs: wholeNumber(30_000, { min: 100, max: 10 * 60_000 }),
    },
    /**
     * How long one send to the mail provider may take, the transport's own time limits taken from
     * it: a send is cut off here, well inside its email's claim (`leaseMs`), so a hung one never
     * overlaps the next sender's try (#3052).
     */
    mailSendMs: wholeNumber(60_000, { min: 1_000, max: 10 * 60_000 }),
    /** A claim on queued work: past it the work is due again on any task. Longer than a job's transaction and its wait, and than a mail send. */
    leaseMs: wholeNumber(5 * 60_000, { min: 1_000, max: 60 * 60_000 }),
    /** A task told to stop, closing included: past it the task ends itself, before ECS kills it at 30 seconds (#4685). */
    stopMs: wholeNumber(25_000, { min: 1_000, max: 28_000 }),
  },
  /**
   * The requests one caller may make in a minute, by profile (`plugins/route-access.ts`), loosest
   * first. Counted in each core-api task and emptied by a deploy, so the real ceiling is the number
   * times the running tasks.
   */
  requestLimits: {
    [RequestLimitProfile.MACHINE]: perMinute(1_200),
    [RequestLimitProfile.OPEN]: perMinute(600),
    [RequestLimitProfile.MEMBER]: perMinute(300),
    [RequestLimitProfile.GUARDED]: perMinute(60),
    [RequestLimitProfile.PER_ADDRESS]: perMinute(30),
    [RequestLimitProfile.SENSITIVE]: perMinute(10),
    [RequestLimitProfile.MAIL_TRIGGER]: perMinute(5),
  },
  /** The largest request body a route that names one accepts; a larger one is refused as an invalid request (400). */
  bodyBytes: {
    /** A small machine-sent body: a provider's delivery, a browser's log batch. */
    small: wholeNumber(64 * 1024, { min: 1_024, max: 1024 * 1024 }),
    /** A loaded document: a Season's schedule with its games is the largest. */
    document: wholeNumber(5 * 1024 * 1024, { min: 64 * 1024, max: 50 * 1024 * 1024 }),
  },
  /** What only the request limiter that counts by name can have. */
  requestLimiter: {
    /** Callers held before those with no recent request are dropped, so they do not pile up. */
    idleSweepKeys: wholeNumber(1_000, { min: 10, max: 1_000_000 }),
  },
  /** What only a signed-in session can have. */
  session: {
    /**
     * How long an access token, and its cookie, is good for. The auth guard reads no session, so a
     * token keeps working after sign-out or a password reset until it expires: an hour is the most.
     */
    accessTokenSeconds: wholeNumber(15 * 60, { min: 60, max: 60 * 60 }),
    /** How long a refresh token, and the cookies that live as long, is good for. */
    refreshTokenDays: wholeNumber(7, { min: 1, max: 90 }),
    /**
     * How long after a rotation its old token may come back without ending the session (#1229).
     * Two tabs share the refresh cookie, and a tab can send the old token before the other's
     * refresh has set the new one; that is a race, not a stolen token, and it is refused without
     * ending anything.
     */
    rotatedTokenGraceMs: wholeNumber(10_000, { min: 0, max: 60_000 }),
  },
  /** How much one read or delete takes at once. */
  size: {
    /** Rows a job reads at a time when it works through every league. */
    workPage: wholeNumber(200, { min: 1, max: 5_000 }),
    /** Rows each cleanup delete takes at most, so no single statement holds its locks for long. */
    deleteBatch: wholeNumber(1_000, { min: 1, max: 10_000 }),
  },
  /** What only the database client can have, so no shared profile fits. */
  database: {
    /** A unit of work that holds its transaction this long is logged, whether a route's, a job's or a sweep's. */
    slowTransactionMs: wholeNumber(3_000, { min: 100, max: 10 * 60_000 }),
    /**
     * Connections of a task's pool the background work leaves for requests (#4552): the job slots
     * and the item slots together may take the rest and no more, where the pool's size is stated
     * (`connection_limit` on `DATABASE_URL`).
     */
    requestConnections: wholeNumber(4, { min: 1, max: 100 }),
  },
  /** How long an answer may be kept and served again. 0 keeps nothing, as the functional API lane runs. */
  cache: {
    /**
     * What a task keeps of a read people poll: a public read, a contest's status check and a
     * caller's ACTIVE league membership (#1181, #4095, #1438). It is also how long a removed
     * member keeps their access on another task: 30 seconds is the accepted window, so raising it
     * widens that window.
     */
    liveMs: wholeNumber(30_000, { min: 0, max: 10 * 60_000 }),
    /** The kept leaderboards (#3089, #3114). */
    board: {
      /** How long after it was last current a board is still sent while its successor computes. */
      staleMs: wholeNumber(60_000, { min: 0, max: 10 * 60_000 }),
      /** How many boards a task keeps; the least recently read goes first. */
      maxBoards: wholeNumber(2_000, { min: 0, max: 100_000 }),
    },
    /** The public reads CloudFront and browsers may keep (#1181). */
    public: {
      /** At CloudFront, which keeps these paths an hour at most (`max_ttl` in infrastructure/terraform/cloudfront.tf): a larger value has no effect there. */
      sharedMs: wholeNumber(60 * 60_000, { min: 0, max: 24 * 60 * 60_000 }),
      /** In the browser. */
      browserMs: wholeNumber(5 * 60_000, { min: 1_000, max: 60 * 60_000 }),
      /**
       * How long past `sharedMs` a copy is still served while CloudFront fetches the next: the
       * header's `stale-while-revalidate`, part of the one public header and so of this group.
       */
      staleMs: wholeNumber(60_000, { min: 0, max: 10 * 60_000 }),
    },
  },
  /** What only the background job runner can have, so no shared profile fits. */
  jobs: {
    /** Jobs a task runs at once: few, so a burst of jobs never takes the pool that serves requests. */
    concurrency: wholeNumber(2, { min: 1, max: 20 }),
    /**
     * Job items a task runs at once (#4552), in slots apart from the job slots, so a job with
     * many items never holds up another job. Each holds one connection while its item runs: with
     * `concurrency` it must leave `database.requestConnections` of the pool.
     */
    itemConcurrency: wholeNumber(2, { min: 1, max: 20 }),
    /**
     * The most tasks that run the background work at once (league model slice 1c). Each paces its
     * provider calls to an even share of a provider's rate limit, so this is at least the most a
     * deploy or scale-out runs together.
     */
    maxTasks: wholeNumber(1, { min: 1, max: 100 }),
    /** How long a stopping task waits for its jobs in flight; a lapsed lease re-runs the rest. Shorter than `timeout.stopMs`. */
    shutdownGraceMs: wholeNumber(10_000, { min: 0, max: 20_000 }),
    /** A failed job keeps this much of its error's text. */
    errorMaxChars: wholeNumber(2_000, { min: 100, max: 20_000 }),
  },
  /** What only the data feeds can have, so no shared profile fits. */
  feed: {
    /** A rate-limited call waits this long at most for the feed; asked to wait longer, its job is queued again for then. */
    rateLimitMaxWaitMs: wholeNumber(30_000, { min: 0, max: 5 * 60_000 }),
    /** Refusals in a row, for load, that stop every call to the feed for a while. */
    breakerRefusals: wholeNumber(5, { min: 1, max: 100 }),
    /**
     * How long calls are then stopped, and how long a job waits when the feed refused it and named no
     * wait: the minute a feed's limit is counted over.
     */
    breakerOpenMs: wholeNumber(60_000, { min: 1_000, max: 60 * 60_000 }),
    /** How long a sync a feed's webhook asked for waits for the rest of a burst. */
    webhookBurstMs: wholeNumber(60_000, { min: 0, max: 60 * 60_000 }),
    /** How long after play ends the reconciling sync runs: a feed corrects a result soon after the final. */
    reconcileAfterMs: wholeNumber(10 * 60_000, { min: 0, max: 24 * 60 * 60_000 }),
    /**
     * How soon a contest waiting on a final box score looks again. Each look asks the feed for the
     * box score, so it is not `checkEvery.fastMs`: that would double those calls, and a provider's
     * plan may allow as few as 5 a minute.
     */
    boxScoreWaitMs: wholeNumber(2 * 60_000, { min: 10_000, max: 60 * 60_000 }),
    /**
     * How soon it looks again once the wait has run out and a root admin has been told. A look is the
     * only thing that settles the contest once the score arrives, so an hourly check would leave
     * members waiting up to an hour more for results; a five-minute one would ask a feed that has
     * already gone quiet six times as often, out of the same small allowance as live games.
     */
    boxScoreOverdueMs: wholeNumber(30 * 60_000, { min: 10_000, max: 24 * 60 * 60_000 }),
  },
  /** What slows an attacker down. An override may make it slower to attack, never faster. */
  security: {
    /**
     * How costly a password's hash is to make, as a power of two: what slows down guessing passwords
     * from a leaked table. A hash carries its own cost, so passwords stored under another still sign in.
     */
    passwordHashCost: wholeNumber(12, { min: 12, max: 16 }),
  },
  /** How long rows only operators read are kept. */
  kept: {
    /**
     * Finished jobs, a sync run's details and a loaded document a newer one replaced. An event spans
     * about two weeks from release to settlement, so they outlast it (Derek 2026-11-18). Emails' rows
     * are kept as long, and a row must outlive every "already told?" check that reads it, or a sweep
     * sends its email again; the longest is the plan preview's, about 22 days, so 30 is the fewest an
     * override may set. An email change's undo row outlives its link by the same floor.
     */
    operatorRowsDays: wholeNumber(30, { min: 30, max: 366 }),
    /** A resolved sync finding, from when it was resolved. Open and waived ones are kept for good. */
    resolvedFindingsDays: wholeNumber(90, { min: 1, max: 3_660 }),
    /** A sync run's summary: a full year, so a season can be compared with the one before. */
    syncRunMonths: wholeNumber(12, { min: 1, max: 120 }),
    /**
     * How long a sent email's subject and body are kept; the row stays. Nearly every email is about
     * something happening now or within days, so a week is enough to answer what it said.
     */
    emailContentDays: wholeNumber(7, { min: 1, max: 366 }),
  },
  /**
   * How far back a root admin's Activity read goes, by the window asked for (`ActivityWindow`).
   * ALL_KEPT has no value of its own: it goes back as far as finished jobs are kept (`kept.operatorRowsDays`).
   */
  activityWindow: {
    pastDayHours: wholeNumber(24, { min: 1, max: 48 }),
    /** Shorter than the fewest days finished jobs may be kept, so the week asked for is there. */
    pastWeekDays: wholeNumber(7, { min: 1, max: 29 }),
  },
  /**
   * What only the CDN invalidator can have: saves close together share one invalidation, since
   * CloudFront takes only 15 wildcard invalidations at a time.
   */
  cdn: {
    /** How long with no further save before the gathered paths are sent. */
    gatherMs: wholeNumber(5_000, { min: 0, max: 60_000 }),
    /** The longest a save waits while others keep arriving, as in a data load. */
    maxGatherMs: wholeNumber(60_000, { min: 0, max: 10 * 60_000 }),
  },
  /** What only email can have, so no shared profile fits. */
  email: {
    /** How soon an email the mail provider throttled is tried again; the try is not counted. */
    throttledWaitMs: wholeNumber(10_000, { min: 1_000, max: 10 * 60_000 }),
    /**
     * How far back each content sweep looks past the kept days: the longest outage of the sweep it
     * catches up on, not how long content is kept, and it keeps the sweep on the `created_at` index.
     */
    contentSweepWindowDays: wholeNumber(7, { min: 1, max: 366 }),
    /** A delivery notice older than this is refused, so a captured one cannot be replayed later. */
    noticeMaxAgeMs: wholeNumber(60 * 60_000, { min: 60_000, max: 60 * 60_000 }),
    /**
     * How long a delivery notice's certificate that could not be fetched is not asked for again.
     * Short, since SNS sends a refused notice again within minutes and the certificate may be back.
     */
    failedCertificateKeptMs: wholeNumber(30_000, { min: 1_000, max: 5 * 60_000 }),
    /**
     * A root admin's test email is looked at this often, this many times, for its first try. The
     * request waits for it, so the two stay well inside the load balancer's idle timeout.
     */
    testPollMs: wholeNumber(250, { min: 10, max: 500 }),
    testPolls: wholeNumber(32, { min: 1, max: 100 }),
  },
} as const satisfies TuningGroup;

/** What every override's name starts with. A set variable that starts with it and names no value refuses to start. */
const TUNING_ENV_PREFIX = 'SYSTEM_CONFIG_';

/** The environment variable that overrides a value: its key path in capitals, so `checkEvery.queueMs` is `SYSTEM_CONFIG_CHECK_EVERY_QUEUE_MS`. */
function tuningEnvName(path: readonly string[]): string {
  return TUNING_ENV_PREFIX + path.map((key) => key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()).join('_');
}

function isTuningValue(entry: TuningValue<unknown> | TuningGroup): entry is TuningValue<unknown> {
  return typeof entry.parse === 'function';
}

/** Every value of a group, each override read; adds what it refuses to `problems` and the names it knows to `known`. */
function readTuningGroup(group: TuningGroup, path: readonly string[], env: NodeJS.ProcessEnv, found: { problems: string[]; known: Set<string> }): Record<string, unknown> {
  return Object.fromEntries(Object.entries(group).map(([key, entry]) => {
    const here = [...path, key];
    if (!isTuningValue(entry)) return [key, readTuningGroup(entry, here, env, found)];
    const name = tuningEnvName(here);
    found.known.add(name);
    const raw = env[name]?.trim() ?? '';
    // Set to nothing is not set: `.env.example` lists names with no value.
    if (raw === '') return [key, entry.defaultValue];
    const value = entry.parse(raw);
    if (value === null) found.problems.push(`${name} must be ${entry.expects}; got "${raw}"`);
    return [key, value];
  }));
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

/**
 * A secret this process was given. It prints as redacted wherever it is inspected or joined into a
 * string, and is an empty object in JSON, since the secret is a private field; only `reveal`, called where the secret is used, answers it.
 */
export class Credential {
  readonly #secret: string;

  constructor(secret: string) {
    this.#secret = secret;
  }

  /** The secret itself, for the call that signs, signs in or connects with it. */
  reveal(): string {
    return this.#secret;
  }

  toString(): string {
    return '[REDACTED]';
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

/** A mail server's sign-in. */
export interface SmtpLogin {
  readonly username: Credential;
  readonly password: Credential;
}

/** The account the API makes at start when no root admin exists (#3293): its sign-in, never logged. */
export interface FirstRootAdmin {
  readonly email: string;
  readonly username: string;
  readonly password: Credential;
}

/** The three settings the first root admin is read from. */
export const FIRST_ROOT_ADMIN_ENV = {
  email: 'FIRST_ROOT_ADMIN_EMAIL',
  username: 'FIRST_ROOT_ADMIN_USERNAME',
  password: 'FIRST_ROOT_ADMIN_PASSWORD',
} as const satisfies Record<keyof FirstRootAdmin, string>;

/**
 * Every credential, each saying where it is required. Deployed, the task definition's `secrets` block
 * fills them out of the keystore (AWS Secrets Manager); locally `.env` sets them. None has a default.
 * A required one that is missing refuses to start, and an optional one is null, never an empty secret.
 *
 * The AWS keys are not here: the AWS SDK finds its own, and no module reads them.
 */
interface Credentials {
  /** Signs access tokens and unsubscribe links. Required everywhere: a known fallback would sign tokens anyone can forge. */
  readonly jwtSecret: Credential;
  /** The database's connection string, its password included. Required everywhere. */
  readonly databaseUrl: Credential;
  /** Signs in to BALLDONTLIE. Required when deployed; without it locally that feed is off. */
  readonly balldontlieApiKey: Credential | null;
  /**
   * What BALLDONTLIE signs its webhooks with. Optional everywhere: it exists only once the webhook is
   * made against a running API, and until then webhooks stay off and a root admin is told if one is switched on.
   */
  readonly balldontlieWebhookSecret: Credential | null;
  /** Both settings or neither; a mail server that takes no sign-in, as the local one, has none. */
  readonly smtpLogin: SmtpLogin | null;
  /**
   * All three settings or none. Whether one is needed is known only from the database, so
   * `AuthService.makeFirstRootAdmin` refuses to start where no root admin exists and this is null.
   */
  readonly firstRootAdmin: FirstRootAdmin | null;
}

/** The shortest signing secret a start takes: 256 bits is what HS256 asks of its key, and a shorter one can be guessed from a single token. */
const MIN_SIGNING_SECRET_CHARACTERS = 32;

function readCredentials(env: NodeJS.ProcessEnv, environment: AppEnvironment, problems: string[]): Credentials {
  const optional = (name: string): Credential | null => {
    const secret = env[name]?.trim() ?? '';
    return secret === '' ? null : new Credential(secret);
  };
  const required = (name: string): Credential => {
    const credential = optional(name);
    if (credential === null) problems.push(`${name} is required and has no default; it comes from the keystore, or from .env locally`);
    return credential ?? new Credential('');
  };
  const signingSecret = (name: string): Credential => {
    const credential = required(name);
    const { length } = credential.reveal();
    // A missing one is already named above. The refusal says the rule, never the value or its length.
    if (length > 0 && length < MIN_SIGNING_SECRET_CHARACTERS) problems.push(`${name} must be at least ${MIN_SIGNING_SECRET_CHARACTERS} characters`);
    return credential;
  };
  const requiredWhenDeployed = isDeployedEnvironment(environment) ? required : optional;
  return {
    jwtSecret: signingSecret('JWT_SECRET'),
    databaseUrl: required('DATABASE_URL'),
    balldontlieApiKey: requiredWhenDeployed('BALLDONTLIE_API_KEY'),
    balldontlieWebhookSecret: optional('BALLDONTLIE_WEBHOOK_SECRET'),
    smtpLogin: readSmtpLogin(env, problems),
    firstRootAdmin: readFirstRootAdmin(env, problems),
  };
}

/** Settings that are set together or not at all: null when none is; a part set is a mistake, named by setting and never by value. */
function readTogether<Key extends string>(what: string, names: Readonly<Record<Key, string>>, env: NodeJS.ProcessEnv, problems: string[]): Record<Key, string> | null {
  const keys = Object.keys(names) as Key[];
  const values = Object.fromEntries(keys.map((key) => [key, env[names[key]]?.trim() ?? ''])) as Record<Key, string>;
  const missing = keys.filter((key) => values[key] === '');
  if (missing.length === 0) return values;
  if (missing.length < keys.length) problems.push(`${what} is set only in part: ${missing.map((key) => names[key]).join(', ')} is not set`);
  return null;
}

function readSmtpLogin(env: NodeJS.ProcessEnv, problems: string[]): SmtpLogin | null {
  const login = readTogether('The mail server\'s sign-in', { username: 'SMTP_USERNAME', password: 'SMTP_PASSWORD' }, env, problems);
  return login && { username: new Credential(login.username), password: new Credential(login.password) };
}

/** The first root admin is one sign-up would take, so each setting passes the rules every account's does. */
function readFirstRootAdmin(env: NodeJS.ProcessEnv, problems: string[]): FirstRootAdmin | null {
  const signIn = readTogether('The first root admin', FIRST_ROOT_ADMIN_ENV, env, problems);
  if (signIn === null) return null;
  const email = EmailInputSchema.safeParse(signIn.email);
  const username = UsernameInputSchema.safeParse(signIn.username);
  const password = NewPasswordInputSchema.safeParse(env[FIRST_ROOT_ADMIN_ENV.password]);
  // A refusal names the setting and the rule broken, never the value.
  for (const [name, { error }] of [[FIRST_ROOT_ADMIN_ENV.email, email], [FIRST_ROOT_ADMIN_ENV.username, username], [FIRST_ROOT_ADMIN_ENV.password, password]] as const) {
    if (error) problems.push(`${name} breaks the rules every account's sign-in does: ${error.issues.map((issue) => issue.message).join('; ')}`);
  }
  return email.success && username.success && password.success
    ? { email: email.data, username: username.data, password: new Credential(password.data) }
    : null;
}

// ---------------------------------------------------------------------------
// Deployment: where this process runs, and what it is wired to
// ---------------------------------------------------------------------------

/** How system email leaves the process, and the address it comes from. */
export type MailTransport = {
  /** The environment's `noreply@` address; its domain is the sending domain. */
  readonly fromEmail: string;
} & (
  | { readonly provider: 'smtp'; readonly host: string; readonly port: number; readonly secure: boolean }
  | { readonly provider: 'ses'; readonly region: string; readonly endpoint?: string; readonly configurationSetName?: string }
);

/**
 * Where this process runs and what it is wired to: neither tuning nor secret. Terraform sets these
 * on the task; unset, each but the environment's own name has the value that suits a local run.
 */
export interface Deployment {
  /** Which environment this is (`readAppEnv`). Every environment-gated behaviour is decided from it. */
  readonly environment: AppEnvironment;
  /** `LOG_LEVEL`: the least severe line logged. */
  readonly logLevel: string;
  /** `CORE_API_ROLE`: whether this task serves requests, runs the background work, or both (#1186). */
  readonly role: TaskRole;
  /** `APP_BASE_URL`: the web app's address, which emails link to, with no slash at its end. */
  readonly appBaseUrl: string;
  /** `TRUSTED_PROXY_*`: which proxies in front of this process to believe about the caller (`readTrustProxy`). */
  readonly trustProxy: TrustProxyFn | false;
  readonly mail: MailTransport;
  /** `SES_EVENTS_TOPIC_ARN`: the SNS topic SES delivery events arrive on; null accepts no topic. */
  readonly sesEventsTopicArn: string | null;
  /** `CLOUDFRONT_DISTRIBUTION_ID`: the distribution in front of this API, whose copies a save clears; null for none. */
  readonly cloudFrontDistributionId: string | null;
}

/** The deployment's settings; adds to `problems` a role, a proxy or a mail setting it cannot use. */
function readDeployment(env: NodeJS.ProcessEnv, environment: AppEnvironment, problems: string[]): Deployment {
  const set = (name: string): string | undefined => env[name]?.trim() || undefined;
  return {
    environment,
    logLevel: set('LOG_LEVEL') ?? 'info',
    role: readTaskRole(env, problems),
    appBaseUrl: (set('APP_BASE_URL') ?? 'http://localhost:5173').replace(/\/+$/, ''),
    trustProxy: readTrustProxy(env, problems),
    mail: readMail(env, problems),
    sesEventsTopicArn: set('SES_EVENTS_TOPIC_ARN') ?? null,
    cloudFrontDistributionId: set('CLOUDFRONT_DISTRIBUTION_ID') ?? null,
  };
}

function readMail(env: NodeJS.ProcessEnv, problems: string[]): MailTransport {
  const set = (name: string): string | undefined => env[name]?.trim() || undefined;
  const provider = (set('EMAIL_PROVIDER') ?? 'smtp').toLowerCase();
  const noSender = 'noreply@poolmaster.local';
  if (provider === 'ses') {
    return {
      provider,
      fromEmail: set('SES_FROM_EMAIL') ?? set('SMTP_FROM') ?? noSender,
      region: set('AWS_REGION') ?? 'us-east-1',
      endpoint: set('AWS_ENDPOINT'),
      configurationSetName: set('SES_CONFIGURATION_SET'),
    };
  }
  if (provider !== 'smtp') problems.push(`EMAIL_PROVIDER must be smtp or ses; got "${provider}"`);
  const rawPort = set('SMTP_PORT') ?? '1025';
  const port = wholeNumberIn(rawPort, { min: 1, max: 65_535 });
  if (port === null) problems.push(`SMTP_PORT must be a whole number from 1 to 65535; got "${rawPort}"`);
  return {
    provider: 'smtp',
    fromEmail: set('SMTP_FROM') ?? set('SES_FROM_EMAIL') ?? noSender,
    host: set('SMTP_HOST') ?? 'localhost',
    port: port ?? 0,
    secure: set('SMTP_SECURE')?.toLowerCase() === 'true',
  };
}

// ---------------------------------------------------------------------------
// The one read
// ---------------------------------------------------------------------------

/** Every system tuning value in force. Holds no credential, so it is logged whole as the process starts. */
export type SystemTuning = TuningOf<typeof SYSTEM_TUNING>;

export interface SystemConfig {
  readonly tuning: SystemTuning;
  readonly credentials: Credentials;
  readonly deployment: Deployment;
}

/** The process was started with settings it cannot run on. The message names each one. */
export class SystemConfigError extends Error {
  constructor(problems: readonly string[]) {
    super(`The system config refuses to start: ${problems.join('. ')}.`);
    this.name = 'SystemConfigError';
  }
}

/** How mail goes out, and the mail server's sign-in, for a script that sends mail and starts no app, so has none of the app's other credentials. */
export function readMailSettings(env: NodeJS.ProcessEnv): { transport: MailTransport; smtpLogin: SmtpLogin | null } {
  const problems: string[] = [];
  const settings = { transport: readMail(env, problems), smtpLogin: readSmtpLogin(env, problems) };
  if (problems.length > 0) throw new SystemConfigError(problems);
  return settings;
}

/**
 * The tuning in force; adds to `problems` a value out of its range and a `SYSTEM_CONFIG_` variable
 * that names no value, as a typo would otherwise run the default in silence.
 */
function readTuning(env: NodeJS.ProcessEnv, problems: string[]): SystemTuning {
  const known = new Set<string>();
  const tuning = readTuningGroup(SYSTEM_TUNING, [], env, { problems, known }) as SystemTuning;
  for (const name of Object.keys(env)) {
    if (name.startsWith(TUNING_ENV_PREFIX) && !known.has(name)) problems.push(`${name} names no system config value`);
  }
  // Checks between two values go here: a range on one cannot see the other.
  // A lease that ends while its job's transaction is still open hands the job to a second task mid-run.
  const { leaseMs, jobTransaction } = tuning.timeout;
  if (leaseMs <= jobTransaction.timeoutMs + jobTransaction.maxWaitMs) {
    problems.push('timeout.leaseMs must be longer than timeout.jobTransaction.timeoutMs and its maxWaitMs together');
  }
  // A claim that lapsed during a send would hand the email to a second sender while it is going out.
  if (leaseMs <= tuning.timeout.mailSendMs) {
    problems.push('timeout.leaseMs must be longer than timeout.mailSendMs');
  }
  // A stop that ends before its jobs' grace does would cut off every stop with a job in flight (#4685).
  if (tuning.jobs.shutdownGraceMs >= tuning.timeout.stopMs) {
    problems.push('jobs.shutdownGraceMs must be shorter than timeout.stopMs');
  }
  // "Tighter" is the declared order of the profiles, so an override may not turn it round.
  const limits = Object.values(RequestLimitProfile).map((profile) => tuning.requestLimits[profile].perMinute);
  if (limits.some((limit, index) => limit > (limits[index - 1] ?? limit))) {
    problems.push(`requestLimits must not rise from one profile to the next, in the order ${Object.values(RequestLimitProfile).join(', ')}`);
  }
  return tuning;
}

/** The tuning alone, for a command line tool that calls a module of the app and starts no app, so it needs none of its credentials. */
export function readSystemTuning(env: NodeJS.ProcessEnv): SystemTuning {
  const problems: string[] = [];
  const tuning = readTuning(env, problems);
  if (problems.length > 0) throw new SystemConfigError(problems);
  return tuning;
}

/**
 * Reads the system config from `env`: called once, at the composition root. Throws one error naming
 * every value it refuses: what each reader below it puts on `problems`, a value it cannot use or a
 * setting missing where it is required.
 */
export function readSystemConfig(env: NodeJS.ProcessEnv): SystemConfig {
  const problems: string[] = [];
  const tuning = readTuning(env, problems);
  const environment = readAppEnv(env, problems);
  const credentials = readCredentials(env, environment, problems);
  const deployment = readDeployment(env, environment, problems);
  // The job slots and the item slots each hold a connection while their work runs: together they
  // must leave the pool what requests need, or a burst of items stalls every request (#4552).
  const pool = connectionLimitOf(env.DATABASE_URL);
  const slots = tuning.jobs.concurrency + tuning.jobs.itemConcurrency;
  if (pool !== null && slots > pool - tuning.database.requestConnections) {
    problems.push(`jobs.concurrency and jobs.itemConcurrency together (${String(slots)}) must leave database.requestConnections (${String(tuning.database.requestConnections)}) of the ${String(pool)} connections DATABASE_URL's connection_limit allows`);
  }
  if (problems.length > 0) throw new SystemConfigError(problems);
  return { tuning, credentials, deployment };
}

/** The pool size a connection string states (`connection_limit`), or null where it states none and the client chooses. */
function connectionLimitOf(databaseUrl: string | undefined): number | null {
  const stated = /[?&]connection_limit=(\d+)(?:&|$)/.exec(databaseUrl ?? '')?.[1];
  return stated === undefined ? null : Number(stated);
}

// ---------------------------------------------------------------------------
// Deployment identity: environment name (the running version is core/version-info.ts)
// ---------------------------------------------------------------------------

/**
 * Which environment this process runs in (#184). `POOLMASTER_ENVIRONMENT` is the one
 * variable that says so, and every environment-gated behaviour in our code is handed
 * `deployment.environment`.
 *
 * `NODE_ENV` is not ours: it belongs to Node and third-party libraries, holds only
 * `development` | `test` | `production`, and Terraform sets it to `production` in every
 * deployment. Our code never reads it; `poolmaster/no-node-env-reads` enforces that.
 * The deployed names here are Terraform's `var.environment` values, so `prod`, never
 * `production`. `ci` is what the CI workflows set.
 */
export const AppEnvironment = {
  DEVELOPMENT: 'development',
  TEST: 'test',
  CI: 'ci',
  QA: 'qa',
  STAGING: 'staging',
  PROD: 'prod',
} as const;
export type AppEnvironment = (typeof AppEnvironment)[keyof typeof AppEnvironment];

const APP_ENVIRONMENTS: ReadonlySet<string> = new Set(Object.values(AppEnvironment));

function isAppEnvironment(value: string): value is AppEnvironment {
  return APP_ENVIRONMENTS.has(value);
}

/** The deployed environments: the ones Terraform's `var.environment` can name. */
export function isDeployedEnvironment(environment: AppEnvironment): boolean {
  return environment === AppEnvironment.QA
    || environment === AppEnvironment.STAGING
    || environment === AppEnvironment.PROD;
}

/**
 * Whether made-up test data may exist in an environment (#3282): the test data provider's row, a
 * document loaded for it, a test slot. Every environment states its answer here, so a new one
 * does not compile until it does; the environment itself comes from `readAppEnv`, which has no
 * default, so an unset or unknown name is never read as one that allows it.
 */
const ALLOWS_TEST_DATA: Readonly<Record<AppEnvironment, boolean>> = {
  [AppEnvironment.DEVELOPMENT]: true,
  [AppEnvironment.TEST]: true,
  [AppEnvironment.CI]: true,
  [AppEnvironment.QA]: true,
  [AppEnvironment.STAGING]: false,
  [AppEnvironment.PROD]: false,
};

/** Whether made-up test data may exist in this environment. */
export function allowsTestData(environment: AppEnvironment): boolean {
  return ALLOWS_TEST_DATA[environment];
}

/**
 * Resolve `POOLMASTER_ENVIRONMENT`; adds to `problems`, so the start is refused, when it is unset or
 * not an `AppEnvironment`. What it answers then only holds the place, and no app is built on it.
 *
 * There is no fallback to `NODE_ENV` or to a literal. Before #184 three variables answered
 * this question, and a check against the wrong one shipped session cookies without
 * `Secure` (#182). An unknown name is refused instead of being treated as some environment,
 * so a typo fails at startup rather than switching a behaviour on or off.
 */
function readAppEnv(
  env: { readonly POOLMASTER_ENVIRONMENT?: string },
  problems: string[],
): AppEnvironment {
  const raw = env.POOLMASTER_ENVIRONMENT;
  const known = [...APP_ENVIRONMENTS].join(', ');
  if (!raw || raw.trim().length === 0) {
    problems.push(`POOLMASTER_ENVIRONMENT is required and has no default; set it to one of: ${known}`);
    return AppEnvironment.DEVELOPMENT;
  }
  const value = raw.trim().toLowerCase();
  if (!isAppEnvironment(value)) {
    problems.push(`POOLMASTER_ENVIRONMENT "${raw}" is not a known environment; use one of: ${known}`);
    return AppEnvironment.DEVELOPMENT;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Proxies in front of the app (#856)
// ---------------------------------------------------------------------------

/** The port the server listens on: `PORT`, or 3000 when it is unset. */
export function readListenPort(env: { readonly PORT?: string }): number {
  return Number(env.PORT ?? 3000);
}

/** Fastify's `trustProxy` as a function: whether the address `hop` steps back is a trusted proxy. */
type TrustProxyFn = (address: string, hop: number) => boolean;

/**
 * Which proxies in front of this process to believe about the caller, passed to Fastify as
 * `trustProxy`, so `request.ip` (which the per-address rate limits key on) is the caller rather
 * than a proxy.
 *
 * `TRUSTED_PROXY_HOPS` is how many proxies add an `X-Forwarded-For` entry, and
 * `TRUSTED_PROXY_NETWORK` is the CIDR the nearest one connects from. Deployed, Terraform sets
 * 2 (CloudFront, then the ALB) and the VPC's CIDR. A connection from outside that network trusts
 * no header at all, so a caller who reaches the task some other way cannot choose their address.
 * The hop behind the ALB is believed because the ALB security group admits CloudFront alone.
 *
 * Both unset means no proxy and no forwarded header is trusted, which is right for local runs
 * and tests. One without the other, or a malformed value, goes on `problems`
 * and refuses the start.
 */
function readTrustProxy(
  env: {
    readonly TRUSTED_PROXY_HOPS?: string;
    readonly TRUSTED_PROXY_NETWORK?: string;
    readonly [name: string]: string | undefined;
  },
  problems: string[],
): TrustProxyFn | false {
  const refuse = (problem: string): false => {
    problems.push(problem);
    return false;
  };
  const rawHops = env.TRUSTED_PROXY_HOPS?.trim();
  const rawNetwork = env.TRUSTED_PROXY_NETWORK?.trim();
  if (!rawHops && !rawNetwork) return false;
  if (!rawHops || !rawNetwork) {
    return refuse('TRUSTED_PROXY_HOPS and TRUSTED_PROXY_NETWORK must be set together');
  }
  const hops = Number(rawHops);
  if (!Number.isInteger(hops) || hops < 1 || hops > 5) {
    return refuse(`TRUSTED_PROXY_HOPS "${rawHops}" must be a whole number from 1 to 5`);
  }
  const [networkAddress = '', prefixText = ''] = rawNetwork.split('/');
  const prefix = prefixText === '' ? Number.NaN : Number(prefixText);
  if (isIP(networkAddress) !== 4 || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return refuse(`TRUSTED_PROXY_NETWORK "${rawNetwork}" must be an IPv4 CIDR such as 10.0.0.0/16`);
  }
  const nearestProxies = new BlockList();
  nearestProxies.addSubnet(networkAddress, prefix, 'ipv4');
  return (address, hop) => {
    if (hop >= hops) return false;
    if (hop > 0) return true;
    const ipv4 = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
    return isIP(ipv4) === 4 && nearestProxies.check(ipv4, 'ipv4');
  };
}
