/**
 * The model, not the clock, says what happened (rules/domain-model-conventions-rules.md §17 *The
 * model, not the clock, says what happened*).
 *
 * A query never decides whether something started, finished, is current or came before by
 * comparing a time, when the model holds that fact as a status, a slot, a Season or a current
 * pointer. A time comparison is allowed only in a *due read*: a read that finds rows whose time has
 * come so a job can act. Two failures, at zero (there is no baseline):
 *
 *   - **A time comparison outside a due read.** A query's `where` (followed through locals and
 *     helper functions, in the same file or imported) compares a date with `lt`, `lte`, `gt` or `gte`, and neither the
 *     method nor the port member it implements has a `Due:` line in its JSDoc naming what the read
 *     moves (`Due: picks lock at the slot's start`).
 *   - **An event's computed dates in a where.** `SportEvent.startDate` and `endDate` summarize the
 *     event's Season slots; a `where` that compares either reads a computed fact. Read the covered
 *     Season slots instead. A comparison inside an object that also says `isTestData: true`, or
 *     requires it through a relation filter that must match (a test-data branch, whose slots no
 *     sync schedules), is allowed.
 *
 * Usage: `node scripts/check-due-reads.mjs` (`--list` prints every due read).
 */
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import { createProgram, findQueryCallSites } from './query-call-sites.mjs';

const COMPARISONS = new Set(['lt', 'lte', 'gt', 'gte']);
const EVENT_DATES = new Set(['startDate', 'endDate']);
const EVENT_RELATIONS = new Set(['sportEvent', 'sportEvents', 'event', 'events']);

/** The `Due:` line of a declaration's JSDoc, or null. */
export function dueLineOf(declaration) {
  for (const doc of ts.getJSDocCommentsAndTags(declaration)) {
    if (!ts.isJSDoc(doc)) continue;
    const text = typeof doc.comment === 'string' ? doc.comment : ts.getTextOfJSDocComment(doc.comment) ?? '';
    const line = text.split('\n').map((each) => each.trim()).find((each) => /^Due:\s*\S/.test(each));
    if (line) return line;
  }
  return null;
}

function isDateType(checker, type) {
  const arms = type.isUnion() ? type.types : [type];
  return arms.some((arm) => arm.getSymbol()?.getName() === 'Date');
}

function propertyKey(property) {
  if (!property.name) return null;
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) return property.name.text;
  return null;
}

/** A function-like declaration's body owner: a function declaration, or a variable holding an arrow or function expression. */
function functionOf(declaration) {
  if (!declaration) return null;
  if (ts.isFunctionDeclaration(declaration)) return declaration;
  if (ts.isVariableDeclaration(declaration) && declaration.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))) return declaration.initializer;
  return null;
}

/**
 * The function a call's callee names, or null: one declared in this file, or one imported from
 * another (resolved through the import), so a `where` a shared helper builds is read too.
 */
/**
 * A where object that says `isTestData: true`, or holds only rows related to test data through a
 * relation filter that must match (`slots: { some: { seasonSlot: { isTestData: true } } }`). The
 * arms of OR, NOT, none and every are not followed: none of them requires the test data. A filter its
 * owner exports by name (`...COVERS_TEST_SLOT`) is read where it is declared.
 */
function requiresTestData(checker, node) {
  return node.properties.some((property) => {
    if (ts.isSpreadAssignment(property)) {
      const named = namedObject(checker, property.expression);
      return named !== null && requiresTestData(checker, named);
    }
    if (!ts.isPropertyAssignment(property)) return false;
    const key = propertyKey(property);
    if (key === 'isTestData') return property.initializer.kind === ts.SyntaxKind.TrueKeyword;
    if (key === 'OR' || key === 'NOT' || key === 'none' || key === 'every' || key === 'isNot') return false;
    const value = ts.isObjectLiteralExpression(property.initializer) ? property.initializer : namedObject(checker, property.initializer);
    return value !== null && requiresTestData(checker, value);
  });
}

/** The object literal a constant of a file names, in this file or imported, or null. */
function namedObject(checker, expression) {
  if (!ts.isIdentifier(expression)) return null;
  let symbol = checker.getSymbolAtLocation(expression);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  for (const declaration of symbol?.getDeclarations() ?? []) {
    if (!ts.isVariableDeclaration(declaration) || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) continue;
    let value = declaration.initializer;
    while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value))) value = value.expression;
    if (value && ts.isObjectLiteralExpression(value)) return value;
  }
  return null;
}

function calledFunction(checker, call) {
  if (!ts.isIdentifier(call.expression)) return null;
  let symbol = checker.getSymbolAtLocation(call.expression);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  for (const declaration of symbol?.getDeclarations() ?? []) {
    const found = functionOf(declaration);
    if (found) return found;
  }
  return null;
}

/** The initializer of a local of the function around `identifier`, or null. */
function localInitializer(identifier) {
  let scope = identifier.parent;
  while (scope && !ts.isFunctionLike(scope)) scope = scope.parent;
  if (!scope) return null;
  let found = null;
  const visit = (node) => {
    if (found || (node !== scope && ts.isFunctionLike(node))) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === identifier.text && node.initializer) found = node.initializer;
    else ts.forEachChild(node, visit);
  };
  visit(scope);
  return found;
}

/**
 * The comparisons in a where expression: `[{ node, key, column, eventDate, testBranch }]`, following
 * locals and helpers, in this file or imported. `column` is the key the comparison object is the value of;
 * `eventDate` marks a `startDate`/`endDate` of a sport event (the query's own model, or a relation
 * named for events); `testBranch` an object that also says `isTestData: true`.
 */
export function comparisonsIn(checker, expression, { eventModel }) {
  const found = [];
  const followed = new Set();
  const visit = (node, context) => {
    if (!node) return;
    if (ts.isIdentifier(node)) {
      if (followed.has(node.text)) return;
      followed.add(node.text);
      visit(localInitializer(node), context);
      return;
    }
    if (ts.isCallExpression(node)) {
      const helper = calledFunction(checker, node);
      if (helper && !followed.has(helper)) {
        followed.add(helper);
        const body = helper.body;
        if (body && ts.isBlock(body)) {
          const visitReturns = (child) => {
            if (ts.isReturnStatement(child)) visit(child.expression, context);
            else if (!ts.isFunctionLike(child)) ts.forEachChild(child, visitReturns);
          };
          visitReturns(body);
        } else visit(body, context);
      }
      for (const argument of node.arguments) visit(argument, context);
      return;
    }
    if (ts.isFunctionLike(node)) return;
    if (ts.isObjectLiteralExpression(node)) {
      const testBranch = context.testBranch || requiresTestData(checker, node);
      for (const property of node.properties) {
        if (ts.isSpreadAssignment(property)) {
          visit(property.expression, { ...context, testBranch });
          continue;
        }
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
        const key = propertyKey(property);
        const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (key && COMPARISONS.has(key) && isDateType(checker, checker.getTypeAtLocation(value))) {
          found.push({ node: property, key, column: context.column, eventDate: context.eventScope && EVENT_DATES.has(context.column ?? ''), testBranch });
          continue;
        }
        const eventScope = key !== null && EVENT_RELATIONS.has(key) ? true : key === 'AND' || key === 'OR' || key === 'NOT' || COMPARISONS.has(key ?? '') ? context.eventScope : key !== null && /^[a-z]/.test(key) && !EVENT_DATES.has(key) && !ts.isObjectLiteralExpression(value) ? context.eventScope : key !== null && EVENT_DATES.has(key) ? context.eventScope : key === 'some' || key === 'every' || key === 'none' || key === 'is' || key === 'isNot' ? context.eventScope : false;
        visit(value, { column: key, eventScope, testBranch });
      }
      return;
    }
    ts.forEachChild(node, (child) => visit(child, context));
  };
  visit(expression, { column: null, eventScope: eventModel, testBranch: false });
  return found;
}

/** The port members a class method implements, and the method itself. */
function declarationsOf(checker, owner) {
  const declarations = [owner];
  if (owner && ts.isMethodDeclaration(owner) && ts.isClassLike(owner.parent)) {
    const name = owner.name.getText();
    for (const clause of owner.parent.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
      for (const heritage of clause.types) declarations.push(...(checker.getTypeAtLocation(heritage).getProperty(name)?.getDeclarations() ?? []));
    }
  }
  return declarations;
}

function at(node) {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${source.fileName.replace(`${process.cwd()}/`, '')}:${line + 1}`;
}

/** Every query's time comparisons: `[{ site, comparisons, due }]`. */
export function readDueReads(program = createProgram()) {
  const checker = program.getTypeChecker();
  const reads = [];
  for (const site of findQueryCallSites(program)) {
    const [argument] = site.call.arguments;
    if (!argument || !ts.isObjectLiteralExpression(argument)) continue;
    const where = argument.properties.find((property) => (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && propertyKey(property) === 'where');
    if (!where) continue;
    const value = ts.isPropertyAssignment(where) ? where.initializer : where.name;
    const comparisons = comparisonsIn(checker, value, { eventModel: site.model === 'sportEvent' });
    if (comparisons.length === 0) continue;
    const due = declarationsOf(checker, site.owner).map((declaration) => (declaration ? dueLineOf(declaration) : null)).find(Boolean) ?? null;
    reads.push({ site, comparisons, due });
  }
  return reads;
}

/** Findings: `{ undeclared, eventDates }`. */
export function checkDueReads(reads) {
  const undeclared = [];
  const eventDates = [];
  for (const { site, comparisons, due } of reads) {
    const name = `${site.file}:${site.line} ${site.enclosing}`;
    const timed = comparisons.filter((comparison) => !(comparison.eventDate && comparison.testBranch));
    if (timed.length > 0 && due === null) undeclared.push(`${name}: ${[...new Set(timed.map((comparison) => `${comparison.column ?? '?'}.${comparison.key}`))].join(', ')}`);
    for (const comparison of comparisons) {
      if (comparison.eventDate && !comparison.testBranch) eventDates.push(`${at(comparison.node)} ${site.enclosing}: ${comparison.column}.${comparison.key}`);
    }
  }
  return { undeclared, eventDates: [...new Set(eventDates)] };
}

function main(argv) {
  const reads = readDueReads();
  if (argv.includes('--list')) {
    for (const { site, due } of reads) console.log(`${site.file}:${site.line}\t${site.enclosing}\t${due ?? '(no Due: line)'}`);
    return 0;
  }
  const { undeclared, eventDates } = checkDueReads(reads);
  console.log(`Due reads: ${reads.length} queries compare a time, each a due read with a Due: line.`);
  let failed = false;
  const report = (title, lines, advice) => {
    if (lines.length === 0) return;
    failed = true;
    console.error(`\n${title} (${lines.length}):`);
    for (const line of lines) console.error(`  ${line}`);
    console.error(advice);
  };
  report(
    'Time comparisons outside a due read',
    undeclared,
    'Read the status, slot, Season or current pointer the model holds instead; or, for a read that finds rows whose time has come so a job can act, '
      + 'add a "Due: <what it moves>" line to the port member\'s JSDoc (or the method\'s, with no port) (rules/domain-model-conventions-rules.md §17).',
  );
  report(
    'SportEvent.startDate or endDate compared in a where',
    eventDates,
    'An event\'s dates are computed from its Season slots: read the covered Season slots (their startsAt and status) instead. Only a test-data branch (isTestData: true) may compare them.',
  );
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
