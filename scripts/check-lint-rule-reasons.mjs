/**
 * Every lint rule says why lint, and not a type, holds it (`rules/workflow-rules.md` §3 *Enforce
 * by type first*). A rule is the weakest way to hold a rule: it runs only where it is configured
 * and an allow marker silences it. So the first comment block of each rule in `eslint-rules/`
 * carries a line `Why lint: <the compiler cannot see this because ...>`, or, for a rule a planned
 * type will replace, `Why lint until #<issue>: <...>`. This fails on a rule whose header has
 * neither, or whose line gives no reason.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REASON = /^[ \t]*\*?[ \t]*Why lint(?: until #\d+)?:[ \t]*(\S.*)?$/m;

/** The rule files `eslint-rules/index.mjs` registers, as paths relative to the folder. */
export function registeredRuleFiles(indexText) {
  return [...indexText.matchAll(/^import\s+\w+\s+from\s+'\.\/([^']+\.mjs)';/gm)].map((m) => m[1]);
}

/** Why a rule file's header (the comment block it opens with) fails, or null when it states its reason. */
export function headerProblem(text) {
  const header = text.match(/^\s*\/\*\*[\s\S]*?\*\//);
  if (!header) return 'has no header comment';
  const line = header[0].match(REASON);
  if (!line) return 'header has no "Why lint:" line';
  if (!line[1]) return '"Why lint:" line gives no reason';
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? 'eslint-rules';
  const files = registeredRuleFiles(readFileSync(join(dir, 'index.mjs'), 'utf8'));
  const problems = files
    .map((file) => [file, headerProblem(readFileSync(join(dir, file), 'utf8'))])
    .filter(([, problem]) => problem !== null);
  if (problems.length > 0) {
    console.error(
      'Each lint rule says why a type, a module boundary or a startup refusal cannot hold it '
        + '(rules/workflow-rules.md §3 *Enforce by type first*):\n'
        + problems.map(([file, problem]) => `  ${dir}/${file}: ${problem}`).join('\n'),
    );
    process.exit(1);
  }
  console.log(`All ${files.length} lint rules say why lint holds them.`);
}
