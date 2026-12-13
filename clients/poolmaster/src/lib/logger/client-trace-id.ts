const CLIENT_TRACE_ID_KEY = 'poolmaster_client_trace_id';

let inMemoryClientTraceId: string | null = null;

/**
 * A fresh id for correlating logs (a trace or a request id): a UUID, or where Web Crypto is
 * missing a time-and-random string. For correlation only, never a security identifier.
 */
export function createCorrelationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `pm-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function getOrCreateClientTraceId(): string {
  try {
    const existing = window.sessionStorage.getItem(CLIENT_TRACE_ID_KEY);
    if (existing) {
      return existing;
    }

    const created = createCorrelationId();
    window.sessionStorage.setItem(CLIENT_TRACE_ID_KEY, created);
    return created;
  } catch {
    if (!inMemoryClientTraceId) {
      inMemoryClientTraceId = createCorrelationId();
    }
    return inMemoryClientTraceId;
  }
}

// poolmaster-allow-test-export: the trace id is module state held for the whole tab; tests clear it between cases (waits on #3125)
export function resetClientTraceIdForTests() {
  inMemoryClientTraceId = null;
}
