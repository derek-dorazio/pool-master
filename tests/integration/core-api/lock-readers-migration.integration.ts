/**
 * The migrated database after #3078's lock readers (folded into the baseline by the 12-25 squash): the retired
 * REOPEN_EVENT_CONTESTS job type is gone with its rows, every other job type is kept, and the
 * lock sweeps' reads of `locks_at` have their indexes.
 */
import { expect } from '@jest/globals';
import { BackgroundJobType } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('the migrated job types and lock indexes (#3078)', () => {
  it('leaves the job type enum every job type but the retired REOPEN_EVENT_CONTESTS, so the database refuses a job of that type', async () => {
    const values = (await getPrisma().$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT "enumlabel" AS "value" FROM "pg_enum" JOIN "pg_type" ON "pg_type"."oid" = "pg_enum"."enumtypid" WHERE "pg_type"."typname" = 'PrismaBackgroundJobType'`,
    )).map((row) => row.value);

    expect([...values].sort()).toEqual(Object.values(BackgroundJobType).sort());
    expect(values).not.toContain('REOPEN_EVENT_CONTESTS');
    await expect(getPrisma().$executeRawUnsafe(`SELECT 'REOPEN_EVENT_CONTESTS'::"PrismaBackgroundJobType"`)).rejects.toThrow();
  });

  it('indexes the stored lock on Season slots and Games, which the go-live, draft and draw sweeps read', async () => {
    const indexes = (await getPrisma().$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT "indexname" AS "name" FROM "pg_indexes" WHERE "indexname" IN ('sport_league_season_competition_slots_locks_at_idx', 'sport_event_round_match_games_locks_at_idx')`,
    )).map((row) => row.name).sort();

    expect(indexes).toEqual(['sport_event_round_match_games_locks_at_idx', 'sport_league_season_competition_slots_locks_at_idx']);
  });
});
