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
 * - a league code as an unquoted object key (`nba: …`) or a member reached by it (`paths.nba`);
 * - a round count or bracket shape: `firstFourRound`, `championshipRound`, `seriesCount`,
 *   `seriesLength`, or a constant whose name holds `ROUNDS` (an enum member read through its enum,
 *   `ProviderWebhookEventSet.GOLF_ROUNDS`, is not one).
 *
 * There is no baseline: the per-league files folded into the one path (10h.4c.2, #2442), each reader
 * handed its league's row of the endpoint table, so any count in any file fails.
 *
 * An identifier that names a vendor contract (`nbaPlayoffsSource`, `NFL_GAMES_ENDPOINT`,
 * `NCAA_MEN`) is allowed: it is the vendor's per-league knowledge, which lives in the contracts. A
 * league code quoted, as a key or as a member is not.
 *
 * A line that legitimately names one, such as a row of the one table keyed by the provider's league
 * code that holds the vendor's endpoint paths, takes `// poolmaster-allow-league-name: <reason>` on
 * the line itself or the line before. Comment lines are exempt.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  // A league code as an unquoted object key (`nba: …`) or a member reached by it (`paths.nba`).
  new RegExp(`(?<![\\w.'"\`$])(?:${CODES})\\s*:(?!:)|(?<!\\bBALLDONTLIE_PATHS)\\.(?:${CODES})\\b`, 'g'),
  new RegExp(String.raw`\b(?:firstFourRound|championshipRound|seriesCount|seriesLength)\b|(?<![.\w])[A-Z][A-Z_]*ROUNDS[A-Z_]*\b`, 'g'),
];
/** The comment word that allows a line; scripts/check-allow-markers.mjs reads it here. */
export const ALLOW_MARKER = 'poolmaster-allow-league-name';
const MARKER = new RegExp(`${ALLOW_MARKER}(?![\\w-])\\s*:\\s*\\S`);
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/;

/** Whether a file is one the check reads: an adapter file that is not an endpoint's schema. */
export function isCheckedFile(path) {
  return path.startsWith(`${ADAPTER_DIR}/`) && path.endsWith('.ts') && !path.endsWith('-contract.ts');
}

/** Whether the check reads a file, so a marker there excuses something. */
export const readsMarkersIn = isCheckedFile;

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
  for (const [path, count] of Object.entries(counts)) {
    console.error(`${path} names a league or sport, or holds a round count, ${count} time(s). Read it from the model (rules/workflow-rules.md §1 *One global solution, never one sport's*): a reader is handed its league's row of the endpoint table; a vendor endpoint path in the one table keyed by league code takes "// poolmaster-allow-league-name: <reason>".`);
  }
  if (Object.keys(counts).length > 0) process.exit(1);
  console.log('No BALLDONTLIE adapter file names a league or sport, or holds a round count.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
