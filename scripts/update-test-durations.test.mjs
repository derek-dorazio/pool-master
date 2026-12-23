import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

import { combineSamples, parseJobLog, projectShards, shardCounts } from './update-test-durations.mjs';

const require = createRequire(import.meta.url);
const { planShards } = require('../tests/support/duration-sequencer.cjs');
import { seasonFiles, seasonShards } from './season-shards.mjs';

describe('planShards (tests/support/duration-sequencer.cjs)', () => {
  it('puts the two slowest files in different shards, which a split by file count did not', () => {
    const seconds = { 'a.ts': 300, 'b.ts': 200, 'c.ts': 60, 'd.ts': 50, 'e.ts': 40, 'f.ts': 30 };
    const plan = planShards(Object.keys(seconds), seconds, 3);
    const shardOf = (file) => plan.findIndex((shard) => shard.files.includes(file));
    assert.notEqual(shardOf('a.ts'), shardOf('b.ts'));
    assert.deepEqual(plan.map((shard) => shard.seconds), [300, 200, 180]);
  });

  it('runs every file in exactly one shard', () => {
    const files = Array.from({ length: 50 }, (_, i) => `f${i}.ts`);
    const seconds = Object.fromEntries(files.map((file, i) => [file, (i * 37) % 23]));
    const all = planShards(files, seconds, 6).flatMap((shard) => shard.files);
    assert.deepEqual([...all].sort(), [...files].sort());
  });

  it('gives every shard the same plan whatever order Jest lists the files in', () => {
    const seconds = { 'a.ts': 5, 'b.ts': 5, 'c.ts': 5, 'd.ts': 5 };
    const forward = planShards(['a.ts', 'b.ts', 'c.ts', 'd.ts'], seconds, 2);
    const backward = planShards(['d.ts', 'c.ts', 'b.ts', 'a.ts'], seconds, 2);
    assert.deepEqual(forward, backward);
  });

  it('counts a file with no recorded time as the median of the recorded ones', () => {
    const plan = planShards(['known1.ts', 'known2.ts', 'known3.ts', 'new.ts'], { 'known1.ts': 10, 'known2.ts': 20, 'known3.ts': 90 }, 1);
    assert.equal(plan[0].seconds, 140);
  });

  it('refuses a shard count that is not a positive whole number', () => {
    assert.throws(() => planShards(['a.ts'], {}, 0), /positive integer/);
  });
});

describe('parseJobLog', () => {
  it('times each file from the line before its PASS or FAIL line, starting at the --shard command', () => {
    const log = [
      '﻿2026-12-03T20:00:00.0000000Z ##[group]Run npm ci',
      '2026-12-03T20:01:00.0000000Z > jest --config tests/integration/jest.config.js --forceExit --shard=1/6 --coverage',
      '2026-12-03T20:01:30.5000000Z PASS tests/integration/a.integration.ts (12.1 s)',
      '2026-12-03T20:01:31.0000000Z   noise between files',
      '2026-12-03T20:01:40.5000000Z FAIL tests/integration/b.integration.ts',
    ].join('\n');
    assert.deepEqual(parseJobLog(log), [
      { file: 'tests/integration/a.integration.ts', seconds: 30.5 },
      { file: 'tests/integration/b.integration.ts', seconds: 10 },
    ]);
  });

  it('reads nothing from a log with no --shard command, so a non-shard job adds no samples', () => {
    assert.deepEqual(parseJobLog('2026-12-03T20:01:30.5000000Z PASS tests/integration/a.integration.ts'), []);
  });
});

describe('combineSamples', () => {
  it('keeps each file\'s median across runs and drops files that no longer exist', () => {
    const samples = [
      { file: 'b.ts', seconds: 10 },
      { file: 'b.ts', seconds: 30 },
      { file: 'b.ts', seconds: 11 },
      { file: 'a.ts', seconds: 4 },
      { file: 'gone.ts', seconds: 99 },
    ];
    assert.deepEqual(combineSamples(samples, (file) => file !== 'gone.ts'), { 'a.ts': 4, 'b.ts': 11 });
  });
});

describe('shardCounts and projectShards', () => {
  it('reads each suite\'s shard count from the CI workflow as it stands', () => {
    const counts = shardCounts(fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
    assert.deepEqual(Object.keys(counts).sort(), ['functional-api', 'integration']);
    assert.ok(counts.integration > 1 && counts['functional-api'] > 1);
  });

  it('projects the slowest shard for each candidate count from one suite\'s files only', () => {
    const seconds = { 'tests/integration/a.ts': 120, 'tests/integration/b.ts': 60, 'tests/functional/x.ts': 600 };
    assert.deepEqual(projectShards(seconds, 'tests/integration/', [1, 2]), [
      { count: 1, maxMinutes: 3, minMinutes: 3 },
      { count: 2, maxMinutes: 2, minMinutes: 1 },
    ]);
  });
});

describe('seasonShards (scripts/season-shards.mjs)', () => {
  it('takes the fewest shards whose slowest one fits the budget, so a longer suite gets more shards', () => {
    // 1420 s fits two 12-minute shards (480+200+40 and 400+300); two more 500 s files need four.
    const seconds = { 'a.ts': 480, 'b.ts': 400, 'c.ts': 300, 'd.ts': 200, 'e.ts': 40 };
    assert.deepEqual(seasonShards(Object.keys(seconds), seconds, 12), [1, 2]);
    assert.deepEqual(seasonShards([...Object.keys(seconds), 'f.ts', 'g.ts'], { ...seconds, 'f.ts': 500, 'g.ts': 500 }, 12), [1, 2, 3, 4]);
  });

  it('gives a file longer than the budget a shard of its own and never more shards than files', () => {
    assert.deepEqual(seasonShards(['long.ts', 'short.ts'], { 'long.ts': 3600, 'short.ts': 60 }, 12), [1, 2]);
    assert.deepEqual(seasonShards(['a.ts'], { 'a.ts': 3600 }, 12), [1]);
  });

  it('lists the season row files in the folder, and none of its helpers', () => {
    const files = seasonFiles();
    assert.ok(files.includes('tests/season/season.season.ts'));
    assert.ok(files.every((file) => file.startsWith('tests/season/') && file.endsWith('.season.ts')));
  });
});
