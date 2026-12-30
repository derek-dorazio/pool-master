import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import ts from 'typescript';

import { checkDueReads, comparisonsIn, dueLineOf } from './check-due-reads.mjs';

/** A program of `/virtual/x.ts` (and any other virtual files) with the standard library, so `Date` resolves. */
function programOf(code, others = {}) {
  const fileName = '/virtual/x.ts';
  const files = { [fileName]: code, ...Object.fromEntries(Object.entries(others).map(([name, text]) => [`/virtual/${name}`, text])) };
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name in files ? ts.createSourceFile(name, files[name], version, true) : getSourceFile(name, version));
  host.fileExists = ((exists) => (name) => name in files || exists(name))(host.fileExists.bind(host));
  host.readFile = ((read) => (name) => files[name] ?? read(name))(host.readFile.bind(host));
  host.directoryExists = ((exists) => (name) => name === '/virtual' || (exists ? exists(name) : false))(host.directoryExists?.bind(host));
  const program = ts.createProgram(Object.keys(files), options, host);
  return { checker: program.getTypeChecker(), source: program.getSourceFile(fileName) };
}

function firstWhere(code, others) {
  const { checker, source } = programOf(code, others);
  let where = null;
  const visit = (node) => {
    if (!where && ts.isPropertyAssignment(node) && node.name.getText() === 'where') where = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { checker, where };
}

function firstMethod(code) {
  const { source } = programOf(code);
  let method = null;
  const visit = (node) => {
    if (!method && (ts.isMethodSignature(node) || ts.isMethodDeclaration(node))) method = node;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return method;
}

const DB = 'declare const db: { x: { findMany(args: unknown): unknown } };';

describe('dueLineOf', () => {
  it('reads the Due: line of a JSDoc', () => {
    assert.equal(dueLineOf(firstMethod('interface R {\n/**\n * Reminders whose time has come.\n * Due: the reminder job sends them.\n */\nfindDue(now: Date): void;\n}')), 'Due: the reminder job sends them.');
  });

  it('answers null for a JSDoc with no Due: line, so the read counts as undeclared', () => {
    assert.equal(dueLineOf(firstMethod('interface R {\n/** Reminders. */\nfindDue(now: Date): void;\n}')), null);
  });
});

describe('comparisonsIn', () => {
  it('finds a date comparison in a where', () => {
    const { checker, where } = firstWhere(`${DB} function f(now: Date) { return db.x.findMany({ where: { runAt: { lte: now } } }); }`);
    assert.deepEqual(comparisonsIn(checker, where, { eventModel: false }).map((each) => `${each.column}.${each.key}`), ['runAt.lte']);
  });

  it('ignores a number comparison, which is no time', () => {
    const { checker, where } = firstWhere(`${DB} function f(n: number) { return db.x.findMany({ where: { attempts: { lt: n } } }); }`);
    assert.deepEqual(comparisonsIn(checker, where, { eventModel: false }), []);
  });

  it('follows a where built in a same-file helper', () => {
    const { checker, where } = firstWhere(`${DB} function dueWhere(now: Date) { return { sendAt: { lt: now } }; } function f(now: Date) { return db.x.findMany({ where: dueWhere(now) }); }`);
    assert.deepEqual(comparisonsIn(checker, where, { eventModel: false }).map((each) => each.column), ['sendAt']);
  });

  it('follows a where built in a helper imported from another file', () => {
    const { checker, where } = firstWhere(
      `${DB} import { inPlayWhere } from './in-play'; function f(now: Date) { return db.x.findMany({ where: inPlayWhere(now) }); }`,
      { 'in-play.ts': 'export function inPlayWhere(now: Date) { return { scheduledDate: { lte: now } }; }' },
    );
    assert.deepEqual(comparisonsIn(checker, where, { eventModel: false }).map((each) => `${each.column}.${each.key}`), ['scheduledDate.lte']);
  });

  it('marks an event start compared under an event relation as an event date', () => {
    const { checker, where } = firstWhere(`${DB} function f(now: Date) { return db.x.findMany({ where: { sportEvent: { startDate: { lte: now } } } }); }`);
    const [comparison] = comparisonsIn(checker, where, { eventModel: false });
    assert.equal(comparison.eventDate, true);
    assert.equal(comparison.testBranch, false);
  });

  it('does not mark another model\'s startDate as an event date', () => {
    const { checker, where } = firstWhere(`${DB} function f(now: Date) { return db.x.findMany({ where: { startDate: { lte: now } } }); }`);
    assert.equal(comparisonsIn(checker, where, { eventModel: false })[0].eventDate, false);
  });

  it('marks an event date beside isTestData: true as a test-data branch', () => {
    const { checker, where } = firstWhere(`${DB} function f(now: Date) { return db.x.findMany({ where: { OR: [{ isTestData: true, startDate: { lte: now } }] } }); }`);
    const [comparison] = comparisonsIn(checker, where, { eventModel: true });
    assert.equal(comparison.eventDate, true);
    assert.equal(comparison.testBranch, true);
  });

  it('marks an event date beside a relation filter that must match a test slot as a test-data branch, but not beside one in an OR', () => {
    const required = firstWhere(`${DB} function f(now: Date) { return db.x.findMany({ where: { slots: { some: { seasonSlot: { isTestData: true } } }, startDate: { lte: now } } }); }`);
    assert.equal(comparisonsIn(required.checker, required.where, { eventModel: true })[0].testBranch, true);
    const optional = firstWhere(`${DB} function f(now: Date) { return db.x.findMany({ where: { OR: [{ slots: { some: { seasonSlot: { isTestData: true } } } }], startDate: { lte: now } } }); }`);
    assert.equal(comparisonsIn(optional.checker, optional.where, { eventModel: true })[0].testBranch, false);
  });

  it('marks an event date beside a named filter that requires a test slot as a test-data branch, but not beside a named filter of another fact', () => {
    const beside = (filter) => firstWhere(`${DB} const NAMED = ${filter} as const; function f(now: Date) { return db.x.findMany({ where: { ...NAMED, startDate: { lte: now } } }); }`);
    const test = beside('{ seasonSlot: { isTestData: true } }');
    assert.equal(comparisonsIn(test.checker, test.where, { eventModel: true })[0].testBranch, true);
    const other = beside('{ seasonSlot: { isTestData: false } }');
    assert.equal(comparisonsIn(other.checker, other.where, { eventModel: true })[0].testBranch, false);
  });
});

describe('checkDueReads', () => {
  const site = { file: 'a.ts', line: 3, enclosing: 'R.findDue' };

  it('passes a time comparison in a read with a Due: line', () => {
    assert.deepEqual(checkDueReads([{ site, comparisons: [{ column: 'runAt', key: 'lte', eventDate: false, testBranch: false }], due: 'Due: x' }]), { undeclared: [], eventDates: [] });
  });

  it('fails a time comparison in a read with no Due: line', () => {
    assert.deepEqual(checkDueReads([{ site, comparisons: [{ column: 'runAt', key: 'lte', eventDate: false, testBranch: false }], due: null }]).undeclared, ['a.ts:3 R.findDue: runAt.lte']);
  });

  it('lets a test-data branch compare an event date without a Due: line', () => {
    assert.deepEqual(checkDueReads([{ site, comparisons: [{ column: 'startDate', key: 'lte', eventDate: true, testBranch: true }], due: null }]), { undeclared: [], eventDates: [] });
  });
});
