/**
 * The full run's check of declared query ceilings (#3830), for a run split into shards: each
 * shard's teardown writes its recorder's answer to `shard-<n>.json` in one folder, and the
 * aggregate CI job fails on a ceiling no shard needed. It fails closed: a shard whose file is
 * missing or unreadable fails the check, named, so it never passes on part of the run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { UnneededCeilingsAnswerSchema, describeUnneededCeilings, unneededInEveryShard, type UnneededCeiling } from '../support/query-budget';

/** The file a shard's teardown writes its answer to, in `folder`. */
export function queryCeilingShardFile(folder: string, shard: number): string {
  return path.join(folder, `shard-${String(shard)}.json`);
}

/** The failure message for shards 1 to `shardCount` in `folder`, or null when every declared ceiling was needed by one of them. */
export function queryCeilingShardsFailure(folder: string, shardCount: number): string | null {
  const answers: UnneededCeiling[][] = [];
  const unread: string[] = [];
  for (let shard = 1; shard <= shardCount; shard += 1) {
    const file = queryCeilingShardFile(folder, shard);
    try {
      answers.push(UnneededCeilingsAnswerSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))).unneeded);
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
