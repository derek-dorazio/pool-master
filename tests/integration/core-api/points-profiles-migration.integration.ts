/**
 * Points and championship profiles (20e, #2035, migration 046300): in real Postgres the old points
 * tables are put back, QA-shaped leagues on each scale are written with crowned cups and a closed
 * year, the migration's own statements run from its file, and everything is rolled back. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { cleanupTestData, createTestUser, ensureSeasonCupDefinition, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { PROFILES_AS_BEFORE, migrationStatements, uncachedStatement } from '../../support/put-back-sql';
import { anySeason } from '../../support/contest-rows';
import { ALL_CONTESTS_PROFILE, FIELD_BEATEN_PROFILE, STANDARD_PROFILE, TOP_TEN_PROFILE } from '../../support/points-profiles';

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271218046300_points_championship_profiles/migration.sql');

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

type Scale = 'STANDARD' | 'TOP_TEN' | 'FIELD_BEATEN' | 'CUSTOM';

/** A league with a squad and a settled 2025 contest, on `scale` once the old columns are back. */
async function league(scale: Scale, customPoints: number[] = []) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const commissioner = await createTestUser({ firstName: 'Points', lastName: `Keeper${suffix}` });
  const row = await prisma.league.create({ data: { cupName: 'Points Cup', leagueCode: `PRF${suffix.toUpperCase()}`, name: `Points League ${suffix}` } });
  const squad = await prisma.squad.create({ data: { leagueId: row.id, name: `Eagles ${suffix}`, createdBy: commissioner.user.id } });
  const contest = await prisma.contest.create({
    data: { leagueId: row.id, ...(await anySeason(prisma, 2025)), name: `Masters ${suffix}`, status: 'COMPLETED', contestType: 'TIERED', settledAt: new Date('2025-06-01T00:00:00.000Z') },
  });
  return { id: row.id, scale, customPoints, squadId: squad.id, contestId: contest.id };
}

type League = Awaited<ReturnType<typeof league>>;

/** A cup crowned on a frozen table, in the fixture tour's Season of `year`. */
interface OldCup { leagueId: string; year: number; scale: Scale; customPoints: number[] }

class Rollback extends Error {}

interface Migrated {
  leagues: Partial<Record<string, { points: string; championship: string }>>;
  profiles: Partial<Record<string, { code: string | null; owner: string | null; places: number[] }>>;
  cups: Partial<Record<string, string | null>>;
  closedYears: Partial<Record<string, { points: string; championship: string }>>;
  columnsLeft: string[];
}

/** Writes the old rows on the put-back schema, runs the migration, and answers what it left, rolled back. */
async function migrate(leagues: readonly League[], cups: readonly OldCup[], closedLeagueIds: readonly string[]): Promise<Migrated> {
  const prisma = getPrisma();
  const seasons = new Map<number, { sportLeagueSeasonId: string; sportLeagueId: string; cupDefinitionId: string }>();
  for (const year of new Set(cups.map((cup) => cup.year))) {
    // poolmaster-allow-query-in-loop: a fixture's few Seasons, one per crowned cup's year
    const season = await anySeason(prisma, year);
    // poolmaster-allow-query-in-loop: as above
    const { sportLeagueId } = await prisma.sportLeagueSeason.findUniqueOrThrow({ where: { id: season.sportLeagueSeasonId }, select: { sportLeagueId: true } });
    // A cup is its sports league's cup definition's since #2036: the Season Cup.
    // poolmaster-allow-query-in-loop: as above
    seasons.set(year, { sportLeagueSeasonId: season.sportLeagueSeasonId, sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) });
  }
  const leagueIds = leagues.map((row) => row.id);
  return prisma.$transaction(async (tx) => {
    for (const statement of PROFILES_AS_BEFORE) {
      // poolmaster-allow-query-in-loop: the put-back statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    for (const row of leagues) {
      // poolmaster-allow-query-in-loop: a fixture's few leagues, each on its old scale
      await tx.$executeRaw`${uncachedStatement()} UPDATE "leagues" SET "cup_points_scale" = ${row.scale}::"PrismaCupPointsScale", "cup_custom_points" = ${row.customPoints}::int[] WHERE "id" = ${row.id}::uuid`;
      // poolmaster-allow-query-in-loop: as above, its settled finish with the points it stored
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "contest_squad_finishes" ("league_id", "championship_year", "squad_id", "contest_id", "place", "tied_count", "ranked_entry_count", "points")
        VALUES (${row.id}::uuid, 2025, ${row.squadId}::uuid, ${row.contestId}::uuid, 1, 1, 2, 1000)`;
    }
    for (const cup of cups) {
      const season = seasons.get(cup.year);
      if (season === undefined) throw new Error(`No Season for ${String(cup.year)}`);
      // poolmaster-allow-query-in-loop: a fixture's few crowned cups
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "cups" ("league_id", "sport_league_id", "sport_league_season_id", "cup_definition_id", "status", "crowned_at", "crowned_points_scale", "crowned_custom_points")
        VALUES (${cup.leagueId}::uuid, ${season.sportLeagueId}::uuid, ${season.sportLeagueSeasonId}::uuid, ${season.cupDefinitionId}::uuid, 'CROWNED', ${new Date(`${String(cup.year)}-10-01T00:00:00.000Z`)}, ${cup.scale}::"PrismaCupPointsScale", ${cup.customPoints}::int[])`;
    }
    for (const leagueId of closedLeagueIds) {
      // poolmaster-allow-query-in-loop: a fixture's closed years
      await tx.$executeRaw`${uncachedStatement()} INSERT INTO "league_championship_years" ("league_id", "championship_year", "closed_at") VALUES (${leagueId}::uuid, 2024, ${new Date('2025-01-01T00:00:00.000Z')})`;
    }
    for (const statement of migrationStatements(MIGRATION)) {
      // poolmaster-allow-query-in-loop: the migration's own statements, in order
      await tx.$executeRawUnsafe(statement);
    }
    const leagueRows = await tx.$queryRaw<Array<{ id: string; points: string; championship: string }>>`${uncachedStatement()}
      SELECT "id", "platform_points_profile_id"::text AS "points", "platform_championship_profile_id"::text AS "championship" FROM "leagues" WHERE "id" = ANY(${leagueIds}::uuid[])`;
    const profileRows = await tx.$queryRaw<Array<{ id: string; code: string | null; owner: string | null; places: number[] | null }>>`${uncachedStatement()}
      SELECT p."id"::text, p."code", p."owner_league_id"::text AS "owner",
        (SELECT array_agg(pl."points" ORDER BY pl."place") FROM "platform_points_profile_places" pl WHERE pl."platform_points_profile_id" = p."id") AS "places"
      FROM "platform_points_profiles" p WHERE p."owner_league_id" IS NULL OR p."owner_league_id" = ANY(${leagueIds}::uuid[])`;
    const cupRows = await tx.$queryRaw<Array<{ league_id: string; year: number; profile: string | null }>>`${uncachedStatement()}
      SELECT c."league_id"::text, s."championship_year" AS "year", c."crowned_points_profile_id"::text AS "profile"
      FROM "cups" c JOIN "sport_league_seasons" s ON s."id" = c."sport_league_season_id" WHERE c."league_id" = ANY(${leagueIds}::uuid[])`;
    const yearRows = await tx.$queryRaw<Array<{ league_id: string; points: string; championship: string }>>`${uncachedStatement()}
      SELECT "league_id"::text, "platform_points_profile_id"::text AS "points", "platform_championship_profile_id"::text AS "championship"
      FROM "league_championship_years" WHERE "league_id" = ANY(${leagueIds}::uuid[])`;
    const columns = await tx.$queryRaw<Array<{ column_name: string }>>`${uncachedStatement()}
      SELECT "column_name" FROM information_schema.columns
      WHERE "column_name" IN ('cup_points_scale', 'cup_custom_points', 'crowned_points_scale', 'crowned_custom_points')
        OR ("table_name" = 'contest_squad_finishes' AND "column_name" = 'points')`;
    const result: Migrated = {
      leagues: Object.fromEntries(leagueRows.map((row) => [row.id, { points: row.points, championship: row.championship }])),
      profiles: Object.fromEntries(profileRows.map((row) => [row.id, { code: row.code, owner: row.owner, places: row.places ?? [] }])),
      cups: Object.fromEntries(cupRows.map((row) => [`${row.league_id}:${String(row.year)}`, row.profile])),
      closedYears: Object.fromEntries(yearRows.map((row) => [row.league_id, { points: row.points, championship: row.championship }])),
      columnsLeft: columns.map((row) => row.column_name),
    };
    throw new Rollback(JSON.stringify(result));
  }, { timeout: 60_000 }).catch((error: unknown) => {
    if (error instanceof Rollback) return JSON.parse(error.message) as Migrated;
    throw error;
  });
}

describe('the points and championship profiles migration', () => {
  it('seeds the platform profiles with their places, and moves each league from its scale to that profile, counting all contests', async () => {
    const standard = await league('STANDARD');
    const topTen = await league('TOP_TEN');
    const fieldBeaten = await league('FIELD_BEATEN');

    const migrated = await migrate([standard, topTen, fieldBeaten], [], []);

    expect(migrated.profiles[STANDARD_PROFILE.id]).toEqual({ code: 'STANDARD', owner: null, places: STANDARD_PROFILE.places.map((row) => row.points) });
    expect(migrated.profiles[TOP_TEN_PROFILE.id]).toEqual({ code: 'TOP_TEN', owner: null, places: TOP_TEN_PROFILE.places.map((row) => row.points) });
    expect(migrated.profiles[FIELD_BEATEN_PROFILE.id]).toEqual({ code: 'FIELD_BEATEN', owner: null, places: [] });
    expect([standard, topTen, fieldBeaten].map((row) => migrated.leagues[row.id])).toEqual([
      { points: STANDARD_PROFILE.id, championship: ALL_CONTESTS_PROFILE.id },
      { points: TOP_TEN_PROFILE.id, championship: ALL_CONTESTS_PROFILE.id },
      { points: FIELD_BEATEN_PROFILE.id, championship: ALL_CONTESTS_PROFILE.id },
    ]);
    expect(migrated.columnsLeft).toEqual([]);
  });

  it('makes a league\'s custom points and each other list a crowned cup froze a profile the league owns, sharing one between the league and a cup on the same list', async () => {
    const custom = await league('CUSTOM', [10, 5]);
    const cups: OldCup[] = [
      { leagueId: custom.id, year: 2025, scale: 'CUSTOM', customPoints: [10, 5] },
      { leagueId: custom.id, year: 2024, scale: 'CUSTOM', customPoints: [7, 3] },
      { leagueId: custom.id, year: 2023, scale: 'TOP_TEN', customPoints: [] },
    ];

    const migrated = await migrate([custom], cups, [custom.id]);

    const own = Object.values(migrated.profiles).filter((profile) => profile?.owner === custom.id);
    const leagueProfile = migrated.leagues[custom.id]?.points;
    expect(own.map((profile) => profile?.places.join(', ') ?? '').sort((left, right) => left.localeCompare(right))).toEqual(['10, 5', '7, 3']);
    expect(own.every((profile) => profile?.code === null)).toBe(true);
    expect(migrated.profiles[leagueProfile ?? '']?.places).toEqual([10, 5]);
    expect(migrated.cups[`${custom.id}:2025`]).toBe(leagueProfile);
    expect(migrated.profiles[migrated.cups[`${custom.id}:2024`] ?? '']).toMatchObject({ owner: custom.id, places: [7, 3] });
    expect(migrated.cups[`${custom.id}:2023`]).toBe(TOP_TEN_PROFILE.id);
    expect(migrated.closedYears[custom.id]).toEqual({ points: leagueProfile, championship: ALL_CONTESTS_PROFILE.id });
  });
});
