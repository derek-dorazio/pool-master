/**
 * #4427: the migration that moved pricing profiles into code keeps the profile each sport league
 * named. The statements run as written, over the few old columns they read, in a schema of their
 * own inside a transaction that is rolled back, so nothing is left in the test database. The
 * file goes when the migration does, with the next squash of the history.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PricingProfile } from '@poolmaster/shared/domain';
import { getAppPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const MIGRATION = path.resolve(__dirname, '../../../packages/core-api/prisma/migrations/20271221000300_pricing_profiles_in_code/migration.sql');

/** The migration's statements, one per entry: a prepared statement can hold only one. */
function statements(): string[] {
  return readFileSync(MIGRATION, 'utf8').split(/;\s*$/m).filter((statement) => statement.replace(/^--.*$/gm, '').trim() !== '');
}

const BEFORE = [
  'CREATE SCHEMA pricing_profile_migration',
  'SET LOCAL search_path TO pricing_profile_migration',
  'CREATE TABLE platform_pricing_profiles (id integer PRIMARY KEY, code text NOT NULL)',
  'CREATE TABLE platform_pricing_profile_sources (platform_pricing_profile_id integer REFERENCES platform_pricing_profiles)',
  'CREATE TABLE sport_leagues (name text PRIMARY KEY, platform_pricing_profile_id integer NOT NULL REFERENCES platform_pricing_profiles)',
  `CREATE TABLE sport_event_slots (
    salary_cap integer, platform_pricing_profile_id integer REFERENCES platform_pricing_profiles,
    pricing_unit integer, top_share_percent integer, floor_share_percent integer, steepness integer,
    CONSTRAINT sport_event_slots_pricing_together CHECK ((salary_cap IS NULL) = (pricing_unit IS NULL)))`,
  'INSERT INTO platform_pricing_profiles VALUES (1, \'STANDARD\'), (2, \'STANDARD_BY_SEED\'), (3, \'SMALL\'), (4, \'MADE_ON_SCREEN\')',
  'INSERT INTO sport_leagues VALUES (\'by odds\', 1), (\'by seed\', 2), (\'small\', 3), (\'made on screen\', 4)',
  'INSERT INTO sport_event_slots VALUES (60000, 1, 100, 24, 12, 4), (NULL, NULL, NULL, NULL, NULL, NULL)',
];

describe('the migration that moves pricing profiles into code', () => {
  beforeAll(setupIntegrationTests);
  afterAll(teardownIntegrationTests);

  it('keeps each league on the profile it named, puts one whose profile is gone on Standard, and keeps the budget a slot was priced with', async () => {
    const rolledBack = new Error('rolled back');
    let leagues: unknown;
    let slots: unknown;

    await expect(getAppPrisma().$transaction(async (tx) => {
      for (const statement of [...BEFORE, ...statements()]) await tx.$executeRawUnsafe(statement);
      leagues = await tx.$queryRawUnsafe('SELECT name, pricing_profile::text AS profile FROM sport_leagues ORDER BY name');
      slots = await tx.$queryRawUnsafe('SELECT * FROM sport_event_slots ORDER BY salary_cap');
      throw rolledBack;
    })).rejects.toBe(rolledBack);

    expect(leagues).toEqual([
      { name: 'by odds', profile: PricingProfile.STANDARD },
      { name: 'by seed', profile: PricingProfile.STANDARD_BY_SEED },
      { name: 'made on screen', profile: PricingProfile.STANDARD },
      { name: 'small', profile: PricingProfile.STANDARD },
    ]);
    expect(slots).toEqual([{ salary_cap: 60_000 }, { salary_cap: null }]);
  });
});
