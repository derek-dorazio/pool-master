/**
 * A bracket seat holds one of its Season's teams (#2182, 10h.2c.3, migration 036300). In real
 * Postgres the seat table and the Season team list are put back as they were before, two seats of a
 * real Season slot are given teams by participant, the migration's own statements run from its
 * file, and everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ParticipantType } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { ROSTER_ROWS_AS_BEFORE_SEASON_TEAM, SEATS_AS_BEFORE_SEED_ON_SEAT, uncachedStatement } from '../../support/put-back-sql';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218036300_bracket_seat_season_team/migration.sql');

/** The migration's statements in order. */
function migrationStatements(): string[] {
  return readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.length > 0);
}

const SEATS = 'sport_league_season_competition_slot_bracket_seats';

/** The seat table and the Season team list as they were before the migration. */
const PUT_BACK = [
  ...ROSTER_ROWS_AS_BEFORE_SEASON_TEAM,
  ...SEATS_AS_BEFORE_SEED_ON_SEAT,
  `ALTER TABLE "${SEATS}" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_season_team_fkey"`,
  'DROP INDEX "sport_league_season_slot_bracket_seats_team_key"',
  'DROP INDEX "sport_league_season_slot_bracket_seats_season_team_idx"',
  `ALTER TABLE "${SEATS}" DROP COLUMN "season_team_id"`,
  `ALTER TABLE "${SEATS}" ADD COLUMN "participant_id" UUID`,
  `ALTER TABLE "${SEATS}" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_team_fkey" FOREIGN KEY ("sport_league_id", "participant_id") REFERENCES "participants"("sport_league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE`,
  `CREATE UNIQUE INDEX "sport_league_season_slot_bracket_seats_team_key" ON "${SEATS}"("sport_league_season_competition_slot_id", "participant_id")`,
  `CREATE INDEX "sport_league_season_slot_bracket_seats_team_idx" ON "${SEATS}"("sport_league_id", "participant_id")`,
  `ALTER TABLE "${SEATS}" DROP CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey"`,
  'DROP INDEX "sport_league_season_slot_bracket_seats_season_slot_idx"',
  `CREATE INDEX "sport_league_season_slot_bracket_seats_season_slot_idx" ON "${SEATS}"("sport_league_competition_slot_id", "sport_league_season_competition_slot_id")`,
  `ALTER TABLE "${SEATS}" ADD CONSTRAINT "sport_league_season_slot_bracket_seats_season_slot_fkey" FOREIGN KEY ("sport_league_competition_slot_id", "sport_league_season_competition_slot_id") REFERENCES "sport_league_season_competition_slots"("sport_league_competition_slot_id", "id") ON DELETE CASCADE ON UPDATE CASCADE`,
  `ALTER TABLE "${SEATS}" DROP COLUMN "sport_league_season_id"`,
  'DROP INDEX "sport_league_season_competition_slots_season_definition_id_key"',
  'DROP INDEX "sport_league_season_teams_season_id_key"',
  'ALTER INDEX "sport_league_season_teams_season_team_key" RENAME TO "sport_league_season_team_conferences_season_team_key"',
  'ALTER INDEX "sport_league_season_teams_team_idx" RENAME TO "sport_league_season_team_conferences_team_idx"',
  'ALTER INDEX "sport_league_season_teams_division_idx" RENAME TO "sport_league_season_team_conferences_division_idx"',
  ...['pkey', 'season_fkey', 'team_fkey', 'conference_fkey', 'division_fkey'].map((name) => `ALTER TABLE "sport_league_season_teams" RENAME CONSTRAINT "sport_league_season_teams_${name}" TO "sport_league_season_team_conferences_${name}"`),
  'ALTER TABLE "sport_league_season_teams" RENAME TO "sport_league_season_team_conferences"',
];

class Rollback extends Error {}

interface Migrated {
  /** Each seat's Season and Season team after the migration, by the seat's id. */
  seats: Record<string, { seasonId: string; seasonTeamId: string | null }>;
}

/** Two seats of one real Season slot, one given a Season team and one a team outside the Season, migrated and rolled back. */
async function migrate() {
  const prisma = getPrisma();
  const slot = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
    where: { isTestData: false, bracketSeats: { some: {} } },
    select: { sportLeagueSeasonId: true, sportLeagueId: true, bracketSeats: { take: 2, orderBy: { seed: 'asc' }, select: { id: true } } },
  });
  const conference = await prisma.sportLeagueConference.findFirstOrThrow({ where: { sportLeagueId: slot.sportLeagueId }, select: { id: true } });
  const team = (name: string) => prisma.participant.create({ data: { sportLeagueId: slot.sportLeagueId, name: `${name} ${randomUUID().slice(0, 8)}`, participantType: ParticipantType.TEAM }, select: { id: true } });
  const seasonTeam = await team('Season Team');
  const outsider = await team('Outside Team');
  const row = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: slot.sportLeagueId, sportLeagueSeasonId: slot.sportLeagueSeasonId, participantId: seasonTeam.id, conferenceId: conference.id }, select: { id: true } });
  const [held, emptied] = slot.bracketSeats;

  const migrated = await prisma.$transaction(async (tx) => {
    for (const statement of PUT_BACK) {
      // poolmaster-allow-query-in-loop: the statements putting the old tables back, in order
      await tx.$executeRawUnsafe(statement);
    }
    await tx.$executeRaw`${uncachedStatement()} UPDATE "sport_league_season_competition_slot_bracket_seats" SET "participant_id" = ${seasonTeam.id}::uuid WHERE "id" = ${held.id}::uuid`;
    await tx.$executeRaw`${uncachedStatement()} UPDATE "sport_league_season_competition_slot_bracket_seats" SET "participant_id" = ${outsider.id}::uuid WHERE "id" = ${emptied.id}::uuid`;
    for (const statement of migrationStatements()) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const rows = await tx.$queryRaw<{ id: string; sport_league_season_id: string; season_team_id: string | null }[]>`${uncachedStatement()} SELECT "id", "sport_league_season_id", "season_team_id" FROM "sport_league_season_competition_slot_bracket_seats" WHERE "id" IN (${held.id}::uuid, ${emptied.id}::uuid)`;
    const result: Migrated = { seats: Object.fromEntries(rows.map((each) => [each.id, { seasonId: each.sport_league_season_id, seasonTeamId: each.season_team_id }])) };
    throw new Rollback(JSON.stringify(result));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Migrated;
    throw error;
  });
  return { migrated, held: held.id, emptied: emptied.id, seasonId: slot.sportLeagueSeasonId, seasonTeamRowId: row.id };
}

describe('the bracket seat Season team migration', () => {
  it('gives each seat its Season slot\'s Season, carries a seated team over as its Season team row, and empties a seat whose team is not one of the Season\'s teams', async () => {
    const { migrated, held, emptied, seasonId, seasonTeamRowId } = await migrate();

    expect(migrated.seats).toEqual({
      [held]: { seasonId, seasonTeamId: seasonTeamRowId },
      [emptied]: { seasonId, seasonTeamId: null },
    });
  });
});
