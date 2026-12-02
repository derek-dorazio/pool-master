/**
 * Every model and field in the schema says what it is and where its value comes from, so a planner,
 * an implementer or a reviewer can find the definitive home of a fact by reading the schema rather
 * than by cloning, deriving or re-sourcing it (rules/domain-model-conventions-rules.md §9
 * *Every model and field says where its facts come from*).
 *
 * `packages/core-api/prisma/schema.prisma` is read model by model:
 *
 * - each model's `///` block (the comment lines directly above `model X {`) has a line starting
 *   `Definitive for:`;
 * - each scalar or enum field's `///` block has a source line,
 *   `Source: <SOURCE> (<detail>) | <SOURCE> (<detail>). Write: <WRITE>.`, every source from
 *   SOURCES and the write from WRITES. Relation fields are skipped (their foreign key carries the
 *   line), and so are the bookkeeping trio: `id` with `@id`, `createdAt` and `updatedAt`.
 *
 * A model still waiting for its comments is listed in `scripts/schema-docs-baseline.json` with
 * the number of lines it lacks. The check fails when a model lacks more than its entry (a new
 * model, or a new field, with no line) and when it lacks fewer (run `--update`, which only lowers).
 * `rules:check:baseline-ratchet` refuses a raised entry.
 *
 * It also fails a field whose definition changed against the base while its `///` block did not:
 * a changed type, optionality, default or relation is a changed fact, and its comment is re-read in
 * the same diff. The base is the one `check-baseline-ratchet.mjs` uses (`HEAD^1` in CI, the
 * merge-base with `origin/main` locally, `BASELINE_BASE_REF` over both).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveBaseRef } from './check-baseline-ratchet.mjs';

export const SCHEMA_FILE = 'packages/core-api/prisma/schema.prisma';
export const BASELINE_FILE = 'scripts/schema-docs-baseline.json';

/** Where a stored value comes from. The meaning of each is in the rule this file cites. */
export const SOURCES = ['FEED', 'MIGRATION', 'ADMIN', 'MEMBER', 'COPY', 'COMPUTED', 'SYSTEM', 'FK', 'UNKNOWN'];
/** How often it is written. */
export const WRITES = ['ONCE', 'SYNCED', 'UPDATED', 'UNKNOWN'];

const FIELD = /^\s+(\w+)\s+(\w+)(\?|\[\])?(.*)$/;

/** Each model with its doc lines and its fields, each field with its doc lines and its definition. */
export function parseSchema(schema) {
  const lines = schema.split('\n');
  const modelNames = new Set([...schema.matchAll(/^model (\w+) \{/gm)].map((match) => match[1]));
  const models = [];
  let model = null;
  let doc = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('///')) {
      doc.push(trimmed.replace(/^\/\/\/\s?/, ''));
      continue;
    }
    const opened = /^model (\w+) \{/.exec(line);
    if (opened) {
      model = { name: opened[1], doc, fields: [] };
      models.push(model);
      doc = [];
      continue;
    }
    if (model !== null && /^\}/.test(line)) {
      model = null;
      doc = [];
      continue;
    }
    const field = model !== null && !trimmed.startsWith('@@') && !trimmed.startsWith('//') ? FIELD.exec(line) : null;
    if (field) {
      const [, name, type, modifier = '', rest] = field;
      model.fields.push({
        name,
        type,
        doc,
        definition: `${type}${modifier} ${rest}`.replace(/\s+/g, ' ').trim(),
        isRelation: modelNames.has(type),
        isBookkeeping: (name === 'id' && rest.includes('@id')) || name === 'createdAt' || name === 'updatedAt',
      });
    }
    doc = [];
  }
  return models;
}

/** Splits `A (x | y) | B` on the top-level bars only. */
function splitSources(text) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth === 0 && text.startsWith(' | ', index)) {
      parts.push(current);
      current = '';
      index += 2;
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim());
}

/** The problem with a field's source line, or null when it is well formed. */
export function sourceLineProblem(doc) {
  const line = doc.find((text) => text.startsWith('Source:'));
  if (line === undefined) return 'has no `Source: … Write: ….` line';
  const at = line.lastIndexOf('. Write: ');
  if (at < 0) return `has a source line with no \`. Write: <${WRITES.join('|')}>.\`: ${line}`;
  const write = line.slice(at + '. Write: '.length).replace(/\.$/, '').trim();
  if (!WRITES.includes(write)) return `writes \`${write}\`, not one of ${WRITES.join(', ')}`;
  for (const part of splitSources(line.slice('Source:'.length, at).trim())) {
    const word = /^([A-Z]+)\b/.exec(part)?.[1];
    if (!SOURCES.includes(word)) return `names source \`${part}\`, which does not start with one of ${SOURCES.join(', ')}`;
  }
  return null;
}

/** Every missing or malformed line, as `{ model, field?, problem }`. */
export function findProblems(models) {
  const problems = [];
  for (const model of models) {
    if (!model.doc.some((text) => /^Definitive for: \S/.test(text))) {
      problems.push({ model: model.name, problem: 'has no `Definitive for:` line' });
    }
    for (const field of model.fields) {
      if (field.isRelation || field.isBookkeeping) continue;
      const problem = sourceLineProblem(field.doc);
      if (problem) problems.push({ model: model.name, field: field.name, problem });
    }
  }
  return problems;
}

/** Missing lines per model, the shape of the baseline. */
export function countPerModel(problems) {
  const counts = {};
  for (const { model } of problems) counts[model] = (counts[model] ?? 0) + 1;
  return counts;
}

/** Models over their entry (a new gap) and models under it (the baseline needs `--update`). */
export function compareWithBaseline(counts, listed) {
  const over = [];
  const under = [];
  for (const name of new Set([...Object.keys(counts), ...Object.keys(listed)])) {
    const now = counts[name] ?? 0;
    const allowed = listed[name] ?? 0;
    if (now > allowed) over.push({ name, now, allowed });
    if (now < allowed) under.push({ name, now, allowed });
  }
  return { over, under };
}

/** Fields present at both refs whose definition changed while their `///` block did not. */
export function findStaleComments(baseModels, headModels) {
  const base = new Map(baseModels.flatMap((model) => model.fields.map((field) => [`${model.name}.${field.name}`, field])));
  const stale = [];
  for (const model of headModels) {
    for (const field of model.fields) {
      const was = base.get(`${model.name}.${field.name}`);
      if (!was || field.isRelation) continue;
      if (was.definition !== field.definition && was.doc.join('\n') === field.doc.join('\n')) {
        stale.push({ key: `${model.name}.${field.name}`, was: was.definition, now: field.definition });
      }
    }
  }
  return stale;
}

function readBaseline(path) {
  return Object.fromEntries(Object.entries(JSON.parse(readFileSync(path, 'utf8'))).filter(([key]) => !key.startsWith('$')));
}

function schemaAt(ref) {
  const result = spawnSync('git', ['show', `${ref}:${SCHEMA_FILE}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  const headModels = parseSchema(readFileSync(join(repoRoot, SCHEMA_FILE), 'utf8'));
  const problems = findProblems(headModels);
  const counts = countPerModel(problems);
  const baselinePath = join(repoRoot, BASELINE_FILE);

  if (process.argv.includes('--update')) {
    const text = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const lowered = Object.fromEntries(Object.entries(text).filter(([key]) => key.startsWith('$')));
    for (const [name, allowed] of Object.entries(readBaseline(baselinePath))) {
      const now = Math.min(allowed, counts[name] ?? 0);
      if (now > 0) lowered[name] = now;
    }
    writeFileSync(baselinePath, `${JSON.stringify(lowered, null, 2)}\n`);
    console.log(`${BASELINE_FILE} lowered to what the schema lacks now.`);
    return;
  }

  let failed = false;
  const { over, under } = compareWithBaseline(counts, readBaseline(baselinePath));
  for (const { name, now, allowed } of over) {
    failed = true;
    console.error(`${name} lacks ${now} model or field comment line(s); ${BASELINE_FILE} allows ${allowed}:`);
    for (const problem of problems.filter((entry) => entry.model === name)) {
      console.error(`  ${problem.field ? `${name}.${problem.field}` : name} ${problem.problem}`);
    }
  }
  for (const { name, now, allowed } of under) {
    failed = true;
    console.error(`${name} now lacks ${now} line(s), below its entry of ${allowed}: run \`node scripts/check-schema-docs.mjs --update\` and commit the lowered baseline.`);
  }

  const ref = resolveBaseRef();
  const baseSchema = ref ? schemaAt(ref) : null;
  if (baseSchema === null) {
    failed = true;
    console.error(`Could not read ${SCHEMA_FILE} at the base (${ref ?? 'no merge-base with origin/main'}). In CI the job needs \`fetch-depth: 2\`; locally, fetch origin/main.`);
  } else {
    for (const { key, was, now } of findStaleComments(parseSchema(baseSchema), headModels)) {
      failed = true;
      console.error(`${key} changed (\`${was}\` → \`${now}\`) but its /// comment did not: re-read its meaning, Source and Write, and update them in this diff.`);
    }
  }

  if (failed) {
    console.error('See rules/domain-model-conventions-rules.md §9 *Every model and field says where its facts come from*.');
    process.exit(1);
  }
  const unknown = headModels.flatMap((model) => model.fields.filter((field) => field.doc.some((text) => /^Source:.*\bUNKNOWN\b/.test(text))).map((field) => `${model.name}.${field.name}`));
  const waiting = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`Schema comments: ${headModels.length} models read, ${waiting} line(s) still waiting in ${BASELINE_FILE}, ${unknown.length} field(s) marked UNKNOWN.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
