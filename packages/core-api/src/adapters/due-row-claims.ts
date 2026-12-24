/**
 * The locking reads that claim due rows (#3154): `FOR UPDATE SKIP LOCKED`, which Prisma has no
 * API for, so two tasks never claim the same row. Each answers the ids it locked; the caller
 * marks them claimed in the same transaction. Like the row locks (`row-locks.ts`), this holds the
 * full client, takes no transaction argument and runs on the unit of work that is open; with none
 * open the rows would be unlocked before the caller marked them, so claiming throws.
 */
import type { Guarded } from '../core/unit-of-work';
import type { PrismaClient } from '@prisma/client';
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
   * Up to `limit` background jobs due at `now`, oldest first: queued ones whose time has come and
   * running ones whose lease ran out. Its due rule is the job repository's idle check's: change
   * both together.
   */
  async dueBackgroundJobIds(now: Date, limit: number): Promise<string[]> {
    const due = await this.held().$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "background_jobs"
        WHERE ("status" = 'QUEUED' AND "run_at" <= ${now})
           OR ("status" = 'RUNNING' AND "lease_until" <= ${now})
        ORDER BY "run_at", "created_at"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
    return due.map((row) => row.id);
  }
}
