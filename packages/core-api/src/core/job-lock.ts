import { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { onlyOne } from '@poolmaster/shared/domain';
import { RequiredEnvMissingError } from './config';

/**
 * Every recurring job's lock (#1159): one closed list, so two jobs never share one by accident. The
 * value names the lock in the database and the job in the logs; a new recurring job adds a member.
 */
export const JobLockKey = {
  CHAMPIONSHIP_YEAR_SETTLE: 'championship-year-settle',
  EVENT_LIFECYCLE_SWEEP: 'event-lifecycle-sweep',
  NIGHTLY_CLEANUP: 'nightly-cleanup',
  NOTIFICATIONS_DUE_COMMISSIONER_NOTICES: 'notifications-due:COMMISSIONER_NOTICES',
  NOTIFICATIONS_DUE_DRAFT_EVENT_NOTICES: 'notifications-due:DRAFT_EVENT_NOTICES',
  NOTIFICATIONS_DUE_DRAW_RECEIPTS: 'notifications-due:DRAW_RECEIPTS',
  NOTIFICATIONS_DUE_ENTRY_REMINDERS: 'notifications-due:ENTRY_REMINDERS',
  NOTIFICATIONS_DUE_MEMBER_JOINED_NOTICES: 'notifications-due:MEMBER_JOINED_NOTICES',
  NOTIFICATIONS_DUE_PLAN_PREVIEW_NOTICES: 'notifications-due:PLAN_PREVIEW_NOTICES',
  SPORT_EVENT_AUTO_RELEASE: 'sport-event-auto-release',
  SQUARES_AUTO_DRAW: 'squares-auto-draw',
  SWEEPSTAKES_AUTO_DRAW: 'sweepstakes-auto-draw',
  SYNC_TICK: 'sync-tick',
} as const;
export type JobLockKey = (typeof JobLockKey)[keyof typeof JobLockKey];

/**
 * Each background job runs on one server task at a time (#1159). Every task that runs the
 * background work starts the schedulers, prod runs two, and a deploy overlaps old and new;
 * without this, each tick's provider calls, score writes and email fan-out happen once per task.
 */
export interface JobLock {
  /**
   * Runs `work` and resolves true when this task holds the lock named `key`, taking it if no
   * task does. Resolves false without running it while another task holds it.
   */
  runExclusive(key: JobLockKey, work: () => Promise<void>): Promise<boolean>;
}

/**
 * A Postgres session advisory lock per job, taken with `pg_try_advisory_lock`. The task that
 * takes a job's lock keeps it from tick to tick until it stops, so the job runs on that task
 * alone: a lock released after each tick would only keep two tasks' ticks from overlapping, and
 * each would still run the job on its own timer. When the holder stops or dies, its connection
 * closes, Postgres releases the lock, and another task takes the job at its next tick.
 *
 * The locks live on a connection of their own: a session lock belongs to the connection that
 * took it, and the app's client hands each query whichever pooled connection is free. That
 * connection is never closed for idling. Should it drop and reconnect all the same, its locks
 * are gone, and Postgres's own lock table tells this task so at its next tick.
 */
export class PostgresJobLock implements JobLock {
  private client?: PrismaClient;
  /** The locks this task held at its last tick, so taking or losing one is logged once. */
  private readonly held = new Set<JobLockKey>();

  constructor(
    private readonly databaseUrl: string | undefined,
    private readonly logger?: FastifyBaseLogger,
  ) {}

  async runExclusive(key: JobLockKey, work: () => Promise<void>): Promise<boolean> {
    if (!(await this.hold(key))) {
      return false;
    }
    await work();
    return true;
  }

  /** Disconnecting ends the session, which releases every lock this task holds. */
  async close(): Promise<void> {
    this.held.clear();
    await this.client?.$disconnect();
  }

  private async hold(key: JobLockKey): Promise<boolean> {
    // A lock this session already holds is not taken again: Postgres counts each repeat take of a
    // session lock, and one release would no longer free it. pg_locks splits a bigint key into
    // classid (high 32 bits) and objid (low 32 bits); CASE fixes the order, which OR would not.
    // A Postgres advisory lock, which Prisma has no API for: one of the few raw statements (`repository-client.ts`).
    const rows = await this.connection().$queryRaw<Array<{ held: boolean }>>`
      SELECT CASE WHEN EXISTS (
          SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND objsubid = 1 AND granted AND pid = pg_backend_pid()
            AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(${key}, 0)
        ) THEN true
        ELSE pg_try_advisory_lock(hashtextextended(${key}, 0)) END AS held`;
    // A SELECT with no FROM answers exactly one row.
    const { held } = onlyOne(rows, 'advisory lock read');
    if (held && !this.held.has(key)) {
      this.held.add(key);
      this.logger?.info({ key }, 'This task took a background job lock and now runs the job');
    } else if (!held && this.held.delete(key)) {
      this.logger?.warn({ key }, 'This task lost a background job lock and no longer runs the job');
    }
    return held;
  }

  private connection(): PrismaClient {
    if (!this.client) {
      if (!this.databaseUrl) {
        throw new RequiredEnvMissingError(
          'DATABASE_URL',
          'background jobs take their locks in the database',
          'Set it to the app database.',
        );
      }
      this.client = new PrismaClient({ datasourceUrl: jobLockConnectionUrl(this.databaseUrl) });
    }
    return this.client;
  }
}

/** The app's database URL, on a pool of exactly one connection that is never closed for idling. */
export function jobLockConnectionUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('max_idle_connection_lifetime', String(IDLE_LIFETIME_SECONDS));
  return url.toString();
}

/** A year: the connection idles between ticks, holding its locks, for as long as the task runs. */
const IDLE_LIFETIME_SECONDS = 365 * 24 * 60 * 60;
