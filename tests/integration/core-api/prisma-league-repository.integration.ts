/**
 * The league repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { randomUUID } from 'node:crypto';
import { PrismaLeagueRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createLeague } from '../league-fixture';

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
    const repo = new PrismaLeagueRepository(getAppPrisma());

    await expect(repo.findByCode(league.leagueCode)).resolves.toMatchObject({ id: league.id });
    await expect(repo.findByCode(`NOPE${randomUUID().slice(0, 6)}`)).resolves.toBeNull();
  });
});
