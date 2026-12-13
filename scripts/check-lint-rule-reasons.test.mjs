import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { headerProblem, registeredRuleFiles } from './check-lint-rule-reasons.mjs';

describe('registeredRuleFiles', () => {
  it('lists each rule file the index imports and skips helper imports from other folders', () => {
    const index = "import a from './no-a.mjs';\nimport b from './no-b.mjs';\nimport { x } from '../lib/x.mjs';\n";
    assert.deepEqual(registeredRuleFiles(index), ['no-a.mjs', 'no-b.mjs']);
  });
});

describe('headerProblem', () => {
  it('passes a header whose "Why lint:" line gives a reason', () => {
    assert.equal(headerProblem('/**\n * Flags X.\n * Why lint: the compiler cannot see string contents.\n */\nexport default {};'), null);
  });

  it('passes a "Why lint until #<issue>:" line for a rule a planned type will replace', () => {
    assert.equal(headerProblem('/**\n * Flags Y.\n * Why lint until #3152: queues are untyped today.\n */'), null);
  });

  it('fails a header with no "Why lint:" line', () => {
    assert.equal(headerProblem('/**\n * Flags X.\n */'), 'header has no "Why lint:" line');
  });

  it('fails a "Why lint:" line that gives no reason', () => {
    assert.equal(headerProblem('/**\n * Flags X.\n * Why lint:\n */'), '"Why lint:" line gives no reason');
  });

  it('fails a rule file with no header comment, and ignores a reason written later in the file', () => {
    assert.equal(headerProblem('export default {};\n/**\n * Why lint: too late.\n */'), 'has no header comment');
  });
});
