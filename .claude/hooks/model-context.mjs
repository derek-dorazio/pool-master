#!/usr/bin/env node
/**
 * PostToolUse hook: show what a Prisma model means where an agent is about to use it (#2823).
 *
 * The #2749 miss happened because a settled meaning lived where the agent working on the code was
 * not looking. The model's meanings now have two homes: one table or column in its `///` comment in
 * `packages/core-api/prisma/schema.prisma`, and concepts that span tables, plus product choices for
 * now, in `rules/domain-model-concepts.md` (`rules/workflow-rules.md` §0 governing rule 1). This hook
 * brings both to the agent at the moment it opens or edits code that reads or writes a model:
 *
 *   - each model the file uses through a Prisma delegate (`prisma.sportEvent.findMany`,
 *     `tx.contest.update`, `this.db.seasonSlot.create`): its model `///` block and every field's
 *     `///` lines;
 *   - the models those link to (relation fields): their "Definitive for" line;
 *   - the concepts doc's lines that name the model: its §2 vocabulary row and the smallest
 *     section about it (its heading or opening paragraph names it), never the whole file (about
 *     60 KB), cut at a paragraph, bullet, row or sentence end once past the cap.
 *
 * A model's full comments are shown once per session, so re-reading a file costs little; the
 * one-line "Definitive for" of a linked model is shown each time. The hook is a reminder,
 * not a gate: it always exits 0, and prints nothing for a file that uses no model.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA = 'packages/core-api/prisma/schema.prisma';
const CONCEPTS = 'rules/domain-model-concepts.md';
const CODE_FILE = /\.(ts|tsx|mts|mjs)$/;
const PRISMA_OPS = [
  'findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'create',
  'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany',
  'count', 'aggregate', 'groupBy',
];
const DELEGATE_CALL = new RegExp(`\\.([a-z][A-Za-z0-9]*)\\s*\\.\\s*(?:${PRISMA_OPS.join('|')})\\s*\\(`, 'g');
const MAX_MODELS = 3;
const MAX_LINKED = 8;
const MAX_FIELD_CHARS = 3200;
const MAX_CONCEPT_CHARS = 1800;
const MAX_TOTAL_CHARS = 16000;

/** Parses the schema into its models: the model `///` block, each field's `///` lines and its relations. */
export function parseSchema(schemaText) {
  const models = new Map();
  const lines = schemaText.split('\n');
  let pending = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const header = /^model (\w+) \{/.exec(line);
    if (header) {
      const model = { name: header[1], doc: pending, fields: [], relations: new Set() };
      pending = [];
      let fieldDoc = [];
      for (i += 1; i < lines.length && lines[i] !== '}'; i += 1) {
        const body = lines[i].trim();
        if (body.startsWith('///')) {
          fieldDoc.push(body);
          continue;
        }
        const field = /^(\w+)\s+(\w+)(\[\])?\??/.exec(body);
        if (field && !body.startsWith('@@')) {
          if (fieldDoc.length > 0) model.fields.push({ name: field[1], doc: fieldDoc });
          model.relations.add(field[2]);
        }
        fieldDoc = [];
      }
      models.set(model.name, model);
      continue;
    }
    if (line.startsWith('///')) pending.push(line);
    else if (line.trim() !== '') pending = [];
  }
  for (const model of models.values()) {
    model.relations = [...model.relations].filter((type) => type !== model.name && models.has(type));
  }
  return models;
}

/** The models a source file reads or writes through a Prisma delegate, most used first. */
export function modelsUsedBy(sourceText, models) {
  const byDelegate = new Map();
  for (const name of models.keys()) byDelegate.set(name[0].toLowerCase() + name.slice(1), name);
  const counts = new Map();
  for (const match of sourceText.matchAll(DELEGATE_CALL)) {
    const name = byDelegate.get(match[1]);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

/** Whether `text` names the model: in backticks, or as the whole word (a heading writes it plain). */
function names(text, modelName) {
  return text.includes(`\`${modelName}\``) || new RegExp(`\\b${modelName}\\b`).test(text);
}

/** A section's opening paragraph: its lines up to the first blank line or list item; none when it opens with a list. */
function leadOf(text) {
  const lead = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '' || /^\s*([-*]|\d+\.) /.test(line)) break;
    lead.push(line);
  }
  return lead.join('\n');
}

/**
 * `text` cut to at most `most` characters at the last boundary that ends within it and lies past
 * `from` (#2859): a paragraph, a bullet, a table row, or else a sentence end. Never mid-sentence or
 * mid-row while any boundary is in reach.
 */
function cutAtBoundary(text, most, from = 0) {
  const head = text.slice(0, most);
  const boundaries = [head.lastIndexOf('\n\n'), head.lastIndexOf('\n- '), head.lastIndexOf('\n|')];
  const block = Math.max(...boundaries);
  if (block > from) return head.slice(0, block).trimEnd();
  const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'));
  return (sentence > from ? head.slice(0, sentence + 1) : head).trimEnd();
}

/** The fewest characters of the chosen section kept when rows crowd it: its heading and opening (#2859). */
const MIN_SECTION_CHARS = 600;

/**
 * The concepts doc's text that names a model: every table row naming it in backticks, and the
 * `###` section (outside the vocabulary tables) that is about it, capped in length. A section is
 * about the model when its heading or first paragraph names it; the smallest such section is
 * shown, and only when none is does the smallest section that names it in passing stand in (#2859).
 * A text past the cap is cut at a paragraph, bullet or row boundary, else a sentence end, never
 * mid-sentence; the chosen section keeps its heading and opening, and rows give way first.
 */
export function conceptsFor(conceptsText, modelName) {
  const token = `\`${modelName}\``;
  const lines = conceptsText.split('\n');
  const rows = lines.filter((line) => line.startsWith('|') && line.includes(token));
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (/^#{2,3} /.test(line)) {
      current = { heading: line.replace(/^#+ /, ''), lines: [] };
      sections.push(current);
    } else if (current && !line.startsWith('|')) {
      current.lines.push(line);
    }
  }
  const naming = sections
    .map((section) => ({ ...section, text: section.lines.join('\n').trim() }))
    .filter((section) => section.text.includes(token) || names(section.heading, modelName));
  const isAbout = (section) => names(section.heading, modelName) || names(leadOf(section.text), modelName);
  const bySize = (a, b) => a.text.length - b.text.length;
  const chosen = [...naming.filter(isAbout).sort(bySize), ...naming.filter((section) => !isAbout(section)).sort(bySize)][0];
  const rowsText = rows.join('\n');
  const sectionText = chosen ? `*${chosen.heading}*:\n${chosen.text}` : '';
  const text = [rowsText, sectionText].filter((part) => part !== '').join('\n\n');
  if (text.length <= MAX_CONCEPT_CHARS) return text;
  const cutNote = `\n… (cut; read ${CONCEPTS} *${chosen?.heading ?? 'Vocabulary'}*)`;
  if (!chosen) return `${cutAtBoundary(rowsText, MAX_CONCEPT_CHARS)}${cutNote}`;
  // The chosen section keeps its heading and opening; rows give way from the end when they crowd it.
  const sectionShare = Math.min(sectionText.length, MIN_SECTION_CHARS);
  const keptRows = rowsText.length + 2 + sectionShare <= MAX_CONCEPT_CHARS || rowsText === ''
    ? rowsText
    : cutAtBoundary(rowsText, MAX_CONCEPT_CHARS - 2 - sectionShare);
  const room = MAX_CONCEPT_CHARS - (keptRows === '' ? 0 : keptRows.length + 2);
  const keptSection = sectionText.length <= room ? sectionText : cutAtBoundary(sectionText, room, chosen.heading.length + 4);
  return `${[keptRows, keptSection].filter((part) => part !== '').join('\n\n')}${cutNote}`;
}

/** The context shown for a file, leaving out models this session has already seen. */
export function contextFor({ sourceText, schemaText, conceptsText, seen = new Set() }) {
  const models = parseSchema(schemaText);
  const used = modelsUsedBy(sourceText, models).filter((name) => !seen.has(name)).slice(0, MAX_MODELS);
  if (used.length === 0) return { text: '', shown: [] };
  const out = [
    'What the models this file uses mean (their schema.prisma `///` comments, and the concepts doc).',
    `A Model question must quote these (${'rules/workflow-rules.md'} §1 *Name the kind of every question*).`,
  ];
  const linked = new Set();
  for (const name of used) {
    const model = models.get(name);
    out.push('', `## ${name}`, ...model.doc);
    let fieldText = model.fields.map((field) => `  ${field.name}: ${field.doc.map((line) => line.replace(/^\/\/\/\s?/, '')).join(' ')}`).join('\n');
    if (fieldText.length > MAX_FIELD_CHARS) fieldText = `${fieldText.slice(0, MAX_FIELD_CHARS)}\n  … (cut; read model ${name} in ${SCHEMA})`;
    if (fieldText) out.push(fieldText);
    const concepts = conceptsText ? conceptsFor(conceptsText, name) : '';
    if (concepts) out.push(`From ${CONCEPTS}:`, concepts);
    for (const relation of model.relations) if (!used.includes(relation)) linked.add(relation);
  }
  const linkedNames = [...linked].slice(0, MAX_LINKED);
  if (linkedNames.length > 0) {
    out.push('', '## Linked models');
    for (const name of linkedNames) out.push(`${name}: ${definitiveFor(models.get(name))}`);
  }
  let text = out.join('\n');
  if (text.length > MAX_TOTAL_CHARS) text = `${text.slice(0, MAX_TOTAL_CHARS)}\n… (cut; read the models in ${SCHEMA})`;
  return { text, shown: used };
}

/** A model's "Definitive for" line, or its first comment line when it has none. */
function definitiveFor(model) {
  const lines = model.doc.map((line) => line.replace(/^\/\/\/\s?/, ''));
  const at = lines.findIndex((line) => line.startsWith('Definitive for:'));
  return at >= 0 ? lines.slice(at).join(' ') : (lines[0] ?? '(no comment)');
}

function seenFile(sessionId) {
  return join(tmpdir(), `poolmaster-model-context-${String(sessionId ?? 'none').replace(/[^\w-]/g, '')}.json`);
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    return;
  }
  const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd();
  const filePath = input.tool_input?.file_path;
  if (!filePath || !CODE_FILE.test(filePath) || !existsSync(filePath)) return;
  const rel = relative(root, filePath);
  if (rel.startsWith('..') || rel.includes('node_modules') || rel.includes('/generated/')) return;
  const schemaPath = join(root, SCHEMA);
  if (!existsSync(schemaPath)) return;
  const conceptsPath = join(root, CONCEPTS);
  const store = seenFile(input.session_id);
  const seen = new Set(existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : []);
  const { text, shown } = contextFor({
    sourceText: readFileSync(filePath, 'utf8'),
    schemaText: readFileSync(schemaPath, 'utf8'),
    conceptsText: existsSync(conceptsPath) ? readFileSync(conceptsPath, 'utf8') : '',
    seen,
  });
  if (!text) return;
  writeFileSync(store, JSON.stringify([...seen, ...shown]));
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: input.hook_event_name ?? 'PostToolUse', additionalContext: text },
  }));
}

export function isRunAsHook(argvPath, moduleUrl) {
  if (!argvPath) return false;
  try {
    return realpathSync(argvPath) === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}

if (isRunAsHook(process.argv[1], import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`model-context hook skipped: ${error.message}\n`);
  }
}
