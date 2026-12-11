import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import ts from 'typescript';

import { findFirstWithoutOrder } from './find-first.mjs';
import { findMultiWrites, WRITE_VERB } from './multi-writes.mjs';
import { collectPortCalls, portCallsReport, summarize } from './port-calls.mjs';
import { isTestPath } from './program.mjs';

/** A program of virtual files under `/repo`, with the standard library. */
function programOf(files) {
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name in files ? ts.createSourceFile(name, files[name], version, true) : getSourceFile(name, version));
  host.fileExists = ((exists) => (name) => name in files || exists(name))(host.fileExists.bind(host));
  host.readFile = ((read) => (name) => files[name] ?? read(name))(host.readFile.bind(host));
  host.directoryExists = ((exists) => (name) => name.startsWith('/repo') || (exists ? exists(name) : false))(host.directoryExists?.bind(host));
  return ts.createProgram(Object.keys(files), options, host);
}

const PORT = '/repo/packages/shared/db/thing-ports.ts';
const ADAPTER = '/repo/packages/core-api/src/adapters/prisma-thing-repository.ts';
const SERVICE = '/repo/packages/core-api/src/modules/things/service.ts';
const TEST = '/repo/tests/integration/thing.integration.ts';

const files = {
  [PORT]: `export interface ThingRepository {
    findThings(leagueId: string, filter?: { status?: string; since?: Date }): Promise<string[]>;
    findOnlyForTests(id: string): Promise<string | null>;
    rename(id: string, name: string): Promise<void>;
    markSeen(id: string): Promise<void>;
  }`,
  [ADAPTER]: `import type { ThingRepository } from '../../../shared/db/thing-ports';
  export class PrismaThingRepository implements ThingRepository {
    async findThings(): Promise<string[]> { return []; }
    async findOnlyForTests(): Promise<string | null> { return null; }
    async rename(): Promise<void> {}
    async markSeen(): Promise<void> {}
  }`,
  [SERVICE]: `import type { ThingRepository } from '../../../../shared/db/thing-ports';
  declare function writesCommitOneByOne<T>(reason: string, work: () => T): T;
  export async function renameAndSee(things: ThingRepository, id: string, status?: string) {
    await things.findThings('l1', { status });
    await things.findThings('l1');
    await things.rename(id, 'x');
    await things.markSeen(id);
  }
  export async function seeOneByOne(things: ThingRepository, id: string) {
    await writesCommitOneByOne('reason', () => things.rename(id, 'y'));
    await writesCommitOneByOne('reason', () => things.markSeen(id));
  }
  export async function renameOnce(things: ThingRepository, id: string) {
    await things.rename(id, 'z');
  }`,
  [TEST]: `import { PrismaThingRepository } from '../../packages/core-api/src/adapters/prisma-thing-repository';
  const repo = new PrismaThingRepository();
  void repo.findOnlyForTests('t');
  void repo.findThings('l1', { since: new Date() });`,
};

describe('data-access scan', () => {
  const program = programOf(files);

  it('lists each port method with its optional inputs and tells production calls from test ones', () => {
    const methods = collectPortCalls(program, { root: '/repo' });
    const findThings = methods.find((method) => method.key === 'ThingRepository.findThings');
    assert.deepEqual(findThings.optional, ['filter?', 'filter.status?', 'filter.since?']);
    assert.deepEqual(findThings.calls.map((call) => call.kind).sort(), ['prod', 'prod', 'test']);
    const summary = summarize(methods);
    assert.deepEqual(summary.find((method) => method.key === 'ThingRepository.findThings').prodShapes, ['<"l1">', '<"l1"> {status~}']);
    assert.equal(summary.find((method) => method.key === 'ThingRepository.findOnlyForTests').prodCalls, 0);
  });

  it('reports the methods only tests call and the forked methods by their production shapes', () => {
    const report = portCallsReport(summarize(collectPortCalls(program, { root: '/repo' })));
    assert.match(report, /Called by no production code \(1\)\n\n- `ThingRepository\.findOnlyForTests`/);
    assert.match(report, /\| `ThingRepository\.findThings` \| filter\?, filter\.status\?, filter\.since\? \| 2 \| 2:/);
  });

  it('lists functions with two or more repository writes and marks those that commit one by one', () => {
    const found = findMultiWrites(program, { root: '/repo' });
    assert.deepEqual(found.map((item) => [item.name, item.writes, item.ownCommit]), [
      ['renameAndSee', ['rename', 'markSeen'], []],
      ['seeOneByOne', ['rename', 'markSeen'], ['writesCommitOneByOne']],
    ]);
  });

  it('reads a write by its verb and leaves a find out', () => {
    assert.ok(WRITE_VERB.test('markSeen'));
    assert.ok(WRITE_VERB.test('revokePending'));
    assert.ok(!WRITE_VERB.test('findThings'));
  });

  it('keeps a findFirst with no orderBy and leaves an ordered one and other operations out', () => {
    const source = ts.createSourceFile('x.ts', 'db.a.findFirst({ where: { id } }); db.a.findFirst({ where: { id }, orderBy: { at: "desc" } }); db.a.findMany({});', ts.ScriptTarget.Latest, true);
    const calls = [];
    const visit = (node) => {
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    const sites = calls.map((call) => ({ operation: call.expression.name.text, call }));
    assert.equal(findFirstWithoutOrder(sites).length, 1);
    assert.equal(findFirstWithoutOrder(sites)[0].call, calls[0]);
  });

  it('counts tests/, *.test.ts and __tests__ as test code', () => {
    assert.ok(isTestPath('tests/unit/a.test.ts'));
    assert.ok(isTestPath('packages/core-api/src/__tests__/a.ts'));
    assert.ok(!isTestPath('packages/core-api/src/modules/a.ts'));
  });
});
