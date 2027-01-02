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
 * WHERE A NAME IS LISTED. A plan or a code pass that retires a name lists it in its ticket's own
 * file, `scripts/retired-names/<ticket number>.json`, in the same shape as the old single file:
 * `$owners` with the name's "epic #E: #T: <its model home>" line, and the name with `null` for its
 * count. `--update` measures the count and writes it; it is never typed. Every owner line in a
 * ticket's file names that ticket, so two PRs of one ticket meet in one file and two tickets never
 * do, which is the point: the single file was edited by almost every open PR and conflicted
 * between them. A name new to the whole set, listed in a ticket's file, needs no entry in
 * `scripts/baseline-raises.json`: the file in the diff is what the reviewer sees
 * (`check-baseline-ratchet.mjs`). After that its count only goes down.
 *
 * `scripts/retired-names.json`, the old single file, is still read beside the folder and takes no
 * new names. Its entries leave as their epics close; when it is empty, it and the code that reads
 * it are deleted. A name listed in two files is an error.
 *
 * Counts are whole-word matches in production source, tracked or untracked (ignored files
 * excepted); tests, generated clients and migrations are not counted.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BASELINE_FILE = 'scripts/retired-names.json';

/** The folder of one file per ticket, read beside `BASELINE_FILE`. */
export const BASELINE_FOLDER = 'scripts/retired-names';

/** A ticket's file is named for its ticket number alone. */
const TICKET_FILE = /^(\d+)\.json$/;

/** The ticket a file in the folder is for, or undefined when its name is not `<ticket number>.json`. */
export function ticketOfFile(file) {
  return TICKET_FILE.exec(file.slice(BASELINE_FOLDER.length + 1))?.[1];
}

/** The ticket an owner line names after its epic: "epic #E: #T: ...". */
export function ticketOf(owner) {
  return typeof owner === 'string' ? /^epic #\d+: #(\d+)/.exec(owner)?.[1] : undefined;
}

/**
 * Every listed file read as one set: the counts and owners together, which file holds each name,
 * and what is wrong with how they are listed (a name in two files, a file in the folder not named
 * for a ticket, an owner line in a ticket's file that names another ticket, a count that is not a
 * whole number or null). `files` is
 * `[{ file, text }]`, the old single file and each file of the folder.
 */
export function readBaselines(files) {
  const counts = {};
  const owners = {};
  const fileOf = {};
  const problems = [];
  const parsedByFile = {};
  for (const { file, text } of files) {
    const { parsed, counts: own, owners: ownOwners } = readBaseline(text);
    parsedByFile[file] = parsed;
    const ticket = file === BASELINE_FILE ? undefined : ticketOfFile(file);
    if (file !== BASELINE_FILE && ticket === undefined) {
      problems.push(`${file} is not named for a ticket: a file in ${BASELINE_FOLDER}/ is <ticket number>.json.`);
    }
    for (const [name, count] of Object.entries(own)) {
      if (name in fileOf) problems.push(`${name} is listed in ${fileOf[name]} and in ${file}. A retired name is listed once.`);
      else fileOf[name] = file;
      if (count !== null && !(Number.isInteger(count) && count >= 0)) {
        problems.push(`${name} in ${file} has ${JSON.stringify(count)} for its count. A count is a whole number of 0 or more, or null until --update measures it.`);
      }
      counts[name] = count;
      owners[name] = ownOwners[name];
      if (ticket !== undefined && ticketOf(ownOwners[name]) !== ticket) {
        problems.push(`${name} in ${file} is not owned by ticket #${ticket}: every owner line there reads "epic #E: #${ticket}: <its model home>".`);
      }
    }
  }
  return { counts, owners, fileOf, problems, parsedByFile };
}

/**
 * One listed file's text from the whole set's counts and owners: its own names only, `$` keys
 * first, and every line in the order the file already has, so a rewrite changes only the lines
 * that changed.
 */
export function fileText(file, parsed, counts, owners, fileOf) {
  const kept = (name) => name in counts && fileOf[name] === file;
  const next = {
    ...(parsed.$comment === undefined ? {} : { $comment: parsed.$comment }),
    $owners: Object.fromEntries(Object.keys(parsed.$owners ?? {}).filter(kept).map((name) => [name, owners[name]])),
    ...Object.fromEntries(Object.keys(parsed).filter((name) => !name.startsWith('$') && kept(name)).map((name) => [name, counts[name]])),
  };
  return `${JSON.stringify(next, null, 2)}\n`;
}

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

/**
 * The baseline after cleanups: each entry lowered to its count. An entry at 0 stays, guarding the
 * name. A name listed with no count yet (`null`, a name its ticket has just retired) takes the
 * count measured now, which is the only way a count is ever first written.
 */
export function ratchetBaseline(counts, baseline) {
  return Object.fromEntries(Object.entries(baseline).map(([name, allowed]) => [name, allowed === null ? counts[name] ?? 0 : Math.min(counts[name] ?? 0, allowed)]));
}

/** Names listed with no count yet: `--update` measures and writes them. */
export function uncounted(baseline) {
  return Object.keys(baseline).filter((name) => baseline[name] === null);
}

function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', ...COUNTED_PATHS], { cwd: repoRoot, encoding: 'utf8' });
  if (listed.status !== 0) {
    console.error(listed.stderr);
    process.exit(1);
  }
  const folder = join(repoRoot, BASELINE_FOLDER);
  const listedFiles = [BASELINE_FILE, ...(existsSync(folder) ? readdirSync(folder).sort().map((name) => `${BASELINE_FOLDER}/${name}`) : [])]
    .filter((file) => existsSync(join(repoRoot, file)));
  const { counts: baseline, owners, fileOf, problems, parsedByFile } = readBaselines(
    listedFiles.map((file) => ({ file, text: readFileSync(join(repoRoot, file), 'utf8') })));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  /** Writes every listed file from the set's counts and owners; a ticket's file left with no name is deleted. */
  const writeFiles = (counts, keptOwners) => {
    for (const file of listedFiles) {
      const holdsAName = Object.keys(counts).some((name) => fileOf[name] === file);
      if (file !== BASELINE_FILE && !holdsAName) rmSync(join(repoRoot, file));
      else writeFileSync(join(repoRoot, file), fileText(file, parsedByFile[file], counts, keptOwners, fileOf));
    }
  };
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
    writeFiles(closed.baseline, closed.owners);
    console.log(`Epic #${epic} closed: removed ${closed.removed.length} retired names.`);
    return;
  }

  let current = baseline;
  if (process.argv.includes('--update')) {
    current = ratchetBaseline(counts, baseline);
    writeFiles(current, owners);
    console.log(`Lowered the retired names: ${Object.keys(current).length} names in ${listedFiles.length} files.`);
  }

  const unmeasured = uncounted(current);
  for (const name of unmeasured) {
    console.error(`${name} in ${fileOf[name]} has no count yet. Run node scripts/check-retired-names.mjs --update, which measures and writes it.`);
  }
  if (unmeasured.length > 0) process.exit(1);

  const { over, under, unowned } = compareWithBaseline(counts, current, owners);
  for (const { name, count, allowed } of over) {
    console.error(`${name} is used ${count} times in production source (baseline ${allowed}). It is retired: read the fact from its model home, named on ${owners[name] ?? 'its owner ticket'} (rules/review-triggers.md §10).`);
  }
  for (const { name, count, allowed } of under) {
    console.error(`${name} is now used ${count} times (baseline ${allowed}). Lower its entry: run node scripts/check-retired-names.mjs --update.`);
  }
  for (const name of unowned) {
    console.error(`${name} in ${fileOf[name]} has no owner under $owners that names its epic ("epic #E: #T: <its model home>").`);
  }
  if (over.length > 0 || under.length > 0 || unowned.length > 0) process.exit(1);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`Retired names match the baseline: ${Object.keys(counts).length} names, ${total} uses left.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
