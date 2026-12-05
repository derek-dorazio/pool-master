/**
 * #1287 — the web app does not grow a second copy of a component.
 *
 * The rule of two (`rules/react-ui-rules.md` §5 *Component Reuse Threshold*) says the second
 * copy of a card, row, table or section gets extracted. This check makes a new copy fail CI:
 * jscpd, a token-based copy detector, lists every near-identical block in
 * `clients/poolmaster/src` (tests left out), and each pair of files with copies is compared
 * against `scripts/duplicate-baseline.json`, today's copies, each tagged with the ticket that
 * removes it.
 *
 * It fails both ways. A pair with more copies than its baseline entry allows is a new copy:
 * extract it instead. A pair with fewer is a copy that a PR removed: lower or delete its entry
 * in the same PR, so the baseline only ever shrinks. The baseline's total `count` must equal
 * `BASELINE_CEILING` exactly, so raising an entry or adding one to cover a new copy also means
 * raising the ceiling, which a reviewer sees in the diff.
 */
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCANNED_ROOT = 'clients/poolmaster/src';
export const BASELINE_FILE = 'scripts/duplicate-baseline.json';

/** The total of `count` across the baseline. Only ever lowered, with the entries that removed it. */
export const BASELINE_CEILING = 0;

/**
 * Big enough to skip short idioms (an import block, a `useMutation` call), small enough to catch
 * a copied column definition or a header block.
 */
export const DETECTOR_OPTIONS = {
  minTokens: 50,
  minLines: 8,
  format: ['typescript', 'tsx'],
  ignore: ['**/*.test.ts', '**/*.test.tsx', '**/test/**'],
};

/** The jscpd 5 command line for `DETECTOR_OPTIONS` (#1409): a JSON report written to `outputDir`. */
export function detectorArgs(scannedPath, outputDir) {
  return [
    '--min-tokens', String(DETECTOR_OPTIONS.minTokens),
    '--min-lines', String(DETECTOR_OPTIONS.minLines),
    '--format', DETECTOR_OPTIONS.format.join(','),
    '--ignore', DETECTOR_OPTIONS.ignore.join(','),
    '--reporters', 'json',
    '--output', outputDir,
    '--silent',
    scannedPath,
  ];
}

/**
 * The copies in a jscpd 5 JSON report, each file named from the repository root. The report
 * names a file relative to the scanned path, so `scannedRoot` (relative to the repository) is
 * put back in front.
 */
export function clonesFromReport(report, scannedRoot) {
  return report.duplicates.map((duplicate) => ({
    fileA: join(scannedRoot, duplicate.firstFile.name),
    fileB: join(scannedRoot, duplicate.secondFile.name),
    lineA: duplicate.firstFile.start,
    lineB: duplicate.secondFile.start,
  }));
}

/** The two files of a copy, sorted, as the baseline names them. */
export function pairKey(fileA, fileB) {
  return [fileA, fileB].sort().join(' <> ');
}

/** A message when the baseline's total differs from the ceiling, else null. */
export function checkCeiling(baseline, ceiling = BASELINE_CEILING) {
  const total = baseline.reduce((sum, entry) => sum + entry.count, 0);
  if (total > ceiling) {
    return `${BASELINE_FILE} allows ${total} copies over a ceiling of ${ceiling}. The baseline never grows: extract the new copy instead.`;
  }
  if (total < ceiling) {
    return `${BASELINE_FILE} allows ${total} copies under a ceiling of ${ceiling}. Lower BASELINE_CEILING to ${total}.`;
  }
  return null;
}

/** How many copies each pair of files holds. */
export function countByPair(clones) {
  const counts = new Map();
  for (const { fileA, fileB } of clones) {
    const key = pairKey(fileA, fileB);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** The pairs that hold more copies than the baseline allows, and those that now hold fewer. */
export function compareWithBaseline(clones, baseline) {
  const found = countByPair(clones);
  const allowed = new Map(baseline.map((entry) => [pairKey(...entry.files), entry]));
  const added = [];
  const removed = [];
  for (const [key, count] of found) {
    const allowedCount = allowed.get(key)?.count ?? 0;
    if (count > allowedCount) added.push({ key, count, allowed: allowedCount });
  }
  for (const [key, entry] of allowed) {
    const count = found.get(key) ?? 0;
    if (count < entry.count) {
      removed.push({ key, count, allowed: entry.count, ...(entry.reason ? { reason: entry.reason } : { ticket: entry.ticket }) });
    }
  }
  return { added, removed };
}

/**
 * A message naming the entries that do not say why they are there, else null. Each entry has
 * exactly one of a non-empty `ticket`, the ticket that removes the copy, or `reason`, why two
 * blocks that only look alike stay.
 */
export function checkEntries(baseline) {
  const unexplained = baseline.filter((entry) => {
    const hasTicket = typeof entry.ticket === 'string' && entry.ticket.trim() !== '';
    const hasReason = typeof entry.reason === 'string' && entry.reason.trim() !== '';
    return hasTicket === hasReason;
  });
  if (unexplained.length === 0) return null;
  const keys = unexplained.map((entry) => pairKey(...entry.files)).join('; ');
  return `${BASELINE_FILE}: each entry names exactly one of a ticket that removes the copy or the reason it stays. Fix: ${keys}.`;
}

/** The line for a pair that now holds fewer copies than its entry allows. */
export function describeRemoved({ key, count, allowed, ticket, reason }) {
  const owner = reason ? 'kept as a look-alike' : ticket;
  return (
    `Copy removed: ${key} now holds ${count} (baseline ${allowed}, ${owner}). ` +
    `Lower its count in ${BASELINE_FILE} (delete the entry at 0) and BASELINE_CEILING with it.`
  );
}

async function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  // jscpd 5 is a prebuilt binary with no Node API: run it and read its JSON report (#1409).
  const { runJscpd } = createRequire(import.meta.url)('jscpd');
  const started = Date.now();
  const outputDir = mkdtempSync(join(tmpdir(), 'jscpd-'));
  let clones;
  try {
    const run = runJscpd(detectorArgs(join(repoRoot, SCANNED_ROOT), outputDir), { encoding: 'utf8' });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error(`jscpd exited ${String(run.status)}: ${run.stderr}`);
    const report = JSON.parse(readFileSync(join(outputDir, 'jscpd-report.json'), 'utf8'));
    clones = clonesFromReport(report, relative(repoRoot, join(repoRoot, SCANNED_ROOT)));
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
  const baseline = JSON.parse(readFileSync(join(repoRoot, BASELINE_FILE), 'utf8')).pairs;
  const { added, removed } = compareWithBaseline(clones, baseline);
  const ceilingProblem = checkCeiling(baseline);
  const entriesProblem = checkEntries(baseline);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  for (const { key, count, allowed } of added) {
    console.error(`New copy: ${key} holds ${count} near-identical blocks, the baseline allows ${allowed}.`);
    for (const clone of clones.filter((c) => pairKey(c.fileA, c.fileB) === key)) {
      console.error(`  ${clone.fileA}:${clone.lineA}  ~  ${clone.fileB}:${clone.lineB}`);
    }
  }
  for (const entry of removed) console.error(describeRemoved(entry));
  if (added.length > 0) {
    console.error(
      'Extract the shared piece instead of copying it: rules/react-ui-rules.md §5 *Component Reuse Threshold*.',
    );
  }
  if (ceilingProblem) console.error(ceilingProblem);
  if (entriesProblem) console.error(entriesProblem);
  if (added.length > 0 || removed.length > 0 || ceilingProblem || entriesProblem) process.exit(1);
  console.log(`Duplicate check OK: ${clones.length} known copies, none new (${seconds}s).`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
