/**
 * The root admin's championship years list (#2666) costs the same statements for 2 years as for
 * 20: the years, their Seasons' slots and the open years' contests are each read once.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Response } from 'light-my-request';
import type { ChampionshipYearAdminListResponse } from '@poolmaster/shared/dto';
import { cleanupTestData, createTestUser, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { get } from '../list-route-seeds';
import { expectConstantQueries } from '../query-scaling';

/** Far past any real or test year, so no Season names them. */
const FIRST_SEEDED_YEAR = 4100;
let seededYears: number[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await getPrisma().championshipYear.deleteMany({ where: { id: { in: seededYears } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** `rows` open championship years with no Season, and a root admin to list them. */
async function seedYears(rows: number) {
  await getPrisma().championshipYear.deleteMany({ where: { id: { in: seededYears } } });
  seededYears = Array.from({ length: rows }, (_, index) => FIRST_SEEDED_YEAR + index);
  await getPrisma().championshipYear.createMany({ data: seededYears.map((id) => ({ id })) });
  return { rootAdmin: await createTestUser({ displayName: `Scaling Years ${randomUUID().slice(0, 8)}`, isRootAdmin: true }) };
}

/** The list's body, once it answered 200; the OpenAPI response schema checks its shape on the way out. */
function yearsBody(response: Response): ChampionshipYearAdminListResponse {
  expect(response.statusCode).toBe(200);
  return response.json<ChampionshipYearAdminListResponse>();
}

describe('the championship years list costs the same statements for 2 years as for 20', () => {
  it('GET the championship years, each with its settle date and waiting contests: the same statements for 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/championship-years/',
      seed: (rows) => seedYears(rows),
      call: ({ rootAdmin }) => get('/api/v1/championship-years/', rootAdmin),
      rowsShown: (response) => yearsBody(response).championshipYears
        .filter((row) => seededYears.includes(row.year)).length,
    });
  });

  it('lists a year with no Season as open with no settle date and nothing waiting', async () => {
    const { rootAdmin } = await seedYears(2);

    const body = yearsBody(await get('/api/v1/championship-years/', rootAdmin));

    expect(body.championshipYears.filter((row) => seededYears.includes(row.year))).toEqual([
      { year: FIRST_SEEDED_YEAR + 1, status: 'OPEN', settlesAt: null, settledAt: null, waitingOn: [] },
      { year: FIRST_SEEDED_YEAR, status: 'OPEN', settlesAt: null, settledAt: null, waitingOn: [] },
    ]);
  });
});
