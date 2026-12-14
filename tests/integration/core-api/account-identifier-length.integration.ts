/**
 * #3148 — one length rule for an account's identifier. Registration takes an email of up to 254
 * characters (the most mail can deliver), and sign-in and the reset request take an identifier as
 * long as the longest email or username, so an address registration accepted is never refused
 * when its owner signs in or asks for a reset link. Each case drives the real route.
 */
import { randomUUID } from 'node:crypto';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { cleanupTestData, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const PASSWORD = 'CorrectHorse9';
const DOMAIN = '@integration.test';

/** A fresh address of exactly `length` characters inside the integration email domain cleanup removes. */
function emailOfLength(length: number): string {
  const tag = randomUUID().slice(0, 8);
  return `${tag}${'a'.repeat(length - tag.length - DOMAIN.length)}${DOMAIN}`;
}

async function register(email: string) {
  return getApp().inject({
    method: 'POST',
    url: API_ROUTES.auth.register,
    payload: { username: `len-${randomUUID().slice(0, 8)}`, email, password: PASSWORD, firstName: 'Long', lastName: 'Address' },
  });
}

describe('account identifier length (#3148)', () => {
  it('registers an email of 254 characters and signs in with it, and asks a reset link for it', async () => {
    const email = emailOfLength(254);

    expect((await register(email)).statusCode).toBe(201);
    const signIn = await getApp().inject({ method: 'POST', url: API_ROUTES.auth.login, payload: { identifier: email, password: PASSWORD } });
    expect(signIn.statusCode).toBe(200);
    const reset = await getApp().inject({ method: 'POST', url: '/api/v1/auth/password-reset/request', payload: { identifier: email } });
    expect(reset.statusCode).toBe(202);
  });

  it('refuses an identifier of 255 characters with 400 at registration, sign-in and the reset request alike, creating no account', async () => {
    const email = emailOfLength(255);

    const registered = await register(email);
    const signIn = await getApp().inject({ method: 'POST', url: API_ROUTES.auth.login, payload: { identifier: email, password: PASSWORD } });
    const reset = await getApp().inject({ method: 'POST', url: '/api/v1/auth/password-reset/request', payload: { identifier: email } });

    expect([registered.statusCode, signIn.statusCode, reset.statusCode]).toEqual([400, 400, 400]);
    await expect(getPrisma().user.count({ where: { email } })).resolves.toBe(0);
  });
});
