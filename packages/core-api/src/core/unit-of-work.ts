import { AsyncLocalStorage } from 'node:async_hooks';
import { Prisma, type PrismaClient } from '@prisma/client';
import { outsideQueryUsage } from './request-query-usage';
import { readMemoMark } from './request-read-memo';

/**
 * One unit of work: every write a request or a job makes commits together or not at all (#3005,
 * `rules/architecture-rules.md` §5 *What shares a transaction*).
 *
 * Every POST, PUT, PATCH and DELETE route and every background job runs inside one. Repositories
 * are built once with the app's client; that client is `unitOfWorkClient(...)`, which hands each
 * model call to the transaction of the unit of work that is open, so no service passes a
 * transaction around. Outside a unit of work reads go to the plain client, and a write throws
 * `WriteOutsideUnitOfWorkError`: a GET that writes, or a timer that forgot its unit of work, is a
 * programming error and fails loudly instead of committing half of something.
 *
 * Nothing that leaves the process runs inside a unit of work: a CDN purge or a job runner kick is
 * an `afterCommit` hook, a provider fetch or an email send happens before or after it.
 */

interface UnitOfWorkScope {
  readonly tx: Prisma.TransactionClient;
  readonly afterCommit: Array<() => void>;
  readonly afterEnd: Array<() => void>;
  readonly kept: Array<() => Promise<unknown>>;
  /** Savepoints open on the transaction now: more than enclose the running code means two run at once. */
  savepointsOpen: number;
  /** The row locks the unit holds, by table and row id, at the strongest strength taken (`RowLocks`, #3731). */
  readonly rowLocksHeld: Map<string, RowLockStrength>;
  /** Whether the unit has taken a Season competition's or phase's row, the last locks of the order (#3888). */
  statusLocksTaken: boolean;
  /** What the unit's work reported for the status refresh that closes it (`refreshStatusesAtClose`, #4068). */
  readonly statusMoves: StatusMoves[];
  /** That refresh, from the first report; run only while a report stands. */
  statusRefresh: StatusRefresh | null;
  /** Whether the unit is closing: its work is done and the status refresh has begun. */
  closing: boolean;
}

/** What one step of a unit reports for the status refresh that closes it (#4068). */
export interface StatusMoves {
  /** The Season competitions a real slot of which the step moved. */
  readonly movedCompetitionIds: readonly string[];
  /** The events that play a FINAL whose result the step may have changed: their competitions' champions follow it. */
  readonly finalEventIds: readonly string[];
}

/** Refreshes the Season competitions, and their phases, that everything the unit reported reaches. */
export type StatusRefresh = (moves: readonly StatusMoves[]) => Promise<void>;

/**
 * Postgres's row lock strengths, weakest first: each blocks every lock the ones below it block,
 * and more. A unit holding a row at one strength holds it at every weaker one.
 */
export enum RowLockStrength {
  KEY_SHARE = 1,
  SHARE = 2,
  NO_KEY_UPDATE = 3,
  UPDATE = 4,
}

/**
 * Of `ids` in `table`, the rows the open unit of work does not yet hold at `strength` or stronger,
 * in the order given (#3731): taking a lock the unit holds is a no-op to the database, so `RowLocks`
 * skips the round trip. With no unit open, every id: `RowLocks` refuses to lock there anyway.
 */
export function rowLocksNotHeld(table: string, ids: readonly string[], strength: RowLockStrength): string[] {
  const held = scope.getStore()?.rowLocksHeld;
  if (held === undefined) return [...ids];
  return ids.filter((id) => (held.get(`${table}:${id}`) ?? 0) < strength);
}

/** Records that the open unit of work now holds these rows of `table` at `strength`, keeping a stronger lock it held. */
export function rememberRowLocks(table: string, ids: readonly string[], strength: RowLockStrength): void {
  const held = scope.getStore()?.rowLocksHeld;
  if (held === undefined) return;
  for (const id of ids) {
    const key = `${table}:${id}`;
    if ((held.get(key) ?? 0) < strength) held.set(key, strength);
  }
}

/** Records that the open unit of work took a Season competition's or phase's row lock (#3888). */
export function rememberStatusLocks(): void {
  const open = scope.getStore();
  if (open !== undefined) open.statusLocksTaken = true;
}

/** Whether the open unit of work took a Season competition's or phase's row lock, after which no other lock may come. */
export function statusLocksTaken(): boolean {
  return scope.getStore()?.statusLocksTaken ?? false;
}

/**
 * Reports a step's moves for the Season competition and phase status refresh, which the open unit
 * of work runs once, as its last step before it commits, over every report made in it (#4068).
 *
 * For the work that takes the unit's final locks, and only that. Those rows are the last of the
 * lock order, so a refresh run where a derivation ends would refuse every lock of the steps after
 * it; run as the unit closes, nothing is left to come after it. It is inside the transaction: its
 * writes commit with the unit's, and its failure rolls them all back. It is not a "before commit"
 * hook for follow-up work: that is a domain event's handler, or a service call where its result is
 * needed (`architecture-rules.md` §4). Until the unit closes, a competition's and a phase's status
 * read as they stood before it (`architecture-rules.md` §5 *What shares a transaction*).
 *
 * Throws with no unit open, where there is nothing to close; once the refresh has begun, when a
 * report would be lost; and when `refresh` is not the function the unit already closes with, which
 * would never run.
 */
export function refreshStatusesAtClose(moves: StatusMoves, refresh: StatusRefresh): void {
  const open = scope.getStore();
  if (open === undefined) throw new Error('A status refresh needs an open unit of work: it is the step that closes one');
  if (open.closing) throw new Error('A status move was reported after the unit of work began its closing refresh, so nothing would refresh it');
  if (open.statusRefresh !== null && open.statusRefresh !== refresh) throw new Error('A unit of work closes with one status refresh, and a second, different one was given');
  open.statusRefresh = refresh;
  open.statusMoves.push(moves);
}

/** Closes the unit once its work is done: the status refresh over everything reported, after which no other row lock may come. */
async function closeUnit(open: UnitOfWorkScope): Promise<void> {
  if (open.statusRefresh === null || open.statusMoves.length === 0) return;
  open.closing = true;
  open.statusLocksTaken = true;
  await open.statusRefresh(open.statusMoves);
}

const scope = new AsyncLocalStorage<UnitOfWorkScope>();

/**
 * Where a unit of work reports what it does not throw: a failed after-commit hook or rollback
 * record, and a unit that held its transaction too long (`SLOW_UNIT_OF_WORK_MS`).
 */
export interface UnitOfWorkFailureLog {
  error(bindings: { action: string; err: unknown }, message: string): void;
  warn(bindings: { action: string; data: Readonly<Record<string, unknown>> }, message: string): void;
}

/** Until the app names its logger, what a unit reports still goes out, as a process warning. */
let failureLog: UnitOfWorkFailureLog = {
  error({ action, err }, message) {
    process.emitWarning(`${message} (${action}): ${err instanceof Error ? err.message : String(err)}`);
  },
  warn({ action, data }, message) {
    process.emitWarning(`${message} (${action}): ${JSON.stringify(data)}`);
  },
};

/**
 * What the units of work opened under one entry point are called in the log (#3739): the route,
 * the job's type with the part of a job in parts, or the sweep, and the ids the entry point
 * already holds (a job's id, its sport league or event).
 */
interface UnitOfWorkName {
  readonly entry: 'route' | 'job' | 'sweep';
  readonly name: string;
  readonly part?: string;
  readonly ids?: Readonly<Record<string, string | undefined>>;
}

const names = new AsyncLocalStorage<UnitOfWorkName>();

/**
 * Runs `work` with every unit of work it opens named `name`. The three entry points call it, each
 * once around its work: the write routes' plugin, the job runner and a sweep's run. A service or
 * adapter never does: a unit is named by what started it, not by what runs in it.
 */
export function namingUnitsOfWork<T>(name: UnitOfWorkName, work: () => T): T {
  return names.run(name, work);
}

/**
 * Runs `work` with its units of work named as a part of what is running: the job runner calls it
 * around each part of a job in parts, so a slow part is reported by its own name.
 */
export function namingUnitsOfWorkPart<T>(part: string, work: () => T): T {
  const name = names.getStore();
  return name === undefined ? work() : names.run({ ...name, part }, work);
}

/** Names the logger that hears of after-commit hooks and kept writes that failed, and of slow units. The app calls it once at startup. */
export function logUnitOfWorkFailuresTo(log: UnitOfWorkFailureLog): void {
  failureLog = log;
}

/** How many `mayFailOnConstraint` savepoints enclose the running code, within its unit of work. */
const savepointDepth = new AsyncLocalStorage<number>();

/**
 * Set inside `writesCommitOneByOne`: work whose writes each commit alone, as every write did before
 * #3005. Each use names its reason: a batch loop whose every batch is one statement, or a claim
 * and a mark around an outside call. No job runs this way: each fetches, then writes in one unit.
 */
const oneByOne = new AsyncLocalStorage<string>();

/** The plain client a `unitOfWorkClient` wraps, for starting a transaction. */
const BASE = Symbol('unitOfWorkBase');

/** The mark of the app's client. It exists only as a type: nothing can be given it but by `unitOfWorkClient`. */
declare const GUARDED: unique symbol;

/**
 * The app's database client (#3697): the one `unitOfWorkClient` makes, which runs each call on the
 * open unit of work and refuses a write outside one. Everything that holds a database client to
 * write through holds this type, so a plain `PrismaClient`, which would let a stray write
 * through, does not compile there. Only `unitOfWorkClient` produces it; nothing casts to it.
 */
export type AppDatabase = PrismaClient & { readonly [GUARDED]: true };

/** The mark alone, for a holder of part of the app's client (the row locks' raw statements). */
export type Guarded = Pick<AppDatabase, typeof GUARDED>;

/** Model delegate methods that write. */
const WRITE_METHODS = new Set([
  'create', 'createMany', 'createManyAndReturn',
  'update', 'updateMany', 'updateManyAndReturn', 'upsert',
  'delete', 'deleteMany',
]);

/** Raw statements that write. `$queryRaw` only reads in this codebase: the row locks and due-row claims (`adapters/row-locks.ts`, `adapters/due-row-claims.ts`). */
const RAW_WRITES = new Set(['$executeRaw', '$executeRawUnsafe']);

/**
 * How long one unit of work may hold its transaction open, wait for a connection to start one, and
 * wait for any one row lock inside it (#3071). The lock wait is the unit's first statement, set for
 * its transaction alone, so the pooled connection is back on the server's default afterwards.
 */
export interface UnitOfWorkLimits {
  readonly timeoutMs: number;
  readonly maxWaitMs: number;
  readonly lockTimeoutMs: number;
}

/**
 * A write route's limits: the slowest write route (a commissioner's bulk invite or a root admin's
 * season import) finishes well inside them. A route that meets a job's lock gives up after 5 s
 * rather than hanging to its limit (#3071). `architecture-rules.md` §5 records them.
 */
export const ROUTE_UNIT_OF_WORK: UnitOfWorkLimits = { timeoutMs: 30_000, maxWaitMs: 10_000, lockTimeoutMs: 5_000 };

/**
 * How long a unit of work may hold its transaction before it is reported (#3739): one number for
 * every route, job and sweep, set below the 5 s a write route waits for a lock
 * (`ROUTE_UNIT_OF_WORK.lockTimeoutMs`), since a unit that holds a row longer than that turns a
 * person's write behind it into a 503 `BUSY_TRY_AGAIN`. A unit past it still commits; the warning
 * (`unitOfWork.slow`) says which one to split or speed up before that happens.
 */
const SLOW_UNIT_OF_WORK_MS = 3_000;

/**
 * A job's limits: a job that writes a whole season or field in one unit of work. A job longer than
 * this splits its work into batches, each its own unit of work. It waits longer for a lock than a
 * route does: an attempt that gives up is tried again on the runner's delays, and nobody watches it.
 */
export const JOB_UNIT_OF_WORK: UnitOfWorkLimits = { timeoutMs: 120_000, maxWaitMs: 10_000, lockTimeoutMs: 30_000 };

/**
 * A unit of work that could not get its lock or its connection in time (#3071): 503, code
 * `BUSY_TRY_AGAIN`, `Retry-After: 2`. Nothing is wrong with the request and no rule refused it; the
 * same request goes through in a moment. A job's attempt that throws it fails and is tried again.
 *
 * Raised by code, never by message text, for exactly two cases today:
 * - a lock read (`adapters/row-locks.ts`, `adapters/due-row-claims.ts`) that waited past the unit's
 *   lock limit: Prisma's `P2010` carrying Postgres `55P03`;
 * - a unit that could not get a pooled connection within its `maxWaitMs`: Prisma's `P2028`, read
 *   only when the unit's work never started. `P2028` is every transaction-manager error, so one
 *   after the work began (the unit ran past its `timeoutMs`, or its transaction is gone) stays the
 *   error it is: a 500 for a route, a failed attempt for a job.
 *
 * A model call (`update`, `create`, ...) that meets a lock also gives up at the limit, but Prisma
 * 6 reports it with no code, so it answers 500 and writes nothing until the client reports the
 * Postgres code (driver adapters, the Prisma upgrade on #1308). Its pinned test is in
 * `unit-of-work-lock-limits.integration.ts`.
 */
export class ServerBusyError extends Error {
  readonly statusCode = 503;
  readonly code = 'BUSY_TRY_AGAIN';
  /** Seconds a client waits before trying again: the `Retry-After` header a route answers with. */
  readonly retryAfterSeconds = 2;

  constructor(cause: unknown) {
    super('The server is busy with this data. Try again in a moment.', { cause });
    this.name = 'ServerBusyError';
  }
}

/** Postgres: a lock was not granted within `lock_timeout`. */
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Whether a unit's error is one `ServerBusyError` answers, read from the error's codes alone.
 * `started` is whether the transaction's work began: a `P2028` before it is the connection wait.
 */
function isBusy(error: unknown, started: boolean): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2028') return !started;
  const meta: unknown = error.meta;
  return error.code === 'P2010' && typeof meta === 'object' && meta !== null && Reflect.get(meta, 'code') === LOCK_NOT_AVAILABLE;
}

/**
 * A write made with no unit of work open: a GET that writes, or work that forgot to open one
 * (#3005). A programming error, so a 500. Its code is listed, so the answer names it and the route
 * table asserts no read ever answers it; `model` and `operation` (the Prisma model, or `$raw` for a
 * raw statement, and the method) go to the request's log with the route, and stay out of the answer.
 */
class WriteOutsideUnitOfWorkError extends Error {
  readonly statusCode = 500;
  readonly code = 'WRITE_OUTSIDE_UNIT_OF_WORK';

  constructor(readonly model: string, readonly operation: string) {
    super('A write ran outside a unit of work. Writes run only inside a write route, a job, or unitOfWork(): see rules/architecture-rules.md §5.');
    this.name = 'WriteOutsideUnitOfWorkError';
  }
}

/**
 * Refuses a write made with no unit of work open: reports it, then throws (#3697). The report goes
 * to the one sink (`logUnitOfWorkFailuresTo`) before the throw, in every environment, so a caller
 * whose `catch` absorbs the error (a best-effort side effect, a sweep that must keep its timer)
 * cannot hide it: the app logs it at error with the model, the operation and the stack, and the
 * integration harness fails the test during which it fired.
 */
function refuseWrite(model: string, operation: string): never {
  const refused = new WriteOutsideUnitOfWorkError(model, operation);
  failureLog.error({ action: 'unitOfWork.writeOutside', err: refused }, 'A write was refused because no unit of work was open');
  throw refused;
}

/** Whether a unit of work is open here. */
export function inUnitOfWork(): boolean {
  return scope.getStore() !== undefined;
}

/**
 * Runs `hook` once the open unit of work commits, and never if it rolls back; runs it now when none
 * is open. For calls that leave the process (a CDN purge) or start other work (a runner kick) that
 * must see the committed rows.
 */
export function afterCommit(hook: () => void): void {
  const open = scope.getStore();
  if (open) open.afterCommit.push(hook);
  else hook();
}

/**
 * Writes `record` whatever becomes of the open unit of work: once it ends, committed or rolled
 * back, in a unit of work of its own; now when none is open. For the one write a refusal or a
 * failure must not take with it (a failed try's count, ending a session whose token was replayed):
 * the throw that follows would roll it back with the rest, and it still has to land if a caller
 * catches that throw and the unit commits.
 *
 * `record` runs after the open unit's rows are settled, so it must not depend on a row that unit
 * wrote: after a rollback the row is gone. A record that fails is logged and changes nothing about
 * the outcome: the work's answer or error is still the one that goes out.
 */
export async function keepWhateverTheOutcome(record: () => Promise<unknown>): Promise<void> {
  const open = scope.getStore();
  if (open) open.kept.push(record);
  else await record();
}

/**
 * Runs when the open unit of work ends, committed or rolled back; now when none is open. For
 * in-process state that must not settle while the transaction's rows are still unseen by others.
 */
export function afterUnitOfWork(hook: () => void): void {
  const open = scope.getStore();
  if (open) open.afterEnd.push(hook);
  else hook();
}

/**
 * Runs `work` with each write committing on its own, as before #3005: for a batch loop whose every
 * batch is one statement, and for claims and marks around a call that leaves the process.
 * `reason` says which. A unit of work opened inside still holds its own writes.
 */
export function writesCommitOneByOne<T>(reason: string, work: () => T): T {
  return oneByOne.run(reason, () => scope.exit(work));
}

/**
 * Runs a write that may fail on a constraint the caller answers (a unique key taken, a row still
 * named), so that inside a unit of work its failure undoes only itself: Postgres aborts a whole
 * transaction on a failed statement, and the caller's next query would fail with it. Outside a
 * unit of work it just runs. Its failure still throws for the caller to answer.
 *
 * Never run two at once within one unit of work (a `Promise.all` over such writes): they share the
 * transaction, and the first one's rollback would undo the other's savepoint. One started while
 * another is open beside it (not around it) throws, so the misuse fails instead of undoing the
 * wrong write.
 *
 * An undone savepoint leaves the unit as it was when the step began (#3061): the `afterCommit`
 * hooks queued inside it are dropped, since a hook never runs after a rollback, the status moves
 * reported inside it are too (#4068), since the slots did not move, and the request's
 * read memo forgets every read made inside it, since those reads saw rows that are gone. The
 * `afterUnitOfWork` hooks and `keepWhateverTheOutcome` records queued inside it stay: they run
 * whatever the outcome by their own promise. A kept step keeps everything it queued.
 */
export async function mayFailOnConstraint<T>(work: () => Promise<T>): Promise<T> {
  const open = scope.getStore();
  if (!open) return work();
  const depth = savepointDepth.getStore() ?? 0;
  if (open.savepointsOpen !== depth) {
    throw new Error('mayFailOnConstraint ran beside another on the same unit of work; run them one after another');
  }
  open.savepointsOpen += 1;
  try {
    // Transaction control, like BEGIN and COMMIT, is not one of the request's queries (its budget).
    // A savepoint, which Prisma's interactive transactions cannot open: one of the few raw statements (`repository-client.ts`).
    await outsideQueryUsage(async () => { await open.tx.$executeRaw`SAVEPOINT may_fail_on_constraint`; });
    const hooksBefore = open.afterCommit.length;
    const statusMovesBefore = open.statusMoves.length;
    const restoreReads = readMemoMark();
    // Postgres releases a lock taken inside a savepoint rolled back to, so the unit forgets it too (#3731).
    const locksBefore = new Map(open.rowLocksHeld);
    const statusLocksBefore = open.statusLocksTaken;
    try {
      const result = await savepointDepth.run(depth + 1, work);
      await outsideQueryUsage(async () => { await open.tx.$executeRaw`RELEASE SAVEPOINT may_fail_on_constraint`; });
      return result;
    } catch (error) {
      // Undoes only the failed write, keeping the transaction usable, and what the step queued in memory with it.
      await outsideQueryUsage(async () => { await open.tx.$executeRaw`ROLLBACK TO SAVEPOINT may_fail_on_constraint`; });
      open.afterCommit.splice(hooksBefore);
      open.statusMoves.splice(statusMovesBefore);
      restoreReads();
      open.rowLocksHeld.clear();
      for (const [key, strength] of locksBefore) open.rowLocksHeld.set(key, strength);
      // A Season competition or phase lock taken inside the step went with it, so later locks are allowed again.
      open.statusLocksTaken = statusLocksBefore;
      throw error;
    }
  } finally {
    open.savepointsOpen -= 1;
  }
}

/** Runs `work` with no unit of work open, for detached work a request starts but does not wait for. */
export function outsideUnitOfWork<T>(work: () => T): T {
  return scope.exit(work);
}

/**
 * Runs `work` as one unit of work: its writes commit together when it returns and roll back when it
 * throws; its `afterCommit` hooks run after the commit. The status refresh its work asked for
 * (`refreshStatusesAtClose`) runs once `work` returns, before the commit. Inside an open unit of work it joins it,
 * so a service that opens one can be called from a route or job that already has.
 */
export function unitOfWork<T>(client: AppDatabase, work: () => Promise<T>, limits: UnitOfWorkLimits): Promise<T> {
  return unitOfWorkOn(baseOf(client), work, limits);
}

/** `unitOfWork` on the plain client the app's client wraps. */
async function unitOfWorkOn<T>(base: PrismaClient, work: () => Promise<T>, limits: UnitOfWorkLimits): Promise<T> {
  if (scope.getStore()) return work();
  const hooks: Array<() => void> = [];
  const ended: Array<() => void> = [];
  const kept: Array<() => Promise<unknown>> = [];
  const writeKept = async (): Promise<void> => {
    for (const record of kept) {
      // A record that fails is reported; the work's answer or error is still the one that goes out.
      try {
        await unitOfWorkOn(base, record, limits);
      } catch (recordError) {
        failureLog.error({ action: 'unitOfWork.keptWrite.failed', err: recordError }, 'A write kept whatever the outcome failed');
      }
    }
  };
  let result: T;
  let started = false;
  // From the transaction's first statement to its commit or rollback: how long its locks were held.
  let beganAt = 0;
  const reportIfSlow = (): void => {
    if (!started) return;
    const durationMs = Math.round(performance.now() - beganAt);
    if (durationMs < SLOW_UNIT_OF_WORK_MS) return;
    const name = names.getStore();
    failureLog.warn({
      action: 'unitOfWork.slow',
      data: { entry: name?.entry ?? 'unnamed', name: name?.name ?? 'unnamed', ...(name?.part !== undefined && { part: name.part }), ...name?.ids, durationMs, slowAfterMs: SLOW_UNIT_OF_WORK_MS },
    }, 'A unit of work held its transaction long enough to make a write behind it wait');
  };
  try {
    result = await base.$transaction(
      async (tx) => {
        started = true;
        beganAt = performance.now();
        // The unit's first statement, for this transaction alone (`is_local`): no other code sets a
        // lock limit, and the next unit on this connection starts from the server's default. It
        // reads no data, so a request's query count leaves it out. A Prisma query runs when it is
        // awaited, so the await sits inside the uncounted scope.
        await outsideQueryUsage(async () => { await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${limits.lockTimeoutMs}ms`}, true)`; });
        const open: UnitOfWorkScope = {
          tx, afterCommit: hooks, afterEnd: ended, kept, savepointsOpen: 0, rowLocksHeld: new Map(), statusLocksTaken: false, statusMoves: [], statusRefresh: null, closing: false,
        };
        return scope.run(open, async () => {
          const answer = await work();
          await closeUnit(open);
          return answer;
        });
      },
      { timeout: limits.timeoutMs, maxWait: limits.maxWaitMs },
    );
  } catch (error) {
    reportIfSlow();
    for (const hook of ended) runReporting(hook, 'unitOfWork.afterEnd.failed');
    await writeKept();
    throw isBusy(error, started) ? new ServerBusyError(error) : error;
  }
  reportIfSlow();
  for (const hook of ended) runReporting(hook, 'unitOfWork.afterEnd.failed');
  // The writes have committed: a hook that fails is reported and the rest still run.
  for (const hook of hooks) runReporting(hook, 'unitOfWork.afterCommit.failed');
  await writeKept();
  return result;
}

function runReporting(hook: () => void, action: string): void {
  try {
    hook();
  } catch (error) {
    failureLog.error({ action, err: error }, 'A hook after a unit of work failed');
  }
}

function baseOf(client: PrismaClient): PrismaClient {
  const base: unknown = Reflect.get(client, BASE);
  return base === undefined ? client : base as PrismaClient;
}

/**
 * A raw-statement method of the open transaction, bound to it. The caller invokes it on the app's
 * client (`prisma.$queryRaw\`…\``), and Prisma runs a raw statement on the client it is called on:
 * unbound, it would run on the plain client, outside the transaction, and a row lock taken that
 * way would be released at once.
 */
function rawOn(tx: Prisma.TransactionClient, method: string): unknown {
  const raw = Reflect.get(tx, method) as (...args: unknown[]) => unknown;
  return raw.bind(tx);
}

/** Whether a client property is a model delegate (`prisma.league`), not a `$` method. */
function isModel(property: string | symbol, value: unknown): value is object {
  return typeof property === 'string' && !property.startsWith('$') && typeof value === 'object' && value !== null;
}

/** A model delegate whose writes throw: what a client outside a unit of work hands out. */
function readOnlyDelegate(model: string, delegate: object): object {
  return new Proxy(delegate, {
    get(target, method, receiver): unknown {
      if (typeof method === 'string' && WRITE_METHODS.has(method)) {
        return () => refuseWrite(model, method);
      }
      return Reflect.get(target, method, receiver) as unknown;
    },
  });
}

/** Runs a batch `$transaction([...])` on the open transaction, in order. */
async function inOrder(operations: readonly PromiseLike<unknown>[]): Promise<unknown[]> {
  const results: unknown[] = [];
  for (const operation of operations) results.push(await operation);
  return results;
}

/**
 * The app's client. Each model call goes to the open unit of work's transaction; with none open,
 * reads go to `base` and writes throw, unless writes commit one by one there
 * (`writesCommitOneByOne`). `$transaction(fn)` opens a unit of work, or joins the open one.
 */
export function unitOfWorkClient(base: PrismaClient): AppDatabase {
  // The one place the mark is given: the proxy below is what the type promises.
  return new Proxy(base, {
    get(target, property, receiver): unknown {
      if (property === BASE) return target;
      const open = scope.getStore();
      if (property === '$transaction') {
        return (work: unknown, options?: { timeout?: number; maxWait?: number }) => {
          if (typeof work === 'function') {
            const run = work as (tx: Prisma.TransactionClient) => Promise<unknown>;
            if (open) return run(open.tx);
            // The route's limits, whoever calls: no job reaches here, as each runs in its own unit.
            return unitOfWorkOn(target, () => run((scope.getStore() as UnitOfWorkScope).tx), {
              timeoutMs: options?.timeout ?? ROUTE_UNIT_OF_WORK.timeoutMs,
              maxWaitMs: options?.maxWait ?? ROUTE_UNIT_OF_WORK.maxWaitMs,
              lockTimeoutMs: ROUTE_UNIT_OF_WORK.lockTimeoutMs,
            });
          }
          const operations = work as readonly PromiseLike<unknown>[];
          return open ? inOrder(operations) : target.$transaction(operations as Prisma.PrismaPromise<unknown>[]);
        };
      }
      if (typeof property === 'string' && RAW_WRITES.has(property)) {
        if (open) return rawOn(open.tx, property);
        if (oneByOne.getStore() === undefined) return () => refuseWrite('$raw', property);
        return Reflect.get(target, property, receiver) as unknown;
      }
      if (open && (property === '$queryRaw' || property === '$queryRawUnsafe')) {
        return rawOn(open.tx, property);
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      if (!isModel(property, value)) return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      if (open) return Reflect.get(open.tx, property) as unknown;
      return oneByOne.getStore() === undefined ? readOnlyDelegate(String(property), value) : value;
    },
  }) as AppDatabase;
}
