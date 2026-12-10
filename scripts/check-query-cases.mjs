/**
 * Named query cases (rules/testing-rules.md §9C *Every Query Runs In A Repository Test*, *Name each
 * case of a query*).
 *
 * A Prisma `where` is one expression, so line coverage marks every case of it covered whichever
 * ran. So a query whose selecting arguments fork (a ternary, `&&`, `||` or `??` in its `where`,
 * `orderBy`, `take` and the like)
 * names each case it can send, and a repository test proves each by name:
 *
 *   - The method's port declaration (or the method itself when its class implements no port) has a
 *     `Cases:` list in its JSDoc, one `- <name>: <what it selects>` line per case, `<name>` in
 *     kebab-case.
 *   - Some integration test's title path (its `describe` titles and its own) names the method with
 *     its class or port, `<Owner>.<method>` or the method nested under a describe naming the owner,
 *     and carries `[<name>]`, e.g.
 *     `describe('PrismaSportEventRepository.findNotifiedEventsOfGames') > it('[due-to-start] returns a
 *     scheduled auto-lifecycle event that starts by the given time')`. A function outside a class
 *     is named by its name alone.
 *
 * It fails on a forked query method whose `Cases:` list has fewer than two cases, and on a case no
 * test title names. There is no baseline: every forked method names its cases.
 *
 * A write that picks rows by a filter (`updateMany`, `deleteMany`, `updateManyAndReturn`, or an
 * `update`/`delete` whose `where` holds more than its unique key) can change a neighbour's rows
 * when it misses one condition, and a test asserting only its own row passes. So such a method
 * needs a repository test whose title path names it as above and carries `[leaves-others]`: it
 * seeds a neighbouring row (another contest, league, event or status) and asserts it is unchanged.
 *
 * Usage: `node scripts/check-query-cases.mjs` (`--list` to print each forked method and its cases).
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import { walkFiles } from './rule-check-utils.mjs';
import { createProgram, findQueryCallSites } from './query-call-sites.mjs';

const CASE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FORKING_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/** Writes that change every row their `where` matches. */
const MANY_ROW_WRITES = new Set(['updateMany', 'deleteMany', 'updateManyAndReturn']);
/** Writes of one row by a unique key, which pick by a filter when their `where` adds a condition. */
const ONE_ROW_WRITES = new Set(['update', 'delete']);
/** The tag a repository test of a filtered write carries in its title. */
export const LEAVES_OTHERS = '[leaves-others]';

/** The argument keys that choose rows or their order: a fork in one is a case of the query. */
const SELECTING_KEYS = new Set(['where', 'orderBy', 'cursor', 'take', 'skip', 'distinct', 'by', 'having']);

/**
 * The initializer of a `const`/`let` named `identifier` declared in the function around it (not in
 * a function nested inside it, whose locals are out of scope), or null.
 */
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

/** Whether an identifier names a value, not a property: `{ toSeat: ... }`'s and `a.toSeat`'s `toSeat` name none. */
function namesValue(identifier) {
  const { parent } = identifier;
  if (ts.isPropertyAssignment(parent) && parent.name === identifier) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === identifier) return false;
  return true;
}

function forksIn(node) {
  let forks = false;
  const followed = new Set();
  const visit = (current) => {
    if (forks || ts.isFunctionLike(current)) return;
    // A where built in a local first (`const where = { ... }`) forks where it was built.
    if (ts.isIdentifier(current) && namesValue(current) && !followed.has(current.text)) {
      followed.add(current.text);
      const initializer = localInitializer(current);
      if (initializer) visit(initializer);
      return;
    }
    if (ts.isConditionalExpression(current)) forks = true;
    else if (ts.isBinaryExpression(current) && FORKING_OPERATORS.has(current.operatorToken.kind)) forks = true;
    else ts.forEachChild(current, visit);
  };
  visit(node);
  return forks;
}

/**
 * Whether the call's selecting arguments fork: a conditional or `&&`/`||`/`??` in its `where`,
 * `orderBy`, `take` and the like (or in a spread that may add one), outside any nested function.
 * A fork in `data`, `select` or `include` changes what is written or returned, not which rows.
 */
export function argumentsFork(call) {
  const [argument] = call.arguments;
  if (!argument || !ts.isObjectLiteralExpression(argument)) return false;
  return argument.properties.some((property) => {
    if (ts.isSpreadAssignment(property)) return forksIn(property.expression);
    if (ts.isPropertyAssignment(property) && SELECTING_KEYS.has(property.name.getText())) return forksIn(property.initializer);
    if (ts.isShorthandPropertyAssignment(property) && SELECTING_KEYS.has(property.name.text)) return forksIn(property.name);
    return false;
  });
}

/** The call's `where` object literal, or null when it has none or passes one built elsewhere. */
function whereLiteral(call) {
  const [argument] = call.arguments;
  if (!argument || !ts.isObjectLiteralExpression(argument)) return null;
  const property = argument.properties.find((item) => ts.isPropertyAssignment(item) && item.name.getText() === 'where');
  return property && ts.isObjectLiteralExpression(property.initializer) ? property.initializer : null;
}

/**
 * Whether a write call picks its rows by a filter, so a missing condition could change another
 * row: every `updateMany`/`deleteMany`/`updateManyAndReturn` except one by a single plain `id`, and
 * an `update`/`delete` whose `where` holds more than one key (a guard such as `status` beside the
 * `id`). An `update`/`delete` by its unique key alone, or by a `where` built elsewhere, changes one
 * row and is not one.
 */
export function picksRowsByFilter(call, operation) {
  const where = whereLiteral(call);
  if (MANY_ROW_WRITES.has(operation)) {
    if (!where || where.properties.length !== 1) return true;
    const [only] = where.properties;
    const byOneId = (ts.isShorthandPropertyAssignment(only) && only.name.text === 'id')
      || (ts.isPropertyAssignment(only) && only.name.getText() === 'id' && !ts.isObjectLiteralExpression(only.initializer));
    return !byOneId;
  }
  if (ONE_ROW_WRITES.has(operation)) return where !== null && (where.properties.length > 1 || where.properties.some(ts.isSpreadAssignment));
  return false;
}

/**
 * The cases a declaration's JSDoc lists: `[{ name, text }]` from a `Cases:` line followed by one
 * `- <name>: <what it selects>` line per case.
 */
export function casesOf(declaration) {
  const cases = [];
  for (const doc of ts.getJSDocCommentsAndTags(declaration)) {
    if (!ts.isJSDoc(doc)) continue;
    const text = typeof doc.comment === 'string' ? doc.comment : ts.getTextOfJSDocComment(doc.comment) ?? '';
    const lines = text.split('\n').map((line) => line.trim());
    const at = lines.findIndex((line) => /^Cases:\s*$/.test(line));
    if (at < 0) continue;
    for (const line of lines.slice(at + 1)) {
      const item = /^-\s+`?([^`:\s]+)`?:?\s*(.*)$/.exec(line);
      if (!item) break;
      cases.push({ name: item[1], text: item[2] });
    }
  }
  return cases;
}

function methodName(owner) {
  if (ts.isMethodDeclaration(owner) || ts.isFunctionDeclaration(owner)) return owner.name?.getText() ?? null;
  if (owner.parent && 'name' in owner.parent && owner.parent.name) return owner.parent.name.getText();
  return null;
}

/** The port members a class method implements (same name on an `implements` interface), with each port's name. */
function portDeclarations(checker, owner) {
  if (!ts.isMethodDeclaration(owner) || !ts.isClassLike(owner.parent)) return [];
  const name = owner.name.getText();
  const declarations = [];
  for (const clause of owner.parent.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
    for (const heritage of clause.types) {
      const member = checker.getTypeAtLocation(heritage).getProperty(name);
      const port = checker.getTypeAtLocation(heritage).symbol?.getName();
      for (const declaration of member?.getDeclarations() ?? []) declarations.push({ declaration, port });
    }
  }
  return declarations;
}

/**
 * The names that qualify a method in a case test's title: its class and every port it implements
 * (`PrismaLeagueRepository`, `LeagueRepository`). A function outside a class has none, and its own
 * name is the whole of it.
 */
function ownerNames(owner, ports) {
  if (!ts.isMethodDeclaration(owner) || !ts.isClassLike(owner.parent) || !owner.parent.name) return [];
  return [owner.parent.name.getText(), ...new Set(ports.flatMap(({ port }) => (port === undefined ? [] : [port])))];
}

function where(declaration) {
  const source = declaration.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(declaration.getStart(source));
  return `${source.fileName.replace(`${process.cwd()}/`, '')}:${line + 1}`;
}

/**
 * Every query method: `{ id, name, owners, forked, filteredWrite, cases: [{ name, text }], documentedAt }`,
 * `id` being `<file>#<enclosing>` of its query calls, `owners` its class and port names,
 * `filteredWrite` whether one of its writes picks rows by a filter, and the cases read from its port
 * declaration when it has one.
 */
export function findQueryMethods(program = createProgram()) {
  const checker = program.getTypeChecker();
  const methods = new Map();
  for (const site of findQueryCallSites(program)) {
    if (!site.owner) continue;
    const id = `${site.file}#${site.enclosing}`;
    if (!methods.has(id)) {
      const ports = portDeclarations(checker, site.owner);
      const declarations = ports.map(({ declaration }) => declaration);
      const documented = declarations.find((declaration) => casesOf(declaration).length > 0) ?? declarations[0] ?? site.owner;
      methods.set(id, {
        id,
        name: methodName(site.owner),
        owners: ownerNames(site.owner, ports),
        forked: false,
        filteredWrite: false,
        cases: casesOf(documented),
        documentedAt: where(documented),
      });
    }
    if (argumentsFork(site.call)) methods.get(id).forked = true;
    if (picksRowsByFilter(site.call, site.operation)) methods.get(id).filteredWrite = true;
  }
  return [...methods.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Title paths (`describe > … > it`) of every test in `files`. */
export function readTestTitlePaths(files) {
  const paths = [];
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node, titles) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source).split('.')[0];
        const [first] = node.arguments;
        if (['describe', 'it', 'test'].includes(callee) && first && ts.isStringLiteralLike(first)) {
          const next = [...titles, first.text];
          if (callee !== 'describe') paths.push(next.join(' > '));
          for (const argument of node.arguments.slice(1)) visit(argument, next);
          return;
        }
      }
      ts.forEachChild(node, (child) => visit(child, titles));
    };
    visit(source, []);
  }
  return paths;
}

/** A title path names a method as a whole word, so `findByIds` is not met by `findByIdsForUser`. */
export function namesMethod(path, methodName) {
  const escaped = methodName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_$])${escaped}([^A-Za-z0-9_$]|$)`).test(path);
}

/**
 * A title path names the method of its own repository: `<Class or port>.<method>` as whole words
 * in one title (`PrismaLeagueRepository.extendPlanRenewal` or `LeagueRepository.extendPlanRenewal`),
 * or a title naming the method nested under one naming its class or port
 * (`describe('PrismaLeagueRepository') > describe('extendPlanRenewal')`), so a `describe('findById')`
 * for one repository does not prove a same-named case on another. A method of no class (`owners`
 * empty) is named by its function name alone.
 */
export function namesOwnMethod(path, method) {
  const owners = method.owners ?? [];
  if (owners.length === 0) return namesMethod(path, method.name);
  const titles = path.split(' > ');
  return titles.some((title, at) => {
    if (owners.some((owner) => namesMethod(title, `${owner}.${method.name}`))) return true;
    return namesMethod(title, method.name) && titles.slice(0, at).some((outer) => owners.some((owner) => namesMethod(outer, owner)));
  });
}

/** Findings: `{ undocumented, invalid, untestedCases, untestedWrites }`. */
export function checkQueryCases({ methods, titlePaths }) {
  const undocumented = [];
  const invalid = [];
  const untestedCases = [];
  const untestedWrites = [];
  for (const method of methods) {
    if (method.filteredWrite && !titlePaths.some((path) => namesOwnMethod(path, method) && path.includes(LEAVES_OTHERS))) {
      untestedWrites.push(`${method.id} (${method.documentedAt})`);
    }
    for (const { name } of method.cases) {
      if (!CASE_NAME.test(name)) invalid.push(`${method.documentedAt} ${method.name}: case "${name}" is not a kebab-case name`);
      else if (!titlePaths.some((path) => namesOwnMethod(path, method) && path.includes(`[${name}]`))) {
        untestedCases.push(`${method.documentedAt} ${method.name} [${name}]`);
      }
    }
    if (method.forked && method.cases.length < 2) undocumented.push(`${method.id} (${method.documentedAt})`);
  }
  return { undocumented, invalid, untestedCases, untestedWrites };
}

function main(argv) {
  const methods = findQueryMethods();
  if (argv.includes('--list')) {
    for (const method of methods.filter((m) => m.forked)) console.log(`${method.id}\t${method.cases.map((c) => c.name).join(',') || '(no cases)'}`);
    return 0;
  }
  if (argv.includes('--list-writes')) {
    for (const method of methods.filter((m) => m.filteredWrite)) console.log(method.id);
    return 0;
  }
  const titlePaths = readTestTitlePaths(walkFiles(['tests/integration'], { include: (path) => path.endsWith('.integration.ts') }));
  const result = checkQueryCases({ methods, titlePaths });
  const forked = methods.filter((m) => m.forked).length;
  const writes = methods.filter((m) => m.filteredWrite).length;
  console.log(`Query cases: ${methods.length} query methods, ${forked} with forked arguments, each naming its cases; ${writes} writes that pick rows by a filter, each with a ${LEAVES_OTHERS} test.`);
  let failed = false;
  const report = (title, lines, advice) => {
    if (lines.length === 0) return;
    failed = true;
    console.error(`\n${title} (${lines.length}):`);
    for (const line of lines) console.error(`  ${line}`);
    console.error(advice);
  };
  report(
    'Query methods whose arguments fork but name no cases',
    result.undocumented,
    'Add a "Cases:" list to the port method\'s JSDoc (or the method\'s, with no port), one "- <name>: <what it selects>" line per case, ' +
      'or split the method if its forks ask different questions (rules/testing-rules.md §9C).',
  );
  report('Case names that are not kebab-case', result.invalid, 'Name each case in kebab-case, e.g. "- live-only: ...".');
  report(
    'Named cases no repository test names',
    result.untestedCases,
    'Add a repository integration test whose describe/it titles name "<Class or port>.<method>" and carry "[<case>]".',
  );
  report(
    'Writes that pick rows by a filter with no [leaves-others] test',
    result.untestedWrites,
    `Add a repository integration test whose titles name "<Class or port>.<method>" and carry "${LEAVES_OTHERS}": it seeds a neighbouring row ` +
      '(another contest, league, event or status) the write must not touch and asserts it is unchanged (rules/testing-rules.md §9C).',
  );
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
