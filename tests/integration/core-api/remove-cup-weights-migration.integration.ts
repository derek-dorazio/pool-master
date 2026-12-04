/**
 * Cup weights go (20c, #2023, migration 045300): every contest counts x1. In real Postgres the
 * weights are put back as they were before, finishes settled at each weight are written on a
 * QA-shaped league, the migration's own statements run from its file, and everything is rolled
 * back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { CUP_WEIGHTS_AS_BEFORE_REMOVAL, migrationStatements, uncachedStatement } from '../../support/put-back-sql';
import { anySeason } from '../../support/contest-rows';

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218045300_remove_cup_weights/migration.sql');

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** A league on `scale` with two squads and a COMPLETED contest of 2025 for each weight. */
async function weightedLeague(scale: 'STANDARD' | 'TOP_TEN' | 'FIELD_BEATEN' | 'CUSTOM', customPoints: number[] = []) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Weight', lastName: `Keeper${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Weight Cup', leagueCode: `WGT${suffix.toUpperCase()}`, name: `Weight League ${suffix}` },
  });
  const squad = (name: string) => prisma.squad.create({ data: { leagueId: league.id, name: `${name} ${suffix}`, createdBy: commissioner.user.id } });
  const eagles = await squad('Eagles');
  const birdies = await squad('Birdies');
  const season = await anySeason(prisma, 2025);
  const contest = async (weight: string) => (await prisma.contest.create({
    data: { leagueId: league.id, ...season, name: `${weight} ${suffix}`, status: 'COMPLETED', contestType: 'TIERED', settledAt: new Date('2025-06-01T00:00:00.000Z') },
  })).id;
  return {
    leagueId: league.id,
    // Written once the old columns are put back, inside the migration's transaction.
    table: { scale, customPoints },
    squads: { eagles: eagles.id, birdies: birdies.id },
    contests: { normal: await contest('NORMAL'), bonus: await contest('BONUS'), double: await contest('DOUBLE'), notCounted: await contest('NOT_COUNTED') },
  };
}

type League = Awaited<ReturnType<typeof weightedLeague>>;

/** One finish as it was settled: its contest's weight, place, tie, field and points. */
interface OldFinish { contestId: string; squadId: string; weight: string; place: number; tiedCount: number; rankedEntryCount: number; points: number }

class Rollback extends Error {}

interface Migrated {
  points: Record<string, number>;
  contestColumnLeft: boolean;
  finishColumnLeft: boolean;
  typeLeft: boolean;
}

/** Writes the weights and finishes on the put-back schema, runs the migration, and answers what it left, rolled back. */
async function migrate(league: League, finishes: readonly OldFinish[]): Promise<Migrated> {
  return getPrisma().$transaction(async (tx) => {
    for (const statement of CUP_WEIGHTS_AS_BEFORE_REMOVAL) {
      // poolmaster-allow-query-in-loop: the put-back statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    await tx.$executeRaw`${uncachedStatement()} UPDATE "leagues" SET "cup_points_scale" = ${league.table.scale}::"PrismaCupPointsScale", "cup_custom_points" = ${league.table.customPoints}::int[] WHERE "id" = ${league.leagueId}::uuid`;
    for (const row of finishes) {
      // poolmaster-allow-query-in-loop: a fixture's few old finishes, each with its contest's weight
      await tx.$executeRaw`${uncachedStatement()} UPDATE "contests" SET "cup_weight" = ${row.weight}::"PrismaCupWeight" WHERE "id" = ${row.contestId}::uuid`;
      // poolmaster-allow-query-in-loop: as above
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_squad_finishes" ("league_id", "championship_year", "squad_id", "contest_id", "place", "tied_count", "ranked_entry_count", "weight", "points")
        VALUES (${league.leagueId}::uuid, 2025, ${row.squadId}::uuid, ${row.contestId}::uuid, ${row.place}, ${row.tiedCount}, ${row.rankedEntryCount}, ${row.weight}::"PrismaCupWeight", ${row.points})`;
    }
    for (const statement of migrationStatements(MIGRATION)) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const rows = await tx.$queryRaw<Array<{ contest_id: string; squad_id: string; points: number }>>`${uncachedStatement()}
      SELECT "contest_id", "squad_id", "points" FROM "contest_squad_finishes" WHERE "league_id" = ${league.leagueId}::uuid`;
    const columns = await tx.$queryRaw<Array<{ table_name: string; column_name: string }>>`${uncachedStatement()}
      SELECT "table_name", "column_name" FROM information_schema.columns
      WHERE ("table_name" = 'contests' AND "column_name" = 'cup_weight') OR ("table_name" = 'contest_squad_finishes' AND "column_name" = 'weight')`;
    const types = await tx.$queryRaw<Array<{ typname: string }>>`${uncachedStatement()} SELECT "typname" FROM pg_type WHERE "typname" = 'PrismaCupWeight'`;
    const result: Migrated = {
      points: Object.fromEntries(rows.map((row) => [`${row.contest_id}:${row.squad_id}`, row.points])),
      contestColumnLeft: columns.some((column) => column.table_name === 'contests'),
      finishColumnLeft: columns.some((column) => column.table_name === 'contest_squad_finishes'),
      typeLeft: types.length > 0,
    };
    throw new Rollback(JSON.stringify(result));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Migrated;
    throw error;
  });
}

describe('the remove cup weights migration', () => {
  it('scores a weighted or not-counted finish again at x1 on its league\'s STANDARD table, splitting a tie, and leaves a NORMAL finish as settled', async () => {
    const league = await weightedLeague('STANDARD');
    const { eagles, birdies } = league.squads;
    const { normal, bonus, double, notCounted } = league.contests;

    const migrated = await migrate(league, [
      // A NORMAL finish keeps what it was settled with, even off the table as it stands now.
      { contestId: normal, squadId: eagles, weight: 'NORMAL', place: 1, tiedCount: 1, rankedEntryCount: 2, points: 990 },
      { contestId: bonus, squadId: eagles, weight: 'BONUS', place: 1, tiedCount: 1, rankedEntryCount: 2, points: 1500 },
      // Tied for 2nd: (80 + 65) / 2 = 72.5, doubled when settled.
      { contestId: double, squadId: birdies, weight: 'DOUBLE', place: 2, tiedCount: 2, rankedEntryCount: 4, points: 1450 },
      { contestId: notCounted, squadId: eagles, weight: 'NOT_COUNTED', place: 1, tiedCount: 1, rankedEntryCount: 2, points: 0 },
      { contestId: notCounted, squadId: birdies, weight: 'NOT_COUNTED', place: 25, tiedCount: 1, rankedEntryCount: 30, points: 0 },
    ]);

    expect(migrated.points).toEqual({
      [`${normal}:${eagles}`]: 990,
      [`${bonus}:${eagles}`]: 1000,
      [`${double}:${birdies}`]: 725,
      [`${notCounted}:${eagles}`]: 1000,
      // Every place after 20th earns 5 on the STANDARD table.
      [`${notCounted}:${birdies}`]: 50,
    });
  });

  it('scores again on the TOP_TEN, FIELD_BEATEN and CUSTOM tables, a place past a table earning nothing', async () => {
    const topTen = await weightedLeague('TOP_TEN');
    const fieldBeaten = await weightedLeague('FIELD_BEATEN');
    const custom = await weightedLeague('CUSTOM', [10, 5]);
    const finish = (league: League, place: number, rankedEntryCount: number): OldFinish =>
      ({ contestId: league.contests.double, squadId: league.squads.eagles, weight: 'DOUBLE', place, tiedCount: 1, rankedEntryCount, points: 0 });

    const migrated = {
      topTen: await migrate(topTen, [finish(topTen, 2, 12), { ...finish(topTen, 11, 12), squadId: topTen.squads.birdies }]),
      fieldBeaten: await migrate(fieldBeaten, [finish(fieldBeaten, 3, 4)]),
      custom: await migrate(custom, [finish(custom, 1, 4), { ...finish(custom, 3, 4), squadId: custom.squads.birdies }]),
    };

    expect(Object.values(migrated.topTen.points).sort((left, right) => left - right)).toEqual([0, 180]);
    expect(Object.values(migrated.fieldBeaten.points)).toEqual([20]);
    expect(Object.values(migrated.custom.points).sort((left, right) => left - right)).toEqual([0, 100]);
  });

  it('drops the contest\'s weight, the finish\'s weight and the weight type', async () => {
    const league = await weightedLeague('STANDARD');

    const migrated = await migrate(league, []);

    expect(migrated).toMatchObject({ contestColumnLeft: false, finishColumnLeft: false, typeLeft: false });
  });
});
