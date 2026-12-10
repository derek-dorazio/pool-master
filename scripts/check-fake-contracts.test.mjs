import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { checkFakeContracts, importsFake, selectingNames } from './check-fake-contracts.mjs';

function selecting(code) {
  return selectingNames(ts.createSourceFile('fake.ts', code, ts.ScriptTarget.Latest, true)).selecting;
}

describe('selectingNames', () => {
  it('finds a method that filters, finds or sorts rows itself', () => {
    const names = selecting(`const repo = {
      findOpen: (rows) => rows.filter((row) => row.open),
      findFirst: (rows) => rows.find((row) => row.id === 1),
      inOrder: (rows) => [...rows].sort(),
      count: (rows) => rows.length,
    };`);
    assert.deepEqual([...names].sort(), ['findFirst', 'findOpen', 'inOrder']);
  });

  it('finds a method that picks rows through a helper of the same file, however deep', () => {
    const names = selecting(`function where(rows, test) { return rows.filter(test); }
      function active(rows) { return where(rows, (row) => row.active); }
      const repo = { findActive: (rows) => active(rows), findAll: (rows) => rows.slice() };`);
    assert.equal(names.has('findActive'), true);
    assert.equal(names.has('findAll'), false);
  });

  it('does not count a method that only maps or reads by key', () => {
    const names = selecting('class Fake { findById(id) { return this.rows.get(id); } names() { return this.list.map((row) => row.name); } }');
    assert.deepEqual([...names], []);
  });

  it('does not take a Map\'s get for a helper of the fake that shares its name, given the type checker', () => {
    const code = `class Table { rows: number[] = []; get(id: number) { return this.rows.find((row) => row === id); } }
      class Fake { scopes = new Map<string, number>(); findScope(id: string) { return this.scopes.get(id); } }`;
    const host = ts.createCompilerHost({});
    const readFile = host.readFile;
    host.readFile = (name) => (name === 'fake.ts' ? code : readFile(name));
    host.fileExists = ((exists) => (name) => name === 'fake.ts' || exists(name))(host.fileExists);
    const program = ts.createProgram({ rootNames: ['fake.ts'], options: { lib: ['lib.es2022.d.ts'] }, host });
    const names = selectingNames(program.getSourceFile('fake.ts'), program.getTypeChecker()).selecting;
    assert.equal(names.has('get'), true);
    assert.equal(names.has('findScope'), false);
    assert.equal(selecting(code).has('findScope'), true);
  });
});

describe('importsFake', () => {
  it('matches an import of the fake module by its path from the contract file', () => {
    const contract = `${process.cwd()}/tests/integration/contracts/jobs.contract.integration.ts`;
    assert.equal(importsFake(contract, "import { inMemoryJobs } from '../../support/in-memory-jobs';", 'tests/support/in-memory-jobs.ts'), true);
    assert.equal(importsFake(contract, "import { inMemoryJobs } from '../../support/in-memory-other';", 'tests/support/in-memory-jobs.ts'), false);
  });
});

describe('checkFakeContracts', () => {
  const method = { fake: 'tests/support/in-memory-jobs.ts', port: 'JobRepository', name: 'claimDue', at: 'tests/support/in-memory-jobs.ts:10' };
  const contract = (overrides) => ({
    file: 'tests/integration/contracts/jobs.contract.integration.ts',
    text: 'describeRepositoryContract<JobsWorld>(',
    fakes: ['tests/support/in-memory-jobs.ts'],
    titlePaths: ['JobRepository.claimDue > claims due jobs earliest first'],
    ...overrides,
  });

  it('passes a filtering method that a contract suite of its fake names with its port', () => {
    assert.deepEqual(checkFakeContracts({ methods: [method], contracts: [contract({})] }), { untested: [], oneSided: [] });
  });

  it('fails a filtering method no contract suite names', () => {
    const { untested } = checkFakeContracts({ methods: [method], contracts: [contract({ titlePaths: ['JobRepository.enqueue > queues a job'] })] });
    assert.deepEqual(untested, ['tests/support/in-memory-jobs.ts:10 JobRepository.claimDue']);
  });

  it('fails a method named only under another port, so one repository\'s case never proves another\'s', () => {
    const { untested } = checkFakeContracts({ methods: [method], contracts: [contract({ titlePaths: ['EmailRepository.claimDue > claims due emails'] })] });
    assert.equal(untested.length, 1);
  });

  it('fails a method named only by a suite that does not import its fake', () => {
    const { untested } = checkFakeContracts({ methods: [method], contracts: [contract({ fakes: [] })] });
    assert.equal(untested.length, 1);
  });

  it('fails a contract file that runs its cases without describeRepositoryContract, and counts none of its titles', () => {
    const result = checkFakeContracts({ methods: [method], contracts: [contract({ text: "describe('JobRepository', () => {})" })] });
    assert.deepEqual(result.oneSided, ['tests/integration/contracts/jobs.contract.integration.ts']);
    assert.equal(result.untested.length, 1);
  });
});
