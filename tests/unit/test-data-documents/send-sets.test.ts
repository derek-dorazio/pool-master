import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';
import { checkReportOf, refuseTwoSetsOfOneLeague, reportOf, setFoldersAt } from '@poolmaster/test-data-documents/send-sets';

const SETS = join(__dirname, '../../../packages/test-data-documents/sets');
const chosen = (path: string) => ({ path, set: readDocumentSet(join(SETS, path)) });

describe('choosing the sets a Load test data run sends', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'sets-'));
    for (const folder of ['tour-2026/a', 'tour-2026/b', 'weeks-2025/c', 'empty/none']) mkdirSync(join(root, folder), { recursive: true });
    for (const folder of ['tour-2026/a', 'tour-2026/b', 'weeks-2025/c']) writeFileSync(join(root, folder, 'manifest.json'), '{}');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('takes a folder holding a manifest as that one set', () => {
    expect(setFoldersAt(root, 'tour-2026/b')).toEqual(['tour-2026/b']);
  });

  it('takes a folder of sets as every set beneath it, sorted, and . as every set', () => {
    expect(setFoldersAt(root, 'tour-2026')).toEqual(['tour-2026/a', 'tour-2026/b']);
    expect(setFoldersAt(root, '.')).toEqual(['tour-2026/a', 'tour-2026/b', 'weeks-2025/c']);
  });

  it('refuses a path outside the sets folder, a missing folder and a folder with no set beneath it', () => {
    expect(() => setFoldersAt(root, '..')).toThrow('is not a folder under the sets folder');
    expect(() => setFoldersAt(root, '/etc')).toThrow('is not a folder under the sets folder');
    expect(() => setFoldersAt(root, 'missing')).toThrow('is not a folder under the sets folder');
    expect(() => setFoldersAt(root, 'empty')).toThrow('holds no document set');
  });

  it('refuses two sets of one sport league in one run, naming both, and lets sets of different leagues through', () => {
    expect(() => refuseTwoSetsOfOneLeague([chosen('american-football-2025-nfl-weeks/nfl'), chosen('american-football-2026-nfl-playoffs/nfl')]))
      .toThrow('nfl is named by american-football-2025-nfl-weeks/nfl and american-football-2026-nfl-playoffs/nfl');
    expect(() => refuseTwoSetsOfOneLeague([chosen('golf-2026/pga'), chosen('golf-2026/lpga')])).not.toThrow();
  });
});

describe('what a Load test data run reports', () => {
  it('lists each sent document with its outcome, and the error of a set that stopped, with a pipe or backslash escaped so each table cell stays whole', () => {
    const report = reportOf('Load test data into http://site', [
      { path: 'tour-2026/a', rows: [{ file: '01-events.json', kind: 'EVENTS', outcome: 'LOADED', detail: '1 syncs queued' }, { file: '03-scores.json', kind: 'SCORES', outcome: 'NOT_DUE', detail: 'due a | b' }, { file: '04-scores.json', kind: 'SCORES', outcome: 'NOT_DUE', detail: 'path a\\|b' }] },
      { path: 'tour-2026/b', failed: 'Make the test data provider: HTTP 403\nrefused' },
    ]);
    expect(report).toContain('| 01-events.json | EVENTS | LOADED | 1 syncs queued |');
    expect(report).toContain('| 03-scores.json | SCORES | NOT_DUE | due a \\| b |');
    expect(report).toContain('| 04-scores.json | SCORES | NOT_DUE | path a\\\\\\|b |');
    expect(report).toContain('#### tour-2026/b\n\nStopped: Make the test data provider: HTTP 403 refused');
  });

  it('checks a set by listing its league and each document in load order with its due moment, sending nothing', () => {
    const report = checkReportOf([chosen('golf-2026/pga')]);
    expect(report).toContain('Sport league `pga`, provider league `test-pga`.');
    expect(report).toContain('| 01-events.json | EVENTS | on load |');
    expect(report).toMatch(/\| \d\d-scores\.json \| SCORES \| 2026-\d\d-\d\dT/);
  });
});
