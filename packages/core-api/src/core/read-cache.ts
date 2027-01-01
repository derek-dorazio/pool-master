/**
 * A read this container computed lately, kept for a TTL so the viewers polling it share one
 * computation (#1162). Per container: each API task keeps its own, so a viewer can see a
 * value up to one TTL older than the latest write another task made.
 *
 * A computation in flight is shared too: a second caller asking while the first one's value is
 * being computed waits for it rather than starting another. A computation that fails is not
 * kept, so the next caller asks again. `forget` drops a key at once, for a write this container
 * made: a computation in flight for it is no longer handed out, so the next caller reads afresh.
 * `clear` drops every key, for a write whose reach spans keys.
 */

import { afterCommit, inUnitOfWork } from './unit-of-work';

/** How long a read is kept, unless the environment sets another. */
export const READ_CACHE_TTL_MS = 30_000;

/**
 * The TTL the environment variable `name` sets, in milliseconds, else 30 seconds. 0 keeps no
 * value past its computation, as the functional API lane runs, where a test reads right after
 * the write it checks. Anything but a whole number of 0 or more refuses to start.
 */
export function readCacheTtlMs(env: NodeJS.ProcessEnv, name: string): number {
  return readMillisecondsSetting(env, name, READ_CACHE_TTL_MS);
}

/**
 * The milliseconds the environment variable `name` sets, else `defaultMs`. Anything but a whole
 * number of 0 or more refuses to start rather than guess.
 */
export function readMillisecondsSetting(env: NodeJS.ProcessEnv, name: string, defaultMs: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return defaultMs;
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms < 0) {
    throw new Error(`${name} must be a whole number of milliseconds, 0 or more; got "${raw}"`);
  }
  return ms;
}

interface CachedRead<T> {
  expiresAt: number;
  value: Promise<T>;
}

export class ReadCache<T> {
  private readonly reads = new Map<string, CachedRead<T>>();

  constructor(private readonly ttlMs: number = READ_CACHE_TTL_MS) {}

  /** The value for `key` computed within the TTL as of `now`, else `compute`'s, kept. */
  get(key: string, now: Date, compute: () => Promise<T>): Promise<T> {
    // A read inside a unit of work sees its uncommitted writes, which no one else may share (#3005).
    if (inUnitOfWork()) return compute();
    const at = now.getTime();
    const cached = this.reads.get(key);
    if (cached && cached.expiresAt > at) {
      return cached.value;
    }
    this.dropExpired(at);
    const value = compute();
    const entry = { expiresAt: at + this.ttlMs, value };
    this.reads.set(key, entry);
    value.catch(() => {
      if (this.reads.get(key) === entry) this.reads.delete(key);
    });
    return value;
  }

  /**
   * Drops `key`, so the next read of it computes afresh. Inside a unit of work it drops it again
   * at the commit, since a read meanwhile still saw the old rows.
   */
  forget(key: string): void {
    this.reads.delete(key);
    afterCommit(() => { this.reads.delete(key); });
  }

  /** Drops every key, for a write that touches values under many keys at once; again at the commit. */
  clear(): void {
    this.reads.clear();
    afterCommit(() => { this.reads.clear(); });
  }

  /** Forgets every value past its TTL, so the cache holds only the keys read lately. */
  private dropExpired(at: number): void {
    for (const [key, cached] of this.reads) {
      if (cached.expiresAt <= at) this.reads.delete(key);
    }
  }
}

/** A read as a task keeps it, with when it was read: what in it changes next is judged from then. */
export interface KeptRead<T> {
  readAt: Date;
  value: T;
}

/** A read to answer with, and when what it shows next changes; null when nothing in it has a time ahead. */
export interface CurrentRead<T> {
  value: T;
  changeAt: Date | null;
}

/** What `readCurrent` keeps a value under, and how it is judged and computed. */
export interface CurrentReadOf<T> {
  key: string;
  /** When what `value` shows next changes, judged from when it was read. */
  changeAtOf: (value: T, readAt: Date) => Date | null;
  compute: () => Promise<T>;
}

/**
 * The value `cache` keeps for `key`, unless what it shows has changed since it was computed (an
 * offer has closed, an event has started): then it is read afresh, so no task shows a closed
 * contest as open (#1181), and a page told when to ask again never gets the copy it already has (#4401).
 */
export async function readCurrent<T>(cache: ReadCache<KeptRead<T>>, { key, changeAtOf, compute }: CurrentReadOf<T>, now: Date): Promise<CurrentRead<T>> {
  const read = async (): Promise<CurrentRead<T>> => {
    const { readAt, value } = await cache.get(key, now, async () => ({ readAt: now, value: await compute() }));
    return { value, changeAt: changeAtOf(value, readAt) };
  };
  const kept = await read();
  if (kept.changeAt === null || kept.changeAt > now) return kept;
  cache.forget(key);
  return read();
}
