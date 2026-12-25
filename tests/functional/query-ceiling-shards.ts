/**
 * The full run's check of declared query ceilings (#3830), for a run split into shards: each
 * shard's teardown writes its recorder's answer, with how many shards the run has, to
 * `shard-<n>.json` in one folder, and the aggregate CI job fails on a ceiling no shard needed. It
 * fails closed: a shard whose file is missing or unreadable fails the check, named, so it never
 * passes on part of the run; so do no files at all, or files that disagree on the shard count.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { UnneededCeilingsAnswerSchema, describeUnneededCeilings, unneededInEveryShard, type UnneededCeiling } from '../support/query-budget';

/** What a shard's teardown writes: its recorder's answer and the run's shard count. */
const ShardAnswerSchema = UnneededCeilingsAnswerSchema.extend({ shardCount: z.number().int().positive() });

/** The file a shard's teardown writes its answer to, in `folder`. */
export function queryCeilingShardFile(folder: string, shard: number): string {
  return path.join(folder, `shard-${String(shard)}.json`);
}

/** The failure message for the shards' answers in `folder`, or null when every declared ceiling was needed by one of them. */
export function queryCeilingShardsFailure(folder: string): string | null {
  const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^shard-\d+\.json$/.test(name)) : [];
  const counts = new Set<number>();
  for (const name of files) {
    try {
      counts.add(ShardAnswerSchema.parse(JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'))).shardCount);
    } catch {
      // Named below with its shard.
    }
  }
  if (counts.size !== 1) {
    return `The query ceiling check cannot tell how many functional shards the run has: ${counts.size === 0 ? `no readable shard answer in ${folder}` : `the shard answers disagree (${[...counts].join(', ')})`}.`;
  }
  const [shardCount = 0] = counts;
  const answers: UnneededCeiling[][] = [];
  const unread: string[] = [];
  for (let shard = 1; shard <= shardCount; shard += 1) {
    const file = queryCeilingShardFile(folder, shard);
    try {
      answers.push(ShardAnswerSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))).unneeded);
    } catch (error) {
      unread.push(`  shard ${String(shard)} of ${String(shardCount)}: ${file} (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`);
    }
  }
  if (unread.length > 0) {
    return ['The query ceiling check has no answer from every functional shard, so it cannot tell which ceilings the run needed:', ...unread].join('\n');
  }
  const unneeded = unneededInEveryShard(answers);
  return unneeded.length === 0 ? null : describeUnneededCeilings(unneeded);
}
