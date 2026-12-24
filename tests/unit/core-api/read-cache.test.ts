import { ReadCache, readCacheTtlMs } from '../../../packages/core-api/src/core/read-cache';

// What a kept read answers (#1163, #3114): within its TTL and at the version it was computed at,
// and what forgetting it does: a write this container made drops the key, or every key, at once,
// so the next read computes afresh, even while an older computation is still in flight.

const T0 = new Date('2026-10-28T20:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

describe('ReadCache.forget', () => {
  it('drops a kept value at once, so the next read within the TTL computes afresh and keeps that', async () => {
    const cache = new ReadCache<string>();
    await cache.get('event-1', at(0), async () => 'before the write');

    cache.forget('event-1');

    await expect(cache.get('event-1', at(1), async () => 'after the write')).resolves.toBe('after the write');
    await expect(cache.get('event-1', at(2), async () => 'a third read')).resolves.toBe('after the write');
  });

  it('stops handing out a computation still in flight from before the write', async () => {
    const cache = new ReadCache<string>();
    let finish: (value: string) => void = () => undefined;
    const before = cache.get('event-1', at(0), () => new Promise<string>((resolve) => { finish = resolve; }));

    cache.forget('event-1');
    const after = cache.get('event-1', at(1), async () => 'after the write');
    finish('before the write');

    await expect(before).resolves.toBe('before the write');
    await expect(after).resolves.toBe('after the write');
    await expect(cache.get('event-1', at(2), async () => 'a third read')).resolves.toBe('after the write');
  });

  it('leaves every other key alone', async () => {
    const cache = new ReadCache<string>();
    await cache.get('event-1', at(0), async () => 'event 1');
    await cache.get('event-2', at(0), async () => 'event 2');

    cache.forget('event-1');

    await expect(cache.get('event-2', at(1), async () => 'event 2 again')).resolves.toBe('event 2');
  });
});

describe('readCacheTtlMs', () => {
  it('reads the variable it is named, 30 seconds when unset, and names it when refusing a value', () => {
    expect(readCacheTtlMs({ EVENT_FIELD_CACHE_TTL_MS: '0' }, 'EVENT_FIELD_CACHE_TTL_MS')).toBe(0);
    expect(readCacheTtlMs({ PUBLIC_READ_CACHE_TTL_MS: '0' }, 'EVENT_FIELD_CACHE_TTL_MS')).toBe(30_000);
    expect(() => readCacheTtlMs({ EVENT_FIELD_CACHE_TTL_MS: '-5' }, 'EVENT_FIELD_CACHE_TTL_MS'))
      .toThrow('EVENT_FIELD_CACHE_TTL_MS must be a whole number of milliseconds, 0 or more; got "-5"');
  });
});

describe('ReadCache.clear', () => {
  it('drops every kept value at once, for a write that reaches every key', async () => {
    const cache = new ReadCache<string>();
    await cache.get('event-1', at(0), async () => 'event 1');
    await cache.get('event-2', at(0), async () => 'event 2');

    cache.clear();

    await expect(cache.get('event-1', at(1), async () => 'event 1 again')).resolves.toBe('event 1 again');
    await expect(cache.get('event-2', at(1), async () => 'event 2 again')).resolves.toBe('event 2 again');
  });
});

describe('ReadCache.get', () => {
  it('answers the kept value within the TTL, and computes afresh once the TTL has passed', async () => {
    const cache = new ReadCache<string>(1_000);
    await cache.get('event-1', at(0), async () => 'first');

    await expect(cache.get('event-1', at(999), async () => 'second')).resolves.toBe('first');
    await expect(cache.get('event-1', at(1_000), async () => 'third')).resolves.toBe('third');
  });

  it('computes afresh within the TTL when asked at another version than the kept value\'s, and keeps the new one at its version', async () => {
    const cache = new ReadCache<string>();
    await cache.get('event-1', at(0), async () => 'at version 1', 1);

    await expect(cache.get('event-1', at(1), async () => 'at version 2', 2)).resolves.toBe('at version 2');
    await expect(cache.get('event-1', at(2), async () => 'again', 2)).resolves.toBe('at version 2');
  });
});
