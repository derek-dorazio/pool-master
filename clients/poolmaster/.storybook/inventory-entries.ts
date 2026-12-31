import { COMPOSITIONS } from './compositions';
import { buildCompositions, buildInventory, type CompositionRow, type InventoryRow, type StoryModule } from './inventory';

/**
 * Every gallery story file, read the way Vite reads them, so the gallery page and the text
 * command (`scripts/print-inventory.mjs`) build the inventory from the same files.
 */
const storyModules = import.meta.glob<StoryModule>('../src/**/*.stories.tsx', { eager: true });

/** Built once per load. Throws, and so stops the gallery build and the command, when an entry is missing or wrong. */
export function inventory(): InventoryRow[] {
  return buildInventory(storyModules);
}

/** The worked tasks, checked against the same entries. */
export function compositions(): CompositionRow[] {
  return buildCompositions(COMPOSITIONS, storyModules);
}
