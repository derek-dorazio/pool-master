import { createHash } from 'node:crypto';
import type { JobLockKey } from './job-lock';

/**
 * How long after `start` a sweep first runs: a time within `withinMs` taken from its lock key, so
 * sweeps started together don't all reach the database on the same tick, and each comes at the same
 * time after every start.
 */
export function firstRunAfterMsOf(lockKey: JobLockKey, withinMs: number): number {
  return createHash('sha256').update(lockKey).digest().readUInt32BE(0) % withinMs;
}
