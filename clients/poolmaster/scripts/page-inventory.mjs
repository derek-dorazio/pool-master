import path from 'path';
import ts from 'typescript';

/*
 * The page inventory's working parts (#4393, epic #4368): what `npm run pages:inventory` prints is
 * built here from the page registry, the router's table of page modules, the menus and the
 * component inventory. Nothing here names a page, a feature folder or a component: every name it
 * prints is read from one of those four, so a page that moves or a piece that is renamed changes
 * the output and never this file.
 *
 * What a page uses is found by following imports from the page's module through the page's own
 * feature folder, and no further: a shared piece is named where the page imports it, and what the
 * shared piece is made of is the component inventory's to say.
 */

const SOURCE_KINDS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

function parse(fileName, text) {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** The names one import clause binds, leaving out those imported as types only. */
function boundNames(clause) {
  if (!clause || clause.isTypeOnly) return [];
  const names = clause.name ? [{ imported: 'default', local: clause.name.text }] : [];
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    for (const element of bindings.elements) {
      if (!element.isTypeOnly) names.push({ imported: (element.propertyName ?? element.name).text, local: element.name.text });
    }
  }
  if (bindings && ts.isNamespaceImport(bindings)) names.push({ imported: '*', local: bindings.name.text });
  return names;
}

function isLazyImport(node) {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]);
}

/**
 * Every module a source file reaches for: its imports, the modules it re-exports from and the ones
 * it loads lazily, each with the names it takes. An import of types only is left out, since a type
 * is not something a page draws or calls.
 */
export function importsOf(fileName, text) {
  const source = parse(fileName, text);
  const found = [];
  const walk = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const names = boundNames(node.importClause);
      if (!node.importClause || names.length > 0) found.push({ specifier: node.moduleSpecifier.text, names: names.map((name) => name.imported) });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) && !node.isTypeOnly) {
      const names = node.exportClause && ts.isNamedExports(node.exportClause)
        ? node.exportClause.elements.filter((element) => !element.isTypeOnly).map((element) => (element.propertyName ?? element.name).text)
        : ['*'];
      found.push({ specifier: node.moduleSpecifier.text, names });
    } else if (isLazyImport(node)) {
      found.push({ specifier: node.arguments[0].text, names: ['*'] });
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return found;
}

/**
 * The source file an import names, from the app's root (`src/...`), or null when it is not one of
 * the app's own files (a package). `files` maps each of the app's source paths to its text.
 */
export function resolveImport(fromFile, specifier, files) {
  const base = specifier.startsWith('@/')
    ? path.posix.join('src', specifier.slice(2))
    : specifier.startsWith('.') ? path.posix.join(path.posix.dirname(fromFile), specifier) : null;
  if (base === null) return null;
  for (const kind of SOURCE_KINDS) {
    if (files.has(base + kind)) return base + kind;
  }
  return null;
}

/**
 * The modules each key of a keyed table loads: `tableName` is an exported object whose every
 * property is a function that loads a page. Answers, per key, the modules its function imports
 * lazily and the modules whose imported names it uses, each with the names taken from it.
 */
export function modulesByKey(fileName, text, tableName) {
  const source = parse(fileName, text);
  const staticImports = new Map();
  let table = null;
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      for (const name of boundNames(statement.importClause)) staticImports.set(name.local, { specifier: statement.moduleSpecifier.text, name: name.imported });
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === tableName && declaration.initializer && ts.isObjectLiteralExpression(declaration.initializer)) {
          table = declaration.initializer;
        }
      }
    }
  }
  if (table === null) throw new Error(`${fileName} declares no table named ${tableName}.`);

  const byKey = new Map();
  for (const property of table.properties) {
    if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) continue;
    const modules = new Map();
    const take = (specifier, name) => {
      const names = modules.get(specifier) ?? new Set();
      if (name !== null) names.add(name);
      modules.set(specifier, names);
    };
    const walk = (node) => {
      if (isLazyImport(node)) take(node.arguments[0].text, null);
      // `module.TeamsPage` and `{ TeamsPage }`: the export a lazily loaded module is asked for.
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && !staticImports.has(node.expression.text)) lazyNames.add(node.name.text);
      if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) lazyNames.add((node.propertyName && ts.isIdentifier(node.propertyName) ? node.propertyName : node.name).text);
      if ((ts.isIdentifier(node) || ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
        const local = ts.isIdentifier(node) ? node.text : node.tagName.getText(source);
        const imported = staticImports.get(local);
        if (imported) take(imported.specifier, imported.name);
      }
      ts.forEachChild(node, walk);
    };
    const lazyNames = new Set();
    walk(property.initializer);
    const lazySpecifiers = [...modules.keys()].filter((specifier) => modules.get(specifier).size === 0);
    // A function that loads one module asks that module for its names; with several, the names stay unassigned.
    if (lazySpecifiers.length === 1) for (const name of lazyNames) modules.get(lazySpecifiers[0]).add(name);
    byKey.set(property.name.text, [...modules].map(([specifier, names]) => ({ specifier, names: [...names] })));
  }
  return byKey;
}

/** The folder a page's own files live in: its feature's, two levels below the app's source root. */
function ownFolder(file) {
  return file.split('/').slice(0, 3).join('/');
}

/**
 * Everything a page reaches for, found by following imports from its module's files through the
 * page's own feature folder only. Answers the files walked and every import met on the way, with
 * the app file it names (null for a package).
 */
export function walkPage(rootFiles, files) {
  const folders = new Set(rootFiles.map(ownFolder));
  const walked = new Set();
  const imports = [];
  const queue = [...rootFiles];
  while (queue.length > 0) {
    const file = queue.shift();
    if (walked.has(file)) continue;
    walked.add(file);
    for (const found of importsOf(file, files.get(file))) {
      const target = resolveImport(file, found.specifier, files);
      imports.push({ from: file, specifier: found.specifier, file: target, names: found.names });
      if (target !== null && folders.has(ownFolder(target))) queue.push(target);
    }
  }
  return { files: [...walked], imports };
}

function sorted(values) {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

/**
 * Each generated call by the name a page imports it under, from the generated query options
 * module's export names: every operation has read options (`...Options`) or a write
 * (`...Mutation`), and the bare operation of either is the same call made by hand.
 */
export function generatedCalls(exportNames) {
  const calls = new Map();
  for (const name of exportNames) {
    for (const [suffix, kind] of [['Options', 'read'], ['Mutation', 'write']]) {
      if (!name.endsWith(suffix)) continue;
      const operation = name.slice(0, -suffix.length);
      calls.set(name, { operation, kind });
      calls.set(operation, { operation, kind });
    }
  }
  return calls;
}

/**
 * What one page uses, sorted into the inventory's lines.
 * - `sharedFolder`: the folder the shared pieces live in, and `pieces` what the component
 *   inventory says of each by name (its gallery group), so a template is told from a component by
 *   the inventory and not by its name.
 * - `apiFile`: the module the generated reads and writes are imported from, and `calls` what
 *   each of its names is (`generatedCalls`).
 */
export function usesOfPage(rootFiles, files, { sharedFolder, pieces, templateGroup, apiFile, calls, componentsFolder }) {
  const { imports } = walkPage(rootFiles, files);
  const named = (wanted) => imports.filter(wanted).flatMap((found) => found.names);
  const shared = sorted(named((found) => found.file !== null && path.posix.dirname(found.file) === sharedFolder));
  const generated = named((found) => found.file === apiFile).flatMap((name) => calls.get(name) ?? []);
  return {
    templates: shared.filter((name) => pieces.get(name) === templateGroup),
    components: shared.filter((name) => pieces.get(name) !== templateGroup),
    featureComponents: sorted(
      imports
        .filter((found) => found.file !== null && found.file.split('/').includes(componentsFolder) && !found.from.split('/').includes(componentsFolder))
        .flatMap((found) => found.names.map((name) => `${name} (${found.file})`)),
    ),
    reads: sorted(generated.filter((call) => call.kind === 'read').map((call) => call.operation)),
    writes: sorted(generated.filter((call) => call.kind === 'write').map((call) => call.operation)),
  };
}

function itemPlaces(item, key, place) {
  const places = [];
  if (item.page === key) places.push(place);
  if (item.otherwise === key) places.push(`${place}, opened while "${item.page}" has no address yet`);
  if ((item.alsoLitBy ?? []).includes(key)) places.push(`keeps "${item.page}" lit`);
  return places;
}

/** Where one menu names a page key, in words: its place in the bar, in a second row, in a record, or as a door. */
export function placesInMenu(menu, key) {
  const places = [];
  for (const entry of menu.entries) {
    if ('items' in entry) {
      for (const item of entry.items) places.push(...itemPlaces(item, key, `second row under "${entry.id}"`));
    } else {
      places.push(...itemPlaces(entry, key, 'first row'));
      for (const view of entry.views?.items ?? []) places.push(...itemPlaces(view, key, `second row under "${entry.page}"`));
    }
  }
  for (const record of menu.records) {
    if (record.pages.includes(key)) places.push(`a record's page, lighting "${record.lights}"`);
    for (const view of record.views ?? []) places.push(...itemPlaces(view, key, `a record's view under "${record.lights}"`));
  }
  if (menu.endLink?.opens === key) places.push('the link at the end of the bar');
  if (menu.exit?.opens === key) places.push('the way out');
  return places;
}

function list(values) {
  return values.length > 0 ? values.join(', ') : 'none';
}

/** One page's entry as text, in the order a page's plan states it. */
export function pageEntryText(page) {
  const title = [page.title, ...(page.menuTitle ? [`in a menu: ${page.menuTitle}`] : []), ...(page.titleWhen ? [`when ${page.titleWhen.fact}: ${page.titleWhen.title}`] : [])];
  return [
    `${page.key}  ${page.path}`,
    `  Who may open it: ${page.guard}`,
    `  Title: ${title.join('; ')}${page.headOwnedByPage ? ' (the page writes its own tab title)' : ''}`,
    `  Description: ${page.description ?? 'none'}`,
    `  Purpose: ${page.purpose ?? 'no purpose yet'}`,
    `  Module: ${list(page.modules)}`,
    `  Template: ${list(page.uses.templates)}`,
    `  Components: ${list(page.uses.components)}`,
    ...(page.uses.featureComponents.length > 0 ? [`  Feature components: ${page.uses.featureComponents.join(', ')}`] : []),
    `  Reads: ${list(page.uses.reads)}`,
    `  Writes: ${list(page.uses.writes)}`,
    `  Menus: ${list(page.menus)}`,
  ].join('\n');
}

/** The inventory as text: a count, then one block per page. */
export function pageInventoryText(pages) {
  return [`${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`, ...pages.map(pageEntryText)].join('\n\n');
}

/** The pages whose key, address, title or purpose mention a word. */
export function narrowPages(pages, word) {
  const wanted = word.toLowerCase();
  return pages.filter((page) => [page.key, page.path, page.title, page.purpose ?? ''].some((text) => text.toLowerCase().includes(wanted)));
}
