import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { argumentsFork, casesOf, checkQueryCases, namesMethod } from './check-query-cases.mjs';

function firstQueryCall(code) {
  const source = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
  let call = null;
  const visit = (node) => {
    if (!call && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'findMany') call = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return call;
}

function firstMethod(code) {
  const source = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
  let method = null;
  const visit = (node) => {
    if (!method && ts.isMethodSignature(node)) method = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return method;
}

describe('argumentsFork', () => {
  it('finds a fork in a where ternary', () => {
    assert.equal(argumentsFork(firstQueryCall('async function f(a) { return db.x.findMany({ where: a ? { id: a } : {} }); }')), true);
  });

  it('finds a fork in a conditional spread of the arguments', () => {
    assert.equal(argumentsFork(firstQueryCall('async function f(a) { return db.x.findMany({ ...(a && { take: 3 }) }); }')), true);
  });

  it('follows a where built in a local first', () => {
    assert.equal(
      argumentsFork(firstQueryCall('async function f(a) { const where = { status: a ?? "LIVE" }; return db.x.findMany({ where }); }')),
      true,
    );
  });

  it('ignores a fork in select or data, which changes what is returned and not which rows', () => {
    assert.equal(argumentsFork(firstQueryCall('async function f(a) { return db.x.findMany({ where: { id: 1 }, select: { name: a ? true : false } }); }')), false);
  });

  it('ignores a fork inside a nested function such as a map callback', () => {
    assert.equal(argumentsFork(firstQueryCall('async function f(ids) { return db.x.findMany({ where: { OR: ids.map((id) => id ? { id } : {}) } }); }')), false);
  });
});

describe('casesOf', () => {
  it('reads each line of the Cases: list as a name and its description', () => {
    const method = firstMethod(`interface P {
      /**
       * Events a notification may sync.
       * Cases:
       * - live-only: in-progress events only
       * - due-to-start: scheduled ones that start by then
       */
      find(q: string): Promise<void>;
    }`);
    assert.deepEqual(casesOf(method).map((c) => c.name), ['live-only', 'due-to-start']);
  });
});

describe('checkQueryCases', () => {
  const method = (overrides) => ({ id: 'a.ts#R.find', name: 'find', forked: true, cases: [], documentedAt: 'p.ts:1', ...overrides });

  it('fails a forked query method that names no cases and is not baselined', () => {
    const result = checkQueryCases({ methods: [method()], titlePaths: [], baseline: {} });
    assert.deepEqual(result.undocumented, ['a.ts#R.find (p.ts:1)']);
  });

  it('fails a named case no repository test title carries', () => {
    const cases = [{ name: 'live-only' }, { name: 'due-to-start' }];
    const result = checkQueryCases({
      methods: [method({ cases })],
      titlePaths: ['find > [live-only] returns an in-progress event'],
      baseline: {},
    });
    assert.deepEqual(result.untestedCases, ['p.ts:1 find [due-to-start]']);
  });

  it('passes when every case is named by a test whose title path names the method', () => {
    const cases = [{ name: 'live-only' }, { name: 'due-to-start' }];
    const result = checkQueryCases({
      methods: [method({ cases })],
      titlePaths: ['find > [live-only] returns an in-progress event', 'find > [due-to-start] returns a scheduled event due by then'],
      baseline: {},
    });
    assert.deepEqual([result.undocumented, result.untestedCases, result.invalid], [[], [], []]);
  });

  it('refuses a case name that is not kebab-case', () => {
    const result = checkQueryCases({ methods: [method({ cases: [{ name: 'LiveOnly' }, { name: 'x' }] })], titlePaths: [], baseline: {} });
    assert.equal(result.invalid.length, 1);
  });

  it('fails a baseline entry once its method names its cases, so the baseline only shrinks', () => {
    const cases = [{ name: 'a' }, { name: 'b' }];
    const result = checkQueryCases({ methods: [method({ cases })], titlePaths: ['find > [a]', 'find > [b]'], baseline: { 'a.ts#R.find': 'x' } });
    assert.deepEqual(result.nowDocumented, ['a.ts#R.find']);
  });
});

describe('namesMethod', () => {
  it('matches a method named as a whole word only, so findByIds is not met by a findByIdsForUser title', () => {
    assert.equal(namesMethod('PrismaLeagueRepository.findByIds [one-id]', 'findByIds'), true);
    assert.equal(namesMethod('findByIdsForUser [one-id]', 'findByIds'), false);
    assert.equal(namesMethod('findByIds: answers [one-id]', 'findByIds'), true);
  });
});
