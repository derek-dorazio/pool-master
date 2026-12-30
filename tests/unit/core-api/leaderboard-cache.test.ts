import {
  InMemoryLeaderboardStore,
  LeaderboardCache,
  readLeaderboardCacheMaxBoards,
  readLeaderboardCacheMaxStaleMs,
  type BoardSubject,
  type LeaderboardKey,
} from '../../../packages/core-api/src/modules/contests/leaderboard-cache';
import { LeaderboardKind } from '@poolmaster/contract';
import { REQUEST_QUERY_BUDGET, RequestQueryUsage, countingQueriesOf, runWithQueryUsage } from '../../../packages/core-api/src/core/request-query-usage';
import { memoizedRead, runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { inUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { asAppClient } from '../../support/prisma-double';
import { routeUnitOfWorkOverADouble, withUnitOfWork } from '../../support/unit-of-work';
import { z } from 'zod';

// The task's leaderboard cache (#3089 §2): a board is kept under the key its inputs gave, a
// results-only change sends the prior board while the new one computes, and anything else waits.

const T0 = new Date('2026-12-23T03:00:00.000Z');
const MAX_STALE_MS = 60_000;

interface Board {
  rows: string[];
  /** When time alone changes the board; none when absent. */
  validUntil?: Date;
}

const LoggedSchema = z.object({ action: z.string(), data: z.record(z.string(), z.unknown()) });
interface LogLine extends z.infer<typeof LoggedSchema> {
  level: 'info' | 'warn';
}

function subjectOf(contestId: string, shownSlot: string | null = null): BoardSubject {
  return { contestId, kind: LeaderboardKind.ROSTER, shownSlot };
}

/** A promise the test settles, for a computation it holds open. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every settled promise's followers run, so a background computation lands. */
async function landed(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

/**
 * A cache on a clock the test moves. `inputs` is what the key read and the computation see: each
 * contest's key, and the rows its board computes to. `compute` may be replaced per test.
 */
function setup(options: { maxBoards?: number; maxStaleMs?: number; store?: InMemoryLeaderboardStore<Board> } = {}) {
  let nowMs = T0.getTime();
  const keys = new Map<string, LeaderboardKey>();
  const rows = new Map<string, string[]>();
  const calls = { keyReads: 0, computes: [] as string[], batches: [] as (number | null)[] };
  let batches = 0;
  const lines: LogLine[] = [];
  const log = (level: LogLine['level']) => (line: unknown) => {
    lines.push({ level, ...LoggedSchema.parse(line) });
  };
  const behaviour = {
    compute: (subject: BoardSubject): Promise<Board> => Promise.resolve({ rows: [...(rows.get(subject.contestId) ?? [])] }),
  };
  const cache = new LeaderboardCache<BoardSubject, Board, number>({
    store: options.store ?? new InMemoryLeaderboardStore<Board>(options.maxBoards ?? 10),
    readKeys: (subjects) => {
      calls.keyReads += 1;
      return Promise.resolve(new Map(subjects.flatMap((subject) => {
        const key = keys.get(subject.contestId);
        return key ? [[subject, key] as const] : [];
      })));
    },
    compute: (subject, batch) => {
      calls.computes.push(subject.contestId);
      calls.batches.push(batch);
      return behaviour.compute(subject);
    },
    newBatch: () => {
      batches += 1;
      return batches;
    },
    validUntilOf: (board) => board.validUntil ?? null,
    sizeOf: (board) => board.rows.length,
    maxStaleMs: options.maxStaleMs ?? MAX_STALE_MS,
    now: () => new Date(nowMs),
    logger: { info: log('info'), warn: log('warn') },
  });
  const set = (contestId: string, key: LeaderboardKey, board: string[]) => {
    keys.set(contestId, key);
    rows.set(contestId, board);
  };
  return {
    cache,
    calls,
    lines,
    behaviour,
    set,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

/** Counts one query where it is called, as the counting Prisma client does for each it runs. */
function recordOne(): void {
  countingQueriesOf((usage) => {
    usage.record(1);
  });
}

const CONTEST = subjectOf('contest-1');

/** The ETag another task answers `subject`'s board with under `key`. */
async function etagOnAnotherTask(subject: BoardSubject, key: LeaderboardKey): Promise<string> {
  const task = setup();
  task.set(subject.contestId, key, []);
  return (await task.cache.get(subject)).etag;
}

describe('LeaderboardCache', () => {
  it('computes a board nothing is kept for, and answers the next read of the same key from the key read alone', async () => {
    const { cache, calls, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann', 'bob']);

    const first = await cache.get(CONTEST);
    const second = await cache.get(CONTEST);

    expect(first.board).toEqual({ rows: ['ann', 'bob'] });
    expect(second).toEqual(first);
    expect(calls).toEqual({ keyReads: 2, computes: ['contest-1'], batches: [null] });
  });

  it('never sends a kept board once its validUntil has passed: the read waits for a new board, under a new ETag though the key is the same (#3114)', async () => {
    const { cache, behaviour, set, advance } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);
    behaviour.compute = () => Promise.resolve({ rows: ['ann'], validUntil: new Date(T0.getTime() + 1_000) });
    const before = await cache.get(CONTEST);
    behaviour.compute = () => Promise.resolve({ rows: ['ann', 'bob'] });

    advance(999);
    const stillBefore = await cache.get(CONTEST);
    advance(1);
    const after = await cache.get(CONTEST);

    expect(stillBefore).toEqual(before);
    expect(after.board).toEqual({ rows: ['ann', 'bob'] });
    expect(after.etag).not.toBe(before.etag);
  });

  it('hands every board one getMany computes the same batch, a later getMany another, and a get none, since it computes one board (#3114)', async () => {
    const { cache, calls, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);
    set('contest-2', { structural: 's1', results: 'r1' }, ['bob']);
    set('contest-3', { structural: 's1', results: 'r1' }, ['cy']);

    set('contest-4', { structural: 's1', results: 'r1' }, ['dee']);

    await cache.getMany([subjectOf('contest-1'), subjectOf('contest-2')]);
    await cache.get(subjectOf('contest-3'));
    await cache.getMany([subjectOf('contest-4')]);

    expect(calls.batches).toEqual([1, 1, null, 2]);
  });

  it('shares one computation between readers asking for the same key at once', async () => {
    const { cache, calls, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, []);
    const computing = held<Board>();
    behaviour.compute = () => computing.promise;

    const readers = [cache.get(CONTEST), cache.get(CONTEST), cache.get(CONTEST)];
    await landed();
    computing.resolve({ rows: ['ann'] });

    expect((await Promise.all(readers)).map((read) => read.board.rows)).toEqual([['ann'], ['ann'], ['ann']]);
    expect(calls.computes).toEqual(['contest-1']);
  });

  it('answers a results-only change with the prior board under its own ETag at once, then the new board once it has computed', async () => {
    const { cache, calls, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann 10']);
    const prior = await cache.get(CONTEST);
    set('contest-1', { structural: 's1', results: 'r2' }, ['ann 12']);
    const computing = held<Board>();
    behaviour.compute = () => computing.promise;

    const whileComputing = await cache.get(CONTEST);
    const stillComputing = await cache.get(CONTEST);
    computing.resolve({ rows: ['ann 12'] });
    await landed();
    const after = await cache.get(CONTEST);

    expect(whileComputing).toEqual(prior);
    expect(stillComputing).toEqual(prior);
    expect(after.board).toEqual({ rows: ['ann 12'] });
    expect(after.etag).toBe(await etagOnAnotherTask(CONTEST, { structural: 's1', results: 'r2' }));
    expect(after.etag).not.toBe(prior.etag);
    // One for the first board, one shared background computation for the second.
    expect(calls.computes).toEqual(['contest-1', 'contest-1']);
  });

  it('makes a read wait for the new board when the structural part of the key moved', async () => {
    const { cache, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);
    await cache.get(CONTEST);
    set('contest-1', { structural: 's2', results: 'r1' }, ['ann', 'bob']);

    const read = await cache.get(CONTEST);

    expect(read.board).toEqual({ rows: ['ann', 'bob'] });
    expect(read.etag).toBe(await etagOnAnotherTask(CONTEST, { structural: 's2', results: 'r1' }));
  });

  it('logs a background computation that fails, keeps answering the prior board, and starts it again on the next read', async () => {
    const { cache, calls, lines, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann 10']);
    const prior = await cache.get(CONTEST);
    set('contest-1', { structural: 's1', results: 'r2' }, ['ann 12']);
    const compute = behaviour.compute;
    behaviour.compute = () => Promise.reject(new Error('database went away'));

    const duringFailure = await cache.get(CONTEST);
    await landed();
    behaviour.compute = compute;
    const retried = await cache.get(CONTEST);
    await landed();
    const after = await cache.get(CONTEST);

    expect(duringFailure).toEqual(prior);
    expect(retried).toEqual(prior);
    expect(after.board).toEqual({ rows: ['ann 12'] });
    expect(calls.computes).toHaveLength(3);
    expect(lines.filter((line) => line.action === 'leaderboard.compute.failed')).toEqual([
      expect.objectContaining({ level: 'warn', data: expect.objectContaining({ contestId: 'contest-1', computedFor: 'BACKGROUND' }) as unknown }),
    ]);
  });

  it('makes a read wait, and fail with the computation, once the prior board was last current longer ago than the max stale age', async () => {
    const { cache, behaviour, set, advance } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann 10']);
    const prior = await cache.get(CONTEST);
    set('contest-1', { structural: 's1', results: 'r2' }, ['ann 12']);
    behaviour.compute = () => Promise.reject(new Error('database went away'));

    advance(MAX_STALE_MS - 1);
    const justInside = await cache.get(CONTEST);
    await landed();
    advance(1);
    const past = cache.get(CONTEST);

    expect(justInside).toEqual(prior);
    await expect(past).rejects.toThrow('database went away');
  });

  it('measures the max stale age from the last read the board was current for, not from when it was computed', async () => {
    const { cache, behaviour, set, advance } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann 10']);
    const prior = await cache.get(CONTEST);
    advance(10 * MAX_STALE_MS);
    await cache.get(CONTEST);
    advance(MAX_STALE_MS - 1);
    set('contest-1', { structural: 's1', results: 'r2' }, ['ann 12']);
    const computing = held<Board>();
    behaviour.compute = () => computing.promise;

    const read = await cache.get(CONTEST);
    computing.resolve({ rows: ['ann 12'] });

    expect(read).toEqual(prior);
  });

  it('never sends a late board when the max stale age is 0', async () => {
    const { cache, set } = setup({ maxStaleMs: 0 });
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann 10']);
    await cache.get(CONTEST);
    set('contest-1', { structural: 's1', results: 'r2' }, ['ann 12']);

    expect((await cache.get(CONTEST)).board).toEqual({ rows: ['ann 12'] });
  });

  it('gives two tasks the same ETag for the same key, and another for another contest, shown slot or key', async () => {
    const taskA = setup();
    const taskB = setup();
    const key = { structural: 's1', results: 'r1' };
    taskA.set('contest-1', key, ['ann']);
    taskB.set('contest-1', key, ['ann']);

    const etag = (await taskA.cache.get(CONTEST)).etag;

    expect((await taskB.cache.get(subjectOf('contest-1'))).etag).toBe(etag);
    expect(etag).toMatch(/^"lb-[\w-]+"$/);
    expect(new Set([
      etag,
      await etagOnAnotherTask(subjectOf('contest-2'), key),
      await etagOnAnotherTask(subjectOf('contest-1', 'slot-1'), key),
      await etagOnAnotherTask(CONTEST, { structural: 's2', results: 'r1' }),
      await etagOnAnotherTask(CONTEST, { structural: 's1', results: 'r2' }),
    ]).size).toBe(5);
  });

  it('keeps one board per shown slot of a contest', async () => {
    const { cache, calls, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);

    await cache.get(subjectOf('contest-1'));
    await cache.get(subjectOf('contest-1', 'slot-1'));
    await cache.get(subjectOf('contest-1'));
    await cache.get(subjectOf('contest-1', 'slot-1'));

    expect(calls.computes).toHaveLength(2);
  });

  it('reads the keys of many contests in one call, and answers the others when one board fails', async () => {
    const { cache, calls, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);
    set('contest-2', { structural: 's1', results: 'r1' }, ['bob']);
    const compute = behaviour.compute;
    behaviour.compute = (subject) => (subject.contestId === 'contest-2' ? Promise.reject(new Error('no scoring')) : compute(subject));
    const one = subjectOf('contest-1');
    const two = subjectOf('contest-2');

    const boards = await cache.getMany([one, two]);

    expect(calls.keyReads).toBe(1);
    expect(boards.get(one)).toEqual({ status: 'fulfilled', value: expect.objectContaining({ board: { rows: ['ann'] } }) as unknown });
    expect(boards.get(two)).toEqual({ status: 'rejected', reason: new Error('no scoring') });
  });

  it('reads no key for an empty list of contests', async () => {
    const { cache, calls } = setup();

    expect(await cache.getMany([])).toEqual(new Map());
    expect(calls.keyReads).toBe(0);
  });

  it('fails a read whose key the key read left out', async () => {
    const { cache } = setup();

    await expect(cache.get(CONTEST)).rejects.toThrow('No leaderboard key was read for contest contest-1');
  });

  it('drops the least recently read board past the bound, so its next read computes again', async () => {
    const { cache, calls, set } = setup({ maxBoards: 2 });
    for (const contestId of ['contest-1', 'contest-2', 'contest-3']) set(contestId, { structural: 's1', results: 'r1' }, []);

    await cache.get(subjectOf('contest-1'));
    await cache.get(subjectOf('contest-2'));
    await cache.get(subjectOf('contest-1'));
    await cache.get(subjectOf('contest-3'));
    calls.computes.length = 0;
    await cache.get(subjectOf('contest-1'));
    await cache.get(subjectOf('contest-3'));
    await cache.get(subjectOf('contest-2'));

    expect(calls.computes).toEqual(['contest-2']);
  });

  it('does not replace a kept board with one whose computation began earlier', async () => {
    const store = new InMemoryLeaderboardStore<Board>(10);
    const key = { structural: 's1', results: 'r2' };
    const newer = { key, etag: 'newer', computedAt: new Date(T0.getTime() + 1_000), currentAt: T0, validUntil: null, board: { rows: ['new'] } };
    const older = { key: { structural: 's1', results: 'r1' }, etag: 'older', computedAt: T0, currentAt: T0, validUntil: null, board: { rows: ['old'] } };

    await store.keep(CONTEST, newer);
    await store.keep(CONTEST, older);

    expect(await store.find(CONTEST)).toEqual(newer);
  });

  it('leaves a board\'s last-current moment alone when the confirmation names another board', async () => {
    const store = new InMemoryLeaderboardStore<Board>(10);
    const kept = { key: { structural: 's1', results: 'r1' }, etag: 'kept', computedAt: T0, currentAt: T0, validUntil: null, board: { rows: [] } };
    await store.keep(CONTEST, kept);
    const later = new Date(T0.getTime() + 5_000);

    await store.confirm(CONTEST, 'another', later);
    const afterAnother = await store.find(CONTEST);
    await store.confirm(CONTEST, 'kept', later);
    await store.confirm(subjectOf('contest-2'), 'kept', later);

    expect(afterAnother).toEqual(kept);
    expect(await store.find(CONTEST)).toEqual({ ...kept, currentAt: later });
    expect(await store.find(subjectOf('contest-2'))).toBeNull();
  });

  it('computes inside a unit of work and keeps nothing, so the next read outside it computes again', async () => {
    const { cache, calls, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);
    const unitOfWork = routeUnitOfWorkOverADouble();

    const inside = await unitOfWork.run(async () => {
      expect(inUnitOfWork()).toBe(true);
      await cache.get(CONTEST);
      return cache.get(CONTEST);
    });
    await cache.get(CONTEST);
    await cache.get(CONTEST);

    expect(inside.board).toEqual({ rows: ['ann'] });
    expect(calls.computes).toHaveLength(3);
  });

  it('logs each computation with its contest, kind, shown slot, milliseconds, statements and size, and counts its statements to the request', async () => {
    const { cache, lines, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann', 'bob', 'cy']);
    const compute = behaviour.compute;
    const request = new RequestQueryUsage();

    await runWithQueryUsage(request, () => {
      request.record(1);
      behaviour.compute = (subject) => {
        // The queries the computation makes, as the counting client records them.
        for (let query = 0; query < 4; query += 1) recordOne();
        return compute(subject);
      };
      return cache.get(subjectOf('contest-1', 'slot-1'));
    });

    const [line] = lines;
    expect(lines).toHaveLength(1);
    expect(line).toMatchObject({
      level: 'info',
      action: 'leaderboard.compute',
      data: { contestId: 'contest-1', kind: LeaderboardKind.ROSTER, shownSlot: 'slot-1', computedFor: 'READ', statements: 4, size: 3 },
    });
    expect(typeof line.data['ms']).toBe('number');
    expect(request.queryCount).toBe(5);
  });

  it('warns when a computation ran more statements than the request budget, and leaves a background computation out of the request\'s count', async () => {
    const { cache, lines, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, ['ann']);
    const compute = behaviour.compute;
    await cache.get(CONTEST);
    set('contest-1', { structural: 's1', results: 'r2' }, ['ann']);
    behaviour.compute = (subject) => {
      for (let query = 0; query <= REQUEST_QUERY_BUDGET; query += 1) recordOne();
      return compute(subject);
    };
    const request = new RequestQueryUsage();

    await runWithQueryUsage(request, () => cache.get(CONTEST));
    await landed();

    expect(request.queryCount).toBe(0);
    expect(lines.at(-1)).toEqual({
      level: 'warn',
      action: 'leaderboard.compute.queryBudget.exceeded',
      data: expect.objectContaining({ contestId: 'contest-1', computedFor: 'BACKGROUND', statements: REQUEST_QUERY_BUDGET + 1, budget: REQUEST_QUERY_BUDGET }) as unknown,
    });
  });

  it('computes from rows read afresh, not from what the request remembered before the key read', async () => {
    const { cache, behaviour, set } = setup();
    set('contest-1', { structural: 's1', results: 'r1' }, []);
    // The repository's root client, as `memoizedRead` tells it from a transaction's.
    const client = asAppClient(withUnitOfWork({}));
    let contestName = 'Before';
    const readName = () => memoizedRead(client, 'contest:contest-1', () => Promise.resolve(contestName));
    behaviour.compute = async () => ({ rows: [await readName()] });

    const read = await runWithReadMemo(async () => {
      await readName();
      contestName = 'After';
      return cache.get(CONTEST);
    });

    expect(read.board).toEqual({ rows: ['After'] });
  });

  it('makes a read once that two parts of one board ask for, and again for the next board it computes', async () => {
    const { cache, behaviour, set } = setup();
    const client = asAppClient(withUnitOfWork({}));
    let reads = 0;
    const readEvent = () => memoizedRead(client, 'sport-event:event-1', () => {
      reads += 1;
      return Promise.resolve(`read ${String(reads)}`);
    });
    behaviour.compute = async () => ({ rows: await Promise.all([readEvent(), readEvent()]) });

    set('contest-1', { structural: 's1', results: 'r1' }, []);
    const first = await cache.get(CONTEST);
    set('contest-1', { structural: 's2', results: 'r1' }, []);
    const second = await cache.get(CONTEST);

    expect([first.board.rows, second.board.rows]).toEqual([['read 1', 'read 1'], ['read 2', 'read 2']]);
  });
});

describe('leaderboard cache settings', () => {
  it('reads the max stale age and the bound from the environment, else 60 seconds and 2,000 boards', () => {
    expect(readLeaderboardCacheMaxStaleMs({})).toBe(60_000);
    expect(readLeaderboardCacheMaxStaleMs({ LEADERBOARD_CACHE_MAX_STALE_MS: '0' })).toBe(0);
    expect(readLeaderboardCacheMaxBoards({})).toBe(2_000);
    expect(readLeaderboardCacheMaxBoards({ LEADERBOARD_CACHE_MAX_BOARDS: '' })).toBe(2_000);
    expect(readLeaderboardCacheMaxBoards({ LEADERBOARD_CACHE_MAX_BOARDS: '500' })).toBe(500);
  });

  it('refuses to start on a bound that is not a whole number of 0 or more', () => {
    expect(() => readLeaderboardCacheMaxBoards({ LEADERBOARD_CACHE_MAX_BOARDS: '-1' })).toThrow('LEADERBOARD_CACHE_MAX_BOARDS must be a whole number of boards');
    expect(() => readLeaderboardCacheMaxBoards({ LEADERBOARD_CACHE_MAX_BOARDS: 'many' })).toThrow('LEADERBOARD_CACHE_MAX_BOARDS must be a whole number of boards');
    expect(() => readLeaderboardCacheMaxStaleMs({ LEADERBOARD_CACHE_MAX_STALE_MS: '1.5' })).toThrow('LEADERBOARD_CACHE_MAX_STALE_MS must be a whole number of milliseconds');
  });
});
