/**
 * The closed-year standings migration (#2666 part 3), in real Postgres: a league year closed before
 * the close stored its standings is undone, so the hourly check closes it again through the one
 * writer, and every settled championship year is reopened for that check. A closed year that has
 * its standings is left alone. The migration has already run on this database, so the test seeds
 * the rows it reads and runs its statements again. No mocks.
 */
import { expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { CLOSED_ON_DEFAULTS } from '../../support/points-profiles';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const MIGRATION = join(__dirname, '../../../packages/core-api/prisma/migrations/20271219003000_closed_year_standings_backfill/migration.sql');

/** The migration's statements, run again over the rows a test seeds. */
async function runMigration(): Promise<void> {
  const sql = readFileSync(MIGRATION, 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  for (const statement of sql.split(';').map((part) => part.trim()).filter((part) => /^(DELETE|UPDATE)/i.test(part))) {
    await getPrisma().$executeRawUnsafe(statement);
  }
}

describe('the closed-year standings migration (#2666)', () => {
  it('undoes a close that stored no standings, keeps one that did, and reopens every settled year for the hourly check', async () => {
    const prisma = getPrisma();
    const suffix = randomUUID().slice(0, 8);
    const leagueOf = async (name: string) => prisma.league.create({ data: { cupName: 'Cup', leagueCode: `${name}${suffix.toUpperCase()}`, name: `${name} ${suffix}` } });
    const [older, newer] = await Promise.all([leagueOf('OLD'), leagueOf('NEW')]);
    const owner = await createTestUser({ firstName: 'Standings', lastName: `Keeper${suffix}` });
    const squad = await prisma.squad.create({ data: { leagueId: newer.id, name: `Eagles ${suffix}`, createdBy: owner.user.id } });
    // A year closed before the standings were stored, and one closed after: both years exist already.
    const [withoutStandings, withStandings] = await Promise.all([
      prisma.leagueChampionshipYear.create({ data: { leagueId: older.id, championshipYear: 2026, closedAt: new Date('2027-02-18T00:00:00.000Z'), ...CLOSED_ON_DEFAULTS } }),
      prisma.leagueChampionshipYear.create({ data: { leagueId: newer.id, championshipYear: 2026, closedAt: new Date('2027-02-18T00:00:00.000Z'), ...CLOSED_ON_DEFAULTS } }),
    ]);
    await prisma.leagueChampionshipYearStanding.create({
      data: { leagueChampionshipYearId: withStandings.id, squadId: squad.id, position: 1, displayPosition: '1', points: 250 },
    });
    await prisma.championshipYear.update({ where: { id: 2026 }, data: { status: 'SETTLED', settledAt: new Date('2027-02-18T01:00:00.000Z') } });

    await runMigration();

    expect(await prisma.leagueChampionshipYear.findUnique({ where: { id: withoutStandings.id }, select: { id: true } })).toBeNull();
    expect(await prisma.leagueChampionshipYear.findUnique({ where: { id: withStandings.id }, select: { closedAt: true } }))
      .toEqual({ closedAt: new Date('2027-02-18T00:00:00.000Z') });
    // The reopened year is checked again: the hourly check closes the league it undid, then settles it.
    expect(await prisma.championshipYear.findUniqueOrThrow({ where: { id: 2026 }, select: { status: true, settledAt: true } }))
      .toEqual({ status: 'OPEN', settledAt: null });
  });
});
