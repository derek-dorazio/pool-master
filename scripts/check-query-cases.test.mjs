import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { analyzeArguments, argumentsFork, casesOf, checkQueryCases, MAX_OPTIONAL_SELECTORS, namesMethod, namesOwnMethod, picksRowsByFilter } from './check-query-cases.mjs';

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

  it('fails a forked query method that names no cases', () => {
    const result = checkQueryCases({ methods: [method()], titlePaths: [] });
    assert.deepEqual(result.undocumented, ['a.ts#R.find (p.ts:1)']);
  });

  it('fails a named case no repository test title carries', () => {
    const cases = [{ name: 'live-only' }, { name: 'due-to-start' }];
    const result = checkQueryCases({
      methods: [method({ cases })],
      titlePaths: ['find > [live-only] returns an in-progress event'],
    });
    assert.deepEqual(result.untestedCases, ['p.ts:1 find [due-to-start]']);
  });

  it('passes when every case is named by a test whose title path names the method', () => {
    const cases = [{ name: 'live-only' }, { name: 'due-to-start' }];
    const result = checkQueryCases({
      methods: [method({ cases })],
      titlePaths: ['find > [live-only] returns an in-progress event', 'find > [due-to-start] returns a scheduled event due by then'],
    });
    assert.deepEqual([result.undocumented, result.untestedCases, result.invalid], [[], [], []]);
  });

  it('refuses a case name that is not kebab-case', () => {
    const result = checkQueryCases({ methods: [method({ cases: [{ name: 'LiveOnly' }, { name: 'x' }] })], titlePaths: [] });
    assert.equal(result.invalid.length, 1);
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
    const result = checkQueryCases({ methods: [method], titlePaths: ['PrismaContestRepository.find > [a]', 'PrismaLeagueRepository.find > [b]'] });
    assert.deepEqual(result.untestedCases, ['p.ts:1 find [a]']);
  });

  it('passes when each case is proved under its own repository\'s describe', () => {
    const result = checkQueryCases({ methods: [method], titlePaths: ['PrismaLeagueRepository.find > [a]', 'LeagueRepository.find > [b]'] });
    assert.deepEqual(result.untestedCases, []);
  });
});

describe('picksRowsByFilter', () => {
  const firstWrite = (code) => {
    const source = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true);
    let found = null;
    const visit = (node) => {
      if (!found && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) found = { call: node, operation: node.expression.name.text };
      else ts.forEachChild(node, visit);
    };
    visit(source);
    return picksRowsByFilter(found.call, found.operation);
  };

  it('counts an updateMany by a league as a filtered write', () => {
    assert.equal(firstWrite('db.x.updateMany({ where: { leagueId: a }, data: {} })'), true);
  });

  it('counts a deleteMany by ids as a filtered write, and one by a where built elsewhere', () => {
    assert.equal(firstWrite('db.x.deleteMany({ where: { id: { in: ids } } })'), true);
    assert.equal(firstWrite('db.x.deleteMany({ where })'), true);
  });

  it('leaves out an updateMany of one row by its plain id', () => {
    assert.equal(firstWrite('db.x.updateMany({ where: { id }, data: {} })'), false);
  });

  it('counts an update guarded by a status beside its id, and leaves out one by its unique key alone', () => {
    assert.equal(firstWrite('db.x.update({ where: { id, status: "PENDING" }, data: {} })'), true);
    assert.equal(firstWrite('db.x.update({ where: { leagueId_code: { leagueId, code } }, data: {} })'), false);
  });

  it('counts a write whose where spreads a built where, on its own or beside an id', () => {
    assert.equal(firstWrite('db.x.updateMany({ where: { ...openWhere(a) }, data: {} })'), true);
    assert.equal(firstWrite('db.x.update({ where: { id, ...guard }, data: {} })'), true);
    assert.equal(firstWrite('db.x.delete({ where: { ...byKey } })'), true);
  });

  it('leaves out reads and upserts', () => {
    assert.equal(firstWrite('db.x.findMany({ where: { leagueId } })'), false);
    assert.equal(firstWrite('db.x.upsert({ where: { id }, create: {}, update: {} })'), false);
  });
});

describe('checkQueryCases leaves-others tests', () => {
  const write = { id: 'a.ts#R.close', name: 'close', owners: ['PrismaR', 'R'], forked: false, filteredWrite: true, cases: [], documentedAt: 'p.ts:1' };

  it('fails a filtered write no [leaves-others] test names', () => {
    const result = checkQueryCases({ methods: [write], titlePaths: ['R.close > closes the league\'s rows'] });
    assert.deepEqual(result.untestedWrites, ['a.ts#R.close (p.ts:1)']);
  });

  it('fails a [leaves-others] test of another repository\'s same-named method', () => {
    const result = checkQueryCases({ methods: [write], titlePaths: ['Other.close > [leaves-others] keeps another league\'s rows'] });
    assert.equal(result.untestedWrites.length, 1);
  });

  it('passes a filtered write whose own [leaves-others] test names it', () => {
    const result = checkQueryCases({ methods: [write], titlePaths: ['PrismaR.close > [leaves-others] keeps another league\'s rows'] });
    assert.deepEqual(result.untestedWrites, []);
  });
});

/** The first findMany call of `code`, with a type checker over it as one in-memory file. */
function typedQueryCall(code) {
  const fileName = '/virtual/x.ts';
  const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, lib: ['lib.es2022.d.ts'] };
  const host = ts.createCompilerHost(options);
  const readFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name === fileName ? ts.createSourceFile(name, code, version, true) : readFile(name, version));
  host.fileExists = ((exists) => (name) => name === fileName || exists(name))(host.fileExists.bind(host));
  const program = ts.createProgram([fileName], options, host);
  const source = program.getSourceFile(fileName);
  let call = null;
  const visit = (node) => {
    if (!call && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'findMany') call = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { call, checker: program.getTypeChecker() };
}

const DB = 'declare const db: { x: { findMany(args: unknown): Promise<unknown[]> } };';

describe('analyzeArguments', () => {
  it('reports a fork inside a same-file helper that builds the where, which hides a case from the method', () => {
    const { helperForks, forked } = analyzeArguments(firstQueryCall(
      'function statusWhere(s) { return s ? { status: s } : {}; } async function f(s) { return db.x.findMany({ where: { id: 1, ...statusWhere(s) } }); }',
    ));
    assert.deepEqual([helperForks, forked], [['statusWhere'], false]);
  });

  it('reports an if inside a helper as a fork too', () => {
    const { helperForks } = analyzeArguments(firstQueryCall(
      'function scopeWhere(s) { if ("a" in s) return { a: s.a }; return { b: s.b }; } async function f(s) { return db.x.findMany({ where: scopeWhere(s) }); }',
    ));
    assert.deepEqual(helperForks, ['scopeWhere']);
  });

  it('does not report a helper that builds one fixed shape', () => {
    const { helperForks, forked } = analyzeArguments(firstQueryCall(
      'function openOf(kind, subject) { return { ...subject, kind, status: "OPEN" }; } async function f(k, id) { return db.x.findMany({ where: openOf(k, { id }) }); }',
    ));
    assert.deepEqual([helperForks, forked], [[], false]);
  });

  it('counts a fork in a helper call\'s own arguments as the method\'s fork', () => {
    const { helperForks, forked } = analyzeArguments(firstQueryCall(
      'function openOf(subject) { return { ...subject, status: "OPEN" }; } async function f(q) { return db.x.findMany({ where: openOf({ ...(q.before !== undefined && { at: q.before }) }) }); }',
    ));
    assert.deepEqual([helperForks, forked], [[], true]);
  });

  it('names the method\'s own inputs its forks test, following locals, and reads a union arm by its key', () => {
    const { inputs } = analyzeArguments(firstQueryCall(
      'async function f(filter, scope) { const search = filter.search?.trim(); return db.x.findMany({ where: { ...(search ? { name: search } : {}), ...(filter.isActive !== undefined && { isActive: filter.isActive }), ...("seasonId" in scope ? { seasonId: scope.seasonId } : {}) } }); }',
    ));
    assert.deepEqual([...inputs].sort(), ['filter.isActive', 'filter.search', 'scope.seasonId']);
  });

  it('reports a where value whose type may be undefined, which Prisma reads as no filter', () => {
    const { call, checker } = typedQueryCall(`${DB} async function f(filter: { sportEventId?: string }) { return db.x.findMany({ where: { sportEventId: filter.sportEventId } }); }`);
    const { undefinedValues } = analyzeArguments(call, checker);
    assert.equal(undefinedValues.length, 1);
    assert.match(undefinedValues[0], /filter\.sportEventId$/);
  });

  it('does not report a value narrowed by a visible fork, nor a required one, nor a null', () => {
    const { call, checker } = typedQueryCall(`${DB} async function f(id: string, filter: { at?: Date; parent: string | null }) { return db.x.findMany({ where: { id, parentId: filter.parent, ...(filter.at !== undefined && { at: filter.at }) } }); }`);
    assert.deepEqual(analyzeArguments(call, checker).undefinedValues, []);
  });
});

describe('checkQueryCases rules', () => {
  const method = (overrides) => ({ id: 'a.ts#R.find', name: 'find', forked: false, cases: [], documentedAt: 'p.ts:1', ...overrides });

  it('fails a method with a forked helper and one with an undefined value in its where', () => {
    const result = checkQueryCases({ methods: [method({ helperForks: ['statusWhere'], undefinedValues: ['a.ts:3 filter.id'] })], titlePaths: [] });
    assert.deepEqual([result.helperForks, result.undefinedValues], [['a.ts#R.find: statusWhere()'], ['a.ts#R.find: a.ts:3 filter.id']]);
  });

  it(`fails a method whose forks test more than ${MAX_OPTIONAL_SELECTORS} inputs, and passes ${MAX_OPTIONAL_SELECTORS}`, () => {
    const cases = [{ name: 'a' }, { name: 'b' }];
    const three = checkQueryCases({ methods: [method({ forked: true, cases, inputs: ['q.a', 'q.b', 'q.c'] })], titlePaths: ['R.find > [a]', 'R.find > [b]'] });
    const two = checkQueryCases({ methods: [method({ forked: true, cases, inputs: ['q.a', 'q.b'] })], titlePaths: ['R.find > [a]', 'R.find > [b]'] });
    assert.deepEqual([three.tooManySelectors.length, two.tooManySelectors.length], [1, 0]);
  });

  it('lets a method behind a real search screen take more, only when the web app calls the operation it names', () => {
    const searching = method({ inputs: ['q.a', 'q.b', 'q.c'], searchScreen: 'listThings' });
    assert.equal(checkQueryCases({ methods: [searching], titlePaths: [], clientCalls: (operation) => operation === 'listThings' }).tooManySelectors.length, 0);
    assert.equal(checkQueryCases({ methods: [searching], titlePaths: [], clientCalls: () => false }).tooManySelectors.length, 1);
  });
});
