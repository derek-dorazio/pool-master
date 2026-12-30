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
 *     at least one production client call: a call of a generated-SDK function, imported from the
 *     SDK (`<operationId>({ query: { ... } })`, or its generated query options
 *     `<operationId>Options(...)`), in the web app's source, a repo script or core-api
 *     source; a `GET` by path with `params` in an operational script (the QA residue sweep); or a
 *     URL the API itself writes (`?<name>=` in core-api source, such as an email's unsubscribe
 *     link). A call with no options sends nothing; each arm of a conditional spread in a `query`
 *     counts; a `query` that is not an object literal, or spreads one in that is not, counts as
 *     sending every parameter. Known floor: a `?<name>=` the API writes exempts that name on every
 *     route, not only the one its URL names.
 *   - **Public methods.** Each public method of a class in core-api source is referenced by
 *     production code: through the class, through a member of a port or base class it implements
 *     or extends, or through a same-named member of a type the class is assignable to. A method
 *     only tests call is a test-only path (rules/testing-rules.md §1B); so is one nothing calls.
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

/** The name a member reference reads: `a.name`, `a['name']`, or `{ name }` taken from an object. */
function referencedName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression;
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) return node.propertyName ?? node.name;
  return null;
}

/** The declarations a member reference resolves to. */
function referencedDeclarations(checker, node, name) {
  // A destructured name is a local of its own; the member is the property of what it is taken from.
  const symbol = ts.isBindingElement(node)
    ? (ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? checker.getTypeAtLocation(node.parent).getProperty(name.text) : undefined)
    : checker.getSymbolAtLocation(name);
  return symbol?.getDeclarations() ?? [];
}

/** The types a class declares it extends or implements, with theirs in turn. */
function heritageTypes(checker, classNode) {
  const pending = [];
  for (const clause of classNode.heritageClauses ?? []) for (const type of clause.types) pending.push(checker.getTypeAtLocation(type));
  const seen = new Set();
  while (pending.length > 0) {
    const type = pending.pop();
    if (seen.has(type)) continue;
    seen.add(type);
    const target = type.target ?? type;
    if (target.isClassOrInterface()) pending.push(...checker.getBaseTypes(target));
  }
  return [...seen];
}

/**
 * Public methods of production classes that no production code calls (rules/testing-rules.md §1B
 * *Forbidden Application-Code Patterns*): `[{ file, line, method, tests }]`, `tests` the number of
 * test files that name it. A method counts as called when production code references it (a call,
 * a property read or a destructured name) through the class, through a member of an interface or
 * class it extends or implements, or through a same-named member of a type the class is
 * assignable to (a port it fits without naming it). A member a library type declares is the
 * library's to call, so it counts too. Private and protected methods are the compiler's.
 *
 * `classFile(fileName)` picks the files whose classes are checked; `production(fileName)` tells a
 * production file from a test.
 */
export function findTestOnlyMethods(program, { classFile, production = isProductionFile, relativeTo = repoRoot } = {}) {
  const checker = program.getTypeChecker();
  // Only a reference by a checked method's name can count, and a member is read by its own name,
  // so the compiler is asked about those names alone: asking it about every name costs as much
  // as a whole type check.
  const candidates = publicMethodNames(program, (fileName) => classFile(fileName) && production(fileName));
  const references = new Map();
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes('/node_modules/')) continue;
    const fromProduction = production(source.fileName);
    const visit = (node) => {
      const name = referencedName(node);
      if (name && candidates.has(name.text)) {
        for (const declaration of referencedDeclarations(checker, node, name)) {
          let counts = references.get(declaration);
          if (!counts) references.set(declaration, counts = { production: false, tests: new Set() });
          if (fromProduction) counts.production = true;
          else counts.tests.add(source.fileName);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const productionMembers = new Map();
  for (const [declaration, counts] of references) {
    if (!counts.production || !declaration.name || !ts.isIdentifier(declaration.name)) continue;
    if (!(ts.isMethodSignature(declaration) || ts.isPropertySignature(declaration) || ts.isMethodDeclaration(declaration) || ts.isPropertyDeclaration(declaration))) continue;
    const list = productionMembers.get(declaration.name.text) ?? [];
    list.push(declaration);
    productionMembers.set(declaration.name.text, list);
  }
  const calledInProduction = (declaration) => references.get(declaration)?.production === true;

  const findings = [];
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !classFile(source.fileName) || !production(source.fileName)) continue;
    const visit = (node) => {
      if (ts.isClassDeclaration(node) && node.name) {
        const instance = checker.getTypeAtLocation(node);
        const bases = heritageTypes(checker, node);
        for (const member of node.members) {
          if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
          if (ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
          if (calledInProduction(member)) continue;
          const name = member.name.text;
          const inherited = bases.flatMap((base) => base.getProperty(name)?.getDeclarations() ?? []);
          if (inherited.some((declaration) => calledInProduction(declaration) || declaration.getSourceFile().fileName.includes('/node_modules/'))) continue;
          const fits = (productionMembers.get(name) ?? []).some((declaration) => declaration !== member
            && (ts.isInterfaceDeclaration(declaration.parent) || ts.isTypeLiteralNode(declaration.parent) || ts.isClassLike(declaration.parent))
            && checker.isTypeAssignableTo(instance, checker.getTypeAtLocation(declaration.parent)));
          if (fits) continue;
          const { line } = source.getLineAndCharacterOfPosition(member.name.getStart(source));
          findings.push({
            file: relative(relativeTo, source.fileName),
            line: line + 1,
            method: `${node.name.text}.${name}`,
            tests: references.get(member)?.tests.size ?? 0,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

/** The names of the public methods of the classes in the files `checked` picks, read from the syntax alone. */
function publicMethodNames(program, checked) {
  const names = new Set();
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || !checked(source.fileName)) continue;
    const visit = (node) => {
      if (ts.isClassDeclaration(node)) {
        for (const member of node.members) {
          if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
          if (ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
          names.add(member.name.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return names;
}

/**
 * The names a call through a property (`a.name()`, `namespace.name()`) may use to reach one of
 * `names`: each name itself and, from the syntax alone, every name an export renames one of them
 * to (`export { name as alias }`), however many times over.
 */
export function callableNames(program, names) {
  const callable = new Set(names);
  const renames = [];
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes('/node_modules/')) continue;
    const visit = (node) => {
      if (ts.isExportSpecifier(node) && node.propertyName) renames.push([node.propertyName.text, node.name.text]);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of renames) {
      if (callable.has(from) && !callable.has(to)) {
        callable.add(to);
        grew = true;
      }
    }
  }
  return callable;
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

  // A method call names the method, or a name it is re-exported under, so only calls by those
  // names are resolved; a bare function call is resolved whatever its name, since an import may
  // rename it.
  const methodNames = callableNames(program, forked.map((method) => method.id.split('#')[1].split('.').pop()));
  const mayCall = (call) => !ts.isPropertyAccessExpression(call.expression) || methodNames.has(call.expression.name.text);
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes('node_modules')) continue;
    const file = relative(repoRoot, source.fileName);
    const production = isProductionFile(file);
    const visit = (node) => {
      if (ts.isCallExpression(node) && mayCall(node)) {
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

/** The keys an object literal names, or `'any'` when a spread in it is not a literal (each arm of a conditional spread counts). */
function literalKeys(object) {
  const keys = new Set();
  for (const entry of object.properties) {
    if (ts.isSpreadAssignment(entry)) {
      const arms = spreadArms(entry.expression);
      if (arms === 'any') return 'any';
      for (const arm of arms) {
        const armKeys = literalKeys(arm);
        if (armKeys === 'any') return 'any';
        for (const key of armKeys) keys.add(key);
      }
      continue;
    }
    if (ts.isPropertyAssignment(entry) && isUndefinedLiteral(entry.initializer)) continue;
    const name = entry.name && (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) ? entry.name.text : entry.name?.getText();
    if (name) keys.add(name);
  }
  return keys;
}

/** The object literals a spread may add: each arm of `c ? {...} : {...}` or `c && {...}`, or `'any'`. */
function spreadArms(expression) {
  let node = expression;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isObjectLiteralExpression(node)) return [node];
  if (ts.isConditionalExpression(node)) {
    const whenTrue = spreadArms(node.whenTrue);
    const whenFalse = spreadArms(node.whenFalse);
    return whenTrue === 'any' || whenFalse === 'any' ? 'any' : [...whenTrue, ...whenFalse];
  }
  if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
    return spreadArms(node.right);
  }
  if (node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword || isUndefinedLiteral(node)) return [];
  return 'any';
}

/**
 * The query keys an SDK call's options send: none when it passes no options or no `query`, the
 * keys of a literal `query` (both arms of a conditional spread in it), or `'any'` when the options
 * or the `query` are not literals.
 */
export function queryKeys(options) {
  if (!options || isUndefinedLiteral(options)) return new Set();
  if (!ts.isObjectLiteralExpression(options)) return 'any';
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property)) return 'any';
    const key = property.name && ts.isIdentifier(property.name) ? property.name.text : property.name?.getText();
    if (key !== 'query') continue;
    if (ts.isShorthandPropertyAssignment(property)) return 'any';
    const value = property.initializer;
    if (isUndefinedLiteral(value)) return new Set();
    if (!ts.isObjectLiteralExpression(value)) return 'any';
    return literalKeys(value);
  }
  return new Set();
}

/** The options a call may be handed: each arm of a conditional, leaving out a `null` arm, which sends nothing. */
function optionArms(node) {
  if (!node || node.kind === ts.SyntaxKind.NullKeyword) return [];
  if (ts.isParenthesizedExpression(node)) return optionArms(node.expression);
  if (ts.isConditionalExpression(node)) return [...optionArms(node.whenTrue), ...optionArms(node.whenFalse)];
  return [node];
}

/** Where the generated SDK is imported from: the contract package's SDK entry, or the web app's `@/lib/api`. */
const SDK_MODULE = /^(@\/lib\/api|@poolmaster\/contract\/sdk)$/;

/** Each local name a file imports an SDK function under, by its operationId. */
function sdkImports(source, operationIds) {
  const names = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !SDK_MODULE.test(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      // A read's generated query options (`listCupsOptions`) take the same options as its SDK function.
      // So do its generated mutation options (`unsubscribeFromEmailMutation`), whose request is sent by `run` (below).
      const operationId = operationIds.has(imported) ? imported : imported.replace(/(Options|Mutation)$/, '');
      if (operationIds.has(operationId)) names.set(element.name.text, operationId);
    }
  }
  return names;
}

/**
 * Operational scripts: they run against a deployed API on a schedule (the QA residue sweep), so
 * they are production callers though they live beside the browser tests and call the API by path.
 */
const OPERATIONAL_SCRIPTS = ['clients/poolmaster/e2e/sweep-qa-residue.ts', 'clients/poolmaster/e2e/helpers/residue-sweep.ts'];

/** A route path as a pattern a literal URL path matches: `/api/v1/participants/{id}` matches `/api/v1/participants/abc`. */
function pathPattern(path) {
  return new RegExp(`^${path.replace(/\/$/, '').replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+')}/?$`);
}

/** The query keys one file's calls send, by operationId: SDK calls, and for an operational script `api.get('<path>', { params })`. */
export function queryKeysOfSource(fileName, text, routes, { operational = false } = {}) {
  const operationIds = new Set(routes.map((route) => route.operationId));
  const sent = new Map();
  const add = (operationId, keys) => {
    const set = sent.get(operationId) ?? new Set();
    if (keys === 'any') set.add('*');
    else for (const key of keys) set.add(key);
    sent.set(operationId, set);
  };
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = sdkImports(source, operationIds);
  const gets = operational ? routes.filter((route) => route.method === 'GET').map((route) => ({ route, pattern: pathPattern(route.path) })) : [];
  const visit = (node) => {
    // A write is defined from its generated mutation and run from the definition
    // (`const stop = apiStep(xMutation, ...)`, `const action = useWrite(stop)`, `action.run({ query })`):
    // a name set from a call that is handed an operation's name stands for that operation, so the
    // request `run` sends is counted. Followed within one file only: a definition run from another
    // file sends nothing here, and a route parameter it alone sends is then reported.
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      const handedOperation = node.initializer.arguments.find((argument) => ts.isIdentifier(argument) && imports.has(argument.text));
      if (handedOperation) imports.set(node.name.text, imports.get(handedOperation.text));
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'run' && ts.isIdentifier(callee.expression) && imports.has(callee.expression.text)) {
        add(imports.get(callee.expression.text), queryKeys(node.arguments[0]));
      }
      if (ts.isIdentifier(node.expression) && imports.has(node.expression.text)) add(imports.get(node.expression.text), queryKeys(node.arguments[0]));
      // A read that waits (`readWhenKnown(listCupsOptions, year === null ? null : { ... })`): the options are the second argument.
      const [handed, handedOptions] = node.arguments;
      if (handed && ts.isIdentifier(handed) && imports.has(handed.text)) {
        for (const arm of optionArms(handedOptions)) add(imports.get(handed.text), queryKeys(arm));
      }
      const [url, options] = node.arguments;
      if (gets.length > 0 && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'get' && url && ts.isStringLiteralLike(url)) {
        const match = gets.find(({ pattern }) => pattern.test(url.text));
        if (match) {
          const params = options && ts.isObjectLiteralExpression(options)
            ? options.properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText() === 'params')
            : undefined;
          add(match.route.operationId, !params ? new Set() : ts.isObjectLiteralExpression(params.initializer) ? literalKeys(params.initializer) : 'any');
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sent;
}

/** The query keys each operation's production calls send, and the `?name=` keys of URLs the API writes. */
export function readClientQueryKeys(files, routes) {
  const sent = new Map(routes.map((route) => [route.operationId, new Set()]));
  const writtenUrls = new Set();
  const operationIds = routes.map((route) => route.operationId);
  for (const file of [...files, ...OPERATIONAL_SCRIPTS]) {
    const text = readFileSync(join(repoRoot, file), 'utf8');
    if (file.startsWith('packages/core-api/src/')) {
      for (const match of text.matchAll(/[?&]([A-Za-z][A-Za-z0-9]*)=/g)) writtenUrls.add(match[1]);
    }
    const operational = OPERATIONAL_SCRIPTS.includes(file);
    if (!operational && !operationIds.some((id) => text.includes(id))) continue;
    for (const [operationId, keys] of queryKeysOfSource(file, text, routes, { operational })) {
      for (const key of keys) sent.get(operationId)?.add(key);
    }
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

/**
 * Where production callers live: the web app, the API's own scripts and source, the repo's
 * scripts, and the test data sender, which the load-test-data workflow runs against QA through the
 * SDK (it took over the old loader's reads, #3290).
 */
function productionClientFiles() {
  const roots = ['clients/poolmaster/src', 'packages/core-api/scripts', 'packages/core-api/src', 'packages/test-data-documents/src', 'scripts'];
  return walkFiles(roots)
    .map((path) => relative(repoRoot, resolve(repoRoot, path)))
    .filter((path) => /\.(ts|tsx|mjs)$/.test(path) && isProductionFile(path));
}

function main(argv) {
  // One program for every half (#3676): the caller program holds core-api source too, so the
  // query methods are read from it rather than from a second program built beside it.
  const program = createCallerProgram();
  const entries = readRepositoryInputs({ methods: findQueryMethods(program), program });
  const document = JSON.parse(readFileSync(join(repoRoot, 'packages/contract/generated/openapi.json'), 'utf8'));
  const routes = readRouteQueryParameters(document);
  const clients = readClientQueryKeys(productionClientFiles(), routes);
  if (argv.includes('--list')) {
    for (const entry of entries) for (const input of entry.inputs) console.log(`${entry.method}\t${input.name}\t${input.production.length} production\t${input.tests} test`);
    for (const route of routes) console.log(`${route.operationId}\t${route.parameters.join(',')}\tsent: ${[...(clients.sent.get(route.operationId) ?? [])].join(',') || '(none)'}`);
    return 0;
  }
  const repositoryFindings = checkRepositoryInputs(entries);
  const routeFindings = checkRouteParameters(routes, clients);
  const coreApiSource = join(repoRoot, 'packages/core-api/src') + '/';
  const methodFindings = findTestOnlyMethods(program, { classFile: (fileName) => fileName.startsWith(coreApiSource) })
    .map((finding) => `${finding.file}:${finding.line} ${finding.method} (named by ${finding.tests} test file${finding.tests === 1 ? '' : 's'})`);
  const inputCount = entries.reduce((total, entry) => total + entry.inputs.length, 0);
  const parameterCount = routes.reduce((total, route) => total + route.parameters.length, 0);
  console.log(`Query callers: ${inputCount} optional inputs of ${entries.length} forked query methods and ${parameterCount} query parameters of ${routes.length} routes, each sent by a production caller; every public method of a core-api class called by production code.`);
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
  report(
    'Public methods no production code calls',
    methodFindings,
    'Delete the method and its tests, or test it through the production path that should call it (rules/testing-rules.md §1B *Forbidden Application-Code Patterns*). There is no baseline and no allow comment.',
  );
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
