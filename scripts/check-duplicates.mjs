/**
 * #1287 — the web app does not grow a second copy of a component.
 *
 * The rule of two (`rules/react-ui-rules.md` §5 *Component Reuse Threshold*) says the second
 * copy of a card, row, table or section gets extracted. This check makes a new copy fail CI:
 * jscpd, a token-based copy detector, lists every near-identical block in
 * `clients/poolmaster/src` (tests left out), and any copy fails: extract it instead. There is no
 * list of copies allowed to stay (#2825).
 */
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCANNED_ROOT = 'clients/poolmaster/src';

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

/** The two files of a copy, sorted, so a pair is named the same whichever file comes first. */
export function pairKey(fileA, fileB) {
  return [fileA, fileB].sort().join(' <> ');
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
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  for (const [key, count] of countByPair(clones)) {
    console.error(`Copy: ${key} holds ${count} near-identical block(s).`);
    for (const clone of clones.filter((c) => pairKey(c.fileA, c.fileB) === key)) {
      console.error(`  ${clone.fileA}:${clone.lineA}  ~  ${clone.fileB}:${clone.lineB}`);
    }
  }
  if (clones.length > 0) {
    console.error('Extract the shared piece instead of copying it: rules/react-ui-rules.md §5 *Component Reuse Threshold*.');
    process.exit(1);
  }
  console.log(`Duplicate check OK: no copies (${seconds}s).`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
