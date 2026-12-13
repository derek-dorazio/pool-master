import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { clonesFromReport, countByPair, detectorArgs, pairKey } from './check-duplicates.mjs';

const leaderboards = { fileA: 'src/pick-em-leaderboard.tsx', fileB: 'src/survivor-leaderboard.tsx' };

describe('check-duplicates (#1287)', () => {
  it('names a pair of files the same whichever file the detector lists first', () => {
    assert.equal(pairKey('b.tsx', 'a.tsx'), pairKey('a.tsx', 'b.tsx'));
  });

  it('counts every copy between the same two files, in either order, as one pair', () => {
    const counts = countByPair([leaderboards, { fileA: leaderboards.fileB, fileB: leaderboards.fileA }]);
    assert.deepEqual([...counts.values()], [2]);
  });

  it('reads each copy in a jscpd 5 report with its files named from the repository root', () => {
    const report = {
      duplicates: [{ firstFile: { name: 'features/a.tsx', start: 3 }, secondFile: { name: 'features/b.tsx', start: 9 } }],
    };
    assert.deepEqual(clonesFromReport(report, 'clients/poolmaster/src'), [
      { fileA: 'clients/poolmaster/src/features/a.tsx', fileB: 'clients/poolmaster/src/features/b.tsx', lineA: 3, lineB: 9 },
    ]);
  });

  it('runs jscpd 5 with the same thresholds and test files left out, writing only a JSON report', () => {
    const args = detectorArgs('/repo/clients/poolmaster/src', '/tmp/out');
    const flag = (name) => args[args.indexOf(name) + 1];
    assert.deepEqual([flag('--min-tokens'), flag('--min-lines'), flag('--format'), flag('--reporters'), flag('--output')], ['50', '8', 'typescript,tsx', 'json', '/tmp/out']);
    assert.equal(flag('--ignore'), '**/*.test.ts,**/*.test.tsx,**/test/**');
    assert.equal(args.at(-1), '/repo/clients/poolmaster/src');
  });
});
