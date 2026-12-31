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
