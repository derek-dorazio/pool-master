/**
 * #2182 (10h.3b) — the BALLDONTLIE adapter is one league-agnostic path (rules/workflow-rules.md
 * §1 *One global solution, never one sport's*; rules/domain-model-conventions-rules.md §17 *Rules
 * Live In The Model, Not In Code*). Which games to read, where they go, what a round is and how
 * many there are come from the model, never from a per-league file, table, constant or branch.
 * Only an endpoint's response schema (`*-contract.ts`) is the vendor's per-league knowledge.
 *
 * This check counts, in each balldontlie adapter file outside `*-contract.ts`, the code lines that
 * name a league or a sport or hold a round count:
 * - a string literal that is one of the vendor's league codes (`'nba'`), or that names one as a
 *   path segment (`'/nba/v1/games'`);
 * - a member of the `Sport` enum (`Sport.BASKETBALL`);
 * - a league's row of the endpoint table reached by its code in code (`BALLDONTLIE_PATHS.nba`),
 *   anywhere but the table's own file: a reader reaches its row by its league row's code;
 * - a round count or bracket shape: `firstFourRound`, `championshipRound`, `seriesCount`,
 *   `seriesLength`, or a constant whose name holds `ROUNDS` (an enum member read through its enum,
 *   `ProviderWebhookEventSet.GOLF_ROUNDS`, is not one).
 *
 * Each file's count is compared with `scripts/balldontlie-league-name-baseline.json`, the per-league
 * files still waiting to fold into the one path. It fails both ways, like the text-style check: a
 * file over its baseline has a new league name, and one under it has been cleaned up, so its entry
 * comes down in the same PR (`--update` only lowers entries and drops those that reach 0).
 *
 * A line that legitimately names one, such as a row of the one table keyed by the provider's league
 * code that holds the vendor's endpoint paths, takes `// poolmaster-allow-league-name: <reason>` on
 * the line itself or the line before. Comment lines are exempt.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareWithBaseline, ratchetBaseline } from './check-text-styles.mjs';

export const BASELINE_FILE = 'scripts/balldontlie-league-name-baseline.json';
const ADAPTER_DIR = 'packages/core-api/src/modules/ingestion/adapters/balldontlie';

/**
 * The vendor's league codes, as its endpoint paths and our provider league rows name them. Kept by
 * hand: a migration that adds a BALLDONTLIE `provider_league` row adds its code here in the same PR,
 * or the scanner cannot see that league's name (the add-sport skill's provider step says so).
 */
const LEAGUE_CODES = ['pga', 'nfl', 'ncaaf', 'ncaab', 'ncaaw', 'nba', 'wnba', 'nhl', 'mlb', 'epl', 'fifa', 'worldcup', 'f1'];
const CODES = LEAGUE_CODES.join('|');
const NAMES = [
  // A quoted league code, alone or as a path segment.
  new RegExp(`(['"\`])(?:${CODES})\\1|(['"\`])[^'"\`\\n]*/(?:${CODES})/`, 'g'),
  new RegExp(String.raw`\bSport\.[A-Z][A-Z_]*\b`, 'g'),
  new RegExp(String.raw`\bBALLDONTLIE_PATHS\.[a-z]\w*`, 'g'),
  new RegExp(String.raw`\b(?:firstFourRound|championshipRound|seriesCount|seriesLength)\b|(?<![.\w])[A-Z][A-Z_]*ROUNDS[A-Z_]*\b`, 'g'),
];
const MARKER = /poolmaster-allow-league-name(?![\w-])\s*:\s*\S/;
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/;

/** Whether a file is one the check reads: an adapter file that is not an endpoint's schema. */
export function isCheckedFile(path) {
  return path.startsWith(`${ADAPTER_DIR}/`) && path.endsWith('.ts') && !path.endsWith('-contract.ts');
}

/** How many league names, sport names and round counts a file's code lines hold, allowed lines left out. */
export function countLeagueNames(text) {
  const lines = text.split('\n');
  return lines.reduce((sum, line, index) => {
    if (COMMENT_LINE.test(line) || MARKER.test(line) || (index > 0 && MARKER.test(lines[index - 1]))) return sum;
    return sum + NAMES.reduce((count, pattern) => count + (line.match(pattern)?.length ?? 0), 0);
  }, 0);
}

function main() {
  const repoRoot = new URL('..', import.meta.url).pathname;
  const listed = spawnSync('git', ['ls-files', ADAPTER_DIR], { cwd: repoRoot, encoding: 'utf8' });
  if (listed.status !== 0) {
    console.error(listed.stderr);
    process.exit(1);
  }
  const counts = {};
  for (const path of listed.stdout.split('\n').filter((entry) => entry && isCheckedFile(entry))) {
    const count = countLeagueNames(readFileSync(join(repoRoot, path), 'utf8'));
    if (count > 0) counts[path] = count;
  }
  const baseline = JSON.parse(readFileSync(join(repoRoot, BASELINE_FILE), 'utf8'));
  const update = process.argv.includes('--update');
  if (update) {
    const lowered = ratchetBaseline(counts, baseline);
    writeFileSync(join(repoRoot, BASELINE_FILE), `${JSON.stringify(lowered, null, 2)}\n`);
    console.log(`Lowered ${BASELINE_FILE}: ${Object.keys(lowered).length} files.`);
  }
  const { over, under } = compareWithBaseline(counts, update ? ratchetBaseline(counts, baseline) : baseline);
  for (const { path, count, allowed } of over) {
    console.error(`${path} names a league or sport, or holds a round count, ${count} time(s) (baseline ${allowed}). Read it from the model (rules/workflow-rules.md §1 *One global solution, never one sport's*); a vendor endpoint path in the one table keyed by league code takes "// poolmaster-allow-league-name: <reason>".`);
  }
  for (const { path, count, allowed } of under) {
    console.error(`${path} now names a league or sport ${count} time(s) (baseline ${allowed}). Lower its entry: run node scripts/check-balldontlie-league-names.mjs --update.`);
  }
  if (over.length > 0 || under.length > 0) process.exit(1);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`BALLDONTLIE league names match the baseline: ${total} in ${Object.keys(counts).length} files.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
