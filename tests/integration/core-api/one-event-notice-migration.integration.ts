/**
 * #4562 — the migration that makes "Coming up soon" and "Ready for contests" one email, over rows
 * the old schema allowed: a scratch database migrated to the migration before it, old rows
 * inserted, the migration applied, the result read back (`rules/model-change-rules.md`). Reads are
 * SQL, so a later change to these tables leaves this test alone.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { EventNoticeStage } from '@poolmaster/shared/domain';
import { remakeDatabase, scratchDatabaseUrl, testDatabaseUrl } from '../migrated-database';

const PRISMA = path.resolve(__dirname, '../../../packages/core-api/prisma');
const MIGRATION = '20271222002000_one_event_notice_email';

describe('the migration to one event notice email (#4562)', () => {
  const url = scratchDatabaseUrl(testDatabaseUrl(), '_one_event_notice');
  const database = new PrismaClient({ datasourceUrl: url });
  const workspace = mkdtempSync(path.join(tmpdir(), 'one-event-notice-'));

  /** Applies every migration `included` names to the scratch database, as a deploy would. */
  function migrate(included: (name: string) => boolean): void {
    cpSync(path.join(PRISMA, 'schema.prisma'), path.join(workspace, 'schema.prisma'));
    for (const name of readdirSync(path.join(PRISMA, 'migrations')).filter((entry) => entry === 'migration_lock.toml' || included(entry))) {
      cpSync(path.join(PRISMA, 'migrations', name), path.join(workspace, 'migrations', name), { recursive: true });
    }
    execFileSync('npx', ['prisma', 'migrate', 'deploy', `--schema=${path.join(workspace, 'schema.prisma')}`], {
      cwd: path.resolve(PRISMA, '../../..'),
      env: { ...process.env, DATABASE_URL: url },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }

  async function oldEmail(templateKey: string, subjectKind: string, recipient: string, leagueId: string | null): Promise<string> {
    const id = randomUUID();
    await database.$executeRaw`
      INSERT INTO email_messages (id, template_key, recipient_email, league_id, subject_kind, recipient_key, from_name, from_address, status, updated_at)
      VALUES (${id}::uuid, ${templateKey}::"PrismaEmailTemplateKey", ${`${recipient}@example.test`}, ${leagueId}::uuid, ${subjectKind}::"PrismaEmailSubjectKind",
              ${recipient}, 'PoolMaster', 'noreply@example.test', 'SENT', now())`;
    return id;
  }

  async function oldNotice(templateKey: 'EVENT_COMING_UP' | 'EVENT_READY_FOR_CONTESTS', leagueId: string, slotId: string): Promise<string> {
    const id = await oldEmail(templateKey, 'LEAGUE_SLOT_SET', 'casey', leagueId);
    await database.$executeRaw`
      INSERT INTO email_subject_league_slot_sets (email_message_id, subject_kind, template_key, recipient_key, league_id, season_slot_ids)
      VALUES (${id}::uuid, 'LEAGUE_SLOT_SET', ${templateKey}::"PrismaEmailTemplateKey", 'casey', ${leagueId}::uuid, ARRAY[${slotId}::uuid])`;
    return id;
  }

  async function oldLeague(name: string): Promise<string> {
    const id = randomUUID();
    await database.$executeRaw`
      INSERT INTO leagues (id, league_code, name, cup_name, updated_at) VALUES (${id}::uuid, ${id.slice(0, 8)}, ${name}, 'Cup', now())`;
    return id;
  }

  beforeAll(async () => {
    await remakeDatabase(url, 'made again every run');
    migrate((name) => name < MIGRATION);
  }, 180_000);

  afterAll(async () => {
    await database.$disconnect();
    rmSync(workspace, { recursive: true, force: true });
  });

  it('gives each told notice the stage of the email it was, both stages of one slot set included, and leaves other emails alone, so no league is told again', async () => {
    const toldBoth = await oldLeague('Told both');
    const toldReady = await oldLeague('Told ready');
    const slotId = randomUUID();
    const comingUp = await oldNotice('EVENT_COMING_UP', toldBoth, slotId);
    const ready = await oldNotice('EVENT_READY_FOR_CONTESTS', toldBoth, slotId);
    const readyOnly = await oldNotice('EVENT_READY_FOR_CONTESTS', toldReady, slotId);
    const other = await oldEmail('PASSWORD_CHANGED', 'NONE', 'casey', null);
    for (const key of ['PLAN_CONFIG', 'EMAIL_CONFIG']) {
      await database.$executeRaw`INSERT INTO platform_runtime_configs (config_key, config_json, updated_at) VALUES (${key}, '{}'::jsonb, now())`;
    }

    migrate((name) => name <= MIGRATION);

    const notices = await database.$queryRaw<Array<{ id: string; templateKey: string; stage: EventNoticeStage; slotIds: string[] }>>`
      SELECT email_message_id::text AS id, template_key::text AS "templateKey", stage::text AS stage, season_slot_ids::text[] AS "slotIds"
      FROM email_subject_league_slot_sets`;
    expect(notices).toHaveLength(3);
    expect(notices).toEqual(expect.arrayContaining([
      { id: comingUp, templateKey: 'EVENT_NOTICE', stage: EventNoticeStage.COMING_UP, slotIds: [slotId] },
      { id: ready, templateKey: 'EVENT_NOTICE', stage: EventNoticeStage.READY, slotIds: [slotId] },
      { id: readyOnly, templateKey: 'EVENT_NOTICE', stage: EventNoticeStage.READY, slotIds: [slotId] },
    ]));
    const emails = await database.$queryRaw<Array<{ id: string; templateKey: string }>>`
      SELECT id::text AS id, template_key::text AS "templateKey" FROM email_messages`;
    expect(new Map(emails.map((email) => [email.id, email.templateKey])))
      .toEqual(new Map([[comingUp, 'EVENT_NOTICE'], [ready, 'EVENT_NOTICE'], [readyOnly, 'EVENT_NOTICE'], [other, 'PASSWORD_CHANGED']]));
    // The plans start again from their defaults; whether email is on is not theirs to reset.
    const configs = await database.$queryRaw<Array<{ key: string }>>`SELECT config_key AS key FROM platform_runtime_configs`;
    expect(configs).toEqual([{ key: 'EMAIL_CONFIG' }]);
  }, 60_000);
});
