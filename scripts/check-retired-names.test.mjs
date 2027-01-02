import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASELINE_FILE, closeEpic, compareWithBaseline, countUses, epicOf, fileText, meaningLinesOf, isCountedSource, ratchetBaseline, readBaseline, readBaselines, ticketOf, ticketOfFile, uncounted } from './check-retired-names.mjs';

describe('check-retired-names', () => {
  it('counts production source in the API, shared code and the web app, but not tests or generated clients', () => {
    assert.equal(isCountedSource('packages/core-api/src/modules/events/service.ts'), true);
    assert.equal(isCountedSource('packages/shared/domain/sports/registry.ts'), true);
    assert.equal(isCountedSource('clients/poolmaster/src/features/contests/contest-header.tsx'), true);
    assert.equal(isCountedSource('clients/poolmaster/src/features/contests/contest-header.test.tsx'), false);
    assert.equal(isCountedSource('clients/poolmaster/src/test/fixtures.ts'), false);
    assert.equal(isCountedSource('packages/contract/generated/hey-api/types.gen.ts'), false);
    assert.equal(isCountedSource('tests/support/event-edition.ts'), false);
  });

  it('counts whole-word uses only, so a longer name that contains a retired one is not counted', () => {
    assert.equal(countUses('roundLabel(1); x.roundLabel; eventRoundLabel(2); roundLabels', 'roundLabel'), 2);
    assert.equal(countUses('const $roundLabel = 1;', 'roundLabel'), 0);
  });

  it('matches a name with regex characters literally, so a name never acts as a pattern', () => {
    assert.equal(countUses('use $store and a.b, not aXb', '$store'), 1);
    assert.equal(countUses('a.b and aXb', 'a.b'), 1);
  });

  it('reports a name used more than its baseline as a new use, and one used less as an entry to lower', () => {
    const { over, under } = compareWithBaseline({ a: 3, b: 1 }, { a: 2, b: 2 }, { a: 'epic #9: #1: x', b: 'epic #9: #2: y' });
    assert.deepEqual(over, [{ name: 'a', count: 3, allowed: 2 }]);
    assert.deepEqual(under, [{ name: 'b', count: 1, allowed: 2 }]);
  });

  it('refuses a retired name that has no owner ticket', () => {
    assert.deepEqual(compareWithBaseline({ a: 1 }, { a: 1 }, {}).unowned, ['a']);
  });

  it('refuses an owner that does not name its epic first, so every entry can be removed when its epic closes', () => {
    const owners = { a: '#2006 (9): slot name', b: 'epic #1917: #2006 (9): slot name' };
    assert.deepEqual(compareWithBaseline({ a: 0, b: 0 }, { a: 0, b: 0 }, owners).unowned, ['a']);
    assert.equal(epicOf(owners.b), '1917');
    assert.equal(epicOf(owners.a), undefined);
  });

  it('removes a closing epic\'s names and owners and keeps every other epic\'s', () => {
    const owners = { a: 'epic #1: #2: x', b: 'epic #1: #3: y', c: 'epic #4: #5: z' };
    const closed = closeEpic('1', { a: 0, b: 0, c: 2 }, { a: 0, b: 0, c: 2 }, owners);
    assert.deepEqual(closed.removed, ['a', 'b']);
    assert.deepEqual(closed.baseline, { c: 2 });
    assert.deepEqual(closed.owners, { c: 'epic #4: #5: z' });
  });

  it('refuses to close an epic while a name it retired is still used, and removes nothing', () => {
    const owners = { a: 'epic #1: #2: x', b: 'epic #1: #3: y' };
    const closed = closeEpic('1', { a: 0, b: 3 }, { a: 0, b: 3 }, owners);
    assert.deepEqual(closed.inUse, [{ name: 'b', count: 3 }]);
    assert.deepEqual(closed.removed, []);
    assert.deepEqual(closed.baseline, { a: 0, b: 3 });
  });

  it('only lowers entries when updating, and keeps a name that reaches no uses at 0 so it cannot come back', () => {
    assert.deepEqual(ratchetBaseline({ a: 5, b: 0, c: 1, d: 0 }, { a: 2, b: 3, c: 4, d: 0 }), { a: 2, b: 0, c: 1, d: 0 });
  });

  it('keeps the comment and the owners apart from the counts', () => {
    const { counts, owners } = readBaseline(JSON.stringify({ $comment: 'x', $owners: { a: '#1' }, a: 2 }));
    assert.deepEqual(counts, { a: 2 });
    assert.deepEqual(owners, { a: '#1' });
  });

  it('finds each "Used to mean" line that names the closing epic, across comment lines, and no other epic\'s', () => {
    const text = [
      'model A {',
      '/// Used to mean one edition of a series; now an event in one Season',
      '/// covering its slots (#1917).',
      '/// Used to mean a bare number; now a row (#2000).',
      '/// The old card. Used to',
      '/// mean a league per round; now none (#2000).',
      '/// Cites #1917 without an old meaning.',
      '}',
    ].join('\n');
    assert.deepEqual(meaningLinesOf(text, '1917'), [2]);
    assert.deepEqual(meaningLinesOf(text, '2000'), [4, 5]);
    assert.deepEqual(meaningLinesOf(text, '42'), []);
  });

  const OLD = { file: BASELINE_FILE, text: JSON.stringify({ $comment: 'c', $owners: { oldName: 'epic #1: #2: home' }, oldName: 3 }) };
  const ticket = (number, owners, counts) => ({ file: `scripts/retired-names/${number}.json`, text: JSON.stringify({ $owners: owners, ...counts }) });

  it('reads the old single file and each ticket\'s own file as one set, and knows which file holds each name', () => {
    const set = readBaselines([OLD, ticket(40, { a: 'epic #9: #40: home' }, { a: 2 }), ticket(41, { b: 'epic #9: #41: home' }, { b: 0 })]);
    assert.deepEqual(set.counts, { oldName: 3, a: 2, b: 0 });
    assert.deepEqual(set.fileOf, { oldName: BASELINE_FILE, a: 'scripts/retired-names/40.json', b: 'scripts/retired-names/41.json' });
    assert.equal(set.owners.a, 'epic #9: #40: home');
    assert.deepEqual(set.problems, []);
  });

  it('refuses a name listed in two files', () => {
    const { problems } = readBaselines([OLD, ticket(2, { oldName: 'epic #1: #2: home' }, { oldName: 3 })]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /oldName is listed in scripts\/retired-names\.json and in scripts\/retired-names\/2\.json/);
  });

  it('refuses a file in the folder that is not named for a ticket', () => {
    assert.equal(ticketOfFile('scripts/retired-names/4705.json'), '4705');
    assert.equal(ticketOfFile('scripts/retired-names/my-names.json'), undefined);
    const { problems } = readBaselines([{ file: 'scripts/retired-names/my-names.json', text: '{}' }]);
    assert.match(problems[0], /is not named for a ticket/);
  });

  it('refuses a name in a ticket\'s file whose owner line names another ticket, so two tickets never share a file', () => {
    assert.equal(ticketOf('epic #9: #40 (2): home'), '40');
    const { problems } = readBaselines([ticket(40, { a: 'epic #9: #41: home' }, { a: 1 })]);
    assert.match(problems[0], /a in scripts\/retired-names\/40\.json is not owned by ticket #40/);
  });

  it('refuses a count that is neither a whole number of 0 or more nor null, which no comparison would hold to anything', () => {
    for (const bad of ['any', -1, 1.5, true, [], {}]) {
      const { problems } = readBaselines([{ file: BASELINE_FILE, text: JSON.stringify({ $owners: { a: 'epic #1: #2: home' }, a: bad }) }]);
      assert.equal(problems.length, 1, JSON.stringify(bad));
      assert.match(problems[0], /a in scripts\/retired-names\.json has .* for its count/);
    }
    for (const good of [0, 12, null]) {
      assert.deepEqual(readBaselines([{ file: BASELINE_FILE, text: JSON.stringify({ $owners: { a: 'epic #1: #2: home' }, a: good }) }]).problems, []);
    }
  });

  it('writes a newly listed name\'s first count from what is measured, and flags it until then', () => {
    assert.deepEqual(uncounted({ a: null, b: 2 }), ['a']);
    assert.deepEqual(ratchetBaseline({ a: 5, b: 2 }, { a: null, b: 2 }), { a: 5, b: 2 });
    assert.deepEqual(ratchetBaseline({}, { a: null }), { a: 0 });
  });

  it('never raises a counted name on update, in a ticket\'s file as in the old one', () => {
    assert.deepEqual(ratchetBaseline({ a: 9 }, { a: 2 }), { a: 2 });
  });

  it('rewrites a file with only its own names, in the order it had, so an update changes only the lines that changed', () => {
    const parsed = { $comment: 'c', $owners: { z: 'epic #1: #2: z', a: 'epic #1: #2: a' }, z: 4, a: 1 };
    const fileOf = { z: BASELINE_FILE, a: BASELINE_FILE, other: 'scripts/retired-names/7.json' };
    const text = fileText(BASELINE_FILE, parsed, { a: 0, other: 3, z: 4 }, { a: 'epic #1: #2: a', z: 'epic #1: #2: z', other: 'epic #1: #7: o' }, fileOf);
    assert.equal(text, `${JSON.stringify({ $comment: 'c', $owners: { z: 'epic #1: #2: z', a: 'epic #1: #2: a' }, z: 4, a: 0 }, null, 2)}\n`);
  });

  it('drops a closed epic\'s name from the file that holds it', () => {
    const parsed = { $owners: { a: 'epic #9: #40: home', b: 'epic #8: #40: home' }, a: 0, b: 2 };
    const fileOf = { a: 'scripts/retired-names/40.json', b: 'scripts/retired-names/40.json' };
    const closed = closeEpic('9', { a: 0, b: 2 }, { a: 0, b: 2 }, parsed.$owners);
    assert.equal(fileText('scripts/retired-names/40.json', parsed, closed.baseline, closed.owners, fileOf),
      `${JSON.stringify({ $owners: { b: 'epic #8: #40: home' }, b: 2 }, null, 2)}\n`);
  });
});
