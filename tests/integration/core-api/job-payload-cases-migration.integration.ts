/**
 * The job payload cases migration (#3014), in real Postgres: every row of the five reshaped job
 * types is rewritten into its new payload, which the job's own schema then reads, and a second run
 * changes nothing. The migration has already run on this database, so the test writes rows in the
 * old shapes and runs its statements again. No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BackgroundJobType, JobTrigger } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { BACKGROUND_JOB_PAYLOADS } from '../../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';


beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271219008500_job_payload_cases/migration.sql');

/** The migration's statements, run again over the rows a test writes. */
async function runMigration(): Promise<void> {
  const statements = readFileSync(MIGRATION, 'utf8')
    .split('\n').filter((line) => !line.startsWith('--')).join('\n')
    .split(';').map((statement) => statement.trim()).filter((statement) => statement.length > 0);
  for (const statement of statements) {
    // poolmaster-allow-query-in-loop: the migration's five statements, in order
    await getPrisma().$executeRawUnsafe(statement);
  }
}

const QUEUED_AT = new Date('2027-01-10T12:00:00.000Z');

describe('the job payload cases migration', () => {
  it('rewrites each old payload into its case, which the job\'s schema reads, and a second run changes nothing', async () => {
    const prisma = getPrisma();
    const [league, season, event, slot, run, game] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const old: Array<[BackgroundJobType, object]> = [
      [BackgroundJobType.SETTLE_SLOT_CONTESTS, { seasonSlotId: slot, sportEventId: event, completed: true, settleAt: QUEUED_AT.toISOString() }],
      [BackgroundJobType.SYNC_LEAGUE_EVENTS, { sportLeagueId: league }],
      [BackgroundJobType.SYNC_LEAGUE_EVENTS, { sportLeagueId: league, sportLeagueSeasonId: season }],
      [BackgroundJobType.SYNC_EVENT_FIELD, { sportEventId: event, syncRunId: run }],
      [BackgroundJobType.SYNC_EVENT_SCORES, { sportEventId: event }],
      [BackgroundJobType.BUILD_PLAYER_TIER_SETS, { sportLeagueId: league, ratedAsOfSeasonSlotId: null, ratedAt: null }],
      [BackgroundJobType.BUILD_PLAYER_TIER_SETS, { sportLeagueId: league, ratedAsOfSeasonSlotId: slot, ratedAt: '2027-01-10T11:00:00.000Z' }],
      [BackgroundJobType.BUILD_PLAYER_TIER_SETS, { sportLeagueId: league, ratedAsOfSeasonSlotId: slot }],
      [BackgroundJobType.SCORE_GAME_PLAYERS, { sportLeagueId: league, sportEventId: event, sportEventRoundMatchGameIds: [game] }],
    ];
    const ids: string[] = [];
    for (const [type, payload] of old) {
      // poolmaster-allow-query-in-loop: one old-shape row per case, nine in all
      ids.push((await prisma.backgroundJob.create({ data: { type, payload, trigger: JobTrigger.SYSTEM, createdAt: QUEUED_AT }, select: { id: true } })).id);
    }
    const payloads = async () => (await prisma.backgroundJob.findMany({ where: { id: { in: ids } }, select: { id: true, payload: true } }))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((row) => row.payload);

    await runMigration();
    const rewritten = await payloads();

    expect(rewritten).toEqual([
      { seasonSlotId: slot, sportEventId: event, settleAt: QUEUED_AT.toISOString() },
      { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league },
      { of: SyncLeagueEventsOf.SEASON, sportLeagueId: league, sportLeagueSeasonId: season },
      { of: EventSyncOf.SUBMITTED_RUN, sportEventId: event, syncRunId: run },
      { of: EventSyncOf.OWN_RUN, sportEventId: event },
      { of: 'FIRST_SLOTS' as const, sportLeagueId: league },
      { of: 'RATINGS' as const, sportLeagueId: league, ratedAsOfSeasonSlotId: slot, ratedAt: '2027-01-10T11:00:00.000Z' },
      { of: 'RATINGS' as const, sportLeagueId: league, ratedAsOfSeasonSlotId: slot, ratedAt: QUEUED_AT.toISOString() },
      { sportLeagueId: league, sportEventId: event, sportEventRoundMatchGameIds: [game], finalBoxScoreGameIds: [] },
    ]);
    old.forEach(([type], index) => {
      expect(BACKGROUND_JOB_PAYLOADS[type].safeParse(rewritten[index]).success).toBe(true);
    });

    await runMigration();
    await expect(payloads()).resolves.toEqual(rewritten);
  });
});
