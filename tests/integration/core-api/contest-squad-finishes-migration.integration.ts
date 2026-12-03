/**
 * A league's year finishes become its contests' squad finishes (20b, #2022, migration 044700). In
 * real Postgres the finish table is put back as it was before, finishes of made-up contests are
 * written on it, the migration's own statements run from its file, and everything is rolled back.
 * No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { FINISHES_AS_BEFORE_CONTEST_SQUAD_FINISHES, migrationStatements, uncachedStatement } from '../../support/put-back-sql';
import { anySeason } from '../../support/contest-rows';

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218044700_contest_squad_finishes/migration.sql');

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const TEN = new Date('2026-02-09T10:00:00.000Z');
const ELEVEN = new Date('2026-02-09T11:00:00.000Z');
const KEPT_SETTLED = new Date('2026-01-20T08:00:00.000Z');

/**
 * Two leagues, and in each a squad, and in the first a second squad and seven COMPLETED contests of 2025: one that settled before
 * its settled time was kept, one whose settled time was kept, a squares contest, one with no
 * standings, and three whose finish names the wrong year or league, or another league's squad. Each has its finishes to write
 * once the old table is back.
 */
async function leagueFinishes() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Finish', lastName: `Keeper${suffix}` });
  const league = async (name: string) => prisma.league.create({ data: { cupName: 'Finish Cup', leagueCode: `${name}${suffix.toUpperCase()}`, name: `${name} League ${suffix}` } });
  const home = await league('FSH');
  const away = await league('AWY');
  const squad = (name: string, leagueId = home.id) => prisma.squad.create({ data: { leagueId, name: `${name} ${suffix}`, createdBy: commissioner.user.id } });
  const eagles = await squad('Eagles');
  const birdies = await squad('Birdies');
  const visitors = await squad('Visitors', away.id);
  const season = await anySeason(prisma, 2025);
  const contest = async (name: string, options: { squares?: boolean; settledAt?: Date; standings?: boolean } = {}) => {
    const row = await prisma.contest.create({
      data: { leagueId: home.id, ...season, name: `${name} ${suffix}`, status: 'COMPLETED', contestType: options.squares === true ? 'SQUARES' : 'TIERED', settledAt: options.settledAt ?? null },
    });
    if (options.standings !== false) {
      const entry = await prisma.contestEntry.create({ data: { contestId: row.id, squadId: eagles.id, name: 'Entry 1' } });
      await prisma.contestEntryStanding.create({ data: { contestId: row.id, contestEntryId: entry.id, position: 1, scoredPickCount: 1, settledAt: TEN } });
    }
    return row.id;
  };
  const contests = {
    unsettled: await contest('Settled before its time was kept'),
    settled: await contest('Settled time kept', { settledAt: KEPT_SETTLED }),
    squares: await contest('Squares', { squares: true }),
    noStandings: await contest('No standings', { standings: false }),
    wrongYear: await contest('Wrong year'),
    wrongLeague: await contest('Wrong league'),
    wrongSquad: await contest('Another league\'s squad'),
  };
  const finish = (contestId: string, squadId: string, settledAt: Date, overrides: { leagueId?: string; year?: number } = {}) =>
    ({ contestId, squadId, settledAt, leagueId: overrides.leagueId ?? home.id, year: overrides.year ?? 2025 });
  const finishes = [
    finish(contests.unsettled, eagles.id, ELEVEN),
    finish(contests.unsettled, birdies.id, TEN),
    finish(contests.settled, eagles.id, TEN),
    finish(contests.squares, eagles.id, TEN),
    finish(contests.noStandings, eagles.id, TEN),
    finish(contests.wrongYear, eagles.id, TEN, { year: 2026 }),
    finish(contests.wrongLeague, eagles.id, TEN, { leagueId: away.id }),
    finish(contests.wrongSquad, visitors.id, TEN),
  ];
  return { contests, finishes, homeLeagueId: home.id };
}

class Rollback extends Error {}

interface Migrated {
  finishes: Array<{ contestId: string; squadId: string; leagueId: string; championshipYear: number }>;
  settledAt: Record<string, string | null>;
}

/** Writes the old finishes on the put-back table, runs the migration, and answers what it left, rolled back. */
async function migrate(fixture: Awaited<ReturnType<typeof leagueFinishes>>): Promise<Migrated> {
  const contestIds = Object.values(fixture.contests);
  return getPrisma().$transaction(async (tx) => {
    for (const statement of FINISHES_AS_BEFORE_CONTEST_SQUAD_FINISHES) {
      // poolmaster-allow-query-in-loop: the put-back statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const row of fixture.finishes) {
      // poolmaster-allow-query-in-loop: a fixture's few old finishes, written on the put-back table
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "league_year_finishes" ("league_id", "year", "squad_id", "contest_id", "place", "tied_count", "ranked_entry_count", "weight", "points", "settled_at")
        VALUES (${row.leagueId}::uuid, ${row.year}, ${row.squadId}::uuid, ${row.contestId}::uuid, 1, 1, 2, 'NORMAL', 1000, ${row.settledAt})`;
    }
    for (const statement of migrationStatements(MIGRATION)) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const finishes = await tx.$queryRaw<Array<{ contest_id: string; squad_id: string; league_id: string; championship_year: number }>>`${uncachedStatement()}
      SELECT "contest_id", "squad_id", "league_id", "championship_year" FROM "contest_squad_finishes" WHERE "contest_id" = ANY(${contestIds}::uuid[]) ORDER BY "contest_id", "squad_id"`;
    const contests = await tx.$queryRaw<Array<{ id: string; settled_at: Date | null }>>`${uncachedStatement()}
      SELECT "id", "settled_at" FROM "contests" WHERE "id" = ANY(${contestIds}::uuid[])`;
    const result: Migrated = {
      finishes: finishes.map((row) => ({ contestId: row.contest_id, squadId: row.squad_id, leagueId: row.league_id, championshipYear: row.championship_year })),
      settledAt: Object.fromEntries(contests.map((row) => [row.id, row.settled_at?.toISOString() ?? null])),
    };
    throw new Rollback(JSON.stringify(result));
  }, { timeout: 30_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Migrated;
    throw error;
  });
}

describe('the contest squad finishes migration', () => {
  it('keeps the finishes of contests with standings under the contest\'s year, and deletes those of a squares contest, a contest with no standings, a finish whose year or league disagrees with its contest\'s, and a finish naming another league\'s squad', async () => {
    const fixture = await leagueFinishes();

    const migrated = await migrate(fixture);

    const keptContests = [...new Set(migrated.finishes.map((row) => row.contestId))].sort();
    expect(keptContests).toEqual([fixture.contests.unsettled, fixture.contests.settled].sort());
    expect(migrated.finishes).toHaveLength(3);
    expect(migrated.finishes.every((row) => row.leagueId === fixture.homeLeagueId && row.championshipYear === 2025)).toBe(true);
  });

  it('gives a contest that settled before its settled time was kept the time its finishes were first settled, even one whose finish then goes, and leaves a kept settled time alone', async () => {
    const fixture = await leagueFinishes();

    const migrated = await migrate(fixture);

    expect(migrated.settledAt[fixture.contests.unsettled]).toBe(TEN.toISOString());
    expect(migrated.settledAt[fixture.contests.settled]).toBe(KEPT_SETTLED.toISOString());
    // Its finish names another league, so it took the settled time before the finish went.
    expect(migrated.settledAt[fixture.contests.wrongLeague]).toBe(TEN.toISOString());
  });
});
