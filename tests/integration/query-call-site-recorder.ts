/**
 * The integration run's half of the repository query gate (rules/testing-rules.md §9C *Every
 * Query Runs In A Repository Test*): records which core-api query calls each test file ran
 * against Postgres.
 *
 * Prisma captures a call-site stack when a model operation is called (its error messages point
 * at the caller with it), and hands it to `PrismaClient._request` with the query. Wrapping that one
 * method on the prototype sees every query of every client in the file, extended and transaction
 * clients included, without touching application code. The first stack frame inside
 * `packages/core-api/src` is the query call; a query the test sends itself (seeds, cleanup) has
 * none and is not recorded.
 *
 * Each test file writes one JSON file to `QUERY_CALL_SITES_DIR` (default
 * `coverage/query-call-sites`): `{ testFile, locations, directLocations }`, each a list of
 * `"<file>:<line>:<column>"`; `directLocations` are the calls whose stack reaches code under `tests/`.
 * `scripts/check-query-call-sites.mjs` maps the locations to query keys and checks them.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { PrismaClient } from '@prisma/client';

const repoRoot = join(__dirname, '..', '..');
const sourceRoot = join(repoRoot, 'packages', 'core-api', 'src') + sep;
const outputDir = process.env['QUERY_CALL_SITES_DIR'] ?? join(repoRoot, 'coverage', 'query-call-sites');
const framePattern = /\(?((?:\/|[A-Za-z]:\\)[^():]+\.ts):(\d+):(\d+)\)?$/;

type RequestParams = { callsite?: { _error?: Error } };

const testsRoot = join(repoRoot, 'tests') + sep;
const locations = new Set<string>();
/** Locations whose stack reaches this test file's own code: the test called the query's code, not a route. */
const directLocations = new Set<string>();
const stacksSeen = new Set<string>();

/** The `<file>:<line>:<column>` of the first core-api source frame of `stack`, or null. */
export function queryCallLocation(stack: string): string | null {
  for (const line of stack.split('\n').slice(1)) {
    const match = framePattern.exec(line.trim());
    if (match && match[1].startsWith(sourceRoot)) {
      return `${relative(repoRoot, match[1]).split(sep).join('/')}:${match[2]}:${match[3]}`;
    }
  }
  return null;
}

/** Whether a frame of `stack` is in `tests/` (a test, or a helper it called) rather than only app and library code. */
export function calledFromTestCode(stack: string): boolean {
  return stack.split('\n').some((line) => {
    const match = framePattern.exec(line.trim());
    return match !== null && match[1].startsWith(testsRoot) && !match[1].endsWith('query-call-site-recorder.ts');
  });
}

// `_request` is a Prisma internal, so it is reached by name rather than through the client's type.
const prototype: object = PrismaClient.prototype;
const request: unknown = Reflect.get(prototype, '_request');
if (typeof request !== 'function') {
  throw new Error('PrismaClient._request is gone: the query call-site recorder needs updating for this Prisma version.');
}
// Transaction and extension frames sit between the call and Prisma's capture.
Error.stackTraceLimit = Math.max(Error.stackTraceLimit, 100);
Reflect.set(prototype, '_request', function recordQueryCallSite(this: unknown, params: RequestParams): unknown {
  const stack = params.callsite?._error?.stack;
  if (stack && !stacksSeen.has(stack)) {
    stacksSeen.add(stack);
    const location = queryCallLocation(stack);
    if (location) {
      locations.add(location);
      if (calledFromTestCode(stack)) directLocations.add(location);
    }
  }
  const result: unknown = Reflect.apply(request, this, [params]);
  return result;
});

afterAll(() => {
  const testFile = relative(repoRoot, expect.getState().testPath ?? 'unknown').split(sep).join('/');
  mkdirSync(outputDir, { recursive: true });
  const name = createHash('sha1').update(testFile).digest('hex').slice(0, 16);
  writeFileSync(
    join(outputDir, `${name}.json`),
    JSON.stringify({ testFile, locations: [...locations].sort(), directLocations: [...directLocations].sort() }),
  );
});
