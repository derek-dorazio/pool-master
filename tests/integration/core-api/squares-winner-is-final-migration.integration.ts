/**
 * A squares winner names its moment by period number and whether it is the final score, and keeps
 * no score of its own (#2019), in real Postgres. The old score columns are put back as they were,
 * winners are written as they held them, the migration's own statements run from its file, and
 * everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { freshEventEdition } from '../../support/event-edition';
import { oneEventSlotId } from '../../support/test-slots';
import { createMatchRow } from '../../support/match-rows';
import { contestOnEvents } from '../../support/contest-rows';
import { squaresGameCreate } from '../../support/squares-game-row';
import { uncachedStatement } from '../../support/put-back-sql';

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218045800_squares_winner_is_final/migration.sql');

/** The migration's statements in order. */
function migrationStatements(): string[] {
  return readFileSync(MIGRATION, 'utf8')
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter((statement) => statement.length > 0);
}

/** The winner columns as they were before the migration: each moment's home and away score, no final flag; and no squares slot check. */
const PUT_BACK = [
  'ALTER TABLE "contest_squares_winners" ADD COLUMN "home_score" INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE "contest_squares_winners" ADD COLUMN "away_score" INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE "contest_squares_winners" DROP COLUMN "is_final"',
  'ALTER TABLE "sport_league_competition_slots" DROP CONSTRAINT "sport_league_competition_slots_squares_single_game_check"',
];

class Rollback extends Error {}

/** A settled squares contest on Game 1 of a new football game; its contest and its Game's id. */
async function squaresContest(): Promise<{ contestId: string; gameId: string }> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const event = await prisma.sportEvent.create({
    data: { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })), name: `Final Squares ${suffix}`, startDate: new Date('2030-02-03T23:30:00.000Z'), status: 'COMPLETED' },
  });
  const round = await prisma.sportEventRound.create({
    data: { sportEventId: event.id, sportEventSlotId: await oneEventSlotId(prisma, event.id), roundNumber: 1, scheduledDate: event.startDate },
  });
  const match = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: false });
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `FSQ${suffix.toUpperCase()}`, name: `Final Squares ${suffix}`, iconKey: 'TROPHY' } });
  const squaresGame = await squaresGameCreate(prisma, match.id);
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...(await contestOnEvents(prisma, [event.id])), squaresGame, name: `Final Squares ${suffix}`, status: 'COMPLETED', contestType: 'SQUARES' },
  });
  return { contestId: contest.id, gameId: squaresGame.create.sportEventRoundMatchGameId };
}

describe('the squares winner final-moment migration', () => {
  it('marks the winner numbered with its Game\'s slot period count as the final, every earlier one not, and drops the copied scores', async () => {
    const { contestId, gameId } = await squaresContest();
    const prisma = getPrisma();

    const result = await prisma.$transaction(async (tx) => {
      for (const statement of PUT_BACK) {
        // poolmaster-allow-query-in-loop: the statements putting the old columns back, in order
        await tx.$executeRawUnsafe(statement);
      }
      // The Game's slot plays four quarters, read through its event slot, Season slot and slot definition.
      await tx.$executeRaw`${uncachedStatement()} UPDATE "sport_league_competition_slots" AS d SET "period_unit" = 'QUARTER', "period_count" = 4 FROM "sport_event_round_match_games" AS g JOIN "sport_event_slots" AS es ON es."id" = g."sport_event_slot_id" JOIN "sport_league_season_competition_slots" AS ss ON ss."id" = es."sport_league_season_competition_slot_id" WHERE g."id" = ${gameId}::uuid AND d."id" = ss."sport_league_competition_slot_id"`;
      for (const periodNumber of [1, 2, 3, 4]) {
        // poolmaster-allow-query-in-loop: one old-shape winner per scoring moment
        await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_squares_winners" ("id", "contest_id", "period_number", "home_score", "away_score", "row_index", "column_index", "contest_entry_id", "settled_at") VALUES (gen_random_uuid(), ${contestId}::uuid, ${periodNumber}, ${7 * periodNumber}, ${3 * periodNumber}, 0, ${periodNumber}, NULL, now())`;
      }
      for (const statement of migrationStatements()) {
        // poolmaster-allow-query-in-loop: the migration's own statements, in order
        await tx.$executeRawUnsafe(statement);
      }
      const winners = await tx.$queryRaw<{ periodNumber: number; isFinal: boolean }[]>`${uncachedStatement()} SELECT "period_number" AS "periodNumber", "is_final" AS "isFinal" FROM "contest_squares_winners" WHERE "contest_id" = ${contestId}::uuid ORDER BY "period_number"`;
      const scoreColumns = await tx.$queryRaw<{ name: string }[]>`${uncachedStatement()} SELECT "column_name" AS "name" FROM information_schema.columns WHERE "table_name" = 'contest_squares_winners' AND "column_name" IN ('home_score', 'away_score')`;
      throw new Rollback(JSON.stringify({ winners, scoreColumns }));
    }, { timeout: 30_000 }).catch((error: unknown) => {
      if (error instanceof Rollback) return JSON.parse(error.message) as { winners: { periodNumber: number; isFinal: boolean }[]; scoreColumns: unknown[] };
      throw error;
    });

    expect(result.winners).toEqual([
      { periodNumber: 1, isFinal: false },
      { periodNumber: 2, isFinal: false },
      { periodNumber: 3, isFinal: false },
      { periodNumber: 4, isFinal: true },
    ]);
    expect(result.scoreColumns).toEqual([]);
  });
});
