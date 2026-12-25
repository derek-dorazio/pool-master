/**
 * #2825 — the tables whose rows are bounded by design, as the model says it: a model whose `///`
 * block (the comment lines above `model X {`) has a line starting `Bounded:` holds a number of
 * rows that does not grow with customers or with Seasons (definition rows a migration writes, a
 * root admin's profiles, one row a calendar year). The index check lets a whole read of such a
 * table through, and the plan database leaves it at the rows its migrations wrote.
 *
 * The bound is a fact about the table, so it lives on its model, where a reviewer reads it beside
 * the model's other facts, and nowhere else: there is no list of tables to keep in step.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA_FILE = join(__dirname, '../../packages/core-api/prisma/schema.prisma');

/** The table names of the models whose `///` block has a `Bounded:` line, read from `schema`. */
export function boundedTablesOf(schema: string): Set<string> {
  const tables = new Set<string>();
  let doc: string[] = [];
  let model: { bounded: boolean; table: string | null } | null = null;
  for (const line of schema.split('\n')) {
    const trimmed = line.trim();
    if (model === null) {
      // A blank line keeps the block, as `check-schema-docs` reads it.
      if (trimmed === '') continue;
      if (trimmed.startsWith('///')) {
        doc.push(trimmed.replace(/^\/\/\/\s?/, ''));
        continue;
      }
      const opened = /^model (\w+) \{/.exec(line);
      model = opened ? { bounded: doc.some((text) => text.startsWith('Bounded:')), table: opened[1] } : null;
      doc = [];
      continue;
    }
    const mapped = /^@@map\("([^"]+)"\)/.exec(trimmed);
    if (mapped) model.table = mapped[1];
    if (line.startsWith('}')) {
      if (model.bounded && model.table !== null) tables.add(model.table);
      model = null;
    }
  }
  return tables;
}

/** The schema's text, read once: its `Bounded:` lines, so a change to one changes the plan database's key. */
export const SCHEMA_TEXT = readFileSync(SCHEMA_FILE, 'utf8');

/** The tables the model declares bounded, plus Prisma's migration ledger, which is no model. */
export const BOUNDED_TABLES: ReadonlySet<string> = new Set(['_prisma_migrations', ...boundedTablesOf(SCHEMA_TEXT)]);
