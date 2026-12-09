import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkQueryCallSites, groupByFolder, matchRecords } from './check-query-call-sites.mjs';

const site = (file, enclosing, call, line, column = 10) => ({
  key: `packages/core-api/src/${file}#${enclosing}#${call}`,
  file: `packages/core-api/src/${file}`,
  line,
  column,
});

const findOpen = site('adapters/contests.ts', 'Repo.findOpen', 'contest.findMany', 12);
const countOpen = site('adapters/contests.ts', 'Repo.countOpen', 'contest.count', 20);
const twoOnOneLineA = site('adapters/users.ts', 'Repo.pair', 'user.findFirst', 5, 20);
const twoOnOneLineB = site('adapters/users.ts', 'Repo.pair', 'account.findFirst', 5, 60);

describe('matchRecords', () => {
  it('counts a query call as tested when a repository test file ran its location', () => {
    const { tested } = matchRecords([findOpen, countOpen], [
      { testFile: 'tests/integration/core-api/contests.integration.ts', directLocations: ['packages/core-api/src/adapters/contests.ts:12:10'] },
    ]);
    assert.deepEqual([...tested.keys()], [findOpen.key]);
  });

  it('does not count a query a route ran for app.inject, which is not a repository test of it', () => {
    const { tested } = matchRecords([findOpen], [
      { testFile: 'tests/integration/core-api/contests.integration.ts', locations: ['packages/core-api/src/adapters/contests.ts:12:10'], directLocations: [] },
    ]);
    assert.equal(tested.size, 0);
  });

  it('ignores what a contract-verification file ran, since it checks shapes and not queries', () => {
    const { tested } = matchRecords([findOpen], [
      { testFile: 'tests/integration/core-api/contract-verification-web.integration.ts', directLocations: ['packages/core-api/src/adapters/contests.ts:12:10'] },
    ]);
    assert.equal(tested.size, 0);
  });

  it('picks the nearest column when two query calls share a line', () => {
    const { tested } = matchRecords([twoOnOneLineA, twoOnOneLineB], [
      { testFile: 'tests/integration/core-api/users.integration.ts', directLocations: ['packages/core-api/src/adapters/users.ts:5:58'] },
    ]);
    assert.deepEqual([...tested.keys()], [twoOnOneLineB.key]);
  });

  it('reports a recorded location that matches no query call instead of crediting a neighbour', () => {
    const { tested, unmatched } = matchRecords([findOpen], [
      { testFile: 'tests/integration/core-api/contests.integration.ts', directLocations: ['packages/core-api/src/adapters/contests.ts:13:10'] },
    ]);
    assert.equal(tested.size, 0);
    assert.deepEqual(unmatched, ['packages/core-api/src/adapters/contests.ts:13:10']);
  });
});

describe('checkQueryCallSites', () => {
  const tested = new Map([[findOpen.key, new Set(['t.integration.ts'])]]);

  it('fails a new untested query call that the baseline does not list', () => {
    const result = checkQueryCallSites({ sites: [findOpen, countOpen], tested, baseline: {} });
    assert.deepEqual(result.untestedNew, [countOpen.key]);
  });

  it('lets a baselined untested call pass until its ticket tests it', () => {
    const result = checkQueryCallSites({ sites: [findOpen, countOpen], tested, baseline: { [countOpen.key]: '#1' } });
    assert.deepEqual(result.untestedNew, []);
    assert.deepEqual(result.nowTested, []);
  });

  it('fails a baseline entry that is now tested, so the baseline only shrinks', () => {
    const result = checkQueryCallSites({ sites: [findOpen], tested, baseline: { [findOpen.key]: '#1' } });
    assert.deepEqual(result.nowTested, [findOpen.key]);
  });

  it('fails a baseline entry whose query call no longer exists', () => {
    const result = checkQueryCallSites({ sites: [findOpen], tested, baseline: { 'gone#x#y.findMany': '#1' } });
    assert.deepEqual(result.gone, ['gone#x#y.findMany']);
  });
});

describe('groupByFolder', () => {
  it('groups untested query calls by their source folder for ticketing', () => {
    const groups = groupByFolder([countOpen.key, 'packages/core-api/src/modules/auth/auth-service.ts#A.b#user.update']);
    assert.deepEqual([...groups.keys()], ['adapters', 'modules/auth']);
  });
});
