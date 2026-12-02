/**
 * A sync finding about our own rows names them by typed columns (#2347), in real Postgres. The
 * columns are put back as they were before, findings are stored as the old code stored them, the
 * migration's own statements run from its file, and everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ParticipantType, Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { uncachedStatement } from '../../support/put-back-sql';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218039400_sync_finding_own_subjects/migration.sql');

/** The migration's statements in order. */
function migrationStatements(): string[] {
  return readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.length > 0);
}

/** The findings table as it was before the migration. */
const PUT_BACK = [
  'DROP INDEX "provider_sync_findings_subject_key"',
  'ALTER TABLE "provider_sync_findings" DROP COLUMN "participant_id", DROP COLUMN "season_slot_id"',
  'CREATE UNIQUE INDEX "provider_sync_findings_subject_key" ON "provider_sync_findings"("kind", "sport_league_id", "sport_event_id", "provider_id", "provider_value", "sync_kind") NULLS NOT DISTINCT',
];

/** A finding as the old code stored it. */
interface OldFinding {
  kind: string;
  status: string;
  providerValue: string | null;
  providerValueName: string | null;
}

interface MigratedFinding {
  kind: string;
  status: string;
  providerValue: string | null;
  providerValueName: string | null;
  participantId: string | null;
  seasonSlotId: string | null;
}

class Rollback extends Error {}

/** Stores the old findings on one league, migrates and rolls back; the findings after, in the same order, or null for one deleted. */
async function migrate(sportLeagueId: string, oldFindings: readonly OldFinding[]): Promise<(MigratedFinding | null)[]> {
  const prisma = getPrisma();
  const ids = oldFindings.map(() => randomUUID());
  return prisma.$transaction(async (tx) => {
    for (const statement of PUT_BACK) {
      // poolmaster-allow-query-in-loop: the statements putting the old columns back, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const [index, finding] of oldFindings.entries()) {
      // poolmaster-allow-query-in-loop: a few fixture findings, stored as the old code stored them
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "provider_sync_findings" ("id", "kind", "severity", "status", "sport_league_id", "provider_value", "provider_value_name", "first_seen_at", "last_seen_at", "status_changed_at", "updated_at")
        VALUES (${ids[index]}::uuid, ${finding.kind}::"PrismaProviderSyncFindingKind", 'WARNING', ${finding.status}::"PrismaProviderSyncFindingStatus", ${sportLeagueId}::uuid, ${finding.providerValue}, ${finding.providerValueName}, NOW(), NOW(), NOW(), NOW())`;
    }
    for (const statement of migrationStatements()) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const migrated = await tx.$queryRaw<(MigratedFinding & { id: string })[]>`${uncachedStatement()} SELECT "id", "kind"::text AS "kind", "status"::text AS "status", "provider_value" AS "providerValue", "provider_value_name" AS "providerValueName", "participant_id" AS "participantId", "season_slot_id" AS "seasonSlotId" FROM "provider_sync_findings" WHERE "sport_league_id" = ${sportLeagueId}::uuid`;
    throw new Rollback(JSON.stringify(ids.map((id) => {
      const row = migrated.find((each) => each.id === id);
      return row === undefined ? null : { kind: row.kind, status: row.status, providerValue: row.providerValue, providerValueName: row.providerValueName, participantId: row.participantId, seasonSlotId: row.seasonSlotId };
    })));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as (MigratedFinding | null)[];
    throw error;
  });
}

describe('the sync finding own-subject migration', () => {
  it('moves a rating finding\'s team from its provider value to its participant, deletes one whose team is gone, resolves an open slot finding and leaves a feed value alone', async () => {
    const prisma = getPrisma();
    const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Own Subjects ${randomUUID().slice(0, 8)}` });
    const team = await prisma.participant.create({ data: { sportLeagueId: league.id, name: 'Kansas City Chiefs', participantType: ParticipantType.TEAM } });

    const migrated = await migrate(league.id, [
      { kind: 'PLAYER_RATING_HISTORY_MISSING', status: 'OPEN', providerValue: team.id, providerValueName: 'Kansas City Chiefs' },
      { kind: 'PLAYER_RATING_HISTORY_MISSING', status: 'WAIVED', providerValue: randomUUID(), providerValueName: 'A team since deleted' },
      { kind: 'SLOT_CHANGED_AFTER_COMPLETED', status: 'OPEN', providerValue: null, providerValueName: null },
      { kind: 'UNMAPPED_PARTICIPANT', status: 'OPEN', providerValue: '2081', providerValueName: 'Scottie Scheffler' },
    ]);

    expect(migrated).toEqual([
      { kind: 'PLAYER_RATING_HISTORY_MISSING', status: 'OPEN', providerValue: null, providerValueName: null, participantId: team.id, seasonSlotId: null },
      null,
      { kind: 'SLOT_CHANGED_AFTER_COMPLETED', status: 'RESOLVED', providerValue: null, providerValueName: null, participantId: null, seasonSlotId: null },
      { kind: 'UNMAPPED_PARTICIPANT', status: 'OPEN', providerValue: '2081', providerValueName: 'Scottie Scheffler', participantId: null, seasonSlotId: null },
    ]);
  });
});
