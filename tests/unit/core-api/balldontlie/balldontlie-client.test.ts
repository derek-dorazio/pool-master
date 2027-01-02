import { Credential } from '../../../../packages/core-api/src/core/config';
import { z } from 'zod';
import { expect } from '@jest/globals';
import { JobErrorType, ProviderCode } from '@poolmaster/shared/domain';
import { ProviderRateLimitedError } from '../../../../packages/core-api/src/modules/ingestion/core/provider-call-policy';
import {
  BalldontlieCalls,
  BalldontlieContractError,
  BalldontlieRequestError,
  type BalldontlieCallsOptions,
} from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { ProviderPayloadRecorder } from '../../../../packages/core-api/src/modules/ingestion/adapters/provider-payload-recorder';
import { pgaTournamentListSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/pga-contract';
import { readBalldontlieFixture } from '../../../support/balldontlie-vendor-spec';
import { instanceOf } from '../../../support/narrow';
import { insideUnitOfWork } from '../../../support/unit-of-work';
import { TEST_PROVIDER_CALL_TUNING } from '../../../support/system-config';

const BASE_URL = 'https://api.balldontlie.example';
const rowsSchema = z.object({
  data: z.array(z.object({ id: z.number() })),
  meta: z.object({ next_cursor: z.number().nullable().optional() }).optional(),
});

interface SentRequest {
  url: string;
  headers: Headers;
  at: number;
}

/** A clock that only moves when the client waits, so pacing is read without real time. */
function virtualClock() {
  let now = 1_000_000;
  const waits: number[] = [];
  return {
    now: () => now,
    sleep: (ms: number) => {
      waits.push(ms);
      now += ms;
      return Promise.resolve();
    },
    waits,
  };
}

function setup(
  replies: Array<Response | Error>,
  { requestsPerMinute = 60, ...options }: Partial<BalldontlieCallsOptions> & { requestsPerMinute?: number } = {},
) {
  const clock = virtualClock();
  const sent: SentRequest[] = [];
  const queue = [...replies];
  const originalFetch = global.fetch;
  global.fetch = jest.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    sent.push({ url, headers: new Headers(init?.headers), at: clock.now() });
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected request ${url}`);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  }) as typeof fetch;
  const payloads = new ProviderPayloadRecorder('balldontlie.request', () => new Date());
  const calls = new BalldontlieCalls({
    tuning: TEST_PROVIDER_CALL_TUNING,
    providerCode: ProviderCode.BALLDONTLIE,
    apiKey: new Credential('test-key'),
    payloads,
    now: () => new Date(clock.now()),
    sleep: clock.sleep,
    ...options,
  });
  const client = calls.clientFor({ baseUrl: `${BASE_URL}/`, requestsPerMinute });
  return { calls, client, sent, clock, payloads, restore: () => { global.fetch = originalFetch; } };
}

const page = (ids: number[], nextCursor?: number | null) =>
  Response.json({ data: ids.map((id) => ({ id })), meta: nextCursor === undefined ? {} : { next_cursor: nextCursor } });

describe('BalldontlieClient', () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  it('sends the API key as the bare Authorization header the vendor documents, with no Bearer prefix', async () => {
    const harness = setup([Response.json({ data: [] })]);
    restore = harness.restore;

    await harness.client.get('/pga/v2/tournaments', {}, rowsSchema);

    expect(harness.sent[0].headers.get('authorization')).toBe('test-key');
    expect(harness.sent[0].url).toBe(`${BASE_URL}/pga/v2/tournaments`);
  });

  it('refuses a request inside a unit of work before anything is sent (#3005), and sends it once outside one', async () => {
    const harness = setup([Response.json({ data: [] })]);
    restore = harness.restore;

    await expect(insideUnitOfWork(() => harness.client.get('/pga/v2/tournaments', {}, rowsSchema)))
      .rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', message: expect.stringContaining('(balldontlie.get)') as unknown });
    expect(harness.sent).toHaveLength(0);

    await harness.client.get('/pga/v2/tournaments', {}, rowsSchema);
    expect(harness.sent).toHaveLength(1);
  });

  it('sends an array query value once per item under the key as given, and leaves undefined values out', async () => {
    const harness = setup([Response.json({ data: [] })]);
    restore = harness.restore;

    await harness.client.get('/pga/v1/players', { 'player_ids[]': [185, 75], active: true, season: undefined }, rowsSchema);

    expect(harness.sent[0].url).toBe(`${BASE_URL}/pga/v1/players?player_ids%5B%5D=185&player_ids%5B%5D=75&active=true`);
  });

  it('spaces requests to the plan\'s rate limit: at 60 a minute each starts a second after the last', async () => {
    const harness = setup([Response.json({ data: [] }), Response.json({ data: [] }), Response.json({ data: [] })]);
    restore = harness.restore;

    await harness.client.get('/a', {}, rowsSchema);
    await harness.client.get('/b', {}, rowsSchema);
    await harness.client.get('/c', {}, rowsSchema);

    const starts = harness.sent.map((request) => request.at - harness.sent[0].at);
    expect(starts).toEqual([0, 1_000, 2_000]);
  });

  it('gives requests made together consecutive slots, so the third waits two intervals', async () => {
    const harness = setup([Response.json({ data: [] }), Response.json({ data: [] }), Response.json({ data: [] })]);
    restore = harness.restore;
    const waits: number[] = [];
    const client = new BalldontlieCalls({
      tuning: TEST_PROVIDER_CALL_TUNING,
      providerCode: ProviderCode.BALLDONTLIE,
      apiKey: new Credential('k'),
      payloads: harness.payloads,
      now: () => new Date(5_000),
      sleep: (ms) => { waits.push(ms); return Promise.resolve(); },
    }).clientFor({ baseUrl: BASE_URL, requestsPerMinute: 60 });

    await Promise.all(['/a', '/b', '/c'].map((path) => client.get(path, {}, rowsSchema)));

    expect(waits).toEqual([1_000, 2_000]);
  });

  it('paces the free plan\'s 5 requests a minute 12 seconds apart', async () => {
    const harness = setup([Response.json({ data: [] }), Response.json({ data: [] })], { requestsPerMinute: 5 });
    restore = harness.restore;

    await harness.client.get('/a', {}, rowsSchema);
    await harness.client.get('/b', {}, rowsSchema);

    expect(harness.sent[1].at - harness.sent[0].at).toBe(12_000);
  });

  it('refuses a request for a connection whose rate limit is not a whole number of at least one, before anything is sent', async () => {
    const harness = setup([]);
    restore = harness.restore;

    await expect(harness.calls.clientFor({ baseUrl: BASE_URL, requestsPerMinute: 0 }).get('/a', {}, rowsSchema))
      .rejects.toThrow('BALLDONTLIE requestsPerMinute must be a whole number of at least 1, not 0.');
    await expect(harness.calls.clientFor({ baseUrl: BASE_URL, requestsPerMinute: 2.5 }).get('/a', {}, rowsSchema)).rejects.toThrow('not 2.5');
    expect(harness.sent).toEqual([]);
  });

  it('sends each read to the base URL of the connection it was handed and paces it by that connection\'s rate, on the task\'s one pace, so a Providers page edit reaches the next read', async () => {
    const harness = setup([Response.json({ data: [] }), Response.json({ data: [] }), Response.json({ data: [] }), Response.json({ data: [] })]);
    restore = harness.restore;
    const before = harness.calls.clientFor({ baseUrl: BASE_URL, requestsPerMinute: 60 });
    const after = harness.calls.clientFor({ baseUrl: 'https://other.example.test', requestsPerMinute: 6 });

    await before.get('/a', {}, rowsSchema);
    await before.get('/b', {}, rowsSchema);
    await after.get('/c', {}, rowsSchema);
    await after.get('/d', {}, rowsSchema);

    expect(harness.sent.map((request) => request.url)).toEqual([`${BASE_URL}/a`, `${BASE_URL}/b`, 'https://other.example.test/c', 'https://other.example.test/d']);
    // The third's slot was reserved at the old pace; the gap after it is the new one.
    expect(harness.sent.map((request) => request.at - harness.sent[0].at)).toEqual([0, 1_000, 2_000, 12_000]);
  });

  it('takes this task\'s even share of the plan\'s limit: at 60 a minute over two tasks, a request every 2 seconds', async () => {
    const harness = setup([Response.json({ data: [] }), Response.json({ data: [] })], { tuning: { ...TEST_PROVIDER_CALL_TUNING, maxTasks: 2 } });
    restore = harness.restore;

    await harness.client.get('/a', {}, rowsSchema);
    await harness.client.get('/b', {}, rowsSchema);

    expect(harness.sent[1].at - harness.sent[0].at).toBe(2_000);
  });

  describe('retries, by the provider call policy', () => {
    beforeEach(() => { jest.useFakeTimers({ now: 1_000_000 }); });
    afterEach(() => { jest.useRealTimers(); });

    /** Runs the fake clock until the call settles. */
    async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown }> {
      let outcome: { value?: T; error?: unknown } | undefined;
      promise.then((value) => { outcome = { value }; }, (error: unknown) => { outcome = { error }; });
      for (let step = 0; step < 1_000 && outcome === undefined; step += 1) await jest.advanceTimersByTimeAsync(1_000);
      return outcome ?? {};
    }

    it('retries a 429 after the Retry-After seconds it names, then returns the parsed body', async () => {
      const harness = setup([
        new Response('{"error":"Too many requests"}', { status: 429, headers: { 'retry-after': '7' } }),
        Response.json({ data: [{ id: 1 }] }),
      ]);
      restore = harness.restore;
      const sentAt: number[] = [];
      const fetchOnce = global.fetch;
      global.fetch = ((...args: Parameters<typeof fetch>) => { sentAt.push(Date.now()); return fetchOnce(...args); });

      const { value } = await settle(harness.client.get('/a', {}, rowsSchema));

      expect(value?.data).toEqual([{ id: 1 }]);
      expect(sentAt[1] - sentAt[0]).toBe(7_000);
    });

    it('releases a retryable reply\'s unread body before waiting to retry, so the connection is not held through the wait', async () => {
      const throttled = new Response('{"error":"Too many requests"}', { status: 429, headers: { 'retry-after': '1' } });
      const harness = setup([throttled, Response.json({ data: [] })]);
      restore = harness.restore;

      await settle(harness.client.get('/a', {}, rowsSchema));

      await expect(throttled.text()).rejects.toThrow();
    });

    it('retries a 5xx three times and fails with the number of the last try and the vendor\'s error message once retries run out', async () => {
      const harness = setup([
        new Response('{"error":"boom"}', { status: 503 }),
        new Response('{"error":"boom"}', { status: 503 }),
        new Response('{"error":"boom"}', { status: 503 }),
        new Response('{"error":"still down"}', { status: 503, statusText: 'Service Unavailable' }),
      ], { requestsPerMinute: 600 });
      restore = harness.restore;

      const { error } = await settle(harness.client.get('/a', {}, rowsSchema));

      expect(error).toBeInstanceOf(BalldontlieRequestError);
      expect(instanceOf(error, Error).message).toBe('BALLDONTLIE request /a failed on try 4: 503 still down');
      expect(error).toMatchObject({ status: 503, path: '/a', jobErrorType: JobErrorType.PROVIDER_ERROR });
      expect(harness.sent).toHaveLength(4);
    });

    it('ends a request still 429 after the wait it asked for as rate limited, so its job is queued again rather than failed', async () => {
      const harness = setup(Array.from({ length: 2 }, () => new Response('', { status: 429, headers: { 'retry-after': '1' } })));
      restore = harness.restore;

      const { error } = await settle(harness.client.get('/a', {}, rowsSchema));

      expect(error).toBeInstanceOf(ProviderRateLimitedError);
      expect(error).toMatchObject({ providerCode: ProviderCode.BALLDONTLIE, jobErrorType: JobErrorType.RATE_LIMITED, cause: expect.objectContaining({ status: 429 }) });
      expect(harness.sent).toHaveLength(2);
    });

    it('ends a request answered with a 429 whose Retry-After is an HTTP date as rate limited, as with no wait named', async () => {
      const harness = setup([new Response('', { status: 429, headers: { 'retry-after': 'Wed, 11 Nov 2026 07:28:00 GMT' } })]);
      restore = harness.restore;

      const { error } = await settle(harness.client.get('/a', {}, rowsSchema));

      expect(error).toBeInstanceOf(ProviderRateLimitedError);
      expect(harness.sent).toHaveLength(1);
    });

    it('retries a request whose connection dropped, and names the last try when every one fails', async () => {
      const dropped = new TypeError('fetch failed');
      const harness = setup([dropped, dropped, dropped, dropped], { requestsPerMinute: 600 });
      restore = harness.restore;

      const { error } = await settle(harness.client.get('/a', {}, rowsSchema));

      expect(error).toMatchObject({ status: null, cause: dropped });
      expect(instanceOf(error, Error).message).toBe('BALLDONTLIE request /a failed on try 4: no response: fetch failed');
      expect(harness.sent).toHaveLength(4);
    });

    it('ends a request that timed out after its one try, leaving the job queue to make it again', async () => {
      const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
      const harness = setup([timeout]);
      restore = harness.restore;

      const { error } = await settle(harness.client.get('/a', {}, rowsSchema));

      expect(error).toMatchObject({ status: null, cause: timeout, jobErrorType: JobErrorType.TIMEOUT });
      expect(instanceOf(error, Error).message).toBe('BALLDONTLIE request /a failed on try 1: no response: The operation was aborted due to timeout');
      expect(harness.sent).toHaveLength(1);
    });
  });

  it('fails a 401 at once, without retrying, naming the status and the vendor\'s message', async () => {
    const harness = setup([new Response('{"error":"Unauthorized"}', { status: 401 })]);
    restore = harness.restore;

    await expect(harness.client.get('/a', {}, rowsSchema)).rejects.toThrow('BALLDONTLIE request /a failed on try 1: 401 Unauthorized');
    expect(harness.sent).toHaveLength(1);
  });

  it('falls back to the status text when an error body is not the vendor\'s JSON error shape', async () => {
    const harness = setup([
      new Response('<html>gateway</html>', { status: 400, statusText: 'Bad Request' }),
      new Response('{"message":"other shape"}', { status: 404, statusText: 'Not Found' }),
    ]);
    restore = harness.restore;

    await expect(harness.client.get('/a', {}, rowsSchema)).rejects.toThrow('400 Bad Request');
    await expect(harness.client.get('/b', {}, rowsSchema)).rejects.toThrow('404 Not Found');
  });

  it('names an error answer by its status text when the connection drops before its body arrives', async () => {
    const dropped = new ReadableStream({ start: (controller) => { controller.error(new TypeError('terminated')); } });
    const harness = setup([new Response(dropped, { status: 400, statusText: 'Bad Request' })]);
    restore = harness.restore;

    const error: unknown = await harness.client.get('/a', {}, rowsSchema).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(BalldontlieRequestError);
    expect(error).toMatchObject({ status: 400, message: 'BALLDONTLIE request /a failed on try 1: 400 Bad Request' });
  });

  it('reports a 200 body that is not JSON as a contract error', async () => {
    const harness = setup([new Response('<html>maintenance</html>', { status: 200 })]);
    restore = harness.restore;

    await expect(harness.client.get('/a', {}, rowsSchema)).rejects.toBeInstanceOf(BalldontlieContractError);
  });

  it('reports a body that does not fit the schema as a contract error naming each field that broke', async () => {
    const harness = setup([Response.json({ data: [{ id: 'forty' }] })]);
    restore = harness.restore;

    const failure = harness.client.get('/pga/v2/tournaments?x=1', {}, rowsSchema);

    await expect(failure).rejects.toBeInstanceOf(BalldontlieContractError);
    await expect(failure).rejects.toMatchObject({ issues: ['data.0.id: Invalid input: expected number, received string'] });
  });

  it('names the root when the whole body is the wrong shape', async () => {
    const harness = setup([Response.json([1, 2])]);
    restore = harness.restore;

    await expect(harness.client.get('/a', {}, rowsSchema)).rejects.toMatchObject({
      issues: ['(root): Invalid input: expected object, received array'],
    });
  });

  it('follows the cursor across full pages and stops at a page with no next cursor', async () => {
    const full = Array.from({ length: 100 }, (_, index) => index + 1);
    const harness = setup([page(full, 100), page([101, 102])]);
    restore = harness.restore;

    const rows = await harness.client.getAllPages('/pga/v2/tournaments', { season: 2026 }, rowsSchema);

    expect(rows.map((row) => row.id)).toEqual([...full, 101, 102]);
    expect(harness.sent.map((request) => new URL(request.url).search)).toEqual([
      '?season=2026&per_page=100',
      '?season=2026&per_page=100&cursor=100',
    ]);
  });

  it('answers each row of a list that does not match beside those that do, from every page, and fails the read whole for a page that is no list (#4494)', async () => {
    const full = Array.from({ length: 100 }, (_, index) => index + 1);
    const rowSchema = rowsSchema.shape.data.element;
    const bad = Response.json({ data: [{ id: 'x' }, { id: 101 }], meta: {} });
    const harness = setup([page(full, 100), bad, Response.json({ rows: [] })]);
    restore = harness.restore;

    const read = await harness.client.getAllRows('/a', {}, rowSchema);

    expect(read.rows.map((row) => row.id)).toEqual([...full, 101]);
    expect(read.unread).toEqual([{ raw: { id: 'x' }, issues: [expect.stringMatching(/^id: /)] }]);
    await expect(harness.client.getAllRows('/a', {}, rowSchema)).rejects.toThrow(BalldontlieContractError);
  });

  it('stops at a short page even when it carries a next cursor, as the vendor\'s documented example does', async () => {
    const harness = setup([page([1, 2], 2)]);
    restore = harness.restore;

    const rows = await harness.client.getAllPages('/a', {}, rowsSchema);

    expect(rows).toHaveLength(2);
    expect(harness.sent).toHaveLength(1);
  });

  it('stops at a full page whose next cursor is null', async () => {
    const harness = setup([page(Array.from({ length: 100 }, (_, index) => index), null)]);
    restore = harness.restore;

    expect(await harness.client.getAllPages('/a', {}, rowsSchema)).toHaveLength(100);
  });

  it('gives up with a contract error when the cursor never ends', async () => {
    const full = Array.from({ length: 100 }, (_, index) => index);
    const harness = setup(Array.from({ length: 200 }, () => page(full, 1)), { requestsPerMinute: 600 });
    restore = harness.restore;

    await expect(harness.client.getAllPages('/a', {}, rowsSchema)).rejects.toThrow('pagination did not end after 200 pages');
  });

  it('keeps each response body for the sync run\'s diagnostics only inside a capture session', async () => {
    const body = readBalldontlieFixture('pga', 'doc-example-tournaments.json');
    const harness = setup([Response.json(body), Response.json(body)]);
    restore = harness.restore;

    await harness.client.get('/pga/v2/tournaments', {}, pgaTournamentListSchema);
    const session = harness.payloads.beginProviderPayloadCapture();
    await session.run(() => harness.client.get('/pga/v2/tournaments', { season: 2026 }, pgaTournamentListSchema));

    expect(session.consumeProviderPayloads()).toEqual([
      expect.objectContaining({ operation: 'balldontlie.request', path: '/pga/v2/tournaments?season=2026', raw: body }),
    ]);
  });

  it('uses real time when no wait is injected, and gives each try an abort signal', async () => {
    const originalFetch = global.fetch;
    let signal: AbortSignal | null | undefined;
    global.fetch = jest.fn((_input: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal;
      return Promise.resolve(Response.json({ data: [] }));
    }) as typeof fetch;
    restore = () => { global.fetch = originalFetch; };
    const client = new BalldontlieCalls({
      tuning: TEST_PROVIDER_CALL_TUNING,
      now: () => new Date(),
      providerCode: ProviderCode.BALLDONTLIE,
      apiKey: new Credential('k'),
      payloads: new ProviderPayloadRecorder('balldontlie.request', () => new Date()),
    }).clientFor({ baseUrl: BASE_URL, requestsPerMinute: 6_000 });

    await client.get('/a', {}, rowsSchema);
    await client.get('/b', {}, rowsSchema);

    expect(signal).toBeInstanceOf(AbortSignal);
  });
});
