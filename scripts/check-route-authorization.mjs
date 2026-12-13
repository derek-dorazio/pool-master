/**
 * #193, #292 — every route that addresses something by a path parameter declares its
 * authorization, or says where it lives.
 *
 * The global auth guard proves only that the caller is logged in. A route whose path carries a
 * parameter — a by-id route (`/api/v1/contests/:contestId`) or a route under a nested mount
 * (`/api/v1/leagues/:id/squads/...`) — reaches data someone owns, so it must decide who may
 * reach it. #193 found four contest routes that decided nowhere: no hook on the route, no actor
 * read in the handler, a service that never received one. It covered by-id mounts only, on the
 * theory that a nested mount "carries the league id"; #292 found that carrying the id is not
 * checking it, and extended the rule to every mount.
 *
 * THE RULE. Each route whose full path has a parameter declares who may reach it, on the route:
 * a `preHandler` or `onRequest` gate — on the route, through a spread options object, or through
 * a module-wide `addHook` — or a declared access level, `config: { access: RouteAccess.X }`
 * (`packages/core-api/src/plugins/route-access.ts`), which the auth guard enforces: public, or any
 * signed-in user for a global object. There is no list of exceptions (#2825): a route that
 * authorizes only in its handler or service fails here, so the decision is always where a reader
 * of the route sees it.
 *
 * WHAT IT DOES NOT PROVE. A declared hook is not a correct hook: the check makes the decision
 * visible, and the reviewer judges it. Routes with no path parameter (`GET /api/v1/leagues`)
 * are not checked; they address no one's resource by id. The model is in
 * docs/DOMAIN-OPERATIONS.md (A12) and rules/service-rules.md §3 *Route Authorization*.
 *
 * Mounts are read from the API entry point's `app.register(module, { prefix })` calls, so a new
 * module is covered without being listed anywhere. A mount or route the scanner cannot
 * read — a non-literal prefix or path, a module it cannot find — is a finding, not a skip.
 * A hook installed by a registered plugin (`fastify.register(someAuthPlugin)`) is not seen: the
 * scanner cannot tell a gate plugin from any other, so it fails closed. Declare the hook with
 * `addHook` in the module function, or on the route, where a reader can see it too.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import { parseRuleCheckArgs, reportFindings } from './rule-check-utils.mjs';

export const API_ENTRY = 'packages/core-api/src/index.ts';
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const GATE_HOOKS = new Set(['preHandler', 'onRequest']);
/** The route option that declares an access level the auth guard enforces (`route-access.ts`). */
const ACCESS_CONFIG = 'access';
/**
 * Hook factories that decide nothing about who may act, so a hook made by one is not an access gate
 * (#2692): `requireWritableLeague` refuses a write in an inactive league, whoever asks. A route whose
 * hooks are all of these still needs an access gate.
 */
const NON_AUTHORIZING_HOOK_FACTORIES = new Set(['requireWritableLeague']);

function parse(fileName, text) {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function stringValue(node) {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

function propertyName(property) {
  const { name } = property;
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

/** `true` when a path has a parameter segment (`/:contestId`). */
export function hasPathParameter(path) {
  return /(^|\/):[^/]+/.test(path);
}

export function joinPath(prefix, path) {
  if (path === '/' || path === '') return prefix;
  return `${prefix.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
}

/**
 * The `app.register(module, { prefix })` mounts in the API entry point, with each module
 * identifier resolved to the file it is imported from.
 */
export function readMounts(entryText, entryFileName = API_ENTRY) {
  const sourceFile = parse(entryFileName, entryText);
  const imports = new Map();
  const mounts = [];
  const unreadable = [];

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const from = stringValue(statement.moduleSpecifier);
    const bindings = statement.importClause?.namedBindings;
    if (!from || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      imports.set(element.name.text, { from, exportName: (element.propertyName ?? element.name).text });
    }
  }

  function visit(node) {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'register'
      && node.arguments.length >= 2
      && ts.isIdentifier(node.arguments[0])
      && ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      const prefixProperty = node.arguments[1].properties.find(
        (property) => ts.isPropertyAssignment(property) && propertyName(property) === 'prefix',
      );
      if (prefixProperty) {
        const moduleName = node.arguments[0].text;
        const prefix = stringValue(prefixProperty.initializer);
        const imported = imports.get(moduleName);
        const line = lineOf(sourceFile, node);
        if (prefix === null || !imported) {
          unreadable.push({ moduleName, line, reason: prefix === null ? 'non-literal prefix' : 'module is not a named import' });
        } else {
          mounts.push({ moduleName, exportName: imported.exportName, from: imported.from, prefix, line });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  return { mounts, unreadable };
}

/** Whether a call makes a hook that decides nothing about who may act (`NON_AUTHORIZING_HOOK_FACTORIES`). */
function isNonAuthorizingCall(node) {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && NON_AUTHORIZING_HOOK_FACTORIES.has(node.expression.text);
}

/**
 * Whether a hook value authorizes: any hook does, unless every hook in it is one that decides
 * nothing about who may act, made by a non-authorizing factory inline or bound to a const that is.
 */
function hookValueAuthorizes(value, nonAuthorizingNames) {
  const elements = value && ts.isArrayLiteralExpression(value) ? [...value.elements] : [value];
  return !elements.every((element) => element !== undefined && (
    isNonAuthorizingCall(element) || (ts.isIdentifier(element) && nonAuthorizingNames.has(element.text))
  ));
}

/** Whether a `config` option declares an access level: `config: { access: ... }`. */
function configDeclaresAccess(property) {
  return ts.isPropertyAssignment(property)
    && propertyName(property) === 'config'
    && ts.isObjectLiteralExpression(property.initializer)
    && property.initializer.properties.some((entry) => ts.isPropertyAssignment(entry) && propertyName(entry) === ACCESS_CONFIG);
}

function objectHasGate(objectLiteral, resolveIdentifier, nonAuthorizingNames = new Set()) {
  for (const property of objectLiteral.properties) {
    if (configDeclaresAccess(property)) return true;
    if (ts.isPropertyAssignment(property) && GATE_HOOKS.has(propertyName(property))) {
      if (hookValueAuthorizes(property.initializer, nonAuthorizingNames)) return true;
      continue;
    }
    if (ts.isShorthandPropertyAssignment(property) && GATE_HOOKS.has(propertyName(property))) {
      return true;
    }
    if (ts.isSpreadAssignment(property) && ts.isIdentifier(property.expression)) {
      const spread = resolveIdentifier(property.expression.text);
      if (spread && objectHasGate(spread, resolveIdentifier, nonAuthorizingNames)) return true;
    }
  }
  return false;
}

/**
 * The routes one exported module function registers. Each route is
 * `{ method, path, gated, line }`; `gated` is true when the route, a spread options object or a
 * module-wide `addHook` declares a `preHandler` or `onRequest` hook, or the route declares an
 * access level in `config`. `unreadable` lists route
 * registrations the scanner could not read, which the caller reports rather than skips.
 */
export function readModuleRoutes(moduleText, exportName, fileName = 'module.ts') {
  const sourceFile = parse(fileName, moduleText);
  const fn = sourceFile.statements.find(
    (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === exportName,
  );
  if (!fn || !fn.body) return null;

  const instanceName = fn.parameters[0] && ts.isIdentifier(fn.parameters[0].name)
    ? fn.parameters[0].name.text
    : null;

  // Object literals bound to a const — in the module function or at file scope — so a route
  // spreading `...write` resolves to whatever `write` declares.
  const objectBindings = new Map();
  // Consts bound to a hook that decides nothing about who may act (`NON_AUTHORIZING_HOOK_FACTORIES`).
  const nonAuthorizingNames = new Set();
  function collectBindings(node) {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.initializer
      && ts.isObjectLiteralExpression(node.initializer)
    ) {
      objectBindings.set(node.name.text, node.initializer);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isNonAuthorizingCall(node.initializer)) {
      nonAuthorizingNames.add(node.name.text);
    }
    ts.forEachChild(node, collectBindings);
  }
  collectBindings(sourceFile);
  const resolveIdentifier = (name) => objectBindings.get(name) ?? null;

  const routes = [];
  const unreadable = [];
  let moduleGated = false;

  function isInstanceCall(node, methodNames) {
    return ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === instanceName
      && methodNames.has(node.expression.name.text);
  }

  function visit(node) {
    if (isInstanceCall(node, new Set(['addHook'])) && GATE_HOOKS.has(stringValue(node.arguments[0]))) {
      moduleGated = true;
    }
    // `restrictToRootAdmin(fastify)` adds the root admin guard to every route of the module (#1834).
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === 'restrictToRootAdmin'
      && node.arguments[0] !== undefined
      && ts.isIdentifier(node.arguments[0])
      && node.arguments[0].text === instanceName
    ) {
      moduleGated = true;
    }
    if (isInstanceCall(node, new Set(['route']))) {
      unreadable.push({ line: lineOf(sourceFile, node), reason: `${instanceName}.route() is not read; use the method form` });
    }
    if (isInstanceCall(node, ROUTE_METHODS)) {
      const method = node.expression.name.text.toUpperCase();
      const path = stringValue(node.arguments[0]);
      const options = node.arguments[1];
      const line = lineOf(sourceFile, node);
      if (path === null) {
        unreadable.push({ line, reason: 'non-literal route path' });
      } else {
        const gated = Boolean(options && ts.isObjectLiteralExpression(options) && objectHasGate(options, resolveIdentifier, nonAuthorizingNames));
        routes.push({ method, path, gated, line });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(fn.body);

  return {
    routes: routes.map((route) => ({ ...route, gated: route.gated || moduleGated })),
    unreadable,
  };
}

export function routeKey(method, fullPath) {
  return `${method} ${fullPath}`;
}

/**
 * The findings for a set of parameterized routes: one for each route that declares neither a gate
 * nor an access level. Each route is `{ method, fullPath, gated, location }`.
 */
export function evaluateRoutes({ routes }) {
  return routes
    .filter((route) => !route.gated)
    .map((route) => ({
      location: route.location,
      message: `\`${routeKey(route.method, route.fullPath)}\` authorizes nowhere visible: declare a preHandler (requireMemberOfLeague, requireMemberOfSquad, requireCommissionerForContest, requireUserAccess, ...), or the access level the auth guard enforces (\`config: { access: RouteAccess.PUBLIC }\` or \`RouteAccess.ANY_SIGNED_IN_USER\`).`,
    }));
}

function resolveModuleFile(entryFile, from) {
  const base = resolve(dirname(entryFile), from);
  return base.endsWith('.ts') ? base : `${base}.ts`;
}

/**
 * Every route with a path parameter in the tree rooted at `root`, under any mount, plus findings
 * for what could not be read.
 */
export function collectParameterizedRoutes(root = process.cwd()) {
  const entryFile = join(root, API_ENTRY);
  const { mounts, unreadable: unreadableMounts } = readMounts(readFileSync(entryFile, 'utf8'), entryFile);
  const findings = unreadableMounts.map(({ moduleName, line, reason }) => ({
    location: `${API_ENTRY}:${line}`,
    message: `Cannot read the mount for \`${moduleName}\` (${reason}).`,
  }));
  const routes = [];

  for (const mount of mounts) {
    if (!mount.from.startsWith('.')) continue;
    const moduleFile = resolveModuleFile(entryFile, mount.from);
    const relativeFile = relative(root, moduleFile);
    let text;
    try {
      text = readFileSync(moduleFile, 'utf8');
    } catch {
      findings.push({ location: `${API_ENTRY}:${mount.line}`, message: `Cannot read ${relativeFile} for \`${mount.moduleName}\`.` });
      continue;
    }
    const result = readModuleRoutes(text, mount.exportName, moduleFile);
    if (!result) {
      findings.push({
        location: `${API_ENTRY}:${mount.line}`,
        message: `\`${mount.exportName}\` is not a function declaration in ${relativeFile}.`,
      });
      continue;
    }
    for (const { line, reason } of result.unreadable) {
      findings.push({ location: `${relativeFile}:${line}`, message: `Cannot read this route (${reason}).` });
    }
    for (const route of result.routes) {
      const fullPath = joinPath(mount.prefix, route.path);
      if (!hasPathParameter(fullPath)) continue;
      routes.push({
        method: route.method,
        fullPath,
        gated: route.gated,
        location: `${relativeFile}:${route.line}`,
      });
    }
  }

  return { routes, findings };
}

function main() {
  const { warnOnly } = parseRuleCheckArgs();
  const { routes, findings } = collectParameterizedRoutes();
  findings.push(...evaluateRoutes({ routes }));
  reportFindings({
    title: 'Route authorization scan',
    findings,
    warnOnly,
    emptyMessage: `Route authorization scan OK (${routes.length} routes with a path parameter, each declaring who may reach it).`,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
