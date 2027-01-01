/**
 * Sign-in and sign-up are rate limited (#2404). Boots the real app (`buildApp`) with small limits
 * and sends tries through its routes, from addresses of our own, against real Postgres.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { cleanupTestData, setupIntegrationTests, teardownIntegrationTests, setIntegrationFirstRootAdminSignIn } from '../helpers';

const SIGN_INS_PER_ADDRESS = 7;
const SIGN_INS_PER_IDENTIFIER = 5;
// A sign-up counts against the same profile as a sign-in's username.
const SIGN_UPS_PER_ADDRESS = SIGN_INS_PER_IDENTIFIER;

const savedEnv = { ...process.env };
let app: FastifyInstance;

beforeAll(async () => {
  await setupIntegrationTests();
  await cleanupTestData();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

beforeEach(async () => {
  Object.assign(process.env, {
    JWT_SECRET: process.env.JWT_SECRET ?? 'integration-sign-in-rate-limit-secret',
    POOLMASTER_ENVIRONMENT: 'test',
    APP_BASE_URL: 'http://localhost:5173',
    AUTO_START_SCHEDULER: 'false',
    // The entry point reads the system config from the process, so this suite sets it there.
    SYSTEM_CONFIG_REQUEST_LIMITS_PER_ADDRESS_PER_MINUTE: String(SIGN_INS_PER_ADDRESS),
    SYSTEM_CONFIG_REQUEST_LIMITS_SENSITIVE_PER_MINUTE: String(SIGN_INS_PER_IDENTIFIER),
    // Importing the entry point would otherwise start a listening server.
    POOLMASTER_DISABLE_AUTO_START: 'true',
  });
  // Imported only now: the env above must be in place before the entry point loads.
  setIntegrationFirstRootAdminSignIn('sign-in-rate-limit');
  const { buildApp } = await import('../../../packages/core-api/src/index');
  app = buildApp();
  await app.ready();
});

afterEach(async () => {
  await app.close();
  process.env = { ...savedEnv };
});

/** A refusal's status and error code. */
function refusal(response: LightMyRequestResponse): [number, string] {
  return [response.statusCode, response.json<ErrorEnvelope>().error.code];
}

function signIn(from: string, identifier: string) {
  return app.inject({ method: 'POST', url: '/api/v1/auth/login', remoteAddress: from, payload: { identifier, password: 'not-the-password' } });
}

function signUp(from: string) {
  const name = `limit-${randomUUID().slice(0, 8)}`;
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    remoteAddress: from,
    payload: { username: name, email: `${name}@example.test`, password: 'Sign-up-limit-1!', firstName: 'Limit', lastName: 'Test' },
  });
}

describe('sign-in and sign-up rate limits', () => {
  it('refuses the try after the limit on one username with 429 SIGN_IN_RATE_LIMITED, from any address, and still answers another username', async () => {
    const identifier = `nobody-${randomUUID().slice(0, 8)}`;
    const statuses: number[] = [];
    for (let attempt = 1; attempt <= SIGN_INS_PER_IDENTIFIER; attempt += 1) {
      statuses.push((await signIn(`198.51.100.${attempt}`, identifier)).statusCode);
    }
    const over = await signIn('198.51.100.99', identifier.toUpperCase());
    const other = await signIn('198.51.100.99', `someone-${randomUUID().slice(0, 8)}`);

    expect(statuses).toEqual(Array(SIGN_INS_PER_IDENTIFIER).fill(401));
    expect(refusal(over)).toEqual([429, 'SIGN_IN_RATE_LIMITED']);
    expect(other.statusCode).toBe(401);
  });

  it('refuses the try after the limit from one address with 429 SIGN_IN_RATE_LIMITED, whatever username it names, and still answers another address', async () => {
    const statuses: number[] = [];
    for (let attempt = 1; attempt <= SIGN_INS_PER_ADDRESS; attempt += 1) {
      statuses.push((await signIn('203.0.113.50', `nobody-${randomUUID().slice(0, 8)}`)).statusCode);
    }
    const over = await signIn('203.0.113.50', `nobody-${randomUUID().slice(0, 8)}`);
    const elsewhere = await signIn('203.0.113.51', `nobody-${randomUUID().slice(0, 8)}`);

    expect(statuses).toEqual(Array(SIGN_INS_PER_ADDRESS).fill(401));
    expect(refusal(over)).toEqual([429, 'SIGN_IN_RATE_LIMITED']);
    expect(elsewhere.statusCode).toBe(401);
  });

  it('refuses the sign-up after the limit from one address with 429 SIGN_UP_RATE_LIMITED, creating no account, and also counts a co-owner invitation sign-up', async () => {
    const created: number[] = [];
    for (let attempt = 1; attempt <= SIGN_UPS_PER_ADDRESS; attempt += 1) {
      created.push((await signUp('192.0.2.10')).statusCode);
    }
    const over = await signUp('192.0.2.10');
    const throughInvitation = await app.inject({
      method: 'POST',
      url: '/api/v1/team-invitations/register',
      remoteAddress: '192.0.2.10',
      payload: { inviteCode: 'no-such-code', username: `limit-${randomUUID().slice(0, 8)}`, password: 'Sign-up-limit-1!', firstName: 'Limit', lastName: 'Test' },
    });
    const elsewhere = await signUp('192.0.2.11');

    expect(created).toEqual(Array(SIGN_UPS_PER_ADDRESS).fill(201));
    expect(refusal(over)).toEqual([429, 'SIGN_UP_RATE_LIMITED']);
    expect(refusal(throughInvitation)).toEqual([429, 'SIGN_UP_RATE_LIMITED']);
    expect(elsewhere.statusCode).toBe(201);
  });
});
