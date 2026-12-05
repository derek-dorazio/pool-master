import { RATE_LIMITED_RETRIES, fetchWaitingOutRateLimit } from '../../../packages/core-api/scripts/seed-golf/rate-limited-fetch';

// The Load test data CLI waits out the root admin rate limit's 429 rather than failing part way.

function answers(...statuses: Array<{ status: number; retryAfter?: string }>) {
  const sent: string[] = [];
  const send = (request: Request) => {
    const next = statuses[Math.min(sent.length, statuses.length - 1)];
    sent.push(request.method);
    return Promise.resolve(new Response(null, { status: next.status, headers: next.retryAfter === undefined ? {} : { 'retry-after': next.retryAfter } }));
  };
  return { send, sent };
}

describe('fetchWaitingOutRateLimit', () => {
  it('sends a 429\'d request again after its Retry-After, with its body, and returns the next answer', async () => {
    const { send, sent } = answers({ status: 429, retryAfter: '7' }, { status: 201 });
    const waits: number[] = [];
    const bodies: string[] = [];
    const fetchOnce = fetchWaitingOutRateLimit(async (request) => { bodies.push(await request.text()); return send(request); }, (ms) => { waits.push(ms); return Promise.resolve(); });

    const response = await fetchOnce('http://api.test/players', { method: 'POST', body: '{"name":"A"}' });

    expect(response.status).toBe(201);
    expect(sent).toEqual(['POST', 'POST']);
    expect(bodies).toEqual(['{"name":"A"}', '{"name":"A"}']);
    expect(waits).toEqual([7000]);
  });

  it('waits a whole minute when the 429 names no Retry-After', async () => {
    const { send } = answers({ status: 429 }, { status: 200 });
    const waits: number[] = [];
    await fetchWaitingOutRateLimit(send, (ms) => { waits.push(ms); return Promise.resolve(); })('http://api.test/x');
    expect(waits).toEqual([60_000]);
  });

  it('returns the 429 once its retries are spent, and any other answer at once', async () => {
    const limited = answers({ status: 429, retryAfter: '1' });
    const spent = await fetchWaitingOutRateLimit(limited.send, () => Promise.resolve())('http://api.test/x');
    expect(spent.status).toBe(429);
    expect(limited.sent).toHaveLength(RATE_LIMITED_RETRIES + 1);

    const failed = answers({ status: 500 });
    const answer = await fetchWaitingOutRateLimit(failed.send, () => Promise.resolve())('http://api.test/x');
    expect(answer.status).toBe(500);
    expect(failed.sent).toHaveLength(1);
  });
});
