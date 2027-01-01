import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { loadAppModule } from './load-app-module.mjs';
import { generatedCalls, modulesByKey, narrowPages, pageInventoryText, placesInMenu, resolveImport, usesOfPage } from './page-inventory.mjs';

/**
 * `npm run pages:inventory`: prints one entry per page in the page registry, as text (#4393). The
 * "what is this page made of" side of a page's plan: its key, address, who may open it, title,
 * description and purpose from its registry row, then the template, shared components, generated
 * reads and writes it imports, and the menus that name it.
 *
 *   npm run pages:inventory               every page
 *   npm run pages:inventory -- teams      pages whose key, address, title or purpose mention a word
 *
 * A printer and never a gate: nothing it prints is committed and no check reads it. Everything
 * after the purpose is found by following imports from the page's module through the page's own
 * feature folder, so a read or a piece is listed when a file the page reaches imports it, whether
 * or not this page is the one that uses it.
 */
const appRoot = path.resolve(import.meta.dirname, '..');
const NAVIGATION = 'src/features/app-shell/navigation';
const MODULES_TABLE = { file: 'src/routes/page-modules.tsx', name: 'PAGE_MODULES' };
const API_FILE = 'src/lib/api.ts';
const GENERATED_CALLS = '/../../packages/contract/generated/hey-api/@tanstack/react-query.gen.ts';
/** The gallery heading the page templates' stories are filed under, as the gallery's own first page reads it. */
const TEMPLATE_GROUP = 'Page templates';
const COMPONENTS_FOLDER = 'components';

function sourceFiles(folder, found = new Map()) {
  for (const entry of readdirSync(path.join(appRoot, folder), { withFileTypes: true })) {
    const file = path.posix.join(folder, entry.name);
    if (entry.isDirectory()) sourceFiles(file, found);
    else if (/\.tsx?$/.test(entry.name)) found.set(file, readFileSync(path.join(appRoot, file), 'utf8'));
  }
  return found;
}

const [word = ''] = process.argv.slice(2);
const files = sourceFiles('src');

const { PAGES } = await loadAppModule(`/${NAVIGATION}/pages/index.ts`);
const { displayString } = await loadAppModule('/../../packages/contract/display-strings/index.ts');
const { inventory } = await loadAppModule('/.storybook/inventory-entries.ts');

// Every menu the menus folder declares: an export with entries and records is a menu.
const menus = [];
for (const file of [...files.keys()].filter((name) => path.posix.dirname(name) === `${NAVIGATION}/menus` && !name.includes('.test.'))) {
  for (const value of Object.values(await loadAppModule(`/${file}`))) {
    if (value && typeof value === 'object' && Array.isArray(value.entries) && Array.isArray(value.records)) menus.push(value);
  }
}

const calls = generatedCalls(Object.keys(await loadAppModule(GENERATED_CALLS)));
const rows = inventory();
const pieces = new Map(rows.map((row) => [row.name, row.group]));
const sharedFolder = path.posix.dirname(rows[0].file);
const modules = modulesByKey(MODULES_TABLE.file, files.get(MODULES_TABLE.file), MODULES_TABLE.name);

const pages = Object.entries(PAGES).map(([key, row]) => {
  const loaded = (modules.get(key) ?? []).map((module) => ({ ...module, file: resolveImport(MODULES_TABLE.file, module.specifier, files) })).filter((module) => module.file !== null);
  return {
    key,
    path: row.path,
    guard: row.guard,
    title: displayString(row.title),
    menuTitle: row.menuTitle ? displayString(row.menuTitle) : undefined,
    titleWhen: row.titleWhen ? { fact: row.titleWhen.fact, title: displayString(row.titleWhen.title) } : undefined,
    headOwnedByPage: row.head === 'ownedByPage',
    description: row.description ? displayString(row.description) : undefined,
    purpose: row.purpose,
    modules: loaded.map((module) => `clients/poolmaster/${module.file}${module.names.length > 0 ? ` (${module.names.join(', ')})` : ''}`),
    uses: usesOfPage(loaded.map((module) => module.file), files, { sharedFolder, pieces, templateGroup: TEMPLATE_GROUP, apiFile: API_FILE, calls, componentsFolder: COMPONENTS_FOLDER }),
    menus: menus.flatMap((menu) => placesInMenu(menu, key).map((place) => `${displayString(menu.name)}: ${place}`)),
  };
});

console.log(pageInventoryText(word === '' ? pages : narrowPages(pages, word)));
