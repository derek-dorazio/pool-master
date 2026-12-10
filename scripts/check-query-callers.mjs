/**
 * Every case of a query has a production caller (rules/testing-rules.md §9C *Every case has a
 * production caller*).
 *
 * A query input that only tests send is a dead case: it keeps a branch, a test and a selector
 * alive for no caller. Two halves, each failing at zero (there is no baseline):
 *
 *   - **Repository cases.** For each query method whose arguments fork (the methods
 *     `check-query-cases.mjs` holds to a `Cases:` list), each optional input of its port
 *     declaration (an optional parameter, an optional field of an object parameter, or a field
 *     only some arms of a union parameter have) is sent by at least one call outside tests: core-api
 *     source or a repo script. A call whose argument is not an object literal, or that spreads one
 *     in, may send any input, so it counts as sending all of them; so does a value passed through
 *     from the caller's own optional parameter (a pass-through answers to that caller's callers).
 *   - **Route query parameters.** Each query parameter of a route in the OpenAPI document is sent by
 *     at least one production client call: a generated-SDK call (`<operationId>({ query: { ... } })`)
 *     in the web app's source, a repo script or core-api source, or a URL the API itself writes
 *     (`?<name>=` in core-api source, such as an email's unsubscribe link). A `query` that is not an
 *     object literal, or spreads one in, counts as sending every parameter.
 *
 * Usage: `node scripts/check-query-callers.mjs` (`--list` prints each input with its production
 * callers).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

import { walkFiles } from './rule-check-utils.mjs';
import { findQueryMethods } from './check-query-cases.mjs';
import { createProgram } from './query-call-sites.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Files whose calls are production: anything outside tests, test helpers, stories and fixtures. */
export function isProductionFile(file) {
  const path = file.replace(/\\/g, '/');
  if (/(^|\/)(tests|test|__tests__|__mocks__|mocks|e2e|fixtures|\.storybook)\//.test(path)) return false;
  if (/\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(path)) return false;
  return true;
}

/** The members of a type, read through a union: an object type has one, a union of them each arm. */
function objectArms(checker, type) {
  const arms = type.isUnion() ? type.types.filter((arm) => !(arm.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))) : [type];
  if (arms.length === 0) return null;
  for (const arm of arms) {
    if (!(arm.flags & ts.TypeFlags.Object) || checker.isArrayType(arm) || checker.isTupleType(arm)) return null;
    const symbol = arm.getSymbol();
    if (symbol && ['Date', 'Set', 'Map', 'ReadonlySet', 'ReadonlyMap'].includes(symbol.getName())) return null;
    if (arm.getCallSignatures().length > 0) return null;
    // A service or client (a Prisma client, a repository) is a dependency, not a filter.
    if (checker.getPropertiesOfType(arm).some((property) => {
      const declaration = property.valueDeclaration ?? property.getDeclarations()?.[0];
      return declaration !== undefined && (ts.isMethodSignature(declaration) || ts.isMethodDeclaration(declaration)
        || checker.getTypeOfSymbolAtLocation(property, declaration).getCallSignatures().length > 0);
    })) return null;
  }
  return arms;
}

/**
 * The optional inputs of a method declaration: `{ name, parameter, field }`, `field` null for an
 * optional parameter itself. A field is optional when it is optional in its object type, or when
 * only some arms of a union parameter have it.
 */
export function optionalInputs(checker, declaration) {
  const inputs = [];
  declaration.parameters.forEach((parameter, index) => {
    const name = parameter.name.getText();
    if (parameter.questionToken || parameter.initializer) inputs.push({ name: `${name}?`, index, field: null });
    const arms = objectArms(checker, checker.getTypeAtLocation(parameter));
    if (!arms) return;
    const fields = new Map();
    for (const arm of arms) {
      for (const property of checker.getPropertiesOfType(arm)) {
        const entry = fields.get(property.getName()) ?? { arms: 0, optional: false };
        entry.arms += 1;
        if (property.flags & ts.SymbolFlags.Optional) entry.optional = true;
        fields.set(property.getName(), entry);
      }
    }
    for (const [field, { arms: count, optional }] of fields) {
      if (optional || count < arms.length) inputs.push({ name: `${name}.${field}`, index, field });
    }
  });
  return inputs;
}

/** Whether an expression's type may be undefined: a pass-through of an optional value. */
function mayBeUndefined(checker, node) {
  const type = checker.getTypeAtLocation(node);
  return type.isUnion() ? type.types.some((each) => each.flags & ts.TypeFlags.Undefined) : Boolean(type.flags & ts.TypeFlags.Undefined);
}

function isUndefinedLiteral(node) {
  return node.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isIdentifier(node) && node.text === 'undefined');
}

/**
 * The inputs one call sends: a set of input names, or `'any'` when the call may send any of them
 * (an argument that is no object literal, a spread, or a pass-through of an optional value).
 */
export function inputsSent(checker, call, inputs) {
  const sent = new Set();
  for (const input of inputs) {
    const argument = call.arguments[input.index];
    if (!argument || isUndefinedLiteral(argument)) continue;
    if (input.field === null) {
      sent.add(input.name);
      continue;
    }
    const literal = ts.isObjectLiteralExpression(argument) ? argument : null;
    if (!literal) return 'any';
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) return 'any';
      const key = property.name && ts.isIdentifier(property.name) ? property.name.text : property.name?.getText();
      if (key !== input.field) continue;
      if (ts.isPropertyAssignment(property) && isUndefinedLiteral(property.initializer)) continue;
      sent.add(input.name);
    }
  }
  return sent;
}

/** The port or class method a call resolves to, as a declaration node, or null. */
function calledDeclarations(checker, call) {
  const name = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : ts.isIdentifier(call.expression) ? call.expression : null;
  if (!name) return [];
  let symbol = checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol?.getDeclarations() ?? [];
}

/** A whole-program view: core-api source and its scripts, with the tests so test-only inputs are named. */
function createCallerProgram() {
  const configPath = join(repoRoot, 'tests/tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  const scripts = walkFiles(['packages/core-api/scripts']).filter((path) => path.endsWith('.ts')).map((path) => resolve(repoRoot, path));
  return ts.createProgram({ rootNames: [...new Set([...parsed.fileNames, ...scripts])], options: { ...parsed.options, noEmit: true } });
}

/**
 * Each forked query method's optional inputs with the production calls that send each:
 * `[{ method, documentedAt, inputs: [{ name, production: string[], tests: number }] }]`.
 */
export function readRepositoryInputs({ methods = findQueryMethods(createProgram()), program = createCallerProgram() } = {}) {
  const checker = program.getTypeChecker();
  const forked = methods.filter((method) => method.forked);
  // The declarations a forked method is known by: its port members, or the method itself.
  const targets = new Map();
  for (const method of forked) {
    const [file, enclosing] = method.id.split('#');
    const source = program.getSourceFile(join(repoRoot, file));
    if (!source) continue;
    const [className, methodName] = enclosing.includes('.') ? enclosing.split('.') : [null, enclosing];
    let own = null;
    const visit = (node) => {
      if (own) return;
      if (className && ts.isClassDeclaration(node) && node.name?.text === className) {
        own = node.members.find((member) => ts.isMethodDeclaration(member) && member.name.getText() === methodName) ?? null;
        return;
      }
      if (!className && ts.isFunctionDeclaration(node) && node.name?.text === methodName) {
        own = node;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (!own) continue;
    const declarations = [own];
    if (ts.isMethodDeclaration(own) && ts.isClassLike(own.parent)) {
      for (const clause of own.parent.heritageClauses ?? []) {
        if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
        for (const heritage of clause.types) {
          const member = checker.getTypeAtLocation(heritage).getProperty(methodName);
          declarations.push(...(member?.getDeclarations() ?? []));
        }
      }
    }
    const documented = declarations[declarations.length - 1];
    const inputs = optionalInputs(checker, documented).map((input) => ({ ...input, production: [], tests: 0 }));
    const entry = { method: `${enclosing}`, documentedAt: method.documentedAt, inputs };
    for (const declaration of declarations) targets.set(declaration, entry);
  }

  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes('node_modules')) continue;
    const file = relative(repoRoot, source.fileName);
    const production = isProductionFile(file);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const entry = calledDeclarations(checker, node).map((declaration) => targets.get(declaration)).find(Boolean);
        if (entry) {
          const sent = inputsSent(checker, node, entry.inputs);
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          for (const input of entry.inputs) {
            const sends = sent === 'any' || sent.has(input.name) || passesThrough(checker, node, input);
            if (!sends) continue;
            if (production) input.production.push(`${file}:${line + 1}`);
            else input.tests += 1;
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...new Set(targets.values())];
}

/** A field set from an optional value the caller was itself handed counts as sent: its callers decide. */
function passesThrough(checker, call, input) {
  if (input.field === null) return false;
  const argument = call.arguments[input.index];
  if (!argument || !ts.isObjectLiteralExpression(argument)) return false;
  return argument.properties.some((property) => {
    const key = property.name && ts.isIdentifier(property.name) ? property.name.text : property.name?.getText();
    if (key !== input.field) return false;
    if (ts.isShorthandPropertyAssignment(property)) return mayBeUndefined(checker, property.name);
    return ts.isPropertyAssignment(property) && mayBeUndefined(checker, property.initializer);
  });
}

/** Repository findings: one line per optional input of a forked query method no production call sends. */
export function checkRepositoryInputs(entries) {
  const findings = [];
  for (const entry of entries) {
    for (const input of entry.inputs) {
      if (input.production.length === 0) findings.push(`${entry.documentedAt} ${entry.method}: ${input.name} (sent by ${input.tests} test call${input.tests === 1 ? '' : 's'})`);
    }
  }
  return findings;
}

/** Every route with query parameters: `[{ operationId, method, path, parameters: string[] }]`. */
export function readRouteQueryParameters(document) {
  const routes = [];
  for (const [path, operations] of Object.entries(document.paths ?? {})) {
    for (const [method, operation] of Object.entries(operations)) {
      const parameters = (operation.parameters ?? []).filter((parameter) => parameter.in === 'query').map((parameter) => parameter.name);
      if (parameters.length > 0 && operation.operationId) routes.push({ operationId: operation.operationId, method: method.toUpperCase(), path, parameters });
    }
  }
  return routes;
}

/** The `query` object of an SDK call's options, its keys, or `'any'` when it is not a literal. */
function queryKeys(options) {
  if (!options || !ts.isObjectLiteralExpression(options)) return 'any';
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) return 'any';
    const key = property.name && ts.isIdentifier(property.name) ? property.name.text : property.name?.getText();
    if (key !== 'query') continue;
    if (ts.isShorthandPropertyAssignment(property)) return 'any';
    const value = property.initializer;
    if (!ts.isObjectLiteralExpression(value)) return 'any';
    const keys = new Set();
    for (const entry of value.properties) {
      if (ts.isSpreadAssignment(entry)) return 'any';
      if (ts.isPropertyAssignment(entry) && isUndefinedLiteral(entry.initializer)) continue;
      const name = entry.name && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) ? entry.name.text : entry.name?.getText();
      if (name) keys.add(name);
    }
    return keys;
  }
  return new Set();
}

/** The query keys each operation's production SDK calls send, and the `?name=` keys of URLs the API writes. */
export function readClientQueryKeys(files, operationIds) {
  const sent = new Map([...operationIds].map((id) => [id, new Set()]));
  const writtenUrls = new Set();
  for (const file of files) {
    const text = readFileSync(join(repoRoot, file), 'utf8');
    if (file.startsWith('packages/core-api/src/')) {
      for (const match of text.matchAll(/[?&]([A-Za-z][A-Za-z0-9]*)=/g)) writtenUrls.add(match[1]);
    }
    if (![...operationIds].some((id) => text.includes(id))) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = ts.isIdentifier(node.expression) ? node.expression.text : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : null;
        if (callee && sent.has(callee)) {
          const keys = queryKeys(node.arguments[0]);
          if (keys === 'any') sent.get(callee).add('*');
          else for (const key of keys) sent.get(callee).add(key);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { sent, writtenUrls };
}

/** Route findings: one line per query parameter no production client sends. */
export function checkRouteParameters(routes, { sent, writtenUrls }) {
  const findings = [];
  for (const route of routes) {
    const keys = sent.get(route.operationId) ?? new Set();
    if (keys.has('*')) continue;
    for (const parameter of route.parameters) {
      if (keys.has(parameter) || writtenUrls.has(parameter)) continue;
      findings.push(`${route.method} ${route.path} (${route.operationId}): ${parameter}`);
    }
  }
  return findings;
}

function productionClientFiles() {
  const roots = ['clients/poolmaster/src', 'packages/core-api/scripts', 'packages/core-api/src', 'scripts'];
  return walkFiles(roots)
    .map((path) => relative(repoRoot, resolve(repoRoot, path)))
    .filter((path) => /\.(ts|tsx|mjs)$/.test(path) && isProductionFile(path));
}

function main(argv) {
  const entries = readRepositoryInputs();
  const document = JSON.parse(readFileSync(join(repoRoot, 'packages/shared/generated/openapi.json'), 'utf8'));
  const routes = readRouteQueryParameters(document);
  const clients = readClientQueryKeys(productionClientFiles(), new Set(routes.map((route) => route.operationId)));
  if (argv.includes('--list')) {
    for (const entry of entries) for (const input of entry.inputs) console.log(`${entry.method}\t${input.name}\t${input.production.length} production\t${input.tests} test`);
    for (const route of routes) console.log(`${route.operationId}\t${route.parameters.join(',')}\tsent: ${[...(clients.sent.get(route.operationId) ?? [])].join(',') || '(none)'}`);
    return 0;
  }
  const repositoryFindings = checkRepositoryInputs(entries);
  const routeFindings = checkRouteParameters(routes, clients);
  const inputCount = entries.reduce((total, entry) => total + entry.inputs.length, 0);
  const parameterCount = routes.reduce((total, route) => total + route.parameters.length, 0);
  console.log(`Query callers: ${inputCount} optional inputs of ${entries.length} forked query methods and ${parameterCount} query parameters of ${routes.length} routes, each sent by a production caller.`);
  let failed = false;
  const report = (title, lines, advice) => {
    if (lines.length === 0) return;
    failed = true;
    console.error(`\n${title} (${lines.length}):`);
    for (const line of lines) console.error(`  ${line}`);
    console.error(advice);
  };
  report(
    'Query inputs only tests send',
    repositoryFindings,
    'Delete the input, the case it makes and its test, or split the method so each caller asks its own question (rules/testing-rules.md §9C *Every case has a production caller*).',
  );
  report(
    'Route query parameters no production client sends',
    routeFindings,
    'Delete the parameter from the route\'s query schema and the read behind it, with the tests that send it (rules/testing-rules.md §9C *Every case has a production caller*).',
  );
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
