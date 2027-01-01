/**
 * #4427: `GET /api/v1/pricing-profiles` over the real route: what each pricing profile is, read
 * from the static definitions, for root admins only.
 */
import { PricingProfileOrder, compareByEnumOrder } from '@poolmaster/contract';
import { zErrorEnvelope, zPricingProfileListResponse } from '@poolmaster/contract/sdk/schemas';
import { PricingProfile } from '@poolmaster/shared/domain';
import { expectFixedQueries } from '../query-scaling';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';

const URL = '/api/v1/pricing-profiles';

describe('GET /api/v1/pricing-profiles', () => {
  beforeAll(setupIntegrationTests);
  afterAll(teardownIntegrationTests);
  afterEach(cleanupTestData);

  it('answers a root admin with every pricing profile\'s definition in their declared order, in the documented shape', async () => {
    const { headers } = await createTestUser({ isRootAdmin: true });

    const response = await getApp().inject({ method: 'GET', url: URL, headers });

    expect(response.statusCode).toBe(200);
    const parsed = zPricingProfileListResponse.safeParse(response.json());
    expect(parsed.error).toBeUndefined();
    expect(parsed.data?.pricingProfiles.map((profile) => profile.code)).toEqual(Object.values(PricingProfile).sort(compareByEnumOrder(PricingProfileOrder)));
  });

  it('refuses a member who is not a root admin with 403 ROOT_ADMIN_ACCESS_REQUIRED, and a request with no sign-in with 401', async () => {
    const { headers } = await createTestUser();

    const member = await getApp().inject({ method: 'GET', url: URL, headers });
    const nobody = await getApp().inject({ method: 'GET', url: URL });

    expect([member.statusCode, zErrorEnvelope.parse(member.json()).error.code]).toEqual([403, 'ROOT_ADMIN_ACCESS_REQUIRED']);
    expect(nobody.statusCode).toBe(401);
  });

  it('reads no table for the profiles: only the statements that check who is asking, however many profiles there are', async () => {
    const { headers } = await createTestUser({ isRootAdmin: true });

    await expectFixedQueries({
      route: 'GET /api/v1/pricing-profiles/',
      fixedBy: 'the pricing profiles, each a member of the pricing profile enum',
      call: () => getApp().inject({ method: 'GET', url: URL, headers }),
      rowsShown: (response) => zPricingProfileListResponse.parse(response.json()).pricingProfiles.length,
      // The sign-in check's own reads; the definitions come from code.
      statements: 2,
    });
  });
});
