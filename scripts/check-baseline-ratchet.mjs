/**
 * #1619 — the rule-scanner baselines only ever go down, and this check holds them to it.
 *
 * Each scanner's `--update` only lowers its baseline, but nothing stopped a change from editing an
 * entry upward by hand, or adding a file, which quietly undoes the ratchet. This check reads every
 * baseline at the base commit and fails when the working tree's copy has an entry higher than
 * there, or one the base does not have, naming the file and the entry. Lowering or deleting an
 * entry is always fine. A baseline file the base does not have yet is new and is not compared.
 *
 * WHEN A SCANNER GETS STRICTER — a PR that tightens a scanner either fixes the copies it now
 * finds, or lists each raised entry in `scripts/baseline-raises.json` with the count it may reach
 * and why. That file is the one sanctioned way up: it sits in the PR's diff, so the reviewer sees
 * every raise and its reason. An entry only allows its exact count; the scanner's next `--update`
 * or a later fix lowers the baseline again, and the entry is then deleted.
 *
 * THE ONE ENTRY THAT NEEDS NO DECLARATION — a retired name that is new to the whole set and
 * listed in its ticket's own file (`scripts/retired-names/<ticket number>.json`). The file in the
 * diff is what the reviewer reads, and its first count is measured by the retired names check, not
 * typed. From then on it is an entry like any other: its count only goes down.
 *
 * WHAT IT IS MEASURED AGAINST — the same base as the migration timestamp check:
 * - In CI (`CI` set), against `HEAD^1`: a `pull_request` build's merge commit has the base tip as
 *   its first parent, and a push to `main` has the previous `main`. all-contract-gates checks out
 *   with `fetch-depth: 2` for that reason.
 * - Locally, against the merge-base with `origin/main`. Fetch `origin/main` first.
 * - `BASELINE_BASE_REF` overrides both.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A count per key: the text-style, titled-tile, page-sections and button-style baselines per file, and the retired names per name. */
function countsPerFile(text) {
  return new Map(Object.entries(JSON.parse(text)).filter(([key]) => !key.startsWith('$')));
}

/** A grandfathered list (files, or the frozen registry's entries): each quoted string on a line of its own counts one, in either quote. */
function listedFiles(text) {
  return new Map([...text.matchAll(/^\s*(['"])([^'"]+)\1,?\s*$/gm)].map((match) => [match[2], 1]));
}

/**
 * A coverage floor config (#2103), read so that going down in coverage is a raise: each floor is
 * `<name>:lines` and `<name>:branches`, each exception `<name>:<file>:lines` and
 * `<name>:<file>:branches`, valued 100 minus the percentage held. A lowered floor, a lowered
 * exception and a new exception all count up and are refused; a raised or deleted exception
 * counts down.
 */
function coverageFloors(text) {
  const { floors = [] } = JSON.parse(text);
  const entries = new Map();
  // Lines and branches are separate keys, so lowering one and raising the other is still a raise.
  const put = (key, held) => {
    for (const metric of ['lines', 'branches']) entries.set(`${key}:${metric}`, 100 - held[metric]);
  };
  for (const floor of floors) {
    put(floor.name, floor);
    for (const [file, exception] of Object.entries(floor.exceptions ?? {})) {
      put(`${floor.name}:${file}`, { lines: exception.lines ?? floor.lines, branches: exception.branches ?? floor.branches });
    }
  }
  return entries;
}

/** A list of entries each standing for itself, valued by its owner or reason (#2112): each key counts one, so a new one is a raise. */
function listedEntries(text) {
  return new Map(Object.keys(JSON.parse(text)).filter((key) => !key.startsWith('$')).map((key) => [key, 1]));
}

export { coverageFloors, listedEntries };

/** Every ratcheted baseline and how its entries are read. A new baseline is added here. */
export const BASELINES = [
  { file: 'scripts/text-style-baseline.json', read: countsPerFile },
  { file: 'scripts/titled-tile-baseline.json', read: countsPerFile },
  { file: 'scripts/page-sections-baseline.json', read: countsPerFile },
  // The retired names are one set in two places: the old single file, and a folder of one file per
  // ticket (scripts/check-retired-names.mjs). They are compared as one, so a name moved from one
  // place to the other is the same name. The comparison hangs on the old file: a baseline the base
  // does not have is skipped, so when the old file is deleted this row must name the folder as the
  // thing compared, or the folder would silently stop being checked.
  { file: 'scripts/retired-names.json', read: countsPerFile, folder: 'scripts/retired-names' },
  { file: 'scripts/sport-registry-frozen.json', read: listedFiles },
  { file: 'scripts/coverage-floors.json', read: coverageFloors },
  { file: 'scripts/coverage-floors-merged.json', read: coverageFloors },
  { file: 'scripts/coverage-floors-web.json', read: coverageFloors },
  { file: 'scripts/dead-exports.json', read: countsPerFile },
  { file: 'scripts/schema-shapes.json', read: listedEntries },
];

/**
 * The entries `head` has above `base`: higher counts, and entries `base` lacks (counted from 0).
 * Lower and removed entries are the ratchet working and are never reported.
 */
export function findRaises(base, head) {
  const raises = [];
  for (const [key, count] of head) {
    const was = base.get(key) ?? 0;
    if (count > was) raises.push({ key, was, now: count });
  }
  return raises;
}

/** Several files' entries as one set. A key two files hold keeps the higher count; the owning check refuses the repeat itself. */
export function mergeEntries(maps) {
  const merged = new Map();
  for (const map of maps) {
    for (const [key, count] of map) merged.set(key, Math.max(merged.get(key) ?? 0, count ?? 0));
  }
  return merged;
}

/**
 * The raises left once the names a ticket's own file newly lists are taken out. A name is new only
 * when the base lists it nowhere, in the old file or any ticket's file; it then needs no declared
 * raise, because the ticket's file in the diff is the declaration the reviewer reads. Everything
 * else stays a raise: a name the base already lists whose count went up (wherever it is listed
 * now, so moving a name between files does not make it new), and a new name added to the old
 * single file.
 */
export function withoutNewTicketNames(raises, base, ticketFileKeys) {
  return raises.filter(({ key }) => base.has(key) || !ticketFileKeys.has(key));
}

/** The raises a PR declares in `scripts/baseline-raises.json`: `{ file, key, now, reason }` each. */
export const RAISES_FILE = 'scripts/baseline-raises.json';

/** A file's declared raises as `key -> now`, refusing an entry with no reason. */
export function declaredRaises(text, file) {
  const { raises = [] } = JSON.parse(text);
  const allowed = new Map();
  for (const raise of raises) {
    if (raise.file !== file) continue;
    if (typeof raise.reason !== 'string' || raise.reason.trim() === '') {
      throw new Error(`${RAISES_FILE}: the raise of ${raise.file} ${raise.key} needs a reason.`);
    }
    allowed.set(raise.key, raise.now);
  }
  return allowed;
}

/** The raises left once those declared at exactly their new count are taken out. */
export function undeclared(raises, allowed) {
  return raises.filter(({ key, now }) => allowed.get(key) !== now);
}

/** The base ref (see WHAT IT IS MEASURED AGAINST), or null when no merge-base resolves. */
export function resolveBaseRef(env = process.env, mergeBaseWith = (ref) => git(['merge-base', 'HEAD', ref])) {
  if (env.BASELINE_BASE_REF) return env.BASELINE_BASE_REF;
  if (env.CI) return 'HEAD^1';
  return mergeBaseWith('origin/main');
}

/**
 * Each key a JSON object repeats, in the order met. `JSON.parse` keeps only a repeated key's last
 * value, so a bad merge that runs two entries into one object loses the first silently (it lost
 * two declared raises once); the raw text is scanned instead.
 */
export function duplicateKeys(text) {
  const repeated = [];
  const open = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    const top = open.at(-1);
    if (char === '"') {
      let end = at + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (top?.keys && top.expectsKey) {
        const key = JSON.parse(text.slice(at, end + 1));
        if (top.keys.has(key)) repeated.push(key);
        top.keys.add(key);
        top.expectsKey = false;
      }
      at = end;
    } else if (char === '{') {
      open.push({ keys: new Set(), expectsKey: true });
    } else if (char === '[') {
      open.push({ keys: null, expectsKey: false });
    } else if (char === '}' || char === ']') {
      open.pop();
    } else if (char === ',' && top?.keys) {
      top.expectsKey = true;
    }
  }
  return repeated;
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** The files a ref has directly in a folder, as repo paths; none when it has no such folder. */
function filesAt(ref, folder) {
  const result = spawnSync('git', ['ls-tree', '--name-only', `${ref}:${folder}`], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.split('\n').filter(Boolean).map((name) => `${folder}/${name}`) : [];
}

/** A file's text at a ref, or null when the ref does not have it. */
function readAt(ref, file) {
  const result = spawnSync('git', ['show', `${ref}:${file}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : null;
}

function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  const ref = resolveBaseRef();
  if (!ref || git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === null) {
    const where = ref ? `\`${ref}\`` : 'a merge-base with `origin/main`';
    console.error(`Baseline ratchet check: could not read the base at ${where}. In CI the job needs \`fetch-depth: 2\`; locally, fetch origin/main.`);
    process.exit(1);
  }
  const raisesPath = join(repoRoot, RAISES_FILE);
  const raisesText = existsSync(raisesPath) ? readFileSync(raisesPath, 'utf8') : '{}';
  let failed = false;
  const folderFiles = (folder) => (existsSync(join(repoRoot, folder)) ? readdirSync(join(repoRoot, folder)).sort().map((name) => `${folder}/${name}`) : []);
  const ticketFiles = BASELINES.flatMap(({ folder }) => (folder ? folderFiles(folder) : []));
  for (const file of [RAISES_FILE, ...BASELINES.map((baseline) => baseline.file).filter((name) => name.endsWith('.json')), ...ticketFiles]) {
    const path = join(repoRoot, file);
    const repeated = existsSync(path) ? duplicateKeys(readFileSync(path, 'utf8')) : [];
    if (repeated.length > 0) {
      failed = true;
      console.error(`${file} repeats ${repeated.join(', ')} within one object, so a JSON read keeps only the last: split the merged entries apart.`);
    }
  }
  for (const { file, read, folder } of BASELINES) {
    const baseText = readAt(ref, file);
    if (baseText === null) continue;
    const headPath = join(repoRoot, file);
    if (!existsSync(headPath)) {
      failed = true;
      console.error(`${file} is gone but is still in BASELINES: remove it from scripts/check-baseline-ratchet.mjs too.`);
      continue;
    }
    const baseInFolder = folder ? filesAt(ref, folder).map((name) => read(readAt(ref, name) ?? '{}')) : [];
    const headInFolder = folder ? folderFiles(folder).map((name) => read(readFileSync(join(repoRoot, name), 'utf8'))) : [];
    const base = mergeEntries([read(baseText), ...baseInFolder]);
    const head = mergeEntries([read(readFileSync(headPath, 'utf8')), ...headInFolder]);
    const raised = withoutNewTicketNames(findRaises(base, head), base, mergeEntries(headInFolder));
    const raises = undeclared(raised, declaredRaises(raisesText, file));
    for (const { key, was, now } of raises) {
      failed = true;
      console.error(`${file}: ${key} went from ${was} to ${now}. Baselines only go down: fix the new copies, or, when a scanner got stricter, declare the raise with its reason in ${RAISES_FILE}.`);
    }
  }
  if (failed) {
    console.error('A baseline was raised by hand. Each scanner\'s --update only lowers it; see the scanner named in the file for what it counts.');
    process.exit(1);
  }
  console.log(`Baselines only went down against ${ref}: ${BASELINES.length} files checked.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
