import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClientTraceIdModule from './client-trace-id';

describe('client trace id', () => {
  // The in-memory fallback is module state held for the whole tab, so each case loads its own copy of the module.
  let getOrCreateClientTraceId: typeof ClientTraceIdModule.getOrCreateClientTraceId;
  beforeEach(async () => {
    window.sessionStorage.clear();
    vi.resetModules();
    ({ getOrCreateClientTraceId } = await import('./client-trace-id'));
  });

  it('rule: client trace id reuses the session storage trace id when present', () => {
    window.sessionStorage.setItem('poolmaster_client_trace_id', 'trace-123');

    expect(getOrCreateClientTraceId()).toBe('trace-123');
  });

  it('rule: client trace id creates and stores a trace id when none exists', () => {
    const traceId = getOrCreateClientTraceId();

    expect(traceId).toBeTruthy();
    expect(window.sessionStorage.getItem('poolmaster_client_trace_id')).toBe(traceId);
  });

  it('rule: client trace id falls back to an in-memory id when session storage throws', () => {
    const getItemSpy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('session storage unavailable');
      });
    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('session storage unavailable');
      });

    const first = getOrCreateClientTraceId();
    const second = getOrCreateClientTraceId();

    expect(first).toBe(second);

    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('rule: client trace id creates a different trace id in a new tab, whose session storage is empty', async () => {
    const first = getOrCreateClientTraceId();
    window.sessionStorage.clear();
    vi.resetModules();
    const newTab = await import('./client-trace-id');

    const second = newTab.getOrCreateClientTraceId();

    expect(second).not.toBe(first);
  });
});
