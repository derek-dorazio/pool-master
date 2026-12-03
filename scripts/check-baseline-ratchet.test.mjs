import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { BASELINES, declaredRaises, duplicateKeys, findRaises, RAISES_FILE, resolveBaseRef, undeclared } from './check-baseline-ratchet.mjs';

const read = (file) => BASELINES.find((baseline) => baseline.file === file).read;

describe('check-baseline-ratchet (#1619)', () => {
  it('reports an entry raised by hand, with what it was and what it is now', () => {
    const base = new Map([['a.tsx', 3], ['b.tsx', 1]]);
    const head = new Map([['a.tsx', 4], ['b.tsx', 1]]);
    assert.deepEqual(findRaises(base, head), [{ key: 'a.tsx', was: 3, now: 4 }]);
  });

  it('reports a file the base does not list as raised from 0', () => {
    assert.deepEqual(findRaises(new Map([['a.tsx', 3]]), new Map([['a.tsx', 3], ['new.tsx', 2]])), [{ key: 'new.tsx', was: 0, now: 2 }]);
  });

  it('passes entries lowered or removed, which is the ratchet working', () => {
    assert.deepEqual(findRaises(new Map([['a.tsx', 3], ['b.tsx', 1]]), new Map([['a.tsx', 1]])), []);
  });

  it('reads a per-file baseline as its counts, leaving out a $comment', () => {
    const entries = read('scripts/text-style-baseline.json')('{"$comment":"x","a.tsx":2}');
    assert.deepEqual([...entries], [['a.tsx', 2]]);
  });

  it('reads the duplicate baseline per pair of files, whichever order the pair is written in', () => {
    const readPairs = read('scripts/duplicate-baseline.json');
    const base = readPairs(JSON.stringify({ pairs: [{ files: ['b.ts', 'a.ts'], count: 1, reason: 'r' }] }));
    const head = readPairs(JSON.stringify({ pairs: [{ files: ['a.ts', 'b.ts'], count: 2, reason: 'r' }] }));
    assert.deepEqual(findRaises(base, head), [{ key: 'a.ts + b.ts', was: 1, now: 2 }]);
  });

  it('reads the query-states list as one entry per listed file, so a file added back is caught', () => {
    const readList = read('eslint-rules/query-states-baseline.mjs');
    const base = readList("/**\n * 'not/a/file.tsx' in a comment\n */\nexport const X = [\n  'a.tsx',\n];\n");
    const head = readList("export const X = [\n  'a.tsx',\n  'b.tsx',\n];\n");
    assert.deepEqual(findRaises(base, head), [{ key: 'b.tsx', was: 0, now: 1 }]);
  });

  it('reads a list written in double quotes the same as single, so a reformat does not read as every file removed', () => {
    const readList = read('eslint-rules/query-states-baseline.mjs');
    const single = readList("export const X = [\n  'a.tsx',\n  'b.tsx',\n];\n");
    const double = readList('export const X = [\n  "a.tsx",\n  "b.tsx",\n];\n');
    assert.deepEqual([...double], [...single]);
  });

  it('lets a raise through only when it is declared for that file at exactly its new count', () => {
    const raises = [{ key: 'a.tsx', was: 1, now: 3 }, { key: 'b.tsx', was: 0, now: 1 }];
    const text = JSON.stringify({ raises: [
      { file: 'scripts/text-style-baseline.json', key: 'a.tsx', now: 3, reason: 'the scanner now counts leading-' },
      { file: 'scripts/card-corner-baseline.json', key: 'b.tsx', now: 1, reason: 'another file' },
    ] });
    const allowed = declaredRaises(text, 'scripts/text-style-baseline.json');
    assert.deepEqual(undeclared(raises, allowed), [{ key: 'b.tsx', was: 0, now: 1 }]);
    assert.deepEqual(undeclared([{ key: 'a.tsx', was: 1, now: 4 }], allowed), [{ key: 'a.tsx', was: 1, now: 4 }]);
  });

  it('counts a lowered coverage floor, a lowered exception, a new exception and a lines-for-branches trade as raises, and a raised or deleted exception as none (#2103)', () => {
    const readFloors = read('scripts/coverage-floors-web.json');
    const config = (floor, exceptions) => JSON.stringify({ floors: [{ name: 'web', include: 'src/**', ...floor, exceptions }] });
    const base = config({ lines: 80, branches: 80 }, { 'src/a.ts': { lines: 50, reason: 'x' }, 'src/b.ts': { branches: 60, reason: 'x' } });
    const worse = config({ lines: 75, branches: 80 }, { 'src/a.ts': { lines: 40, reason: 'x' }, 'src/b.ts': { branches: 60, reason: 'x' }, 'src/c.ts': { lines: 10, reason: 'x' } });
    assert.deepEqual(findRaises(readFloors(base), readFloors(worse)).map((r) => r.key).sort(), ['web:lines', 'web:src/a.ts:lines', 'web:src/b.ts:lines', 'web:src/c.ts:branches', 'web:src/c.ts:lines']);
    const traded = config({ lines: 80, branches: 80 }, { 'src/a.ts': { lines: 45, branches: 85, reason: 'x' }, 'src/b.ts': { branches: 60, reason: 'x' } });
    assert.deepEqual(findRaises(readFloors(base), readFloors(traded)).map((r) => r.key), ['web:src/a.ts:lines']);
    const better = config({ lines: 80, branches: 80 }, { 'src/a.ts': { lines: 60, reason: 'x' } });
    assert.deepEqual(findRaises(readFloors(base), readFloors(better)), []);
  });

  it('counts a new allow pattern in the web shared-import baseline as a raise, so widening the allowlist needs a declaration (#2107)', () => {
    const readImports = read('scripts/web-shared-imports-baseline.json');
    const base = JSON.stringify({ $allowed: [{ pattern: '^format', reason: 'r' }], getSportDefinition: 3 });
    const head = JSON.stringify({ $allowed: [{ pattern: '^format', reason: 'r' }, { pattern: '^get', reason: 'r' }], getSportDefinition: 2 });
    assert.deepEqual(findRaises(readImports(base), readImports(head)), [{ key: '$allowed:^get', was: 0, now: 1 }]);
  });

  it('refuses a declared raise with no reason', () => {
    const text = JSON.stringify({ raises: [{ file: 'f.json', key: 'a.tsx', now: 2, reason: ' ' }] });
    assert.throws(() => declaredRaises(text, 'f.json'), /needs a reason/);
  });

  it('reads every real baseline file without losing an entry', () => {
    for (const { file, read: readBaseline } of BASELINES) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      const entries = readBaseline(text);
      // The duplicate baseline can shrink to no pair at all; it must still read every pair it lists.
      if (file === 'scripts/duplicate-baseline.json') {
        assert.equal(entries.size, (JSON.parse(text).pairs ?? []).length, `${file} lost a pair`);
        continue;
      }
      // A baseline whose last grandfathered entry is gone lists only its comment, and reads as empty.
      if (file.endsWith('.json') && Object.keys(JSON.parse(text)).every((key) => key.startsWith('$'))) {
        assert.equal(entries.size, 0, `${file} lists no entry but read some`);
        continue;
      }
      assert.ok(entries.size > 0, `${file} read as empty`);
    }
    const listed = readFileSync(new URL('../eslint-rules/query-states-baseline.mjs', import.meta.url), 'utf8');
    const quotedPaths = listed.match(/['"]clients\/poolmaster\/[^'"]+['"]/g) ?? [];
    assert.equal(read('eslint-rules/query-states-baseline.mjs')(listed).size, quotedPaths.length);
  });

  it('finds a key repeated within one object, as a bad merge leaves it, and passes the same key in separate objects or a quoted value', () => {
    const merged = '{ "raises": [ { "file": "f.json", "key": "a", "now": 0, "reason": "r", "key": "b", "now": 0 }, { "key": "a", "note": "\\"key\\"" } ] }';
    assert.deepEqual(duplicateKeys(merged), ['key', 'now']);
    assert.deepEqual(duplicateKeys('{ "a": { "key": 1 }, "b": { "key": 2 }, "c": ["key", "key"] }'), []);
  });

  it('reads every real baseline file and the raises file with no key repeated in one object', () => {
    for (const file of [RAISES_FILE, ...BASELINES.map((baseline) => baseline.file).filter((name) => name.endsWith('.json'))]) {
      assert.deepEqual(duplicateKeys(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')), [], `${file} repeats a key`);
    }
  });

  it('measures against HEAD^1 in CI, the merge-base with origin/main locally, and an override over both', () => {
    assert.equal(resolveBaseRef({ CI: 'true' }, () => 'abc'), 'HEAD^1');
    assert.equal(resolveBaseRef({}, (ref) => (ref === 'origin/main' ? 'abc' : null)), 'abc');
    assert.equal(resolveBaseRef({ CI: 'true', BASELINE_BASE_REF: 'v1' }, () => 'abc'), 'v1');
  });
});
