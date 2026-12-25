/**
 * The migrated database after #3119 retired the status refresh jobs (folded into the baseline by
 * the 12-25 squash): the four retired status refresh job types are gone with their rows, and every job type the app still
 * queues is kept, the three slot fact jobs of a bracket write among them.
 */
import { expect } from '@jest/globals';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const RETIRED = ['REFRESH_SLOT_STATUS', 'REFRESH_EVENT_STATUS', 'REFRESH_SEASON_COMPETITION_STATUS', 'REFRESH_SEASON_PHASE_STATUS'] as const;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('the migrated job types without the status refreshes (#3119)', () => {
  it('leaves the job type enum every job type the app queues and none of the four status refreshes, so the database refuses a job of each', async () => {
    const values = (await getPrisma().$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT "enumlabel" AS "value" FROM "pg_enum" JOIN "pg_type" ON "pg_type"."oid" = "pg_enum"."enumtypid" WHERE "pg_type"."typname" = 'PrismaBackgroundJobType'`,
    )).map((row) => row.value);

    expect([...values].sort()).toEqual(Object.values(BackgroundJobType).sort());
    expect(values).toEqual(expect.arrayContaining([BackgroundJobType.REFRESH_SEASON_SLOT_DATES, BackgroundJobType.REFRESH_EVENT_LOCKS, BackgroundJobType.REFRESH_SLOT_TIEBREAKERS]));
    for (const retired of RETIRED) {
      expect(values).not.toContain(retired);
      await expect(getPrisma().$executeRawUnsafe(`SELECT '${retired}'::"PrismaBackgroundJobType"`)).rejects.toThrow();
    }
  });
});
