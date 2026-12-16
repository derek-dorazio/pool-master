import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findMarkers, findPlacementProblems, findTicketProblems, findWaitingFormProblems, markerOwners, ruleRunsIn } from './check-allow-markers.mjs';

const RULE_OWNER = { marker: 'poolmaster-allow-query-in-loop', rule: 'poolmaster/no-query-in-loop' };
const SCRIPT_OWNER = {
  marker: 'poolmaster-allow-league-name',
  script: 'scripts/check-balldontlie-league-names.mjs',
  readsMarkersIn: (path) => path.startsWith('packages/core-api/src/modules/ingestion/adapters/balldontlie/'),
};
const owners = [RULE_OWNER, SCRIPT_OWNER];
// The fake ESLint config: no-query-in-loop runs on production source only.
const ruleRuns = async (path, rule) => rule === 'poolmaster/no-query-in-loop' && path.startsWith('packages/core-api/src/');

const LOOP = 'for (const id of ids) {\n  // poolmaster-allow-query-in-loop: three rows at most\n  await db.row.update({ where: { id } });\n}\n';

describe('findMarkers', () => {
  it('finds a line comment marker and a JSX block comment marker, each with its line', () => {
    const text = 'const a = 1;\n// poolmaster-allow-position: the feed sends them in order\n{/* poolmaster-allow-list-lookup: on screen */}\n';
    assert.deepEqual(findMarkers(text).map(({ line, marker }) => [line, marker]), [
      [2, 'poolmaster-allow-position'],
      [3, 'poolmaster-allow-list-lookup'],
    ]);
  });

  it('ignores a marker word written mid-sentence in prose, which excuses nothing', () => {
    assert.deepEqual(findMarkers('// see how a poolmaster-allow-position marker reads\n'), []);
  });
});

describe('findPlacementProblems', () => {
  it('reports a marker in a file its rule does not run on, naming the file, line and rule', async () => {
    const problems = await findPlacementProblems([{ path: 'tests/integration/a.integration.ts', text: LOOP }], { owners, ruleRuns });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^tests\/integration\/a\.integration\.ts:2: poolmaster-allow-query-in-loop .*poolmaster\/no-query-in-loop does not run on this file/);
  });

  it('passes a marker in a file its rule runs on', async () => {
    assert.deepEqual(await findPlacementProblems([{ path: 'packages/core-api/src/modules/a.ts', text: LOOP }], { owners, ruleRuns }), []);
  });

  it('passes a marker that a script reads in a file that script scans, a league name in a feed adapter', async () => {
    const text = 'const paths = {\n  // poolmaster-allow-league-name: the feed names its paths by league\n  nba: \'/nba/v1\',\n};\n';
    assert.deepEqual(await findPlacementProblems([{ path: 'packages/core-api/src/modules/ingestion/adapters/balldontlie/paths.ts', text }], { owners, ruleRuns }), []);
  });

  it('reports a script-read marker in a file that script does not scan', async () => {
    const text = '// poolmaster-allow-league-name: copied from a feed adapter\nconst x = 1;\n';
    const problems = await findPlacementProblems([{ path: 'packages/core-api/src/modules/a.ts', text }], { owners, ruleRuns });
    assert.match(problems.join('\n'), /packages\/core-api\/src\/modules\/a\.ts:1: .*scripts\/check-balldontlie-league-names\.mjs does not read this file/);
  });

  it('reports a marker word with its colon that does not start its comment, which no rule reads, as in a doc block or after other words', async () => {
    const text = '/**\n * poolmaster-allow-position: the feed sends them in order\n */\n// note; poolmaster-allow-list-lookup: on screen\n';
    const problems = await findPlacementProblems([{ path: 'packages/core-api/src/a.ts', text }], { owners, ruleRuns });
    assert.equal(problems.length, 2);
    assert.match(problems[0], /a\.ts:2: poolmaster-allow-position is not a marker: put it at the start of its own comment/);
    assert.match(problems[1], /a\.ts:4: poolmaster-allow-list-lookup is not a marker/);
  });

  it('reports a marker word no rule or script reads', async () => {
    const problems = await findPlacementProblems([{ path: 'packages/core-api/src/a.ts', text: '// poolmaster-allow-anything: please\n' }], { owners, ruleRuns });
    assert.match(problems.join('\n'), /a\.ts:1: poolmaster-allow-anything is read by no rule or check/);
  });
});

describe('the real owners and ESLint config', () => {
  it('takes each rule marker word from the rule itself, and each script marker word from its script', async () => {
    const markers = (await markerOwners()).map((owner) => owner.marker);
    for (const marker of ['poolmaster-allow-query-in-loop', 'poolmaster-allow-position', 'poolmaster-allow-list-lookup', 'poolmaster-allow-league-name']) {
      assert.ok(markers.includes(marker), `${marker} has no owner`);
    }
  });

  it('answers that no-query-in-loop runs on core-api source and not on an integration test', async () => {
    const runs = ruleRunsIn();
    assert.equal(await runs('packages/core-api/src/modules/contests/contest-lifecycle.ts', 'poolmaster/no-query-in-loop'), true);
    assert.equal(await runs('tests/integration/contest-lock.ts', 'poolmaster/no-query-in-loop'), false);
  });
});

const WAITING = (ticket) => `for (const row of rows) {\n  // poolmaster-allow-query-in-loop: each row its own value, one transaction (waits on ${ticket})\n  await db.row.update({ where: { id: row.id }, data: row });\n}\n`;
const file = (text) => [{ path: 'packages/core-api/src/modules/a.ts', text }];

describe('findMarkers reads the ticket a marker waits on', () => {
  it('answers the ticket number of a marker written in the waiting form', () => {
    assert.equal(findMarkers(WAITING('#2834'))[0].waitsOn, 2834);
  });

  it('answers no ticket for a marker that waits on nothing', () => {
    assert.equal(findMarkers(LOOP)[0].waitsOn, null);
  });
});

describe('findWaitingFormProblems', () => {
  it('passes a marker in the waiting form, and one that waits on nothing', () => {
    assert.deepEqual(findWaitingFormProblems(file(WAITING('#2834') + LOOP)), []);
  });

  it('passes prose that says a thing waits on something, which is not the waiting form', () => {
    assert.deepEqual(findWaitingFormProblems(file('// poolmaster-allow-query-in-loop: a waiting settlement asks for the box score read it waits on\n')), []);
  });

  it('fails a marker whose waits-on names no #ticket, or is not the last thing in brackets, naming the file and line', () => {
    const texts = [
      '// poolmaster-allow-query-in-loop: per-row values (waits on 2834)\n',
      '// poolmaster-allow-query-in-loop: per-row values (waits on #2834, #2835)\n',
      '// poolmaster-allow-query-in-loop: per-row values, waits on #2834\n',
      '// poolmaster-allow-query-in-loop: per-row values (Waits on #2834) for now\n',
    ];
    for (const text of texts) {
      const problems = findWaitingFormProblems(file(text));
      assert.equal(problems.length, 1, text);
      assert.match(problems[0], /^packages\/core-api\/src\/modules\/a\.ts:1: .*"\(waits on #<issue>\)"/);
    }
  });
});

describe('findTicketProblems', () => {
  const states = { 2834: 'open', 2700: 'closed', 2999: null };
  const issueState = async (number) => states[number];

  it('passes a marker that waits on an open ticket', async () => {
    assert.deepEqual(await findTicketProblems(file(WAITING('#2834')), { issueState }), []);
  });

  it('fails a marker that waits on a closed ticket, naming the file, line and ticket', async () => {
    const problems = await findTicketProblems(file(WAITING('#2700')), { issueState });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^packages\/core-api\/src\/modules\/a\.ts:2: poolmaster-allow-query-in-loop waits on #2700, which is closed/);
  });

  it('fails a marker whose number is not an issue, such as a pull request', async () => {
    const problems = await findTicketProblems(file(WAITING('#2999')), { issueState });
    assert.match(problems.join('\n'), /waits on #2999, which is not an issue/);
  });

  it('asks the tracker once per ticket however many markers wait on it', async () => {
    let asked = 0;
    await findTicketProblems(file(WAITING('#2834') + WAITING('#2834')), { issueState: async () => { asked += 1; return 'open'; } });
    assert.equal(asked, 1);
  });
});
