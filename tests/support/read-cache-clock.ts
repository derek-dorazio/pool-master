/**
 * Each API task keeps an event field it read for 30 seconds (#1163). A test that reads one,
 * changes what it comes from without a write that forgets it, and reads it again moves the clock
 * past the TTL between the reads, as a viewer's next poll would be: only `Date` moves, so timers,
 * Prisma and Fastify run as usual. Call `restoreReadCacheClock` after the test.
 */
import { jest } from '@jest/globals';
import type { PrismaClient } from '@prisma/client';
import { readCacheTtlMs } from '../../packages/core-api/src/core/read-cache';

export function passReadCacheTtl(): void {
  jest.useFakeTimers({
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
      'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
      'setTimeout', 'clearTimeout',
    ],
    now: Date.now() + readCacheTtlMs(process.env, 'EVENT_FIELD_CACHE_TTL_MS') + 1,
  });
}

export function restoreReadCacheClock(): void {
  jest.useRealTimers();
}

/**
 * Gets the contest's next board computed afresh (#3114), for a test that changes what the board is
 * computed from in the database directly: a row written by the test moves none of the board's key,
 * so the board each API task keeps would still answer. Moving the contest's version (the key's
 * structural part) makes the next read wait for a new board, as it would after a write that tells.
 */
export async function forgetKeptLeaderboard(prisma: PrismaClient, contestId: string): Promise<void> {
  await prisma.contest.update({ where: { id: contestId }, data: { updatedAt: new Date(Date.now() + 1) } });
}
