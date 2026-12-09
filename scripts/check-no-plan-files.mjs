/**
 * Plans live on their epic issue, not in the repo (`rules/workflow-rules.md` §1 *Plans live on
 * the epic issue*). A file under `plans/` is a plan that will outlive its epic, so this fails on
 * any file there. Move its text to the epic issue (body, or a comment the body links) instead.
 */
import { existsSync, readdirSync } from 'node:fs';

const dir = process.argv[2] ?? 'plans';
const files = existsSync(dir) ? readdirSync(dir, { recursive: true }).filter((f) => !String(f).startsWith('.')) : [];
if (files.length > 0) {
  console.error(
    `${dir}/ must be empty: plans live on their epic issue (rules/workflow-rules.md §1 *Plans live on the epic issue*). Found:\n`
      + files.map((f) => `  ${dir}/${f}`).join('\n'),
  );
  process.exit(1);
}
console.log('No plan files in the repo.');
