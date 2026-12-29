/**
 * The championship year repository against Postgres: every year with its status.
 */
import { cleanupTestData, getPrisma, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

describe('PrismaChampionshipYearRepository.findAll', () => {
  it('lists every championship year newest first with its status', async () => {
    const stored = await getPrisma().championshipYear.findMany({ select: { id: true, status: true }, orderBy: { id: 'desc' } });

    const years = await integrationOwners().championship.championshipYears.findAll();

    expect(years.map(({ year, status }) => ({ id: year, status }))).toEqual(stored);
    expect(years.length).toBeGreaterThan(0);
  });
});
