/**
 * Test data never hand-sets a computed column (rules/testing-rules.md §1B *Test data sets inputs,
 * never computed values*).
 *
 * A column whose schema doc says `Source: COMPUTED (...)` is written by the code that computes it.
 * A test that writes it by hand tests a world the code would never produce: in #2749 the test data
 * set each NFL playoff match's `SportEventRoundMatch.seedGroupId`, the conference the code derives
 * from the teams, so the tests agreed with a fixture instead of with the code, and the release
 * defect shipped. Test data sets the inputs and lets the real computation fill the column.
 *
 * The check reads every Prisma write in the test code (`tests/**`, the fixtures, builders and the
 * test-data loader's scripts): `<client>.<model>.create / createMany / createManyAndReturn / update /
 * updateMany / upsert`, its `data` (and an upsert's `create` and `update`), and one level of nested
 * relation `create` / `createMany`. A key naming a column whose sources include COMPUTED, or the
 * relation whose foreign key that column is, is a finding, unless the line before carries
 * `// poolmaster-allow-computed-write: <why the real computation cannot run here>`.
 *
 * The findings each file had when the check began are counted in
 * `scripts/computed-test-writes-baseline.json`, which only goes down.
 *
 * Usage: `node scripts/check-computed-test-writes.mjs` (`--update` lowers the baseline to the
 * counts found; `--write-baseline` at setup only).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import { walkFiles } from './rule-check-utils.mjs';
import { parseSchema, SCHEMA_FILE } from './check-schema-docs.mjs';

export const COMPUTED_BASELINE_FILE = 'scripts/computed-test-writes-baseline.json';
export const SCANNED_ROOTS = ['tests', 'packages/core-api/scripts/seed-golf'];
const WRITE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert']);
/** The comment word that excuses a finding; scripts/check-allow-markers.mjs reads it here. */
export const ALLOW_MARKER = 'poolmaster-allow-computed-write';
const MARKER = new RegExp(`//\\s*${ALLOW_MARKER}:\\s*\\S`);
const MARKER_WITHOUT_REASON = new RegExp(`//\\s*${ALLOW_MARKER}\\s*:?\\s*$`);
const SCANNED_EXTENSIONS = ['ts', 'tsx'];
const SKIPPED_FOLDERS = /(^|\/)(node_modules|dist|generated|coverage|test-results)\//;

/** Whether the check reads a file (a repository-relative path), so a marker there excuses something. */
export function readsMarkersIn(path) {
  return SCANNED_ROOTS.some((root) => path.startsWith(`${root}/`))
    && SCANNED_EXTENSIONS.includes(path.split('.').at(-1) ?? '')
    && !SKIPPED_FOLDERS.test(path);
}

const lowerFirst = (name) => name.charAt(0).toLowerCase() + name.slice(1);

/**
 * `Map<prisma delegate name, { computed: Set<field>, relations: Map<field, model delegate> }>` from
 * the schema: a field is computed when its `Source:` line names COMPUTED (alone or as one of its
 * sources: an ADMIN alternative is set through the admin path, not a fixture), and a
 * relation field counts as computed when its foreign key is.
 */
export function readComputedColumns(schemaText) {
  const models = new Map();
  for (const model of parseSchema(schemaText)) {
    const computed = new Set();
    const relations = new Map();
    for (const field of model.fields) {
      const source = field.doc.find((line) => line.startsWith('Source:'));
      if (source && /(^Source:|\|)\s*COMPUTED\b/.test(source)) {
        computed.add(field.name);
      }
      if (field.isRelation) relations.set(field.name, lowerFirst(field.type));
    }
    for (const field of model.fields) {
      const keys = /@relation\([^)]*fields:\s*\[([^\]]+)\]/.exec(field.definition);
      if (field.isRelation && keys && keys[1].split(',').map((key) => key.trim()).some((key) => computed.has(key))) {
        computed.add(field.name);
      }
    }
    models.set(lowerFirst(model.name), { computed, relations });
  }
  return models;
}

function propertyName(property) {
  if (!property.name) return null;
  if (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) return property.name.text;
  return null;
}

function objectLiterals(node) {
  if (!node) return [];
  if (ts.isObjectLiteralExpression(node)) return [node];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(objectLiterals);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return objectLiterals(node.expression);
  return [];
}

/** Findings in one source text: `[{ line, model, field, marked }]`. */
export function findComputedWrites(text, fileName, models) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = text.split('\n');
  const findings = [];
  const checkData = (modelName, data, depth) => {
    const model = models.get(modelName);
    if (!model) return;
    for (const literal of objectLiterals(data)) {
      for (const property of literal.properties) {
        const name = propertyName(property);
        if (!name) continue;
        if (model.computed.has(name)) {
          const line = source.getLineAndCharacterOfPosition(property.getStart(source)).line;
          const before = lines[line - 1] ?? '';
          findings.push({ line: line + 1, model: modelName, field: name, marked: MARKER.test(before), unreasoned: MARKER_WITHOUT_REASON.test(before) });
        }
        // One level of nested relation writes: `games: { create: [...] }`.
        const related = model.relations.get(name);
        if (related && depth === 0 && ts.isPropertyAssignment(property)) {
          for (const nested of objectLiterals(property.initializer)) {
            for (const inner of nested.properties) {
              const innerName = propertyName(inner);
              if (!ts.isPropertyAssignment(inner)) continue;
              if (innerName === 'create') checkData(related, inner.initializer, depth + 1);
              if (innerName === 'createMany') {
                for (const many of objectLiterals(inner.initializer)) {
                  const manyData = many.properties.find((p) => propertyName(p) === 'data');
                  if (manyData && ts.isPropertyAssignment(manyData)) checkData(related, manyData.initializer, depth + 1);
                }
              }
            }
          }
        }
      }
    }
  };
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      WRITE_OPERATIONS.has(node.expression.name.text) &&
      ts.isPropertyAccessExpression(node.expression.expression)
    ) {
      const modelName = node.expression.expression.name.text;
      for (const argument of objectLiterals(node.arguments[0])) {
        for (const property of argument.properties) {
          const name = propertyName(property);
          if ((name === 'data' || name === 'create' || name === 'update') && ts.isPropertyAssignment(property)) {
            checkData(modelName, property.initializer, 0);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function main(argv) {
  const models = readComputedColumns(readFileSync(SCHEMA_FILE, 'utf8'));
  const files = walkFiles(SCANNED_ROOTS, { extensions: SCANNED_EXTENSIONS });
  const counts = {};
  const unmarked = new Map();
  const unreasoned = [];
  for (const file of files) {
    const path = relative(process.cwd(), file);
    const findings = findComputedWrites(readFileSync(file, 'utf8'), path, models);
    for (const finding of findings) {
      if (finding.unreasoned) unreasoned.push(`${path}:${finding.line - 1}`);
      if (finding.marked) continue;
      counts[path] = (counts[path] ?? 0) + 1;
      if (!unmarked.has(path)) unmarked.set(path, []);
      unmarked.get(path).push(finding);
    }
  }
  const baseline = existsSync(COMPUTED_BASELINE_FILE) ? JSON.parse(readFileSync(COMPUTED_BASELINE_FILE, 'utf8')) : {};
  const comment = baseline.$comment ??
    'Hand-written computed columns each test file still has, by repo path. Read by scripts/check-computed-test-writes.mjs. Only goes down: set the inputs and let the code compute the column (rules/testing-rules.md §1B).';
  if (argv.includes('--write-baseline') || argv.includes('--update')) {
    const next = { $comment: comment };
    for (const [path, count] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) {
      next[path] = argv.includes('--update') ? Math.min(count, baseline[path] ?? 0) : count;
      if (next[path] === 0) delete next[path];
    }
    writeFileSync(COMPUTED_BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Wrote ${COMPUTED_BASELINE_FILE}.`);
    return 0;
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`Computed columns in test data: ${total} hand-written in ${Object.keys(counts).length} files.`);
  let failed = false;
  for (const [path, findings] of unmarked) {
    const allowed = baseline[path] ?? 0;
    if (findings.length <= allowed) continue;
    failed = true;
    console.error(`\n${path}: ${findings.length} hand-written computed columns, baseline allows ${allowed}:`);
    for (const finding of findings) console.error(`  line ${finding.line}: ${finding.model}.${finding.field}`);
  }
  for (const [path, allowed] of Object.entries(baseline)) {
    if (path.startsWith('$')) continue;
    if ((counts[path] ?? 0) < allowed) {
      failed = true;
      console.error(`\n${path}: baseline allows ${allowed} but the file has ${counts[path] ?? 0}; lower it (npm run rules:check:computed-test-writes -- --update).`);
    }
  }
  for (const where of unreasoned) {
    failed = true;
    console.error(`\n${where}: poolmaster-allow-computed-write needs a reason.`);
  }
  if (failed) {
    console.error(
      '\nSet the inputs and let the code compute the column; where the real computation cannot run, add ' +
        '"// poolmaster-allow-computed-write: <why>" on the line before (rules/testing-rules.md §1B).',
    );
  }
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
