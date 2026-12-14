/**
 * #1591 — a page never draws its own rounded box (rules/ux-rules.md §12 item 13, *One section
 * look*). A box that holds content is a `SectionCard` or a `Tile`, a must-know message is a
 * `Notice` and a clickable box is a `Button` or a link row; the shared parts own the corners.
 *
 * This check counts the large-corner classes (`rounded-2xl`, `rounded-3xl`, `rounded-4xl`, with
 * any side or breakpoint prefix) in web app source outside `features/shared/ui`, and fails on any:
 * there is no list of pages allowed to keep one (#2825). Tests and comment lines are exempt.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isCheckedSource } from './check-text-styles.mjs';

const LARGE_CORNER = /(?<![\w-])rounded(?:-[trblse]{1,2})?-[234]xl(?![\w-])/g;

/** How many large-corner classes a source file holds, comment lines left out. */
export function countCardCorners(text) {
  return text
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .reduce((sum, line) => sum + (line.match(LARGE_CORNER)?.length ?? 0), 0);
}

function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  const listed = spawnSync('git', ['ls-files', 'clients/poolmaster/src'], { cwd: repoRoot, encoding: 'utf8' });
  if (listed.status !== 0) {
    console.error(listed.stderr);
    process.exit(1);
  }
  const counts = {};
  for (const path of listed.stdout.split('\n').filter((entry) => entry && /\.(ts|tsx)$/.test(entry) && isCheckedSource(entry))) {
    const count = countCardCorners(readFileSync(join(repoRoot, path), 'utf8'));
    if (count > 0) counts[path] = count;
  }
  for (const [path, count] of Object.entries(counts)) {
    console.error(`${path} has ${count} rounded-2xl/3xl/4xl class(es). Use SectionCard, Tile, Notice or Button, which own their corners (rules/ux-rules.md §12 item 13).`);
  }
  if (Object.keys(counts).length > 0) process.exit(1);
  console.log('Card corners: none outside the shared layer.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
