/**
 * #4419: `GET /api/v1/contest-type-definitions` over the real route: what each contest type is,
 * read from the static definitions, for any signed-in user.
 */
import { ContestTypeOrder, compareByEnumOrder } from '@poolmaster/contract';
import { ContestType } from '@poolmaster/shared/domain';
import { ContestTypeDefinitionListResponseSchema } from '@poolmaster/shared/dto';
import { expectFixedQueries } from '../query-scaling';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

const URL = '/api/v1/contest-type-definitions';

describe('GET /api/v1/contest-type-definitions', () => {
  beforeAll(setupIntegrationTests);
  afterAll(teardownIntegrationTests);
  afterEach(cleanupTestData);

  it('answers a signed-in user with every contest type\'s definition in the contest types\' declared order, in the documented shape', async () => {
    const user = await createTestUser();

    const response = await getApp().inject({ method: 'GET', url: URL, headers: user.headers });

    expect(response.statusCode).toBe(200);
    const parsed = ContestTypeDefinitionListResponseSchema.safeParse(response.json());
    expect(parsed.error).toBeUndefined();
    expect(parsed.data?.contestTypeDefinitions.map((definition) => definition.code)).toEqual(Object.values(ContestType).sort(compareByEnumOrder(ContestTypeOrder)));
  });

  it('answers each contest type\'s own rules limits, a budget roster\'s 3 to 12 picks among them, and null for a rule the type does not have', async () => {
    const user = await createTestUser();
    const NONE = { rosterSizeMin: null, rosterSizeMax: null, picksPerEntryMax: null, maxSquaresPerEntryMax: null, livesMax: null };

    const response = await getApp().inject({ method: 'GET', url: URL, headers: user.headers });

    const { contestTypeDefinitions } = ContestTypeDefinitionListResponseSchema.parse(response.json());
    const limitsOf = new Map(contestTypeDefinitions.map(({ code, rosterSizeMin, rosterSizeMax, picksPerEntryMax, maxSquaresPerEntryMax, livesMax }) => [code, { rosterSizeMin, rosterSizeMax, picksPerEntryMax, maxSquaresPerEntryMax, livesMax }]));
    expect(Object.fromEntries(limitsOf)).toEqual({
      ...Object.fromEntries(Object.values(ContestType).map((code) => [code, NONE])),
      [ContestType.BUDGET_PICK]: { ...NONE, rosterSizeMin: 3, rosterSizeMax: 12 },
      [ContestType.RANDOM_DRAW]: { ...NONE, picksPerEntryMax: 12 },
      [ContestType.SQUARES]: { ...NONE, maxSquaresPerEntryMax: 100 },
      [ContestType.SURVIVOR]: { ...NONE, livesMax: 2 },
    });
  });

  it('refuses a request with no sign-in with 401', async () => {
    const response = await getApp().inject({ method: 'GET', url: URL });

    expect(response.statusCode).toBe(401);
  });

  it('reads no table for the definitions: only the statements that check who is asking, however many types there are', async () => {
    const user = await createTestUser();
    const { headers } = user;

    await expectFixedQueries({
      route: 'GET /api/v1/contest-type-definitions/',
      fixedBy: 'the contest types, each a member of the contest type enum',
      call: () => getApp().inject({ method: 'GET', url: URL, headers }),
      rowsShown: (response) => ContestTypeDefinitionListResponseSchema.parse(response.json()).contestTypeDefinitions.length,
      // The sign-in check's own reads; the definitions come from code.
      statements: 2,
    });
  });
});
