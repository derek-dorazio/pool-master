/**
 * Every custom lint rule names the rule it enforces and says why lint, not something stronger,
 * holds it (`rules/workflow-rules.md` §2 *Architecture review before a cross-cutting change*;
 * `rules/architecture-principles.md` §3 *How a rule is enforced*). A custom rule is the last step:
 * it runs only where it is configured. So the first
 * comment block of each rule in `eslint-rules/` carries two lines:
 *
 * - `Rule: rules/<file>.md §<n> *<heading>*`, the rule's owner: a section that exists, under a
 *   heading that exists in that file.
 * - `Why lint: <what the compiler cannot see>`, or, for a rule a planned type replaces,
 *   `Why lint until #<issue>: <...>`.
 *
 * This fails on a rule whose header lacks either, or whose `Rule:` line names a file, section or
 * heading that does not exist.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REASON = /^[ \t]*\*?[ \t]*Why lint(?: until #\d+)?:[ \t]*(\S.*)?$/m;
const OWNER = /^[ \t]*\*?[ \t]*Rule:[ \t]*(rules\/[\w-]+\.md) §(\d+[A-Z]?) \*([^*]+)\*/m;

/** The rule files `eslint-rules/index.mjs` registers, as paths relative to the folder. */
export function registeredRuleFiles(indexText) {
  return [...indexText.matchAll(/^import\s+\w+\s+from\s+'\.\/([^']+\.mjs)';/gm)].map((m) => m[1]);
}

/**
 * Why a rule file's header (the comment block it opens with) fails, or null when it names its
 * owner and states its reason. `readRuleFile(path)` answers a rules file's text, or null when
 * there is none.
 */
export function headerProblem(text, readRuleFile) {
  const header = text.match(/^\s*\/\*\*[\s\S]*?\*\//);
  if (!header) return 'has no header comment';
  const owner = header[0].match(OWNER);
  if (!owner) return 'header has no "Rule: rules/<file>.md §<n> *<heading>*" line';
  const [, file, section, heading] = owner;
  const rules = readRuleFile(file);
  if (rules === null) return `"Rule:" names ${file}, which does not exist`;
  if (!new RegExp(`^## ${section}\\.? `, 'm').test(rules)) return `"Rule:" names ${file} §${section}, which does not exist`;
  if (!rules.split('\n').some((line) => /^#{2,4} /.test(line) && line.includes(heading.trim()))) {
    return `"Rule:" names the heading *${heading}*, which ${file} does not have`;
  }
  const line = header[0].match(REASON);
  if (!line) return 'header has no "Why lint:" line';
  if (!line[1]) return '"Why lint:" line gives no reason';
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? 'eslint-rules';
  const readRuleFile = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
  const files = registeredRuleFiles(readFileSync(join(dir, 'index.mjs'), 'utf8'));
  const problems = files
    .map((file) => [file, headerProblem(readFileSync(join(dir, file), 'utf8'), readRuleFile)])
    .filter(([, problem]) => problem !== null);
  if (problems.length > 0) {
    console.error(
      'Each lint rule names the rule it enforces and why a model change, a type, a module boundary or '
        + 'a startup refusal cannot hold it (rules/architecture-principles.md §3 *How a rule is enforced*):\n'
        + problems.map(([file, problem]) => `  ${dir}/${file}: ${problem}`).join('\n'),
    );
    process.exit(1);
  }
  console.log(`All ${files.length} lint rules name their rule and say why lint holds them.`);
}
