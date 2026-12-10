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

/**
 * The function a call names when it is declared in the same file outside any class (a
 * `function name()` or a `const name = () => ...`) and builds a value rather than reading one (not
 * `async`, and the call is not awaited), or null. Its body is part of the `where` it returns.
 */
function sameFileHelper(call) {
  if (!ts.isIdentifier(call.expression) || ts.isAwaitExpression(call.parent)) return null;
  const name = call.expression.text;
  let found = null;
  const visit = (node) => {
    if (found || ts.isClassLike(node)) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name && node.body) found = node;
    else if (
      ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) found = node.initializer;
    else ts.forEachChild(node, visit);
  };
  visit(call.getSourceFile());
  if (!found) return null;
  if (found.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return null;
  return { name, node: found };
}

function isForkNode(node) {
  return ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) && FORKING_OPERATORS.has(node.operatorToken.kind));
}

/** The expression a fork tests: a conditional's condition, `a && b`'s, `a || b`'s and `a ?? b`'s `a`. */
function forkTest(node) {
  return ts.isConditionalExpression(node) ? node.condition : node.left;
}

function typeIncludesUndefined(type) {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return false;
  if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return true;
  return type.isUnion() && type.types.some((member) => (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0);
}

function lineOf(node) {
  const source = node.getSourceFile();
  return `${source.fileName.replace(`${process.cwd()}/`, '')}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
}

/**
 * The method's own inputs a fork's test reads: each parameter of the function around the query
 * call it reaches, as the property path read from it (`filter.status`, `query.seasonId` for
 * `'seasonId' in query`), following locals to what they were built from.
 */
function inputsOf(test, method) {
  const parameters = new Set();
  const addBinding = (name) => {
    if (ts.isIdentifier(name)) parameters.add(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) addBinding(element.name);
  };
  for (const parameter of method?.parameters ?? []) addBinding(parameter.name);
  const inputs = new Set();
  const followed = new Set();
  const visit = (node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && ts.isStringLiteralLike(node.left)) {
      const before = inputs.size;
      visit(node.right);
      if (inputs.size > before) {
        const added = [...inputs].slice(before);
        for (const input of added) inputs.delete(input);
        for (const input of added) inputs.add(`${input}.${node.left.text}`);
      }
      return;
    }
    // `filter.search?.trim()` reads `filter.search`: a method called on an input is not part of it.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      visit(node.expression.expression);
      for (const argument of node.arguments) visit(argument);
      return;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)) {
      let root = node;
      while (ts.isPropertyAccessExpression(root)) root = root.expression;
      if (ts.isIdentifier(root) && namesValue(root)) {
        if (parameters.has(root.text)) {
          inputs.add(node.getText().replace(/\?\./g, '.'));
          return;
        }
        if (!followed.has(root.text)) {
          followed.add(root.text);
          const initializer = localInitializer(root);
          if (initializer) visit(initializer);
        }
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(test);
  return inputs;
}

/**
 * What a query call's selecting arguments (`where`, `orderBy`, `take` and the like, and spreads
 * that may add one) send, read outside any nested function:
 *   - `forked`: a conditional or `&&`/`||`/`??` in them or in a local they are built in;
 *   - `inputs`: the method's own inputs those forks test (`filter.status`), the measure of rule R1;
 *   - `helperForks`: a fork inside a function of the same file that builds part of them
 *     (`openWhere(filter)`), which hides a case from the method; a helper builds one fixed shape;
 *   - `undefinedValues`: a value whose type includes `undefined` (`sportEventId: filter.sportEventId`),
 *     which Prisma reads as "no filter": a fork with no operator. Only with a type checker.
 * A fork in `data`, `select` or `include` changes what is written or returned, not which rows.
 */
export function analyzeArguments(call, checker = null) {
  const result = { forked: false, inputs: new Set(), helperForks: [], undefinedValues: [] };
  const [argument] = call.arguments;
  if (!argument || !ts.isObjectLiteralExpression(argument)) return result;
  let method = call.parent;
  while (method && !ts.isFunctionLike(method)) method = method.parent;
  const followed = new Set();
  const followedHelpers = new Set();
  const checkValue = (expression) => {
    if (!checker) return;
    if (typeIncludesUndefined(checker.getTypeAtLocation(expression))) {
      result.undefinedValues.push(`${lineOf(expression)} ${expression.getText().replace(/\s+/g, ' ')}`);
    }
  };
  const visit = (node, helper) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isIdentifier(node) && namesValue(node)) {
      const key = `${helper?.name ?? ''}#${node.text}`;
      if (followed.has(key)) return;
      followed.add(key);
      const initializer = localInitializer(node);
      if (initializer) visit(initializer, helper);
      return;
    }
    if (isForkNode(node) || (helper && (ts.isIfStatement(node) || ts.isSwitchStatement(node)))) {
      if (helper) {
        if (!result.helperForks.includes(helper.name)) result.helperForks.push(helper.name);
      } else {
        result.forked = true;
        if (isForkNode(node)) for (const input of inputsOf(forkTest(node), method)) result.inputs.add(input);
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) {
          checkValue(property.initializer);
          visit(property.initializer, helper);
        } else if (ts.isShorthandPropertyAssignment(property)) {
          checkValue(property.name);
          visit(property.name, helper);
        } else if (ts.isSpreadAssignment(property)) visit(property.expression, helper);
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) {
        if (!ts.isSpreadElement(element)) checkValue(element);
        visit(element, helper);
      }
      return;
    }
    if (ts.isCallExpression(node)) {
      const found = sameFileHelper(node);
      if (found && !followedHelpers.has(found.name)) {
        followedHelpers.add(found.name);
        const body = found.node.body;
        if (ts.isBlock(body)) ts.forEachChild(body, (child) => visit(child, found));
        else visit(body, found);
      }
    }
    ts.forEachChild(node, (child) => visit(child, helper));
  };
  for (const property of argument.properties) {
    if (ts.isSpreadAssignment(property)) visit(property.expression, null);
    else if (ts.isPropertyAssignment(property) && SELECTING_KEYS.has(property.name.getText())) {
      checkValue(property.initializer);
      visit(property.initializer, null);
    } else if (ts.isShorthandPropertyAssignment(property) && SELECTING_KEYS.has(property.name.text)) {
      checkValue(property.name);
      visit(property.name, null);
    }
  }
  return result;
}

/** Whether the call's selecting arguments fork in the method itself (see `analyzeArguments`). */
export function argumentsFork(call) {
  return analyzeArguments(call).forked;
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

/**
 * The client operation a `Search screen: <operation>` JSDoc line names (a generated SDK function
 * the web app calls behind a search screen whose filters a person combines freely), or null.
 */
export function searchScreenOf(declaration) {
  for (const doc of ts.getJSDocCommentsAndTags(declaration)) {
    if (!ts.isJSDoc(doc)) continue;
    const text = typeof doc.comment === 'string' ? doc.comment : ts.getTextOfJSDocComment(doc.comment) ?? '';
    const match = /^\s*Search screen:\s*`?([A-Za-z0-9_$]+)`?/m.exec(text);
    if (match) return match[1];
  }
  return null;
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
        inputs: [],
        helperForks: [],
        undefinedValues: [],
        cases: casesOf(documented),
        searchScreen: searchScreenOf(documented),
        documentedAt: where(documented),
      });
    }
    const method = methods.get(id);
    const analysis = analyzeArguments(site.call, checker);
    if (analysis.forked) method.forked = true;
    if (picksRowsByFilter(site.call, site.operation)) method.filteredWrite = true;
    method.inputs = [...new Set([...method.inputs, ...analysis.inputs])].sort();
    for (const helper of analysis.helperForks) if (!method.helperForks.includes(helper)) method.helperForks.push(helper);
    for (const value of analysis.undefinedValues) if (!method.undefinedValues.includes(value)) method.undefinedValues.push(value);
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

/** Rule R1: a query method takes at most this many optional selectors (`architecture-rules.md` §5). */
export const MAX_OPTIONAL_SELECTORS = 2;

/**
 * Findings: `{ undocumented, invalid, untestedCases, untestedWrites, helperForks, undefinedValues, tooManySelectors }`.
 * `clientCalls(operation)` answers whether the web app calls a generated client operation, the
 * proof a `Search screen:` line names a real search screen.
 */
export function checkQueryCases({ methods, titlePaths, clientCalls = () => false }) {
  const undocumented = [];
  const invalid = [];
  const untestedCases = [];
  const untestedWrites = [];
  const helperForks = [];
  const undefinedValues = [];
  const tooManySelectors = [];
  for (const method of methods) {
    if (method.filteredWrite && !titlePaths.some((path) => namesOwnMethod(path, method) && path.includes(LEAVES_OTHERS))) {
      untestedWrites.push(`${method.id} (${method.documentedAt})`);
    }
    for (const helper of method.helperForks ?? []) helperForks.push(`${method.id}: ${helper}()`);
    for (const value of method.undefinedValues ?? []) undefinedValues.push(`${method.id}: ${value}`);
    const inputs = method.inputs ?? [];
    if (inputs.length > MAX_OPTIONAL_SELECTORS) {
      const screen = method.searchScreen;
      if (!screen) tooManySelectors.push(`${method.id} (${method.documentedAt}): ${inputs.join(', ')}`);
      else if (!clientCalls(screen)) {
        tooManySelectors.push(`${method.id} (${method.documentedAt}): "Search screen: ${screen}" names no operation the web app calls`);
      }
    }
    for (const { name } of method.cases) {
      if (!CASE_NAME.test(name)) invalid.push(`${method.documentedAt} ${method.name}: case "${name}" is not a kebab-case name`);
      else if (!titlePaths.some((path) => namesOwnMethod(path, method) && path.includes(`[${name}]`))) {
        untestedCases.push(`${method.documentedAt} ${method.name} [${name}]`);
      }
    }
    if (method.forked && method.cases.length < 2) undocumented.push(`${method.id} (${method.documentedAt})`);
  }
  return { undocumented, invalid, untestedCases, untestedWrites, helperForks, undefinedValues, tooManySelectors };
}

/** Whether the web app's own source (not its tests) calls a generated client operation by name. */
function webClientCalls(operation) {
  const files = walkFiles(['clients/poolmaster/src'], { include: (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && !path.includes('/generated/') });
  const call = new RegExp(`(^|[^A-Za-z0-9_$])${operation}\\s*\\(`);
  return files.some((file) => call.test(readFileSync(file, 'utf8')));
}

function main(argv) {
  const methods = findQueryMethods();
  if (argv.includes('--list')) {
    for (const method of methods.filter((m) => m.forked || m.helperForks.length > 0 || m.undefinedValues.length > 0)) {
      console.log(`${method.id}\t${method.cases.map((c) => c.name).join(',') || '(no cases)'}\tinputs: ${method.inputs.join(', ')}`);
      for (const helper of method.helperForks) console.log(`\tfork in helper ${helper}()`);
      for (const value of method.undefinedValues) console.log(`\tundefined: ${value}`);
    }
    return 0;
  }
  if (argv.includes('--list-writes')) {
    for (const method of methods.filter((m) => m.filteredWrite)) console.log(method.id);
    return 0;
  }
  const titlePaths = readTestTitlePaths(walkFiles(['tests/integration'], { include: (path) => path.endsWith('.integration.ts') }));
  const result = checkQueryCases({ methods, titlePaths, clientCalls: webClientCalls });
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
  report(
    'Query methods whose where is built by a helper that forks',
    result.helperForks,
    'A where-builder helper builds one fixed shape. Move the fork into the method (and list its cases), or split the method ' +
      'into named methods that each pass the helper a fixed shape (architecture-rules.md §5 One function per question).',
  );
  report(
    'Query arguments given a value that may be undefined',
    result.undefinedValues,
    'Prisma reads undefined as "no filter", so a caller that leaves it out widens the query to every row. Make the input ' +
      'required, or split the method; an optional narrowing goes in a visible fork, `...(x !== undefined && { ... })`, ' +
      'with its cases listed (architecture-rules.md §5 One function per question).',
  );
  report(
    `Query methods with more than ${MAX_OPTIONAL_SELECTORS} optional selectors`,
    result.tooManySelectors,
    'Split into one named method per caller question, sharing a fork-free private where-builder. Only a method behind a real ' +
      'search screen may take more, naming the client operation in a "Search screen:" JSDoc line (architecture-rules.md §5).',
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
