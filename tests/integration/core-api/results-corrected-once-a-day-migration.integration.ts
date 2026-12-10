/**
 * #3060 — the migration that makes "Results corrected" once per contest, slot and US Eastern day
 * applies to a database that already holds subjects keyed by their contest job, against real
 * Postgres. A scratch database gets every migration before it and the rows the old key allowed (two
 * Re-settles of one slot telling one commissioner on one Eastern day, and one on another day); the
 * migration is applied and the rows it leaves are read back. No mocks.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const PRISMA_DIR = join(__dirname, '../../../packages/core-api/prisma');
const CORE_API_DIR = join(__dirname, '../../../packages/core-api');
const MIGRATION = '20271219010100_results_corrected_once_a_day';
const SCRATCH_DATABASE = `poolmaster_migration_${randomUUID().slice(0, 8)}_test`;

const LEAGUE_ID = randomUUID();
const CONTEST_ID = randomUUID();
const RECIPIENT = 'user:commissioner';
/** Two Re-settles' contest jobs on one Eastern day (15:00 and 22:00 New York, 20:00Z and 03:00Z next UTC day), and one the next day. */
const EMAILS = {
  first: { id: randomUUID(), jobId: randomUUID(), createdAt: '2026-11-01T20:00:00.000Z' },
  sameDay: { id: randomUUID(), jobId: randomUUID(), createdAt: '2026-11-02T03:00:00.000Z' },
  nextDay: { id: randomUUID(), jobId: randomUUID(), createdAt: '2026-11-02T20:00:00.000Z' },
} as const;

let workDir = '';
let scratchUrl = '';

/** The test database's URL naming another database on the same server. */
function urlOf(database: string): string {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/poolmaster_test');
  url.pathname = `/${database}`;
  return url.toString();
}

function prismaCli(args: string[]): void {
  const run = spawnSync('npx', ['prisma', ...args], { cwd: CORE_API_DIR, env: { ...process.env, DATABASE_URL: scratchUrl }, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`prisma ${args.join(' ')} failed:\n${run.stdout}\n${run.stderr}`);
}

/** A "Results corrected" email to the commissioner, its Re-settle contest job on the slot, and its subject keyed to that job. */
function emailRowsSql({ id, jobId, createdAt }: { id: string; jobId: string; createdAt: string }): string {
  return `
INSERT INTO "background_jobs" ("id", "type", "payload", "status", "trigger", "created_at", "completed_at")
  SELECT '${jobId}', 'RESETTLE_CONTEST', jsonb_build_object('contestId', '${CONTEST_ID}', 'seasonSlotId', "id", 'requestedAt', '${createdAt}'), 'SUCCEEDED', 'SYSTEM', '${createdAt}', '${createdAt}'
  FROM "sport_league_season_competition_slots" ORDER BY "id" LIMIT 1;
INSERT INTO "email_messages" ("id", "template_key", "subject_kind", "recipient_key", "recipient_email", "from_name", "from_address", "status", "created_at", "updated_at", "sent_at")
  VALUES ('${id}', 'CONTEST_RESULTS_CORRECTED', 'CONTEST_RESETTLE', '${RECIPIENT}', 'commissioner@example.test', 'Pool', 'pool@example.test', 'SENT', '${createdAt}', '${createdAt}', '${createdAt}');
INSERT INTO "email_subject_contest_resettles" ("email_message_id", "subject_kind", "template_key", "recipient_key", "contest_id", "background_job_id")
  VALUES ('${id}', 'CONTEST_RESETTLE', 'CONTEST_RESULTS_CORRECTED', '${RECIPIENT}', '${CONTEST_ID}', '${jobId}');`;
}

const OLD_KEY_ROWS = `
INSERT INTO "leagues" ("id", "league_code", "name", "cup_name", "updated_at") VALUES ('${LEAGUE_ID}', 'R${LEAGUE_ID.slice(0, 8).toUpperCase()}', 'Resettle migration', 'Cup', now());
INSERT INTO "contests" ("id", "league_id", "name", "contest_type", "sport_league_season_id", "championship_year", "updated_at")
  SELECT '${CONTEST_ID}', '${LEAGUE_ID}', 'Corrected pool', 'PICK_EM', "id", "championship_year", now() FROM "sport_league_seasons" ORDER BY "id" LIMIT 1;
${Object.values(EMAILS).map(emailRowsSql).join('\n')}
`;

beforeAll(async () => {
  await setupIntegrationTests();
  await getPrisma().$executeRawUnsafe(`CREATE DATABASE "${SCRATCH_DATABASE}"`);
  scratchUrl = urlOf(SCRATCH_DATABASE);
  // Every migration before this one, in a folder of their own.
  workDir = mkdtempSync(join(tmpdir(), 'migration-3060-'));
  cpSync(join(PRISMA_DIR, 'schema.prisma'), join(workDir, 'schema.prisma'));
  for (const entry of readdirSync(join(PRISMA_DIR, 'migrations'))) {
    if (entry >= MIGRATION && entry !== 'migration_lock.toml') continue;
    cpSync(join(PRISMA_DIR, 'migrations', entry), join(workDir, 'migrations', entry), { recursive: true });
  }
  prismaCli(['migrate', 'deploy', '--schema', join(workDir, 'schema.prisma')]);
  writeFileSync(join(workDir, 'old-key-rows.sql'), OLD_KEY_ROWS);
  prismaCli(['db', 'execute', '--url', scratchUrl, '--file', join(workDir, 'old-key-rows.sql')]);
  prismaCli(['db', 'execute', '--url', scratchUrl, '--file', join(PRISMA_DIR, 'migrations', MIGRATION, 'migration.sql')]);
}, 180_000);

afterAll(async () => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  await getPrisma().$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DATABASE}" WITH (FORCE)`);
  await teardownIntegrationTests();
});

describe('the "Results corrected" once-a-day migration on a database with subjects (#3060)', () => {
  it('keys each subject to its contest job\'s slot and its email\'s US Eastern day, keeps only the earlier of two on one day and the one on the next day, and keeps every email', async () => {
    const scratch = new PrismaClient({ datasourceUrl: scratchUrl });
    try {
      const slot = await scratch.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ orderBy: { id: 'asc' }, select: { id: true } });
      const subjects = await scratch.emailSubjectContestResettle.findMany({
        where: { contestId: CONTEST_ID },
        select: { emailMessageId: true, seasonSlotId: true, day: true },
        orderBy: { day: 'asc' },
      });
      expect(subjects).toEqual([
        { emailMessageId: EMAILS.first.id, seasonSlotId: slot.id, day: new Date('2026-11-01T00:00:00.000Z') },
        { emailMessageId: EMAILS.nextDay.id, seasonSlotId: slot.id, day: new Date('2026-11-02T00:00:00.000Z') },
      ]);
      await expect(scratch.emailMessage.count({ where: { id: { in: Object.values(EMAILS).map((email) => email.id) } } })).resolves.toBe(3);
    } finally {
      await scratch.$disconnect();
    }
  });
});
