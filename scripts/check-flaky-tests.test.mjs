import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findStructureProblems, findTrackingProblems, githubIssueState, literalStrings } from './check-flaky-tests.mjs';

const TEST_FILE = "describe('one sync tick', () => {\n  it('queues each league\\'s sync once', async () => {});\n  it(`reads nothing`, () => {});\n});";
const files = { 'tests/a.integration.ts': TEST_FILE };
const read = (path) => files[path] ?? null;
const entry = (over = {}) => ({
  file: 'tests/a.integration.ts', test: "queues each league's sync once", ticket: 12,
  firstSeen: '2026-12-01', fixBy: '2026-12-20', cause: 'races the settle job', ...over,
});

describe('literalStrings', () => {
  it('reads a title as its value, with an escaped quote unescaped, from a quoted or a plain template string', () => {
    const strings = literalStrings(TEST_FILE);
    assert.equal(strings.has("queues each league's sync once"), true);
    assert.equal(strings.has('reads nothing'), true);
  });
});

describe('findStructureProblems', () => {
  it('passes a valid list with nothing to report', () => {
    assert.deepEqual(findStructureProblems({ tests: [entry()] }, read), []);
  });

  it('fails an entry whose test file does not exist', () => {
    const problems = findStructureProblems({ tests: [entry({ file: 'tests/gone.integration.ts' })] }, read);
    assert.match(problems.join('\n'), /names a test file that does not exist/);
  });

  it('fails an entry whose test title is not written in its file, as after the test is renamed', () => {
    const problems = findStructureProblems({ tests: [entry({ test: 'queues each league sync twice' })] }, read);
    assert.match(problems.join('\n'), /names a test title not written in tests\/a\.integration\.ts/);
  });

  it('fails an entry with no ticket number, a bad date, a fix-by date before it was seen, or no cause', () => {
    const problems = findStructureProblems({ tests: [entry({ ticket: '#12', firstSeen: '12/01', cause: ' ' }), entry({ test: 'reads nothing', fixBy: '2026-11-30' })] }, read).join('\n');
    assert.match(problems, /needs its ticket's issue number/);
    assert.match(problems, /needs "firstSeen" as YYYY-MM-DD/);
    assert.match(problems, /needs a "cause"/);
    assert.match(problems, /to be fixed by 2026-11-30, before it was first seen/);
  });

  it('fails a test listed twice', () => {
    assert.match(findStructureProblems({ tests: [entry(), entry()] }, read).join('\n'), /is listed twice/);
  });
});

describe('findTrackingProblems', () => {
  const states = { 12: 'open', 13: 'closed' };
  const issueState = async (number) => states[number] ?? null;

  it('passes an entry whose ticket is open and whose fix-by date has not passed, the fix-by day itself included', async () => {
    assert.deepEqual(await findTrackingProblems({ tests: [entry()] }, { today: '2026-12-20', issueState }), []);
  });

  it('fails an entry whose ticket is closed, as when the ticket was closed without removing the entry', async () => {
    const problems = await findTrackingProblems({ tests: [entry({ ticket: 13 })] }, { today: '2026-12-09', issueState });
    assert.match(problems.join('\n'), /names #13, which is closed/);
  });

  it('fails an entry whose ticket is not an issue', async () => {
    const problems = await findTrackingProblems({ tests: [entry({ ticket: 99 })] }, { today: '2026-12-09', issueState });
    assert.match(problems.join('\n'), /names #99, which is not an issue/);
  });

  it('reports an entry past its fix-by date as overdue', async () => {
    const problems = await findTrackingProblems({ tests: [entry()] }, { today: '2026-12-21', issueState });
    assert.deepEqual(problems, ['tests/a.integration.ts: "queues each league\'s sync once" is OVERDUE: to be fixed by 2026-12-20 under #12']);
  });
});

describe('githubIssueState', () => {
  const answer = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });

  it("answers an issue's state, and none for a missing number or a pull request", async () => {
    const options = { token: 't', repository: 'o/r' };
    assert.equal(await githubIssueState({ ...options, fetchImpl: answer(200, { state: 'open' }) })(1), 'open');
    assert.equal(await githubIssueState({ ...options, fetchImpl: answer(404, {}) })(1), null);
    assert.equal(await githubIssueState({ ...options, fetchImpl: answer(200, { state: 'open', pull_request: {} }) })(1), null);
  });

  it('throws when GitHub answers an error, rather than reading it as a closed ticket', async () => {
    await assert.rejects(githubIssueState({ token: 't', repository: 'o/r', fetchImpl: answer(500, {}) })(1), /GitHub answered 500/);
  });
});
