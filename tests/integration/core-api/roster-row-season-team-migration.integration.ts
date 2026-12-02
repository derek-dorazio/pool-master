/**
 * A Season roster row names its team as that Season's team row (#2337, migration 042520). In real
 * Postgres the roster table is put back with its team participant column, roster rows are written by
 * participant, the migration's own statements run from its file, and everything is rolled back. No
 * mocks.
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

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218042610_roster_row_season_team/migration.sql');
const ROSTER = 'sport_league_season_participant_teams';

/** The migration's statements in order; a `DO $$ ... $$` block stays one statement. */
function migrationStatements(): string[] {
  const statements: string[] = [];
  let current = '';
  for (const line of readFileSync(MIGRATION, 'utf8').split('\n')) {
    if (/^\s*--/.test(line)) continue;
    current += `${line}\n`;
    const inBlock = (current.match(/\$\$/g) ?? []).length % 2 === 1;
    if (!inBlock && /;\s*$/.test(line)) {
      statements.push(current.trim().replace(/;$/, ''));
      current = '';
    }
  }
  return statements.filter((statement) => statement.length > 0);
}

/** The roster table as it was before the migration: its team a league participant. */
const PUT_BACK = [
  `ALTER TABLE "${ROSTER}" DROP CONSTRAINT "sport_league_season_participant_teams_season_team_fkey"`,
  'DROP INDEX "sport_league_season_participant_teams_season_team_idx"',
  `ALTER TABLE "${ROSTER}" ADD COLUMN "team_participant_id" UUID`,
  `UPDATE "${ROSTER}" AS roster SET "team_participant_id" = season_team."participant_id" FROM "sport_league_season_teams" AS season_team WHERE season_team."id" = roster."season_team_id"`,
  `ALTER TABLE "${ROSTER}" DROP COLUMN "season_team_id"`,
  `ALTER TABLE "${ROSTER}" ALTER COLUMN "team_participant_id" SET NOT NULL`,
  `ALTER TABLE "${ROSTER}" ADD CONSTRAINT "sport_league_season_participant_teams_team_fkey" FOREIGN KEY ("sport_league_id", "team_participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE CASCADE ON UPDATE CASCADE`,
  `CREATE INDEX "sport_league_season_participant_teams_team_idx" ON "${ROSTER}"("sport_league_id", "team_participant_id")`,
];

class Rollback extends Error {}

/** A football league with its current Season, a QB position and a team, and `players` new players. */
async function league() {
  const prisma = getPrisma();
  const row = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `Roster Move ${randomUUID().slice(0, 8)}` });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: row.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('the test league has no current Season');
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: row.id, code: 'QB', displayOrder: 1, isFieldEligible: true }, select: { id: true } });
  const team = await prisma.participant.create({ data: { sportLeagueId: row.id, name: `Team ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.TEAM }, select: { id: true } });
  const player = (name: string) => prisma.participant.create({ data: { sportLeagueId: row.id, name, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
  return { sportLeagueId: row.id, seasonId: currentSeasonId, positionId: position.id, teamId: team.id, player };
}

/** Puts the old table back, writes `rows` by team participant, runs the migration and answers each row's Season team, or the error. */
async function migrate(rows: ReadonlyArray<{ sportLeagueId: string; seasonId: string; playerId: string; teamId: string; positionId: string }>) {
  return getPrisma().$transaction(async (tx) => {
    for (const statement of PUT_BACK) {
      // poolmaster-allow-query-in-loop: the statements putting the old table back, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const row of rows) {
      // poolmaster-allow-query-in-loop: a few fixture roster rows, written as the old table took them
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "sport_league_season_participant_teams" ("id", "sport_league_id", "sport_league_season_id", "participant_id", "team_participant_id", "sport_league_position_id", "last_seen_at", "updated_at") VALUES (gen_random_uuid(), ${row.sportLeagueId}::uuid, ${row.seasonId}::uuid, ${row.playerId}::uuid, ${row.teamId}::uuid, ${row.positionId}::uuid, NOW(), NOW())`;
    }
    for (const statement of migrationStatements()) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const moved = await tx.$queryRaw<{ participant_id: string; season_team_id: string }[]>`${uncachedStatement()} SELECT "participant_id", "season_team_id" FROM "sport_league_season_participant_teams" ORDER BY "participant_id"`;
    throw new Rollback(JSON.stringify(moved));
  }, { timeout: 30_000 }).then(() => { throw new Error('the migration test always rolls back'); }, (error: unknown) => {
    if (error instanceof Rollback) return { moved: JSON.parse(error.message) as { participant_id: string; season_team_id: string }[] };
    return { error: error instanceof Error ? error.message : String(error) };
  });
}

describe('the roster row Season team migration', () => {
  it('moves every roster row to its team\'s row in the roster row\'s own Season', async () => {
    const { sportLeagueId, seasonId, positionId, teamId, player } = await league();
    const seasonTeam = await getPrisma().sportLeagueSeasonTeam.create({ data: { sportLeagueId, sportLeagueSeasonId: seasonId, participantId: teamId }, select: { id: true } });
    const [first, second] = await Promise.all([player('First Passer'), player('Second Passer')]);

    const result = await migrate([first, second].map((each) => ({ sportLeagueId, seasonId, playerId: each.id, teamId, positionId })));

    expect(result).toEqual({ moved: [first.id, second.id].sort().map((participantId) => ({ participant_id: participantId, season_team_id: seasonTeam.id })) });
  });

  it('stops, dropping nothing, when a roster row\'s team has no row in its Season\'s team list', async () => {
    const { sportLeagueId, seasonId, positionId, teamId, player } = await league();
    const unlisted = await player('Unlisted Passer');

    const result = await migrate([{ sportLeagueId, seasonId, playerId: unlisted.id, teamId, positionId }]);

    expect(result).toEqual({ error: expect.stringMatching(/1 roster rows name a team with no row in their Season's team list/) });
  });
});
