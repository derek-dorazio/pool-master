import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { closeEpic, compareWithBaseline, countUses, epicOf, meaningLinesOf, isCountedSource, ratchetBaseline, readBaseline } from './check-retired-names.mjs';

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
});
