/**
 * The provider switch's table list against the schema (#2032): every model with a Provider key is
 * re-mapped or set aside with a reason, and each re-mapped table's class matches the `Source:` tag
 * on its key column, so a new table or a changed tag can't drift past the re-map.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PROVIDER_REMAP_TABLES,
  PROVIDER_TABLES_NOT_REMAPPED,
  ProviderRemapClass,
} from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-tables';

const schema = readFileSync(join(__dirname, '../../../packages/core-api/prisma/schema.prisma'), 'utf8');

/** Each model's fields, each with the `Source:` tag of the doc comment above it. */
function modelsOf(text: string): Map<string, Map<string, string>> {
  const models = new Map<string, Map<string, string>>();
  for (const match of text.matchAll(/\nmodel (\w+) \{([\s\S]*?)\n\}/g)) {
    const fields = new Map<string, string>();
    let source: string | null = null;
    for (const line of match[2].split('\n')) {
      const tag = /^\s*\/\/\/.*Source: (\w+(?: \(\w+\))?)/.exec(line);
      if (tag !== null) { source = tag[1]; continue; }
      const field = /^\s+(\w+)\s+\S/.exec(line);
      if (field !== null && !line.trim().startsWith('//')) {
        if (source !== null) fields.set(field[1], source);
        source = null;
      }
    }
    models.set(match[1], fields);
  }
  return models;
}

const models = modelsOf(schema);
const CLASS_OF_TAG: Record<string, ProviderRemapClass> = { MIGRATION: ProviderRemapClass.DATA, FEED: ProviderRemapClass.FED, ADMIN: ProviderRemapClass.ADMIN_CONFIRMED };

describe('PROVIDER_REMAP_TABLES', () => {
  it('names every model keyed to a Provider or a provider league mapping, re-mapped or set aside with a reason, and no other', () => {
    const keyed = [...models].filter(([, fields]) => [...fields.values()].some((source) => source === 'FK (Provider)' || source === 'FK (SportLeagueProviderMapping)' || source === 'FK (ProviderLeague)'))
      .map(([name]) => name);
    const listed = [...PROVIDER_REMAP_TABLES.map((table) => table.model), ...PROVIDER_TABLES_NOT_REMAPPED.map((table) => table.model)];
    expect([...listed].sort()).toEqual([...keyed].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('classes each table by the Source tag on its provider-key column: migration as data, feed as fed, admin as admin-confirmed', () => {
    for (const table of PROVIDER_REMAP_TABLES) {
      const tag = models.get(table.model)?.get(table.keyColumn);
      const expected = tag === 'FK (ProviderLeague)' ? ProviderRemapClass.DATA : CLASS_OF_TAG[tag ?? ''];
      expect([table.model, table.remapClass]).toEqual([table.model, expected]);
    }
  });
});
