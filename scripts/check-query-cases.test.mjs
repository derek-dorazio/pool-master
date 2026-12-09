import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { argumentsFork, casesOf, checkQueryCases, namesMethod, namesOwnMethod } from './check-query-cases.mjs';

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

  it('does not follow a where key to a same-named local, so { toSeat: ... } is not the fork in a later const toSeat', () => {
    assert.equal(
      argumentsFork(firstQueryCall('async function f(ids) { const rows = await db.x.findMany({ where: { toSeat: { id: { in: ids } } } }); const toSeat = rows.length ? 1 : 2; return toSeat; }')),
      false,
    );
  });

  it('does not follow a name to a local declared in a nested function, which is out of scope', () => {
    assert.equal(
      argumentsFork(firstQueryCall('async function f(ids, links) { links.map((l) => { const ids = l ? [1] : []; return ids; }); return db.x.findMany({ where: { id: { in: ids } } }); }')),
      false,
    );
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

describe('namesOwnMethod', () => {
  const method = { name: 'findById', owners: ['PrismaLeagueRepository', 'LeagueRepository'] };

  it('counts a case title under its own class or port, written <Owner>.<method>', () => {
    assert.equal(namesOwnMethod('PrismaLeagueRepository.findById > [by-id] returns the league', method), true);
    assert.equal(namesOwnMethod('LeagueRepository.findById > [by-id] returns the league', method), true);
  });

  it('does not count a case title under another repository with a same-named method', () => {
    assert.equal(namesOwnMethod('PrismaContestRepository.findById > [by-id] returns the contest', method), false);
  });

  it('counts a case title whose method describe is nested under a describe naming its class or port', () => {
    assert.equal(namesOwnMethod('PrismaLeagueRepository > findById > [by-id] returns the league', method), true);
    assert.equal(namesOwnMethod('LeagueRepository > reads > findById > [by-id] returns the league', method), true);
  });

  it('does not count a method describe nested under another repository, nor one that comes before the owner', () => {
    assert.equal(namesOwnMethod('PrismaContestRepository > findById > [by-id] returns the contest', method), false);
    assert.equal(namesOwnMethod('findById > PrismaLeagueRepository > [by-id] returns the league', method), false);
  });

  it('does not count a bare method describe for a method of a class, since it names no repository', () => {
    assert.equal(namesOwnMethod('findById > [by-id] returns the league', method), false);
  });

  it('counts a function outside any class by its name alone', () => {
    assert.equal(namesOwnMethod('copyPlayInLinks > [one-link] copies it', { name: 'copyPlayInLinks', owners: [] }), true);
  });
});

describe('checkQueryCases with owners', () => {
  const cases = [{ name: 'a' }, { name: 'b' }];
  const method = { id: 'a.ts#PrismaLeagueRepository.find', name: 'find', owners: ['PrismaLeagueRepository', 'LeagueRepository'], forked: true, cases, documentedAt: 'p.ts:1' };

  it('fails a case proved only under another repository\'s describe', () => {
    const result = checkQueryCases({ methods: [method], titlePaths: ['PrismaContestRepository.find > [a]', 'PrismaLeagueRepository.find > [b]'], baseline: {} });
    assert.deepEqual(result.untestedCases, ['p.ts:1 find [a]']);
  });

  it('passes when each case is proved under its own repository\'s describe', () => {
    const result = checkQueryCases({ methods: [method], titlePaths: ['PrismaLeagueRepository.find > [a]', 'LeagueRepository.find > [b]'], baseline: {} });
    assert.deepEqual(result.untestedCases, []);
  });
});
