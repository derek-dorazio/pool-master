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
 * WHAT IT IS MEASURED AGAINST — the same base as the migration timestamp check:
 * - In CI (`CI` set), against `HEAD^1`: a `pull_request` build's merge commit has the base tip as
 *   its first parent, and a push to `main` has the previous `main`. all-contract-gates checks out
 *   with `fetch-depth: 2` for that reason.
 * - Locally, against the merge-base with `origin/main`. Fetch `origin/main` first.
 * - `BASELINE_BASE_REF` overrides both.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A count per key: the text-style, titled-tile, card-corner, page-sections and button-style baselines per file, and the retired names per name. */
function countsPerFile(text) {
  return new Map(Object.entries(JSON.parse(text)).filter(([key]) => !key.startsWith('$')));
}

/** The duplicate check's allowed copies: a count per pair of files. */
function countsPerPair(text) {
  const { pairs = [] } = JSON.parse(text);
  return new Map(pairs.map((pair) => [[...pair.files].sort().join(' + '), pair.count]));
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

/**
 * The web app's shared-domain import baseline (#2107): a count per disallowed name, and each allow
 * pattern as an entry of 1, so a new pattern (which would let a name through) counts as a raise.
 */
function webSharedImports(text) {
  const entries = countsPerFile(text);
  for (const { pattern } of JSON.parse(text).$allowed ?? []) entries.set(`$allowed:${pattern}`, 1);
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
  { file: 'scripts/card-corner-baseline.json', read: countsPerFile },
  { file: 'scripts/duplicate-baseline.json', read: countsPerPair },
  { file: 'eslint-rules/query-states-baseline.mjs', read: listedFiles },
  { file: 'eslint-rules/button-style-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/page-text-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/clock-year-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/enum-string-literal-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/dto-shape-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/local-enum-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/positional-pick-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/raw-sql-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/test-double-cast-baseline.json', read: countsPerFile },
  { file: 'eslint-rules/name-match-baseline.json', read: countsPerFile },
  { file: 'scripts/page-sections-baseline.json', read: countsPerFile },
  { file: 'scripts/retired-names.json', read: countsPerFile },
  { file: 'scripts/sport-registry-frozen.json', read: listedFiles },
  { file: 'scripts/coverage-floors.json', read: coverageFloors },
  { file: 'scripts/coverage-floors-merged.json', read: coverageFloors },
  { file: 'scripts/coverage-floors-web.json', read: coverageFloors },
  { file: 'scripts/web-shared-imports-baseline.json', read: webSharedImports },
  { file: 'scripts/dead-exports.json', read: countsPerFile },
  { file: 'scripts/schema-shapes.json', read: listedEntries },
  { file: 'scripts/schema-docs-baseline.json', read: listedEntries },
  { file: 'scripts/query-call-site-baseline.json', read: listedEntries },
  { file: 'scripts/query-case-baseline.json', read: listedEntries },
  { file: 'scripts/job-repeat-baseline.json', read: listedEntries },
  { file: 'scripts/computed-test-writes-baseline.json', read: countsPerFile },
  { file: 'scripts/untested-rules-baseline.json', read: listedEntries },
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
  for (const file of [RAISES_FILE, ...BASELINES.map((baseline) => baseline.file).filter((name) => name.endsWith('.json'))]) {
    const path = join(repoRoot, file);
    const repeated = existsSync(path) ? duplicateKeys(readFileSync(path, 'utf8')) : [];
    if (repeated.length > 0) {
      failed = true;
      console.error(`${file} repeats ${repeated.join(', ')} within one object, so a JSON read keeps only the last: split the merged entries apart.`);
    }
  }
  for (const { file, read } of BASELINES) {
    const baseText = readAt(ref, file);
    if (baseText === null) continue;
    const headPath = join(repoRoot, file);
    if (!existsSync(headPath)) {
      failed = true;
      console.error(`${file} is gone but is still in BASELINES: remove it from scripts/check-baseline-ratchet.mjs too.`);
      continue;
    }
    const raises = undeclared(findRaises(read(baseText), read(readFileSync(headPath, 'utf8'))), declaredRaises(raisesText, file));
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
