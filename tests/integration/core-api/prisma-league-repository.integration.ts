/**
 * The league repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { PrismaLeagueRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createLeague } from '../league-fixture';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaLeagueRepository.findByCode', () => {
  it('reads the league with the code, and null for a code no league has', async () => {
    const { league } = await createLeague('Coded');
    await createLeague('Other Coded');
    const repo = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await expect(repo.findByCode(league.leagueCode)).resolves.toMatchObject({ id: league.id });
    await expect(repo.findByCode(`NOPE${randomUUID().slice(0, 6)}`)).resolves.toBeNull();
  });
});

describe('PrismaLeagueRepository named changes', () => {
  it('replaces the details of the league named, keeping its cup settings and another league\'s details', async () => {
    const { league } = await createLeague('Before Details');
    const other = await createLeague('Other Details');
    const repo = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    const replaced = await repo.replaceDetails(league.id, { name: 'After Details', description: 'Renamed', iconKey: league.iconKey });

    expect(replaced).toMatchObject({ name: 'After Details', description: 'Renamed', cupName: league.cupName, hallOfLameVisible: league.hallOfLameVisible });
    await expect(repo.findById(other.league.id)).resolves.toMatchObject({ name: other.league.name });
  });

  it('inactivates and activates the league named, leaving another league active', async () => {
    const { league } = await createLeague('Switched League');
    const other = await createLeague('Untouched League');
    const repo = new PrismaLeagueRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));

    await expect(repo.inactivate(league.id)).resolves.toMatchObject({ id: league.id, isActive: false });
    await expect(repo.activate(league.id)).resolves.toMatchObject({ id: league.id, isActive: true });
    await expect(repo.findById(other.league.id)).resolves.toMatchObject({ isActive: true });
  });
});
