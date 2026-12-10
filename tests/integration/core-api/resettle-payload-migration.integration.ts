/**
 * The automatic Re-settle migration's job rewrite (#3060), in real Postgres: a Re-settle's slot job
 * and close job queued before the deploy, in the old payload shape, are rewritten as a root admin's
 * press first asked for when it was asked for, which each job's own schema then reads, and a second
 * run changes nothing. The migration has already run on this database, so the test writes rows in
 * the old shape and runs its background job statement again. No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, JobTrigger } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { BACKGROUND_JOB_PAYLOADS } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import { ResettleOf } from '../../../packages/core-api/src/modules/events/slot-resettle-job-requests';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271219008800_slot_resettled_automatically_email/migration.sql');

/** The migration's one statement over background jobs, run again over the rows the test writes. */
async function runJobRewrite(): Promise<void> {
  const statements = readFileSync(MIGRATION, 'utf8')
    .split('\n').filter((line) => !line.startsWith('--')).join('\n')
    .split(';').map((statement) => statement.trim()).filter((statement) => statement.startsWith('UPDATE "background_jobs"'));
  expect(statements).toHaveLength(1);
  await getPrisma().$executeRawUnsafe(statements[0] ?? '');
}

const REQUESTED = '2027-01-10T12:00:00.000Z';
const GIVE_UP = '2027-01-11T12:00:00.000Z';

describe('the automatic Re-settle migration\'s job rewrite', () => {
  it('rewrites a slot job and a close job queued in the old shape as a root admin\'s press first asked for when it was asked for, which each job\'s schema reads, leaves a new-shape correction\'s job as it is, and a second run changes nothing', async () => {
    const prisma = getPrisma();
    const [slot, event] = [randomUUID(), randomUUID()];
    const rows: Array<[BackgroundJobType, object]> = [
      [BackgroundJobType.RESETTLE_SLOT_CONTESTS, { seasonSlotId: slot, sportEventId: event, requestedAt: REQUESTED }],
      [BackgroundJobType.CLOSE_RESETTLED_SLOT_FINDINGS, { seasonSlotId: slot, sportEventId: event, requestedAt: REQUESTED, giveUpAt: GIVE_UP }],
      [BackgroundJobType.RESETTLE_SLOT_CONTESTS, { of: ResettleOf.CORRECTION, seasonSlotId: slot, sportEventId: event, requestedAt: GIVE_UP, askedAt: REQUESTED }],
    ];
    const ids: string[] = [];
    for (const [type, payload] of rows) {
      // poolmaster-allow-query-in-loop: one row per shape, three in all
      ids.push((await prisma.backgroundJob.create({ data: { type, payload, trigger: JobTrigger.SYSTEM }, select: { id: true } })).id);
    }
    const payloads = async () => (await prisma.backgroundJob.findMany({ where: { id: { in: ids } }, select: { id: true, payload: true } }))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((row) => row.payload);
    rows.forEach(([type, payload], index) => {
      expect([index, BACKGROUND_JOB_PAYLOADS[type].safeParse(payload).success]).toEqual([index, index === 2]);
    });

    await runJobRewrite();
    const rewritten = await payloads();

    expect(rewritten).toEqual([
      { of: ResettleOf.ROOT_ADMIN, seasonSlotId: slot, sportEventId: event, requestedAt: REQUESTED, askedAt: REQUESTED },
      { of: ResettleOf.ROOT_ADMIN, seasonSlotId: slot, sportEventId: event, requestedAt: REQUESTED, askedAt: REQUESTED, giveUpAt: GIVE_UP },
      { of: ResettleOf.CORRECTION, seasonSlotId: slot, sportEventId: event, requestedAt: GIVE_UP, askedAt: REQUESTED },
    ]);
    rows.forEach(([type], index) => {
      expect([index, BACKGROUND_JOB_PAYLOADS[type].safeParse(rewritten[index]).success]).toEqual([index, true]);
    });

    await runJobRewrite();
    await expect(payloads()).resolves.toEqual(rewritten);
  });
});
