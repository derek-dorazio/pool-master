/**
 * The loader's fetch: a request the API turns away with 429 (every route has a request limit, a root
 * admin's counted per user, #3227) is sent again once its Retry-After has passed, so a long Load slows down
 * rather than failing part way. Any other answer is returned as it is.
 */

/** How many times one request is sent again after a 429 before its 429 is returned. */
export const RATE_LIMITED_RETRIES = 5;
/** The wait when a 429 names no Retry-After: the limit's whole window. */
const DEFAULT_WAIT_MS = 60_000;

export function fetchWaitingOutRateLimit(
  send: (request: Request) => Promise<Response> = (request) => fetch(request),
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const request = new Request(input, init);
    for (let retry = 0; ; retry += 1) {
      // A body is read once, so each try sends its own copy.
      const response = await send(request.clone());
      if (response.status !== 429 || retry === RATE_LIMITED_RETRIES) return response;
      const seconds = Number(response.headers.get('retry-after'));
      await wait(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_WAIT_MS);
    }
  };
}
