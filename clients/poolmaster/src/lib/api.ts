import { createConfig } from '@poolmaster/shared/generated/hey-api/client';
import type { ClientOptions } from '@poolmaster/shared/generated/hey-api';
import { client } from '@poolmaster/shared/generated/hey-api/client.gen';
import { poolMasterConfig } from './config';
import { readCookie } from './cookies';
import { refreshToken } from '@poolmaster/shared/generated/hey-api/sdk.gen';
import type { ResolvedRequestOptions } from '@poolmaster/shared/generated/hey-api/client';
import { ApiError, ApiUnexpectedAnswerError, isErrorEnvelope } from './errors';
import { getOrCreateClientTraceId } from './logger';
import { createCorrelationId } from './logger/client-trace-id';

declare module '@poolmaster/shared/generated/hey-api/core/types.gen' {
  interface ClientMeta {
    /** A login, logout, register or refresh call: its 401 is its answer, never a cue to refresh. */
    authLifecycle?: true;
  }
  /** The SDK passes each call's `meta` through to the interceptors, which read it here. */
  interface Config {
    meta?: ClientMeta;
  }
}

/** The `meta` an auth-lifecycle SDK call passes. */
export const AUTH_LIFECYCLE = { authLifecycle: true } as const;

const AUTH_REFRESHABLE_ERROR_CODES = new Set([
  'AUTH_SESSION_REQUIRED',
  'AUTH_ACCESS_TOKEN_INVALID',
  'ROOT_ADMIN_SESSION_REQUIRED',
  'ROOT_ADMIN_SESSION_INVALID',
]);

export function resolveBaseUrl() {
  if (poolMasterConfig.apiBaseUrl) {
    return poolMasterConfig.apiBaseUrl.replace(/\/+$/, '');
  }

  if (typeof window !== 'undefined' && window.location.origin !== 'null') {
    return window.location.origin;
  }

  return 'http://localhost';
}

function isStateChangingMethod(method: string) {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase());
}

async function readErrorCode(response: Response): Promise<string | null> {
  if (response.status !== 401) {
    return null;
  }

  const body: unknown = await response.clone().json().catch(() => null);
  return isErrorEnvelope(body) ? body.error.code : null;
}

function withRetryHeaders(request: Request) {
  const headers = new Headers(request.headers);
  headers.set('X-Client-Request-Id', createCorrelationId());
  headers.set('X-PoolMaster-Auth-Retry', '1');

  if (isStateChangingMethod(request.method)) {
    const csrfToken = readCookie('poolmaster_csrf');
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  return new Request(request, {
    headers,
  });
}

/**
 * The refresh in flight, shared by every request that finds the session expired while it runs.
 * The refresh token rotates and the server refuses a second use of it, so requests that 401
 * together, all carrying the same refresh cookie, must wait on one refresh rather than each
 * sending their own: every refresh after the first was refused and its request failed.
 */
let refreshInFlight: Promise<boolean> | null = null;

function refreshAccessSessionOnce(): Promise<boolean> {
  refreshInFlight ??= refreshAccessSession()
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

/** The SDK's own refresh, marked as an auth-lifecycle call so a refused refresh is not itself refreshed. */
async function refreshAccessSession(): Promise<boolean> {
  const result = await refreshToken({ meta: AUTH_LIFECYCLE, throwOnError: false });
  return result.error === undefined;
}

/**
 * Each request as it left the request interceptors, before `fetch` read its body: what a retry
 * after a refresh sends again.
 */
const retryCopies = new WeakMap<Request, Request>();

/**
 * A request whose session expired gets one refresh and one retry. The login, logout, register and
 * refresh calls themselves say so through `meta` (`AUTH_LIFECYCLE`), and their 401 is the answer.
 */
async function refreshExpiredSession(response: Response, request: Request, options: ResolvedRequestOptions): Promise<Response> {
  if (options.meta?.authLifecycle === true) {
    return response;
  }

  const errorCode = await readErrorCode(response);
  if (!errorCode || !AUTH_REFRESHABLE_ERROR_CODES.has(errorCode)) {
    return response;
  }

  const retryCopy = retryCopies.get(request);
  if (!retryCopy || !(await refreshAccessSessionOnce())) {
    return response;
  }

  return globalThis.fetch(withRetryHeaders(retryCopy));
}

/**
 * Every answer that should carry a body does (204 is the only bodiless answer the API declares),
 * so a 2xx with an empty body is one coded error here rather than a guard at every call. A body
 * with no Content-Length (a compressed answer) is read once from a copy to tell.
 */
async function refuseMissingBody(response: Response): Promise<Response> {
  if (!response.ok || response.status === 204) {
    return response;
  }
  const length = response.headers.get('Content-Length');
  const empty = length === null ? (await response.clone().text()) === '' : length === '0';
  if (empty) {
    throw new ApiUnexpectedAnswerError(response.status);
  }
  return response;
}

/**
 * Every refusal leaves the SDK as an `ApiError` carrying the envelope's code, so screens read
 * `extractErrorMessage` and `hasErrorCode`, and no call site wraps or re-throws. A network
 * failure, or the missing-body error above, is already an `Error` and passes through.
 */
function toCodedError(error: unknown): Error {
  return error instanceof Error ? error : new ApiError(error);
}

client.setConfig(
  createConfig<ClientOptions>({
    baseUrl: resolveBaseUrl(),
    credentials: 'include',
  }),
);

// Cross-tier log correlation (ADR-0005): every outbound SDK call gets a
// tab-scoped trace ID and a per-call request ID, picked up backend-side by
// buildRequestLogBindings (packages/core-api/src/core/logger.ts).
//
// Set at three sites: this interceptor (the session refresh is an SDK call, so
// it goes through here too); withRetryHeaders (new request ID, inherited trace
// ID); and lib/logger/network-sink.ts for log uploads. Changing the header
// names or ID scheme means changing all three.
//
// Feature code never needs to know these exist.
client.interceptors.request.use((request: Request) => {
  request.headers.set('X-Client-Trace-Id', getOrCreateClientTraceId());
  request.headers.set('X-Client-Request-Id', createCorrelationId());

  if (
    typeof document !== 'undefined'
    && isStateChangingMethod(request.method)
  ) {
    const csrfToken = readCookie('poolmaster_csrf');
    if (csrfToken) {
      request.headers.set('X-CSRF-Token', csrfToken);
    }
  }
  return request;
});
client.interceptors.request.use((request: Request) => {
  retryCopies.set(request, request.clone());
  return request;
});
client.interceptors.response.use(refreshExpiredSession);
client.interceptors.response.use(refuseMissingBody);
client.interceptors.error.use(toCodedError);

export * from '@poolmaster/shared/generated/hey-api/index';
// One query options object and one query key per read, generated beside the SDK call each one makes.
export * from '@poolmaster/shared/generated/hey-api/@tanstack/react-query.gen';
