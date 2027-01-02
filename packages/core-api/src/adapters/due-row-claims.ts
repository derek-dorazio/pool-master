/**
 * The locking reads that claim due rows (#3154): `FOR UPDATE SKIP LOCKED`, which Prisma has no
 * API for, so two tasks never claim the same row. Each answers the ids it locked; the caller
 * marks them claimed in the same transaction. Like the row locks (`row-locks.ts`), this holds the
 * full client, takes no transaction argument and runs on the unit of work that is open; with none
 * open the rows would be unlocked before the caller marked them, so claiming throws.
 */
import type { Guarded } from '../core/unit-of-work';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { EmailTemplateKey } from '@poolmaster/shared/domain';
import { inUnitOfWork } from '../core/unit-of-work';

export class DueRowClaims {
  constructor(private readonly client: Pick<PrismaClient, '$queryRaw'> & Guarded) {}

  private held(): Pick<PrismaClient, '$queryRaw'> {
    if (!inUnitOfWork()) throw new Error('Due rows were claimed outside a unit of work, where their locks are released at once. Claim them inside the transaction that marks them.');
    return this.client;
  }

  /**
   * Up to `limit` emails due at `now`, those of `firstTemplateKeys` first, then by when each is
   * due. A SENDING row whose claim ran out is due again.
   */
  async dueEmailMessageIds(now: Date, limit: number, firstTemplateKeys: readonly EmailTemplateKey[]): Promise<string[]> {
    const firstKeys = [...firstTemplateKeys];
    const due = await this.held().$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "email_messages"
        WHERE "status" IN ('QUEUED', 'SENDING') AND "next_attempt_at" <= ${now}
        ORDER BY ("template_key"::text = ANY(${firstKeys}::text[])) DESC, "next_attempt_at"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
    return due.map((row) => row.id);
  }

  /**
   * Up to `limit` background jobs the runner claims at `now`, oldest first, each with what it is
   * due for (`jobDueFor`): a try, or its close.
   */
  async dueBackgroundJobs(now: Date, limit: number): Promise<{ id: string; dueFor: ClaimedJobDueFor }[]> {
    return this.held().$queryRaw<{ id: string; dueFor: ClaimedJobDueFor }[]>`
        SELECT j."id", ${jobDueFor(now)} AS "dueFor" FROM "background_jobs" j
        WHERE ${claimable(now)}
        ORDER BY j."run_at", j."created_at"
        LIMIT ${limit}
        FOR UPDATE OF j SKIP LOCKED`;
  }

  /**
   * Whether any background job is due to be claimed at `now`: the runner's idle poll, one read
   * with no lock and no transaction. The same rule as the claim's (`jobDueFor`).
   */
  async anyBackgroundJobDue(now: Date): Promise<boolean> {
    const due = await this.client.$queryRaw<unknown[]>`SELECT 1 FROM "background_jobs" j WHERE ${claimable(now)} LIMIT 1`;
    return due.length > 0;
  }

  /**
   * Up to `limit` job items due at `now`, oldest first: queued ones whose time has come and
   * running ones whose lease ran out.
   */
  async dueJobItemIds(now: Date, limit: number): Promise<string[]> {
    const due = await this.held().$queryRaw<{ id: string }[]>`
        SELECT i."id" FROM "job_items" i
        WHERE ${itemDue(now)}
        ORDER BY i."run_at", i."created_at"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
    return due.map((row) => row.id);
  }

  /** Whether any job item is due at `now`: the item slots' idle poll, one read with no lock. The claim's rule (`dueJobItemIds`). */
  async anyJobItemDue(now: Date): Promise<boolean> {
    const due = await this.client.$queryRaw<unknown[]>`SELECT 1 FROM "job_items" i WHERE ${itemDue(now)} LIMIT 1`;
    return due.length > 0;
  }
}

/**
 * What the job claim takes a job for, of `jobDueFor`'s answers: a try of its work, or its close.
 * Never one waiting on its items (`WAITING_ON_ITEMS`), nor one due for nothing yet (null).
 */
export type ClaimedJobDueFor = 'TRY' | 'CLOSE';

/**
 * What a job (`j`) is due for at `now` (#4552): the one statement of it, which nothing else repeats.
 *
 * | Answer | When |
 * |---|---|
 * | a try | QUEUED and due; or RUNNING, its lease lapsed, and its step is not ITEMS |
 * | waiting on its items | RUNNING, step ITEMS, and an item is QUEUED or RUNNING |
 * | its close | RUNNING, step ITEMS, and no item is QUEUED or RUNNING |
 *
 * A job waiting on its items holds no lease and no slot; the claim takes only a try and a close.
 * `step` is read here and nowhere else to decide anything.
 */
function jobDueFor(now: Date): Prisma.Sql {
  return Prisma.sql`(CASE
          WHEN j."status" = 'QUEUED' THEN (CASE WHEN j."run_at" <= ${now} THEN 'TRY' END)
          WHEN j."status" <> 'RUNNING' THEN NULL
          WHEN j."step" IS DISTINCT FROM 'ITEMS' THEN (CASE WHEN j."lease_until" <= ${now} THEN 'TRY' END)
          WHEN EXISTS (SELECT 1 FROM "job_items" i WHERE i."job_id" = j."id" AND i."status" IN ('QUEUED', 'RUNNING')) THEN 'WAITING_ON_ITEMS'
          ELSE 'CLOSE'
        END)`;
}

/**
 * The jobs a claim takes at `now`: those `jobDueFor` says are due for a try or their close. The
 * first test only narrows the read, so it uses the status and run-time index and never reads the
 * jobs queued for later: every job `jobDueFor` can answer for is QUEUED and due, or RUNNING. The
 * rule is `jobDueFor`'s.
 */
function claimable(now: Date): Prisma.Sql {
  return Prisma.sql`((j."status" = 'QUEUED' AND j."run_at" <= ${now}) OR j."status" = 'RUNNING') AND ${jobDueFor(now)} IN ('TRY', 'CLOSE')`;
}

/** The items (`i`) an item slot claims at `now`: queued and due, or running with a lapsed lease. */
function itemDue(now: Date): Prisma.Sql {
  return Prisma.sql`((i."status" = 'QUEUED' AND i."run_at" <= ${now}) OR (i."status" = 'RUNNING' AND i."lease_until" <= ${now}))`;
}
