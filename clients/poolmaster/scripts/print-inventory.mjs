import { loadAppModule } from './load-app-module.mjs';

/**
 * `npm run gallery:inventory`: prints the component inventory as text, built from the same
 * entries as the gallery's first page (`.storybook/inventory.ts`). Where an agent planning,
 * building or reviewing a screen starts: every shared piece, its job, when to use it, and what to
 * use when it is the wrong one.
 *
 *   npm run gallery:inventory                 every piece
 *   npm run gallery:inventory -- composite    one kind: primitive or composite
 *   npm run gallery:inventory -- dialog       pieces whose name, job or guidance mention a word
 *   npm run gallery:inventory -- tasks        six real tasks, each as the pieces that draw it
 *
 * `--check` builds the inventory and prints only its count: `gallery:build` runs it first, so a
 * shared or product piece with no entry, or an entry pointing at nothing, stops the gallery building.
 */
const [filter = ''] = process.argv.slice(2);

const { compositions, inventory } = await loadAppModule('/.storybook/inventory-entries.ts');
const { compositionsText, inventoryText, narrowInventory } = await loadAppModule('/.storybook/inventory.ts');

const rows = inventory();
const tasks = compositions();
if (filter === '--check') {
  console.log(`The component inventory builds: ${rows.length} pieces, ${tasks.length} worked tasks.`);
} else if (filter === 'tasks') {
  console.log(compositionsText(tasks));
} else {
  const isKind = filter === 'primitive' || filter === 'composite';
  console.log(inventoryText(narrowInventory(rows, isKind ? filter : 'all', isKind ? '' : filter)));
}
