/**
 * #1242 — every GET route that answers with a list has a query-scaling test.
 *
 * The N+1 reads the 2026-10-28 audit found all passed every gate, because tests seed a handful of
 * rows. `expectConstantQueries` (tests/integration/query-scaling.ts) reads a route with 2 child
 * rows and with 20 and fails if the SQL statement count differs; this check makes writing one
 * required, the way `check-contract-verification.mjs` makes a contract case required.
 *
 * THE RULE. A GET route in the OpenAPI spec whose 200 response holds an array, at the top or in
 * any object it contains, must be named in `tests/` as `route: 'GET <path>'`, the path exactly as
 * the spec writes it, in a file that calls `expectConstantQueries(` (or `expectFixedQueries(`, for
 * a list whose length code fixes). There are no exemptions: the routes that shipped before the
 * check got their tests with their fixes (#1315, #1316).
 *
 * A WRITE ROUTE WITH A CEILING (#3830). A route that declares `queryCeiling` (the spec's
 * `x-query-ceiling`) runs over the per-request budget on purpose, so it must also show that its
 * cost does not grow with its rows: it is named as `route: '<METHOD> <path>'` in a file that calls
 * `expectSameStatementCount(` or `expectSameStatementCountBesidePerRowWrite(`.
 *
 * A ROUTE THAT READS A TABLE WHOLE (#2825). A GET that declares `readsWhole` (the spec's
 * `x-reads-whole`) must have its `expectConstantQueries` or `expectFixedQueries` case whatever its
 * response holds: the index check excuses its whole read only in a file that calls the route, so
 * a declaration that no test calls could never be found stale.
 *
 * WHAT IT DOES NOT PROVE. That the test seeds the rows that could cost a query each. The helper
 * refuses a seed the response does not show; the reviewer judges whether it is the right one.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { parseRuleCheckArgs, readTextFile, reportFindings, walkFiles } from './rule-check-utils.mjs';

export const OPENAPI_SPEC = 'packages/contract/generated/openapi.json';
export const TEST_ROOTS = ['tests'];

/** Whether a schema, following `$ref`s into `components.schemas`, is or contains an array. */
export function holdsArray(schema, components, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return false;
  if (schema.$ref) {
    const name = schema.$ref.split('/').at(-1);
    if (seen.has(name)) return false;
    return holdsArray(components[name], components, new Set([...seen, name]));
  }
  if (schema.type === 'array' || schema.items) return true;
  const nested = [
    ...(schema.allOf ?? []),
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
    ...Object.values(schema.properties ?? {}),
    ...(typeof schema.additionalProperties === 'object' ? [schema.additionalProperties] : []),
  ];
  return nested.some((child) => holdsArray(child, components, seen));
}

/** The `GET <path>` routes of a spec whose 200 JSON response holds an array, in spec order. */
export function readListRoutes(spec) {
  const components = spec.components?.schemas ?? {};
  return Object.entries(spec.paths ?? {})
    .filter(([, operations]) => holdsArray(operations.get?.responses?.['200']?.content?.['application/json']?.schema, components))
    .map(([path]) => `GET ${path}`);
}

/** The `GET <path>` routes of a spec that declare a whole read (`x-reads-whole`), in spec order. */
export function readReadsWholeRoutes(spec) {
  return Object.entries(spec.paths ?? {})
    .filter(([, operations]) => operations.get?.['x-reads-whole'] !== undefined)
    .map(([path]) => `GET ${path}`);
}

const WRITE_METHODS = ['post', 'put', 'patch', 'delete'];

/** The `<METHOD> <path>` write routes of a spec that declare a query ceiling (`x-query-ceiling`), in spec order. */
export function readCeilingRoutes(spec) {
  return Object.entries(spec.paths ?? {}).flatMap(([path, operations]) => WRITE_METHODS
    .filter((method) => operations[method]?.['x-query-ceiling'] !== undefined)
    .map((method) => `${method.toUpperCase()} ${path}`));
}

/** The write routes test files name for `expectSameStatementCount` or `expectSameStatementCountBesidePerRowWrite`. */
export function findCeilingTestedRoutes(testTexts) {
  const tested = new Set();
  for (const text of testTexts) {
    if (!text.includes('expectSameStatementCount(') && !text.includes('expectSameStatementCountBesidePerRowWrite(')) continue;
    for (const match of text.matchAll(/\broute:\s*'((?:POST|PUT|PATCH|DELETE) \/[^']*)'/g)) tested.add(match[1]);
  }
  return tested;
}

/** The routes test files name for `expectConstantQueries` or `expectFixedQueries`. */
export function findTestedRoutes(testTexts) {
  const tested = new Set();
  for (const text of testTexts) {
    if (!text.includes('expectConstantQueries(') && !text.includes('expectFixedQueries(')) continue;
    for (const match of text.matchAll(/\broute:\s*'(GET \/[^']*)'/g)) tested.add(match[1]);
  }
  return tested;
}

export function evaluateQueryScaling({ routes, tested, ceilingRoutes = [], ceilingTested = new Set(), wholeRoutes = [] }) {
  const listed = new Set(routes);
  const wholes = wholeRoutes
    .filter((route) => !listed.has(route) && !tested.has(route))
    .map((route) => ({
      location: OPENAPI_SPEC,
      message: `${route} declares that it reads a table whole and has no query-scaling test. Add an expectConstantQueries or expectFixedQueries case `
        + 'naming it, so the index check sees its read (rules/testing-rules.md §9B *Query Scaling Tests*).',
    }));
  const lists = routes
    .filter((route) => !tested.has(route))
    .map((route) => ({
      location: OPENAPI_SPEC,
      message: `${route} answers with a list and has no query-scaling test. Add an expectConstantQueries case, or an `
        + 'expectFixedQueries case when code fixes its length (rules/testing-rules.md §9B *Query Scaling Tests*).',
    }));
  const ceilings = ceilingRoutes
    .filter((route) => !ceilingTested.has(route))
    .map((route) => ({
      location: OPENAPI_SPEC,
      message: `${route} declares a query ceiling and has no scaling case. Add an expectSameStatementCount case naming it as its route, or `
        + 'expectSameStatementCountBesidePerRowWrite where a per-row write is the reason (rules/testing-rules.md §9B *Query Scaling Tests*).',
    }));
  return [...lists, ...wholes, ...ceilings];
}

function main() {
  const { warnOnly } = parseRuleCheckArgs();
  const spec = JSON.parse(readFileSync(OPENAPI_SPEC, 'utf8'));
  const routes = readListRoutes(spec);
  const ceilingRoutes = readCeilingRoutes(spec);
  const wholeRoutes = readReadsWholeRoutes(spec);
  const testTexts = walkFiles(TEST_ROOTS, { extensions: ['ts'] }).map(readTextFile);
  const tested = findTestedRoutes(testTexts);
  const ceilingTested = findCeilingTestedRoutes(testTexts);

  reportFindings({
    title: 'Query scaling',
    findings: evaluateQueryScaling({ routes, tested, ceilingRoutes, ceilingTested, wholeRoutes }),
    warnOnly,
    emptyMessage: `Query scaling: all ${routes.length} list routes, ${wholeRoutes.length} routes that read a table whole and ${ceilingRoutes.length} routes with a query ceiling tested.`,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
