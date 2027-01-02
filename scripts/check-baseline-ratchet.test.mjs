import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { BASELINES, declaredRaises, duplicateKeys, findRaises, mergeEntries, RAISES_FILE, resolveBaseRef, undeclared, withoutNewTicketNames } from './check-baseline-ratchet.mjs';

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

  it('reads a listed-files list as one entry per listed file, so a file added back is caught', () => {
    const readList = read('scripts/sport-registry-frozen.json');
    const base = readList("/**\n * 'not/a/file.tsx' in a comment\n */\nexport const X = [\n  'a.tsx',\n];\n");
    const head = readList("export const X = [\n  'a.tsx',\n  'b.tsx',\n];\n");
    assert.deepEqual(findRaises(base, head), [{ key: 'b.tsx', was: 0, now: 1 }]);
  });

  it('reads a list written in double quotes the same as single, so a reformat does not read as every file removed', () => {
    const readList = read('scripts/sport-registry-frozen.json');
    const single = readList("export const X = [\n  'a.tsx',\n  'b.tsx',\n];\n");
    const double = readList('export const X = [\n  "a.tsx",\n  "b.tsx",\n];\n');
    assert.deepEqual([...double], [...single]);
  });

  it('lets a raise through only when it is declared for that file at exactly its new count', () => {
    const raises = [{ key: 'a.tsx', was: 1, now: 3 }, { key: 'b.tsx', was: 0, now: 1 }];
    const text = JSON.stringify({ raises: [
      { file: 'scripts/text-style-baseline.json', key: 'a.tsx', now: 3, reason: 'the scanner now counts leading-' },
      { file: 'scripts/titled-tile-baseline.json', key: 'b.tsx', now: 1, reason: 'another file' },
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

  it('refuses a declared raise with no reason', () => {
    const text = JSON.stringify({ raises: [{ file: 'f.json', key: 'a.tsx', now: 2, reason: ' ' }] });
    assert.throws(() => declaredRaises(text, 'f.json'), /needs a reason/);
  });

  it('reads every real baseline file without losing an entry', () => {
    for (const { file, read: readBaseline } of BASELINES) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      const entries = readBaseline(text);
      // A baseline whose last grandfathered entry is gone lists only its comment, and reads as
      // holding no entry.
      if (file.endsWith('.json') && Object.keys(JSON.parse(text)).every((key) => key.startsWith('$'))) {
        assert.equal(entries.size, 0, `${file} lists no entry but read some`);
        continue;
      }
      assert.ok(entries.size > 0, `${file} read as empty`);
    }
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

  describe('the retired names, one set across the old file and a file per ticket', () => {
    /** The undeclared raises of a head against a base, each given as [old file, ...ticket files]. */
    const raisesOf = (baseFiles, headFiles, declared = new Map()) => {
      const base = mergeEntries(baseFiles.map((file) => new Map(Object.entries(file))));
      const [, ...headTickets] = headFiles.map((file) => new Map(Object.entries(file)));
      const head = mergeEntries(headFiles.map((file) => new Map(Object.entries(file))));
      return undeclared(withoutNewTicketNames(findRaises(base, head), base, mergeEntries(headTickets)), declared);
    };

    it('lets a name new to the whole set through when its ticket\'s own file lists it, with no declared raise', () => {
      assert.deepEqual(raisesOf([{ old: 3 }], [{ old: 3 }, { fresh: 7 }]), []);
    });

    it('still asks a declared raise of a new name added to the old single file', () => {
      assert.deepEqual(raisesOf([{ old: 3 }], [{ old: 3, fresh: 7 }]), [{ key: 'fresh', was: 0, now: 7 }]);
    });

    it('refuses a raised count of a name a ticket\'s file already listed, and lets it through only when declared', () => {
      assert.deepEqual(raisesOf([{}, { fresh: 7 }], [{}, { fresh: 8 }]), [{ key: 'fresh', was: 7, now: 8 }]);
      assert.deepEqual(raisesOf([{}, { fresh: 7 }], [{}, { fresh: 8 }], new Map([['fresh', 8]])), []);
    });

    it('treats a name the base lists in the old file, taken out and listed in a ticket\'s file with more uses, as a raise and not as new', () => {
      assert.deepEqual(raisesOf([{ old: 3 }], [{}, { old: 5 }]), [{ key: 'old', was: 3, now: 5 }]);
    });

    it('treats a name moved from one ticket\'s file to another with more uses as a raise', () => {
      assert.deepEqual(raisesOf([{}, { a: 1 }], [{}, {}, { a: 2 }]), [{ key: 'a', was: 1, now: 2 }]);
    });

    it('passes a name moved between files at the same or a lower count', () => {
      assert.deepEqual(raisesOf([{ old: 3 }], [{}, { old: 3 }]), []);
      assert.deepEqual(raisesOf([{ old: 3 }], [{}, { old: 1 }]), []);
    });

    it('reads a name listed with no count yet as no raise: the retired names check refuses it until it is measured', () => {
      assert.deepEqual([...mergeEntries([new Map([['a', null]])])], [['a', 0]]);
    });

    it('names the folder beside the old file in BASELINES', () => {
      assert.equal(BASELINES.find(({ file }) => file === 'scripts/retired-names.json').folder, 'scripts/retired-names');
    });
  });
});
