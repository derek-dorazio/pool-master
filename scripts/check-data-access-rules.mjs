/**
 * Every data-access rule names what holds it (rules/data-access-rules.md §1 *The rules and their checks*).
 *
 * Every data-access defect of the 12-09 repository scan broke a rule written in prose that no
 * check held. The rules page lists each decision once, beside where it is stated and what fails
 * when it is broken. This check keeps that page honest, the way `rules:check:skill-references`
 * keeps skills from pointing at things that disappear:
 *
 *   - each row's **Check** cell names at least one check: a script or test file that exists, a
 *     `poolmaster/<rule>` ESLint rule registered in `eslint-rules/index.mjs`, an `npm run <script>`
 *     that `package.json` has, `Review holds it, because <reason>`, or `Pending: #<issue> <what>`;
 *   - every file, lint rule and npm script it names exists, so a renamed check fails here;
 *   - each row's **Stated in** citation resolves: the rules file exists, its `## N.` section
 *     exists when a `§N` is given, and the section name is a heading or a bold paragraph lead
 *     inside it.
 *
 * Pending rows are listed, not failed: a ticket is building their check.
 *
 * Usage: `node scripts/check-data-access-rules.mjs`
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repoRoot = new URL('..', import.meta.url).pathname;
export const RULES_PAGE = 'rules/data-access-rules.md';

/** The table rows of the page: every `| a | b | c |` line but a header or a separator. */
export function parseRows(text) {
  const rows = [];
  text.split('\n').forEach((line, index) => {
    if (!/^\|.*\|\s*$/.test(line)) return;
    const cells = line.trim().slice(1, -1).split('|').map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) return;
    if (cells[0] === 'Rule') return;
    rows.push({ line: index + 1, cells, rule: cells[0], statedIn: cells[1] ?? '', check: cells[2] ?? '' });
  });
  return rows;
}

/** `rules/<file>.md §N *Name*` (the § part optional), or null when the cell is not one. */
export function parseCitation(cell) {
  const match = /`(rules\/[\w-]+\.md)`\s*(?:§(\d+[A-Z]?)\s*)?\*([^*]+)\*/.exec(cell);
  return match ? { file: match[1], section: match[2] ?? null, name: match[3].trim() } : null;
}

/** The lines of section `§N` (from its `## N.` heading to the next `## `), or the whole file. */
export function sectionLines(text, section) {
  const lines = text.split('\n');
  if (section === null) return lines;
  const start = lines.findIndex((line) => new RegExp(`^## ${section.replace('.', '\\.')}\\.\\s`).test(line));
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  return lines.slice(start, end === -1 ? undefined : end);
}

/** Whether `name` is a heading (numbering left out) or a bold lead (`**name`) in the lines. */
export function namesSection(lines, name) {
  return lines.some((line) => {
    const heading = /^#{2,4}\s+(?:\d+[A-Z]?\.\s+)?(.+?)\s*$/.exec(line);
    return (heading && heading[1] === name) || line.includes(`**${name}`);
  });
}

/** What is wrong with a Stated-in cell, or null. */
export function citationProblem(cell, { readFile }) {
  const citation = parseCitation(cell);
  if (!citation) return 'Stated in is not a `rules/<file>.md` §N *Section Name* citation';
  const text = readFile(citation.file);
  if (text === null) return `${citation.file} does not exist`;
  const lines = sectionLines(text, citation.section);
  if (lines === null) return `${citation.file} has no section §${citation.section}`;
  if (!namesSection(lines, citation.name)) {
    return `${citation.file}${citation.section ? ` §${citation.section}` : ''} has no heading or bold paragraph "${citation.name}"`;
  }
  return null;
}

const PATH_ROOTS = /^(?:scripts|tests|eslint-rules|packages|clients)\//;

/**
 * What a Check cell names: the checks it names, the pending tickets, and problems (a named file,
 * lint rule or npm script that does not exist, or no check at all).
 */
export function readCheckCell(cell, { pathExists, lintRules, npmScripts }) {
  const checks = [];
  const problems = [];
  for (const [, token] of cell.matchAll(/`([^`]+)`/g)) {
    const npm = /^npm run ([\w:-]+)$/.exec(token);
    const lint = /^poolmaster\/([\w-]+)$/.exec(token);
    if (npm) {
      if (npmScripts.has(npm[1])) checks.push(token);
      else problems.push(`npm script "${npm[1]}" is not in package.json`);
    } else if (lint) {
      if (lintRules.has(lint[1])) checks.push(token);
      else problems.push(`ESLint rule ${token} is not registered in eslint-rules/index.mjs`);
    } else if (PATH_ROOTS.test(token) && /\.\w+$/.test(token)) {
      if (pathExists(token)) checks.push(token);
      else problems.push(`${token} does not exist`);
    }
  }
  const review = /Review holds it, because (\S+(?:\s+\S+){2,})/.exec(cell);
  if (/Review holds it/.test(cell) && !review) problems.push('"Review holds it" gives no reason ("because …")');
  if (review) checks.push('review');
  const pending = [...cell.matchAll(/Pending: #(\d+)\b\s*([^;|]*)/g)].map((match) => ({ issue: Number(match[1]), what: match[2].trim() }));
  if (/Pending:/.test(cell) && pending.length === 0) problems.push('"Pending:" names no issue (#N)');
  if (checks.length === 0 && pending.length === 0 && problems.length === 0) {
    problems.push('names no check: a script or test file, a poolmaster/ lint rule, an npm script, "Review holds it, because …" or "Pending: #N …"');
  }
  return { checks, pending, problems };
}

/** The findings and pending rows of the page's text. */
export function checkPage(text, context) {
  const rows = parseRows(text);
  const findings = [];
  const pending = [];
  if (rows.length === 0) findings.push({ line: 1, message: 'the page has no rule rows' });
  for (const row of rows) {
    if (row.cells.length !== 3) {
      findings.push({ line: row.line, message: `a row has ${row.cells.length} cells; it needs Rule | Stated in | Check` });
      continue;
    }
    const citation = citationProblem(row.statedIn, context);
    if (citation) findings.push({ line: row.line, message: citation });
    const cell = readCheckCell(row.check, context);
    for (const problem of cell.problems) findings.push({ line: row.line, message: problem });
    for (const item of cell.pending) pending.push({ line: row.line, rule: row.rule, ...item });
  }
  return { findings, pending };
}

/** The real repo: files, registered lint rules and npm scripts. */
export function repoContext(root = repoRoot) {
  const readFile = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null);
  const lintIndex = readFile('eslint-rules/index.mjs') ?? '';
  const lintRules = new Set([...lintIndex.matchAll(/^\s*'([\w-]+)':\s*\w+,?\s*$/gm)].map((match) => match[1]));
  const npmScripts = new Set(Object.keys(JSON.parse(readFile('package.json')).scripts ?? {}));
  return { readFile, pathExists: (path) => existsSync(join(root, path)), lintRules, npmScripts };
}

function main() {
  const context = repoContext();
  const text = context.readFile(RULES_PAGE);
  if (text === null) {
    console.error(`${RULES_PAGE} does not exist.`);
    process.exitCode = 1;
    return;
  }
  const { findings, pending } = checkPage(text, context);
  for (const item of pending) console.log(`Pending (#${item.issue}): ${item.rule}${item.what ? ` — ${item.what}` : ''}`);
  if (findings.length > 0) {
    console.error(`\n${RULES_PAGE}: FAIL - ${findings.length} finding(s).`);
    for (const finding of findings) console.error(`- ${RULES_PAGE}:${finding.line}: ${finding.message}`);
    console.error('\nEvery data-access rule names what holds it: rules/data-access-rules.md §1 *The rules and their checks*.');
    process.exitCode = 1;
    return;
  }
  console.log(`${RULES_PAGE}: every rule names its check (${pending.length} pending).`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
