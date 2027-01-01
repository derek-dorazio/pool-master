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

interface CachedRead<T> {
  expiresAt: number;
  value: Promise<T>;
}

export class ReadCache<T> {
  private readonly reads = new Map<string, CachedRead<T>>();

  constructor(private readonly ttlMs: number) {}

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
