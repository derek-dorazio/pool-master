import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { callableNames, checkRepositoryInputs, checkRouteParameters, findTestOnlyMethods, inputsSent, isProductionFile, optionalInputs, queryKeysOfSource, readRouteQueryParameters } from './check-query-callers.mjs';

function programOf(code) {
  const fileName = '/virtual/x.ts';
  const options = { target: ts.ScriptTarget.ES2022, strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name === fileName ? ts.createSourceFile(fileName, code, version, true) : getSourceFile(name, version));
  host.fileExists = ((exists) => (name) => name === fileName || exists(name))(host.fileExists.bind(host));
  const program = ts.createProgram([fileName], options, host);
  return { checker: program.getTypeChecker(), source: program.getSourceFile(fileName) };
}

function find(source, test) {
  let found = null;
  const visit = (node) => {
    if (!found && test(node)) found = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function inputsOf(code) {
  const { checker, source } = programOf(code);
  return optionalInputs(checker, find(source, ts.isMethodSignature)).map((input) => input.name);
}

function sentBy(code) {
  const { checker, source } = programOf(code);
  const method = find(source, ts.isMethodSignature);
  const call = find(source, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'find');
  const sent = inputsSent(checker, call, optionalInputs(checker, method));
  return sent === 'any' ? sent : [...sent].sort();
}

describe('isProductionFile', () => {
  it('counts source and scripts as production', () => {
    assert.equal(isProductionFile('packages/core-api/src/modules/a/service.ts'), true);
    assert.equal(isProductionFile('scripts/seed.mjs'), true);
  });

  it('does not count tests, e2e helpers or stories', () => {
    assert.equal(isProductionFile('tests/integration/a.integration.ts'), false);
    assert.equal(isProductionFile('clients/poolmaster/e2e/helpers/world.ts'), false);
    assert.equal(isProductionFile('clients/poolmaster/src/a.stories.tsx'), false);
    assert.equal(isProductionFile('clients/poolmaster/src/a.test.tsx'), false);
  });
});

describe('optionalInputs', () => {
  it('names an optional parameter and the optional fields of an object parameter', () => {
    assert.deepEqual(inputsOf('interface R { find(leagueId: string, options?: { status?: string; take: number }): void }'), ['options?', 'options.status']);
  });

  it('names a field only some arms of a union parameter have', () => {
    assert.deepEqual(inputsOf('interface R { find(q: { leagueId: string } | { leagueId: string; seasonId: string }): void }'), ['q.seasonId']);
  });

  it('skips a dependency object, whose members are methods', () => {
    assert.deepEqual(inputsOf('interface Db { run(): void; name?: string } interface R { find(db: Db): void }'), []);
  });
});

describe('inputsSent', () => {
  const PORT = 'interface R { find(q: { leagueId: string; status?: string; since?: Date }): void } declare const r: R;';

  it('names the optional fields a literal argument sends', () => {
    assert.deepEqual(sentBy(`${PORT} r.find({ leagueId: "a", status: "LIVE" });`), ['q.status']);
  });

  it('does not count a field sent as undefined', () => {
    assert.deepEqual(sentBy(`${PORT} r.find({ leagueId: "a", status: undefined });`), []);
  });

  it('answers any for a spread or a non-literal argument, which may send every field', () => {
    assert.equal(sentBy(`${PORT} declare const q: { leagueId: string }; r.find({ ...q });`), 'any');
    assert.equal(sentBy(`${PORT} declare const q: { leagueId: string }; r.find(q);`), 'any');
  });
});

describe('checkRepositoryInputs', () => {
  it('fails an optional input only tests send', () => {
    const entries = [{ documentedAt: 'ports.ts:4', method: 'R.find', inputs: [{ name: 'q.status', production: [], tests: 2 }, { name: 'q.since', production: ['a.ts:1'], tests: 0 }] }];
    assert.deepEqual(checkRepositoryInputs(entries), ['ports.ts:4 R.find: q.status (sent by 2 test calls)']);
  });
});

describe('route query parameters', () => {
  const document = { paths: { '/events': { get: { operationId: 'listEvents', parameters: [{ in: 'query', name: 'seasonId' }, { in: 'query', name: 'status' }, { in: 'path', name: 'id' }] } } } };

  it('reads each route\'s query parameters from the OpenAPI document', () => {
    assert.deepEqual(readRouteQueryParameters(document), [{ operationId: 'listEvents', method: 'GET', path: '/events', parameters: ['seasonId', 'status'] }]);
  });

  it('fails a query parameter no production client sends', () => {
    const routes = readRouteQueryParameters(document);
    assert.deepEqual(checkRouteParameters(routes, { sent: new Map([['listEvents', new Set(['seasonId'])]]), writtenUrls: new Set() }), ['GET /events (listEvents): status']);
  });

  it('passes a parameter the API writes into a URL, or a client that sends a query it builds', () => {
    const routes = readRouteQueryParameters(document);
    assert.deepEqual(checkRouteParameters(routes, { sent: new Map([['listEvents', new Set(['seasonId'])]]), writtenUrls: new Set(['status']) }), []);
    assert.deepEqual(checkRouteParameters(routes, { sent: new Map([['listEvents', new Set(['*'])]]), writtenUrls: new Set() }), []);
  });
});

describe('queryKeysOfSource', () => {
  const routes = [
    { operationId: 'listLeagues', method: 'GET', path: '/api/v1/leagues/', parameters: ['search'] },
    { operationId: 'listParticipants', method: 'GET', path: '/api/v1/participants/', parameters: ['q', 'sportLeagueId'] },
  ];
  const sentBy = (text, options) => Object.fromEntries([...queryKeysOfSource('x.ts', text, routes, options)].map(([id, keys]) => [id, [...keys].sort()]));

  it('counts an SDK call with no options as sending no parameter', () => {
    assert.deepEqual(sentBy("import { listLeagues } from '@/lib/api'; listLeagues();"), { listLeagues: [] });
  });

  it('counts only a call of the function imported from the SDK, not a same-named method', () => {
    assert.deepEqual(sentBy("const page = { listParticipants(id) {} }; page.listParticipants(id);"), {});
    assert.deepEqual(sentBy("import { listParticipants as list } from '@poolmaster/contract/sdk'; list({ client, query: { sportLeagueId } });"), { listParticipants: ['sportLeagueId'] });
  });

  it('collects the keys of both arms of a conditional spread in a query', () => {
    assert.deepEqual(sentBy("import { listParticipants } from '@/lib/api'; listParticipants({ query: { sportLeagueId, ...(term ? { q: term } : {}) } });"), { listParticipants: ['q', 'sportLeagueId'] });
  });

  it('answers any for a query that is not a literal', () => {
    assert.deepEqual(sentBy("import { listLeagues } from '@/lib/api'; listLeagues({ query });"), { listLeagues: ['*'] });
  });

  it('counts the request a write\'s definition is run with as a call of its operation, with the keys its query sends', () => {
    const text = "import { listParticipantsMutation } from '@/lib/api'; const step = apiStep(listParticipantsMutation, { invalidates: () => [] });"
      + " function Page() { const action = useWrite(step); return () => action.run({ query: { sportLeagueId } }); }";
    assert.deepEqual(sentBy(text), { listParticipants: ['sportLeagueId'] });
  });

  it('counts nothing for a run of something no generated mutation defines', () => {
    assert.deepEqual(sentBy("import { listLeagues } from '@/lib/api'; const other = build(); other.run({ query: { search } }); listLeagues();"), { listLeagues: [] });
  });

  it('counts a read\'s generated query options as a call of its operation, with the keys its query sends', () => {
    assert.deepEqual(sentBy("import { listParticipantsOptions } from '@/lib/api'; useQuery({ ...listParticipantsOptions({ query: { sportLeagueId } }) });"), { listParticipants: ['sportLeagueId'] });
  });

  it('reads the options a waiting read is handed, each arm of its condition, and nothing from the null arm', () => {
    assert.deepEqual(
      sentBy("import { listParticipantsOptions } from '@/lib/api'; readWhenKnown(listParticipantsOptions, id === null ? null : { query: { q, ...(league ? { sportLeagueId: league } : {}) } });"),
      { listParticipants: ['q', 'sportLeagueId'] },
    );
    assert.deepEqual(sentBy("import { listLeaguesOptions } from '@/lib/api'; readWhenKnown(listLeaguesOptions, null);"), {});
  });

  it('counts a key function handed to readsOf as sending nothing, as it asks the API for nothing', () => {
    assert.deepEqual(sentBy("import { listLeaguesQueryKey } from '@/lib/api'; readsOf(listLeaguesQueryKey, { query: { search } });"), {});
  });

  it('reads an operational script\'s GET by path with params', () => {
    assert.deepEqual(sentBy("api.get('/api/v1/participants', { headers, params: { q: prefix } });", { operational: true }), { listParticipants: ['q'] });
    assert.deepEqual(sentBy("api.get('/api/v1/participants', { headers, params: { q: prefix } });"), {});
  });
});

/** A program over virtual files: paths under `/virtual/src/` are production, under `/virtual/tests/` tests. */
function programOfFiles(files) {
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name in files ? ts.createSourceFile(name, files[name], version, true) : getSourceFile(name, version));
  host.fileExists = ((exists) => (name) => name in files || exists(name))(host.fileExists.bind(host));
  host.readFile = ((read) => (name) => files[name] ?? read(name))(host.readFile.bind(host));
  host.directoryExists = ((exists) => (name) => name.startsWith('/virtual') || (exists?.(name) ?? false))(host.directoryExists?.bind(host));
  return ts.createProgram(Object.keys(files), options, host);
}

function testOnlyMethods(files) {
  return findTestOnlyMethods(programOfFiles(files), { classFile: (fileName) => fileName.startsWith('/virtual/src/'), relativeTo: '/virtual' })
    .map((finding) => `${finding.method} ${finding.tests}`);
}

describe('findTestOnlyMethods', () => {
  it('reports a public method only a test calls, and one nothing calls, with how many test files name each', () => {
    assert.deepEqual(testOnlyMethods({
      '/virtual/src/service.ts': 'export class Service { used(): number { return 1; } forTests(): number { return 2; } unused(): number { return 3; } }\nexport const answer = new Service().used();',
      '/virtual/tests/service.test.ts': 'import { Service } from "../src/service";\nnew Service().forTests();',
    }), ['Service.forTests 1', 'Service.unused 0']);
  });

  it('counts a production call through a port the class implements, a port it fits without naming, a base class, a read and a destructured name', () => {
    assert.deepEqual(testOnlyMethods({
      '/virtual/src/ports.ts': 'export interface Port { find(): number }\nexport interface Fits { fit(): number }\nexport class Base { shared(): number { return 0; } }',
      '/virtual/src/adapter.ts': 'import { Base, type Port } from "./ports";\nexport class Adapter extends Base implements Port { find(): number { return 1; } fit(): number { return 2; } read(): number { return 3; } taken(): number { return 4; } }',
      '/virtual/src/service.ts': 'import type { Fits, Port, Base } from "./ports";\nimport { Adapter } from "./adapter";\nexport function use(port: Port, fits: Fits, base: Base): number { return port.find() + fits.fit() + base.shared(); }\nconst adapter = new Adapter();\nexport const reader = adapter.read;\nexport const { taken } = adapter;',
    }), []);
  });

  it('leaves out private and protected methods, and a class in a test file', () => {
    assert.deepEqual(testOnlyMethods({
      '/virtual/src/service.ts': 'export class Service { private hidden(): number { return 1; } protected inner(): number { return 2; } }',
      '/virtual/tests/helper.ts': 'export class Helper { only(): number { return 1; } }',
    }), []);
  });

  it('does not count a test\'s call through the port as a production call', () => {
    assert.deepEqual(testOnlyMethods({
      '/virtual/src/ports.ts': 'export interface Port { find(): number }',
      '/virtual/src/adapter.ts': 'import type { Port } from "./ports";\nexport class Adapter implements Port { find(): number { return 1; } }',
      '/virtual/tests/adapter.test.ts': 'import type { Port } from "../src/ports";\nimport { Adapter } from "../src/adapter";\nconst port: Port = new Adapter();\nport.find();',
    }), ['Adapter.find 0']);
  });
});

describe('callableNames', () => {
  it('keeps each forked name and adds every name an export renames it to, through a chain of re-exports, so a call through a namespace by the alias is still resolved', () => {
    const program = programOfFiles({
      '/virtual/src/move.ts': 'export function moveStatus(at?: Date): number { return at ? 1 : 0; }\nexport function other(): number { return 2; }',
      '/virtual/src/index.ts': 'export { moveStatus as move, other as renamedOther } from "./move";',
      '/virtual/src/barrel.ts': 'export { move as moveAgain } from "./index";',
      '/virtual/src/caller.ts': 'import * as statuses from "./barrel";\nexport const moved = statuses.moveAgain(new Date());',
    });
    assert.deepEqual([...callableNames(program, ['moveStatus'])].sort(), ['move', 'moveAgain', 'moveStatus']);
  });
});
