/**
 * The boards this task computed lately, each kept under the key its inputs' versions gave when it
 * was computed (#3089). A board is a pure function of its inputs, so a read asks for the key
 * first and is answered from the kept board only while the key is the same: a change to any input
 * gives another key, and a stale hit cannot happen. Nothing is written to the database.
 *
 * The key is the caller's, read by `readKeys` in a fixed number of statements, in two parts:
 *
 * - `structural`: what makes a prior board wrong (the contest, its entries, which picks are
 *   revealed);
 * - `results`: what makes a prior board merely late (the covered events' results).
 *
 * What a read gets, by how its key differs from the kept board's:
 *
 * - **the same:** the kept board, after the key read alone;
 * - **only `results` moved**, and the kept board was current within `maxStaleMs`: the kept board
 *   at once, under its own ETag, while the new board is computed in the background. The next read
 *   after that lands gets the new board. A background computation that fails is logged and the
 *   next read starts it again;
 * - **`structural` moved, nothing is kept, or the kept board was last current longer ago than
 *   `maxStaleMs`:** the read waits for the computation, and its failure is the read's.
 *
 * "Last current" is the last moment this task read a key the kept board matched, so no read is
 * ever answered with a board more than `maxStaleMs` behind its inputs, and a computation that
 * keeps failing turns into waits and errors rather than an old board.
 *
 * Time alone also changes a board: a start reveals picks it did not show. Each board says when
 * (`validUntil`, worked out by the board's own computation, so the reveal rule has one home), and a
 * kept board is never sent from then on: the read waits, as for a structural change.
 *
 * Readers asking for the same key at once share one computation. The ETag is the hash of the key
 * of the board sent and its `validUntil`, so it is the same on every task and always names the
 * board the reader got. The boards one `getMany` computes share one batch (`newBatch`), so their
 * reads can be answered together.
 *
 * The key is always read before the board is computed, and the computation runs outside the
 * request's read memo, so a kept board is never older than its key. Inside a unit of work the
 * board is computed and nothing is kept or shared: the unit sees its own uncommitted rows.
 *
 * Kept boards are shared between readers: treat them as read-only.
 */
import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import { readMillisecondsSetting } from '../../core/read-cache';
import { REQUEST_QUERY_BUDGET, countingQueriesOf } from '../../core/request-query-usage';
import { outsideReadMemo, runWithReadMemo } from '../../core/request-read-memo';
import { outsideRequest } from '../../core/request-scope';
import { inUnitOfWork } from '../../core/unit-of-work';
import type { LeaderboardKind } from '@poolmaster/shared/domain';

/** How long ago a kept board may last have been current and still be sent while its successor computes. */
const LEADERBOARD_CACHE_MAX_STALE_MS = 60_000;

/** How many boards a task keeps; the least recently read goes first. */
const LEADERBOARD_CACHE_MAX_BOARDS = 2_000;

/** The max stale age from `LEADERBOARD_CACHE_MAX_STALE_MS`, in milliseconds, else 60 seconds. 0 never sends a late board. */
export function readLeaderboardCacheMaxStaleMs(env: NodeJS.ProcessEnv): number {
  return readMillisecondsSetting(env, 'LEADERBOARD_CACHE_MAX_STALE_MS', LEADERBOARD_CACHE_MAX_STALE_MS);
}

/**
 * The bound from `LEADERBOARD_CACHE_MAX_BOARDS`, else 2,000. 0 keeps nothing, so every read
 * computes. Anything but a whole number of 0 or more refuses to start rather than guess.
 */
export function readLeaderboardCacheMaxBoards(env: NodeJS.ProcessEnv): number {
  const raw = env['LEADERBOARD_CACHE_MAX_BOARDS'];
  if (raw === undefined || raw === '') return LEADERBOARD_CACHE_MAX_BOARDS;
  const boards = Number(raw);
  if (!Number.isInteger(boards) || boards < 0) {
    throw new Error(`LEADERBOARD_CACHE_MAX_BOARDS must be a whole number of boards, 0 or more; got "${raw}"`);
  }
  return boards;
}

/** Which board: one is kept per contest and shown slot (`null`: the board a read naming no event gets). */
export interface BoardSubject {
  contestId: string;
  kind: LeaderboardKind;
  shownSlot: string | null;
}

/** The versions of a board's inputs, as two opaque strings; see the file comment for what each part holds. */
export interface LeaderboardKey {
  structural: string;
  results: string;
}

/** A board as a read is answered: the board, its ETag, and the moment its computation began. */
export interface CachedLeaderboard<Board> {
  etag: string;
  computedAt: Date;
  board: Board;
}

/** A board as the store keeps it. */
export interface KeptLeaderboard<Board> extends CachedLeaderboard<Board> {
  key: LeaderboardKey;
  /** The moment time alone changes the board (a start that reveals picks): it is not sent after it. Null when none is due. */
  validUntil: Date | null;
  /** The last moment a read's key matched this board. */
  currentAt: Date;
}

/**
 * Where kept boards live. In memory per task today; the interface is asynchronous so that a
 * shared store can replace it with no change to `LeaderboardCache` or its callers.
 */
export interface LeaderboardStore<Board> {
  /** The board kept for `subject`, marked as read just now. */
  find(subject: BoardSubject): Promise<KeptLeaderboard<Board> | null>;
  /** Keeps `kept` for `subject`, unless the board kept there began computing later. */
  keep(subject: BoardSubject, kept: KeptLeaderboard<Board>): Promise<void>;
  /** Marks the board kept for `subject` as current at `at`, when it is still the one `etag` names. */
  confirm(subject: BoardSubject, etag: string, at: Date): Promise<void>;
}

/** The store's name for a subject's board. A map key only: nothing reads it back. */
function placeOf(subject: BoardSubject): string {
  return JSON.stringify([subject.contestId, subject.kind, subject.shownSlot]);
}

/** One task's boards, at most `maxBoards` of them: the least recently read is dropped first. */
export class InMemoryLeaderboardStore<Board> implements LeaderboardStore<Board> {
  /** In order of last read, oldest first. */
  private readonly boards = new Map<string, KeptLeaderboard<Board>>();

  constructor(private readonly maxBoards: number) {}

  /**
   * The board kept for a contest's leaderboard, for the cache to answer a read from; counts as a
   * read, so the board is dropped later. Null when none is kept.
   */
  find(subject: BoardSubject): Promise<KeptLeaderboard<Board> | null> {
    const place = placeOf(subject);
    const kept = this.boards.get(place);
    if (kept === undefined) return Promise.resolve(null);
    this.boards.delete(place);
    this.boards.set(place, kept);
    return Promise.resolve(kept);
  }

  /**
   * Keeps a board the cache just computed, dropping the least recently read past `maxBoards`. A
   * board that began computing earlier never replaces a later one.
   * Don't use for: marking a kept board as still current. Use `confirm`.
   */
  keep(subject: BoardSubject, kept: KeptLeaderboard<Board>): Promise<void> {
    const place = placeOf(subject);
    const held = this.boards.get(place);
    if (held !== undefined && held.computedAt > kept.computedAt) return Promise.resolve();
    this.boards.delete(place);
    this.boards.set(place, kept);
    for (const oldest of this.boards.keys()) {
      if (this.boards.size <= this.maxBoards) break;
      this.boards.delete(oldest);
    }
    return Promise.resolve();
  }

  /**
   * Records that the kept board was still current at `at`, when a read's key matched it. Does
   * nothing when another board has replaced the one `etag` names.
   * Don't use for: storing a new board. Use `keep`.
   */
  confirm(subject: BoardSubject, etag: string, at: Date): Promise<void> {
    const place = placeOf(subject);
    const held = this.boards.get(place);
    if (held !== undefined && held.etag === etag && held.currentAt < at) {
      this.boards.set(place, { ...held, currentAt: at });
    }
    return Promise.resolve();
  }
}

/**
 * The strong ETag of the board `key` gives for `subject`, computed while time alone changes it no
 * sooner than `validUntil`: the same on every task. A board computed after a reveal has another
 * `validUntil`, so another tag, though no input version moved.
 */
function leaderboardKeyEtag(subject: BoardSubject, key: LeaderboardKey, validUntil: Date | null): string {
  const hash = createHash('sha256')
    .update(JSON.stringify([subject.contestId, subject.kind, subject.shownSlot, key.structural, key.results, validUntil?.toISOString() ?? null]))
    .digest('base64url');
  return `"lb-${hash}"`;
}

/**
 * The tag of a board narrowed to My entries or a search (#3173): the whole board's tag with what
 * narrowed it, so a narrowed answer never shares a tag with the whole board or another narrowing,
 * and a viewer whose team changes gets the new rows, not a 304. `mineOf` is the viewer's team when
 * My entries was asked (null when they hold none), undefined when it was not.
 */
export function narrowedEtag(etag: string, mineOf: string | null | undefined, search: string): string {
  const hash = createHash('sha256').update(JSON.stringify([etag, mineOf === undefined ? 'all' : mineOf, search])).digest('base64url');
  return `"lb-${hash}"`;
}

type CacheLogger = Pick<FastifyBaseLogger, 'info' | 'warn'>;

export interface LeaderboardCacheDeps<Subject extends BoardSubject, Board, Batch = undefined, Key extends LeaderboardKey = LeaderboardKey> {
  store: LeaderboardStore<Board>;
  /**
   * The key of each subject as its inputs stand now, in a fixed number of statements however
   * many subjects are asked. A subject it leaves out is a fault.
   */
  readKeys(subjects: readonly Subject[]): Promise<Map<Subject, Key>>;
  /**
   * The subject's board from the rows as they stand. Everything it uses is read here, after the
   * key. `batch` is the one `newBatch` gave the getMany that asked, so boards computed together
   * can share their reads; null for a get, which computes one board on its own. `key` is the key
   * the board is computed under, for a computation that keeps a part of its own by what the
   * caller's key holds beside the two parts the cache compares.
   */
  compute(subject: Subject, batch: Batch | null, key: Key): Promise<Board>;
  /** What the boards one getMany computes share (batched reads); none when absent. */
  newBatch?: () => Batch;
  /** When time alone changes the board (#3114): a kept board is not sent from then on. Null when never. */
  validUntilOf(board: Board): Date | null;
  /** The board's size for the log: its rows. */
  sizeOf(board: Board): number;
  maxStaleMs: number;
  now: Clock;
  logger: CacheLogger;
}

/** Where a computation ran: for a waiting read, or behind a read answered with the prior board. */
const ComputedFor = {
  READ: 'READ',
  BACKGROUND: 'BACKGROUND',
} as const;
type ComputedFor = (typeof ComputedFor)[keyof typeof ComputedFor];

export class LeaderboardCache<Subject extends BoardSubject, Board, Batch = undefined, Key extends LeaderboardKey = LeaderboardKey> {
  /** Computations under way, by subject and key: readers of the same key share one. */
  private readonly inFlight = new Map<string, Promise<KeptLeaderboard<Board>>>();

  constructor(private readonly deps: LeaderboardCacheDeps<Subject, Board, Batch, Key>) {}

  /** The subject's board: kept when its key is unchanged, else as the file comment says. */
  async get(subject: Subject): Promise<CachedLeaderboard<Board>> {
    const keys = await this.keysOf([subject]);
    return this.boardFor(subject, keyIn(keys, subject), null);
  }

  private newBatch(): Batch | null {
    return this.deps.newBatch?.() ?? null;
  }

  /**
   * Each subject's board, after one key read for all of them. One board's failure leaves the
   * others answered: each subject has its own outcome.
   */
  async getMany(subjects: readonly Subject[]): Promise<Map<Subject, PromiseSettledResult<CachedLeaderboard<Board>>>> {
    if (subjects.length === 0) return new Map();
    const keys = await this.keysOf(subjects);
    const batch = this.newBatch();
    return new Map(await Promise.all(subjects.map(async (subject) => {
      const outcome: PromiseSettledResult<CachedLeaderboard<Board>> = await (async () => this.boardFor(subject, keyIn(keys, subject), batch))()
        .then((value) => ({ status: 'fulfilled' as const, value }), (reason: unknown) => ({ status: 'rejected' as const, reason }));
      return [subject, outcome] as const;
    })));
  }

  /** The key read never answers from the request's memo: a remembered row could be older than the board's. */
  private keysOf(subjects: readonly Subject[]): Promise<Map<Subject, Key>> {
    return outsideReadMemo(() => this.deps.readKeys(subjects));
  }

  private async boardFor(subject: Subject, key: Key, batch: Batch | null): Promise<CachedLeaderboard<Board>> {
    // A unit of work sees its own uncommitted rows, which no other reader may be handed.
    if (inUnitOfWork()) return answerOf(await this.computeBoard(subject, key, batch, ComputedFor.READ));

    const kept = await this.deps.store.find(subject);
    const now = this.deps.now();
    // A board past its `validUntil` shows less than time has revealed: it is never sent, late or not.
    const timely = kept !== null && (kept.validUntil === null || now < kept.validUntil);
    if (kept !== null && timely && kept.key.structural === key.structural) {
      if (kept.key.results === key.results) {
        await this.deps.store.confirm(subject, kept.etag, now);
        return answerOf(kept);
      }
      if (now.getTime() - kept.currentAt.getTime() < this.deps.maxStaleMs) {
        this.computeBehind(subject, key, batch);
        return answerOf(kept);
      }
    }
    return answerOf(await this.computeShared(subject, key, batch, ComputedFor.READ));
  }

  /** Starts the new board's computation without waiting for it; its failure is logged where it is computed. */
  private computeBehind(subject: Subject, key: Key, batch: Batch | null): void {
    outsideRequest(() => this.computeShared(subject, key, batch, ComputedFor.BACKGROUND)).catch(() => undefined);
  }

  /** The computation of `subject`'s board under `key` that is under way, else a new one, kept when it lands. */
  private computeShared(subject: Subject, key: Key, batch: Batch | null, computedFor: ComputedFor): Promise<KeptLeaderboard<Board>> {
    const flight = JSON.stringify([placeOf(subject), key.structural, key.results]);
    const underWay = this.inFlight.get(flight);
    if (underWay !== undefined) return underWay;
    const computing = (async () => {
      const computed = await this.computeBoard(subject, key, batch, computedFor);
      await this.deps.store.keep(subject, computed);
      return computed;
    })();
    this.inFlight.set(flight, computing);
    // Nothing replaces a computation under way (a second asker shares it), so it is still this one.
    const landed = (): void => {
      this.inFlight.delete(flight);
    };
    computing.then(landed, landed);
    return computing;
  }

  /** Computes the board, logging the contest, kind, milliseconds, statements and size (#3089 §4). */
  private computeBoard(subject: Subject, key: Key, batch: Batch | null, computedFor: ComputedFor): Promise<KeptLeaderboard<Board>> {
    const computedAt = this.deps.now();
    const startedAt = performance.now();
    return countingQueriesOf(async (usage) => {
      const measured = () => ({
        contestId: subject.contestId,
        kind: subject.kind,
        shownSlot: subject.shownSlot,
        computedFor,
        ms: Math.round(performance.now() - startedAt),
        statements: usage.queryCount,
      });
      try {
        // A memo of its own: no remembered row is older than the key, and a read the board's parts share is made once.
        const board = await runWithReadMemo(() => this.deps.compute(subject, batch, key));
        const data = { ...measured(), size: this.deps.sizeOf(board) };
        // No request owns a background computation, so its budget is checked here.
        if (data.statements > REQUEST_QUERY_BUDGET) {
          this.deps.logger.warn({ action: 'leaderboard.compute.queryBudget.exceeded', data: { ...data, budget: REQUEST_QUERY_BUDGET } }, 'Leaderboard computation ran more queries than the request budget');
        } else {
          this.deps.logger.info({ action: 'leaderboard.compute', data }, 'Leaderboard computed');
        }
        const validUntil = this.deps.validUntilOf(board);
        return { key, etag: leaderboardKeyEtag(subject, key, validUntil), computedAt, currentAt: computedAt, validUntil, board };
      } catch (err) {
        this.deps.logger.warn({ action: 'leaderboard.compute.failed', data: measured(), err }, 'Leaderboard computation failed');
        throw err;
      }
    });
  }
}

function keyIn<Subject extends BoardSubject, Key extends LeaderboardKey>(keys: Map<Subject, Key>, subject: Subject): Key {
  const key = keys.get(subject);
  if (key === undefined) throw new Error(`No leaderboard key was read for contest ${subject.contestId}`);
  return key;
}

function answerOf<Board>(kept: KeptLeaderboard<Board>): CachedLeaderboard<Board> {
  return { etag: kept.etag, computedAt: kept.computedAt, board: kept.board };
}
