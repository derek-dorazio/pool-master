/**
 * The fake BALLDONTLIE the season server's real adapter reads (test code): an https server on
 * 127.0.0.1 that hands each request to `createFakeBalldontlie`, so every request and every reply is
 * checked against the vendored OpenAPI documents, exactly as the adapter unit tests check them.
 *
 * It serves only what the suite scripts. A request for a path no route serves is recorded as
 * unscripted, and a request or reply that breaks the vendor's document as a violation; the suite
 * fails on either, so an unexpected call is loud rather than an empty page.
 */
import https from 'node:https';
import { createFakeBalldontlie, type FakeBalldontlie, type FakeRequest, type FakeRoute } from '../support/balldontlie-fake-api';
import { loadVendorSpec } from '../support/balldontlie-vendor-spec';
import type { TestCertificate } from './harness';

export interface FakeVendor {
  /** The base URL the Provider row is pointed at. */
  url: string;
  /** Every request the adapter sent, oldest first. */
  readonly requests: FakeBalldontlie['requests'];
  /** Requests or replies that broke the vendor document. */
  readonly violations: string[];
  /** Requests for a path no route served. */
  readonly unscripted: string[];
  /** Each request the fake itself failed on (a world route that threw), with its error. */
  readonly failures: string[];
  close(): Promise<void>;
}

export async function startFakeVendor(options: {
  certificate: TestCertificate;
  apiKey: string;
  /** The vendored documents whose paths it may be asked for (`tests/fixtures/balldontlie/openapi`). */
  leagues: readonly string[];
  /** The replies, by vendor path; read on every request, so the world they serve can move. */
  routes: () => Readonly<Partial<Record<string, FakeRoute>>>;
}): Promise<FakeVendor> {
  const unscripted: string[] = [];
  const failures: string[] = [];
  // Every path the documents declare answers through the routes as they stand at the request, so
  // the world they serve can move; a path no route serves answers 404 and is recorded.
  const paths = options.leagues.flatMap((league) => loadVendorSpec(league).paths);
  const fake = createFakeBalldontlie({
    league: options.leagues,
    apiKey: options.apiKey,
    routes: Object.fromEntries(paths.map((vendorPath) => [vendorPath, (request: FakeRequest) => {
      const route = options.routes()[vendorPath];
      return route === undefined ? { status: 404, body: { error: 'Not scripted' } } : route(request);
    }])),
  });

  const server = https.createServer({ key: options.certificate.key, cert: options.certificate.cert }, (request, response) => {
    const url = `https://127.0.0.1${request.url ?? '/'}`;
    const headers: Record<string, string> = {};
    if (typeof request.headers.authorization === 'string') headers['authorization'] = request.headers.authorization;
    void (async () => {
      try {
        const answer = await fake.fetch(url, { method: request.method ?? 'GET', headers });
        if (answer.status === 404) unscripted.push(`${request.method ?? 'GET'} ${request.url ?? ''}`);
        response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
        response.end(await answer.text());
      } catch (error) {
        // The error is kept for the run's own check, never sent back to the app.
        failures.push(`${request.method ?? 'GET'} ${request.url ?? ''}: ${error instanceof Error ? error.message : String(error)}`);
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'The fake vendor failed' }));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The fake vendor did not bind');
  return {
    url: `https://127.0.0.1:${String(address.port)}`,
    requests: fake.requests,
    violations: fake.violations,
    unscripted,
    failures,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
