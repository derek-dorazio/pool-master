import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkPage, citationProblem, parseRows, readCheckCell, repoContext, RULES_PAGE } from './check-data-access-rules.mjs';

const RULES = {
  'rules/a-rules.md': [
    '# A',
    '## 1. First',
    '### One function per question',
    '**Name each case of a query.** A forked query lists its cases.',
    '## 2. Second',
    '### Elsewhere',
  ].join('\n'),
};

const context = {
  readFile: (path) => RULES[path] ?? null,
  pathExists: (path) => path === 'scripts/check-x.mjs',
  lintRules: new Set(['no-x']),
  npmScripts: new Set(['rules:check:x']),
};

const page = (...rows) => ['| Rule | Stated in | Check |', '|---|---|---|', ...rows].join('\n');

describe('check-data-access-rules', () => {
  it('reads the table rows and leaves the header and separator out', () => {
    const rows = parseRows(page('| r | `rules/a-rules.md` §1 *First* | `npm run rules:check:x` |'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].line, 3);
    assert.equal(rows[0].check, '`npm run rules:check:x`');
  });

  it('accepts a citation whose section is a heading or a bold paragraph lead inside the cited §', () => {
    assert.equal(citationProblem('`rules/a-rules.md` §1 *One function per question*', context), null);
    assert.equal(citationProblem('`rules/a-rules.md` §1 *Name each case of a query.*', context), null);
    assert.equal(citationProblem('`rules/a-rules.md` *Elsewhere*', context), null);
  });

  it('fails a citation to a missing file, a missing § or a name outside the cited §', () => {
    assert.match(citationProblem('`rules/b-rules.md` §1 *First*', context), /does not exist/);
    assert.match(citationProblem('`rules/a-rules.md` §9 *First*', context), /no section §9/);
    assert.match(citationProblem('`rules/a-rules.md` §2 *One function per question*', context), /no heading or bold paragraph/);
    assert.match(citationProblem('architecture rules', context), /is not a/);
  });

  it('accepts an existing script, a registered lint rule, an npm script, a review reason or a pending ticket as the check', () => {
    for (const cell of [
      '`scripts/check-x.mjs`',
      '`poolmaster/no-x`',
      '`npm run rules:check:x`',
      'Review holds it, because no scan can see it',
    ]) {
      const read = readCheckCell(cell, context);
      assert.deepEqual(read.problems, [], cell);
      assert.equal(read.checks.length, 1, cell);
    }
    const pending = readCheckCell('Pending: #3005 part 3 lint', context);
    assert.deepEqual(pending.problems, []);
    assert.deepEqual(pending.pending, [{ issue: 3005, what: 'part 3 lint' }]);
  });

  it('fails a check that names nothing, or a file, lint rule or npm script that does not exist', () => {
    assert.match(readCheckCell('the tests cover it', context).problems[0], /names no check/);
    assert.match(readCheckCell('`scripts/check-gone.mjs`', context).problems[0], /does not exist/);
    assert.match(readCheckCell('`poolmaster/no-gone`', context).problems[0], /not registered/);
    assert.match(readCheckCell('`npm run rules:check:gone`', context).problems[0], /not in package.json/);
    assert.match(readCheckCell('Review holds it', context).problems[0], /no reason/);
    assert.match(readCheckCell('Pending: soon', context).problems[0], /names no issue/);
  });

  it('fails a renamed check even when the row names another that exists', () => {
    const { findings } = checkPage(page('| r | `rules/a-rules.md` §1 *First* | `poolmaster/no-x`; `scripts/check-gone.mjs` |'), context);
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /check-gone/);
  });

  it('lists pending rows without failing them, and fails a page with no rows', () => {
    const { findings, pending } = checkPage(page('| r | `rules/a-rules.md` §1 *First* | Pending: #3004 lint it |'), context);
    assert.deepEqual(findings, []);
    assert.equal(pending[0].issue, 3004);
    assert.match(checkPage('# nothing', context).findings[0].message, /no rule rows/);
  });

  it('passes the repository rules page', () => {
    const repo = repoContext();
    assert.deepEqual(checkPage(repo.readFile(RULES_PAGE), repo).findings, []);
  });
});
