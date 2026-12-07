/**
 * The favorite sport leagues migration (#2709), in real Postgres: a league that had muted some
 * sport leagues gets every other sport league as a favorite, so it hears about exactly the events
 * it heard about before, and a league that muted none gets no favorites, which still means every
 * sport league. The migration has already run here and dropped the muted column, so the test
 * gives its INSERT a temporary `leagues` table with the column, holding the seeded leagues, and
 * runs that INSERT again inside one transaction that is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedLeagueWithTeams } from '../list-route-seeds';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271219003200_league_favorite_sport_leagues/migration.sql');

/** The migration's backfill: its INSERT of favorites from the muted lists. */
function backfillStatement(): string {
  const sql = readFileSync(MIGRATION, 'utf8');
  const insert = sql.slice(sql.indexOf('INSERT INTO "league_favorite_sport_leagues"'));
  return insert.slice(0, insert.indexOf(';'));
}

class RolledBack extends Error {}

describe('the favorite sport leagues migration (#2709)', () => {
  it('makes every sport league a league did not mute its favorite, and gives a league that muted none no favorites', async () => {
    const prisma = getPrisma();
    const muting = await seedLeagueWithTeams(0);
    const plain = await seedLeagueWithTeams(0);
    const seen: { favorites?: Map<string, string[]>; sportLeagueIds?: string[]; muted?: string[] } = {};

    await expect(prisma.$transaction(async (tx) => {
      const sportLeagueIds = (await tx.sportLeague.findMany({ select: { id: true }, orderBy: { id: 'asc' } })).map((row) => row.id);
      const muted = sportLeagueIds.slice(0, 2);
      // The temporary table shadows "leagues" for this transaction only, holding the two seeded leagues as they stood before the migration.
      await tx.$executeRawUnsafe('CREATE TEMP TABLE "leagues" (id UUID PRIMARY KEY, muted_sport_league_ids UUID[] NOT NULL) ON COMMIT DROP');
      await tx.$executeRawUnsafe(
        'INSERT INTO pg_temp."leagues" (id, muted_sport_league_ids) VALUES ($1::uuid, $2::uuid[]), ($3::uuid, \'{}\'::uuid[])',
        muting.league.id, muted, plain.league.id,
      );
      await tx.$executeRawUnsafe(backfillStatement());
      const rows = await tx.leagueFavoriteSportLeague.findMany({ where: { leagueId: { in: [muting.league.id, plain.league.id] } }, select: { leagueId: true, sportLeagueId: true } });
      const favorites = new Map<string, string[]>();
      for (const row of rows) favorites.set(row.leagueId, [...(favorites.get(row.leagueId) ?? []), row.sportLeagueId].sort());
      Object.assign(seen, { favorites, sportLeagueIds, muted });
      throw new RolledBack();
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })).rejects.toBeInstanceOf(RolledBack);

    const { favorites, sportLeagueIds = [], muted = [] } = seen;
    expect(muted).toHaveLength(2);
    expect(favorites?.get(muting.league.id)).toEqual(sportLeagueIds.filter((id) => !muted.includes(id)).sort());
    expect(favorites?.has(plain.league.id)).toBe(false);
  });
});
