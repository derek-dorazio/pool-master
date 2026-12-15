/**
 * Retired names only ever lose uses (rules/review-triggers.md §10 *Reviewing against the ticket:
 * omissions and leftovers*).
 *
 * A plan that moves a fact into the model retires the code that held it: a registry field, a
 * constant table, a helper that works the fact out again. Until the slice that owns the removal
 * lands, the old name stays, and every new reader of it is one more site that slice has to find.
 * `scripts/retired-names.json` lists each retired name with its epic and the ticket that removes
 * it (`$owners`, "epic #E: #T: <its model home>") and how many times production source uses it
 * today. This check counts each name
 * again and fails both ways:
 *
 * - more uses than the baseline: new code reached for a retired name. Read the fact from its
 *   model home instead (the owner ticket names it).
 * - fewer: a slice removed some uses, so the entry comes down in the same PR. `--update` only
 *   ever lowers entries; it never adds, raises or drops one. A name at 0 stays listed with its
 *   owner, as a guard: any use of it coming back fails the check.
 *
 * The guard lasts as long as its epic. When the epic closes, `--close-epic E` removes its entries
 * and their owners, and refuses while any of them still has a use, or while `schema.prisma` or the
 * concepts doc still holds a "Used to mean …; now … (#E)" line: a name must be gone from
 * production source, and an old meaning from the docs, before its epic can close (rules/workflow-rules.md §1 *When an epic closes*).
 *
 * A name is added to the file, with its owner, when a plan or a code pass retires it, and the new
 * entry is declared in `scripts/baseline-raises.json` (reason "retired by #N"):
 * `rules:check:baseline-ratchet` refuses a raised or new count otherwise. Counts are whole-word
 * matches in production source, tracked or untracked (ignored files excepted); tests, generated
 * clients and migrations are not counted.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BASELINE_FILE = 'scripts/retired-names.json';

/** The production source a retired name is counted in. */
export const COUNTED_PATHS = ['packages/core-api/src', 'packages/shared', 'packages/contract', 'clients/poolmaster/src'];

const NOT_COUNTED = /(^packages\/contract\/generated\/)|(\.(test|spec)\.tsx?$)|((^|\/)(__tests__|test)\/)/;

/** Whether a tracked file counts: production source, not a test or a generated client. */
export function isCountedSource(path) {
  return COUNTED_PATHS.some((root) => path.startsWith(`${root}/`)) && /\.(ts|tsx|mjs)$/.test(path) && !NOT_COUNTED.test(path);
}

/** How many whole-word uses of `name` a text holds. */
export function countUses(text, name) {
  const escaped = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const pattern = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'g');
  return text.match(pattern)?.length ?? 0;
}

/** The baseline's counts and owners, with `$` keys (comment, owners) kept apart from the counts. */
export function readBaseline(text) {
  const parsed = JSON.parse(text);
  const counts = Object.fromEntries(Object.entries(parsed).filter(([key]) => !key.startsWith('$')));
  return { parsed, counts, owners: parsed.$owners ?? {} };
}

/** An owner names its epic first: "epic #1917: #2006 (9): slot definition name". */
const OWNER_FORMAT = /^epic #(\d+): #\d+/;

/** The epic an owner entry names, or undefined when it names none. */
export function epicOf(owner) {
  return typeof owner === 'string' ? OWNER_FORMAT.exec(owner)?.[1] : undefined;
}

/**
 * The baseline once an epic closes: its names and their owners removed. Names still in use are
 * returned as `inUse` and nothing is removed, because a closing epic leaves no reader of a name
 * it retired.
 */
export function closeEpic(epic, counts, baseline, owners) {
  const names = Object.keys(baseline).filter((name) => epicOf(owners[name]) === String(epic));
  const inUse = names.filter((name) => (counts[name] ?? 0) > 0).map((name) => ({ name, count: counts[name] }));
  if (inUse.length > 0) return { removed: [], inUse, baseline, owners };
  const keep = (entries) => Object.fromEntries(Object.entries(entries).filter(([name]) => !names.includes(name)));
  return { removed: names, inUse, baseline: keep(baseline), owners: keep(owners) };
}

/** Where a changed meaning keeps its "Used to mean …; now … (#E)" line. */
export const MEANING_FILES = ['packages/core-api/prisma/schema.prisma', 'rules/domain-model-concepts.md'];

/** "Used to mean", even wrapped across lines or `///` comment lines. */
const MEANING_LINE = /Used\s+(?:\/\/\/\s*)?to\s+(?:\/\/\/\s*)?mean\b[\s\S]{0,800}?\(#(\d+)\)/g;

/** The line numbers of each "Used to mean …; now … (#E)" line in a text that names the epic. */
export function meaningLinesOf(text, epic) {
  return [...text.matchAll(MEANING_LINE)]
    .filter((match) => match[1] === String(epic))
    .map((match) => text.slice(0, match.index).split('\n').length);
}

/** Names whose count is above the baseline, below it, or listed without an owner that names its epic. */
export function compareWithBaseline(counts, baseline, owners) {
  const over = [];
  const under = [];
  const unowned = [];
  for (const [name, allowed] of Object.entries(baseline)) {
    const count = counts[name] ?? 0;
    if (count > allowed) over.push({ name, count, allowed });
    else if (count < allowed) under.push({ name, count, allowed });
    if (epicOf(owners[name]) === undefined) unowned.push(name);
  }
  return { over, under, unowned };
}

/** The baseline after cleanups: each entry lowered to its count. An entry at 0 stays, guarding the name. */
export function ratchetBaseline(counts, baseline) {
  return Object.fromEntries(Object.entries(baseline).map(([name, allowed]) => [name, Math.min(counts[name] ?? 0, allowed)]));
}

function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', ...COUNTED_PATHS], { cwd: repoRoot, encoding: 'utf8' });
  if (listed.status !== 0) {
    console.error(listed.stderr);
    process.exit(1);
  }
  const { parsed, counts: baseline, owners } = readBaseline(readFileSync(join(repoRoot, BASELINE_FILE), 'utf8'));
  const texts = listed.stdout
    .split('\n')
    .filter((path) => path && isCountedSource(path))
    .map((path) => readFileSync(join(repoRoot, path), 'utf8'));
  const counts = Object.fromEntries(
    Object.keys(baseline).map((name) => [name, texts.reduce((sum, text) => sum + countUses(text, name), 0)]),
  );

  const closeAt = process.argv.indexOf('--close-epic');
  if (closeAt !== -1) {
    const epic = (process.argv[closeAt + 1] ?? '').replace(/^#/, '');
    if (!/^\d+$/.test(epic)) {
      console.error('Name the epic: --close-epic 1917.');
      process.exit(1);
    }
    const closed = closeEpic(epic, counts, baseline, owners);
    for (const { name, count } of closed.inUse) {
      console.error(`${name} is still used ${count} times. Epic #${epic} retired it, so remove every use before the epic closes.`);
    }
    const meanings = MEANING_FILES.flatMap((file) =>
      meaningLinesOf(readFileSync(join(repoRoot, file), 'utf8'), epic).map((line) => `${file}:${line}`));
    for (const where of meanings) {
      console.error(`${where}: a "Used to mean …; now … (#${epic})" line. Delete it in the PR that closes the epic.`);
    }
    if (closed.inUse.length > 0 || meanings.length > 0) process.exit(1);
    const next = { $comment: parsed.$comment, $owners: closed.owners, ...closed.baseline };
    writeFileSync(join(repoRoot, BASELINE_FILE), `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Epic #${epic} closed: removed ${closed.removed.length} retired names from ${BASELINE_FILE}.`);
    return;
  }

  let current = baseline;
  if (process.argv.includes('--update')) {
    current = ratchetBaseline(counts, baseline);
    const keptOwners = Object.fromEntries(Object.entries(owners).filter(([name]) => name in current));
    const next = { $comment: parsed.$comment, $owners: keptOwners, ...current };
    writeFileSync(join(repoRoot, BASELINE_FILE), `${JSON.stringify(next, null, 2)}\n`);
    console.log(`Lowered ${BASELINE_FILE}: ${Object.keys(current).length} names.`);
  }

  const { over, under, unowned } = compareWithBaseline(counts, current, owners);
  for (const { name, count, allowed } of over) {
    console.error(`${name} is used ${count} times in production source (baseline ${allowed}). It is retired: read the fact from its model home, named on ${owners[name] ?? 'its owner ticket'} (rules/review-triggers.md §10).`);
  }
  for (const { name, count, allowed } of under) {
    console.error(`${name} is now used ${count} times (baseline ${allowed}). Lower its entry: run node scripts/check-retired-names.mjs --update.`);
  }
  for (const name of unowned) {
    console.error(`${name} in ${BASELINE_FILE} has no owner under $owners that names its epic ("epic #E: #T: <its model home>").`);
  }
  if (over.length > 0 || under.length > 0 || unowned.length > 0) process.exit(1);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`Retired names match the baseline: ${Object.keys(counts).length} names, ${total} uses left.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
