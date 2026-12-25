import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evaluateQueryScaling, findCeilingTestedRoutes, findTestedRoutes, holdsArray, readCeilingRoutes, readListRoutes, readReadsWholeRoutes } from './check-query-scaling.mjs';

const json = (schema) => ({ responses: { 200: { content: { 'application/json': { schema } } } } });
const spec = {
  components: {
    schemas: {
      ContestList: { type: 'object', properties: { contests: { type: 'array', items: { $ref: '#/components/schemas/Contest' } } } },
      Contest: { type: 'object', properties: { id: { type: 'string' }, parent: { $ref: '#/components/schemas/Contest' } } },
      ContestDetail: { type: 'object', properties: { contest: { allOf: [{ $ref: '#/components/schemas/WithEvents' }] } } },
      WithEvents: { type: 'object', properties: { events: { type: 'array', items: { type: 'string' } } } },
      Plain: { type: 'object', properties: { contest: { $ref: '#/components/schemas/Contest' } } },
    },
  },
  paths: {
    '/api/v1/leagues/{id}/contests/': { get: json({ $ref: '#/components/schemas/ContestList' }) },
    '/api/v1/contests/{contestId}': { get: json({ $ref: '#/components/schemas/ContestDetail' }), delete: json({ type: 'array' }) },
    '/api/v1/contests/{contestId}/name': { get: json({ $ref: '#/components/schemas/Plain' }) },
    '/api/v1/contests/{contestId}/entries': { post: json({ type: 'array' }) },
    '/api/v1/customers/count': { get: { ...json({ type: 'object' }), 'x-reads-whole': { table: 'users', why: 'It counts every user.' } } },
    '/api/v1/events/{eventId}/participants': { get: json({ type: 'array' }), patch: { ...json({ type: 'object' }), 'x-query-ceiling': { statements: 40, why: 'It writes each row.' } } },
  },
};

describe('check-query-scaling', () => {
  it('lists a GET whose response is or holds an array at any depth, and not a plain object, a self-reference or another method', () => {
    assert.deepEqual(readListRoutes(spec), ['GET /api/v1/leagues/{id}/contests/', 'GET /api/v1/contests/{contestId}', 'GET /api/v1/events/{eventId}/participants']);
    assert.equal(holdsArray({ $ref: '#/components/schemas/Contest' }, spec.components.schemas), false);
  });

  it('counts a route named in a file that calls expectConstantQueries, and not one named in a file that does not', () => {
    const scaling = "await expectConstantQueries({\n  route: 'GET /api/v1/leagues/{id}/contests/',\n  seed,";
    const other = "const route: 'GET /api/v1/contests/{contestId}' = 'GET /api/v1/contests/{contestId}';";
    assert.deepEqual([...findTestedRoutes([scaling, other])], ['GET /api/v1/leagues/{id}/contests/']);
  });

  it('counts a route named in a file that calls expectFixedQueries, for a list whose length code fixes', () => {
    const fixed = "await expectFixedQueries({\n  route: 'GET /api/v1/plans/',\n  fixedBy: 'the four plans',";
    assert.deepEqual([...findTestedRoutes([fixed])], ['GET /api/v1/plans/']);
  });

  it('fails a list route that has no test, and passes once every list route has one', () => {
    const routes = readListRoutes(spec);
    const findings = evaluateQueryScaling({ routes, tested: new Set(['GET /api/v1/leagues/{id}/contests/', 'GET /api/v1/events/{eventId}/participants']) });
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /GET \/api\/v1\/contests\/\{contestId\} answers with a list and has no query-scaling test/);
    assert.deepEqual(evaluateQueryScaling({ routes, tested: new Set(routes) }), []);
  });

  it('lists a write route that declares a query ceiling, and not one that does not (#3830)', () => {
    assert.deepEqual(readCeilingRoutes(spec), ['PATCH /api/v1/events/{eventId}/participants']);
  });

  it('counts a write route named in a file that calls a 2-against-20 statement comparison, and not a list route or a file without one (#3830)', () => {
    const scaling = "await expectSameStatementCountBesidePerRowWrite({\n  route: 'PATCH /api/v1/events/{eventId}/participants',\n  seed,";
    const listCase = "await expectSameStatementCount({\n  route: 'GET /api/v1/plans/',";
    const other = "const route = { route: 'PUT /api/v1/other' };";
    assert.deepEqual([...findCeilingTestedRoutes([scaling, listCase, other])], ['PATCH /api/v1/events/{eventId}/participants']);
  });

  it('fails a route with a query ceiling that has no scaling case, and passes once it has one (#3830)', () => {
    const routes = readListRoutes(spec);
    const ceilingRoutes = readCeilingRoutes(spec);
    const findings = evaluateQueryScaling({ routes, tested: new Set(routes), ceilingRoutes, ceilingTested: new Set() });
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /PATCH \/api\/v1\/events\/\{eventId\}\/participants declares a query ceiling and has no scaling case/);
    assert.deepEqual(evaluateQueryScaling({ routes, tested: new Set(routes), ceilingRoutes, ceilingTested: new Set(ceilingRoutes) }), []);
  });

  it('fails a GET that declares a whole read with no scaling case, even when it answers no list, and passes once it has one (#2825)', () => {
    const routes = readListRoutes(spec);
    const wholeRoutes = readReadsWholeRoutes(spec);
    assert.deepEqual(wholeRoutes, ['GET /api/v1/customers/count']);
    const findings = evaluateQueryScaling({ routes, tested: new Set(routes), wholeRoutes });
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /GET \/api\/v1\/customers\/count declares that it reads a table whole and has no query-scaling test/);
    assert.deepEqual(evaluateQueryScaling({ routes, tested: new Set([...routes, ...wholeRoutes]), wholeRoutes }), []);
  });
});
