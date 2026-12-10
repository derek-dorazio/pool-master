import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { checkRepositoryInputs, checkRouteParameters, inputsSent, isProductionFile, optionalInputs, queryKeysOfSource, readRouteQueryParameters } from './check-query-callers.mjs';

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
    assert.deepEqual(sentBy("import { listParticipants as list } from '@poolmaster/shared/generated/hey-api'; list({ client, query: { sportLeagueId } });"), { listParticipants: ['sportLeagueId'] });
  });

  it('collects the keys of both arms of a conditional spread in a query', () => {
    assert.deepEqual(sentBy("import { listParticipants } from '@/lib/api'; listParticipants({ query: { sportLeagueId, ...(term ? { q: term } : {}) } });"), { listParticipants: ['q', 'sportLeagueId'] });
  });

  it('answers any for a query that is not a literal', () => {
    assert.deepEqual(sentBy("import { listLeagues } from '@/lib/api'; listLeagues({ query });"), { listLeagues: ['*'] });
  });

  it('reads an operational script\'s GET by path with params', () => {
    assert.deepEqual(sentBy("api.get('/api/v1/participants', { headers, params: { q: prefix } });", { operational: true }), { listParticipants: ['q'] });
    assert.deepEqual(sentBy("api.get('/api/v1/participants', { headers, params: { q: prefix } });"), {});
  });
});
