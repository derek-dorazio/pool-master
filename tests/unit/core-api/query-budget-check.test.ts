import { REQUEST_QUERY_BUDGET } from '../../../packages/core-api/src/core/request-query-usage';
import { QueryBudgetViolationSchema, UnneededCeilingSchema, startQueryBudgetRecorder, unneededCeilings, type QueryBudgetRecorder, type QueryBudgetViolation, type UnneededCeiling } from '../../support/query-budget';
import { z } from 'zod';

// The functional suite's query budget check (#1244): which requests it fails on, against the
// budget or the route's own declared ceiling (#3830), and which declared ceilings it reports as
// unneeded once a full run never saw their route over the budget.

const DECLARED = 'PATCH /api/v1/events/:eventId/participants';
const CEILING = REQUEST_QUERY_BUDGET + 10;

describe('functional query budget check (#1244, #3830)', () => {
  let recorder: QueryBudgetRecorder;

  beforeEach(async () => {
    recorder = await startQueryBudgetRecorder();
    recorder.declare(DECLARED, CEILING);
  });

  afterEach(async () => {
    await recorder.close();
  });

  async function take(): Promise<QueryBudgetViolation[]> {
    const response = await fetch(`${recorder.url}/take`, { method: 'POST' });
    return z.array(QueryBudgetViolationSchema).parse(await response.json());
  }

  async function unneeded(): Promise<UnneededCeiling[]> {
    const response = await fetch(`${recorder.url}/unneeded`);
    return z.object({ unneeded: z.array(UnneededCeilingSchema) }).parse(await response.json()).unneeded;
  }

  it('hands over each request over its limit once, and nothing for one at the budget or a declared route within its ceiling', async () => {
    recorder.observe('GET /api/v1/leagues/:id', REQUEST_QUERY_BUDGET, REQUEST_QUERY_BUDGET);
    recorder.observe('GET /api/v1/leagues', REQUEST_QUERY_BUDGET + 1, REQUEST_QUERY_BUDGET);
    recorder.observe(DECLARED, CEILING, CEILING);

    expect(await take()).toEqual([{ route: 'GET /api/v1/leagues', queryCount: REQUEST_QUERY_BUDGET + 1, limit: REQUEST_QUERY_BUDGET }]);
    expect(await take()).toEqual([]);
  });

  it('fails a declared route that runs over its own ceiling, naming the ceiling', async () => {
    recorder.observe(DECLARED, CEILING + 1, CEILING);

    expect(await take()).toEqual([{ route: DECLARED, queryCount: CEILING + 1, limit: CEILING }]);
  });

  it('reports a declared ceiling as unneeded when its route was not called', async () => {
    expect(await unneeded()).toEqual([{ route: DECLARED, statements: CEILING, mostQueries: null }]);
  });

  it('reports a declared ceiling as unneeded when its route never went over the budget', async () => {
    recorder.observe(DECLARED, 3, CEILING);
    recorder.observe(DECLARED, REQUEST_QUERY_BUDGET, CEILING);

    expect(await unneeded()).toEqual([{ route: DECLARED, statements: CEILING, mostQueries: REQUEST_QUERY_BUDGET }]);
  });

  it('keeps a declared ceiling whose route went over the budget at least once', async () => {
    recorder.observe(DECLARED, 3, CEILING);
    recorder.observe(DECLARED, REQUEST_QUERY_BUDGET + 1, CEILING);
    recorder.observe(DECLARED, 3, CEILING);

    expect(await unneeded()).toEqual([]);
  });

  it('lists only the unneeded ceilings of several declared', () => {
    const declared = new Map([['PUT /a', REQUEST_QUERY_BUDGET + 4], ['PUT /b', REQUEST_QUERY_BUDGET + 2]]);
    const seen = new Map([['PUT /a', REQUEST_QUERY_BUDGET + 4], ['PUT /b', 2]]);

    expect(unneededCeilings(declared, seen)).toEqual([{ route: 'PUT /b', statements: REQUEST_QUERY_BUDGET + 2, mostQueries: 2 }]);
  });
});
