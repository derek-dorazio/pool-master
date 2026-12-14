import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { headerProblem, registeredRuleFiles } from './check-lint-rule-reasons.mjs';

const RULES = { 'rules/x-rules.md': '# X\n\n## 3. Things\n\n### Keep it typed\n\ntext\n' };
const read = (file) => RULES[file] ?? null;
const OWNER = ' * Rule: rules/x-rules.md §3 *Keep it typed*\n';
const header = (lines) => `/**\n * Flags X.\n${lines} */\nexport default {};`;

describe('registeredRuleFiles', () => {
  it('lists each rule file the index imports and skips helper imports from other folders', () => {
    const index = "import a from './no-a.mjs';\nimport b from './no-b.mjs';\nimport { x } from '../lib/x.mjs';\n";
    assert.deepEqual(registeredRuleFiles(index), ['no-a.mjs', 'no-b.mjs']);
  });
});

describe('headerProblem', () => {
  it('passes a header that names an existing rule section and gives a "Why lint:" reason', () => {
    assert.equal(headerProblem(header(`${OWNER} * Why lint: the compiler cannot see string contents.\n`), read), null);
  });

  it('passes a "Why lint until #<issue>:" line for a rule a planned type will replace', () => {
    assert.equal(headerProblem(header(`${OWNER} * Why lint until #3152: queues are untyped today.\n`), read), null);
  });

  it('fails a header with no "Rule:" line naming the rule it enforces', () => {
    assert.match(headerProblem(header(' * Why lint: strings.\n'), read), /no "Rule: /);
  });

  it('fails a "Rule:" line naming a rules file, section or heading that does not exist', () => {
    const why = ' * Why lint: strings.\n';
    assert.match(headerProblem(header(` * Rule: rules/gone.md §3 *Keep it typed*\n${why}`), read), /does not exist/);
    assert.match(headerProblem(header(` * Rule: rules/x-rules.md §9 *Keep it typed*\n${why}`), read), /§9, which does not exist/);
    assert.match(headerProblem(header(` * Rule: rules/x-rules.md §3 *Renamed heading*\n${why}`), read), /does not have/);
  });

  it('fails a header with no "Why lint:" line', () => {
    assert.equal(headerProblem(header(OWNER), read), 'header has no "Why lint:" line');
  });

  it('fails a "Why lint:" line that gives no reason', () => {
    assert.equal(headerProblem(header(`${OWNER} * Why lint:\n`), read), '"Why lint:" line gives no reason');
  });

  it('fails a rule file with no header comment, and ignores lines written later in the file', () => {
    assert.equal(headerProblem(`export default {};\n/**\n${OWNER} * Why lint: too late.\n */`, read), 'has no header comment');
  });
});
