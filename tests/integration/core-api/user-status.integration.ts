/**
 * An account's status (#2415): a member leaves and comes back between ACTIVE and INACTIVE; a root
 * admin sets any of ACTIVE, INACTIVE and SUSPENDED; a suspended account has its sessions revoked
 * and is refused at sign-in and at refresh, so it is out once its last access token expires (Derek
 * 12-03: the token is not re-checked per request). Through the real routes, against real Postgres.
 */
import { expect } from '@jest/globals';
import type { LightMyRequestResponse } from 'fastify';
import type { AuthResponse, ErrorEnvelope, UserResponse } from '@poolmaster/shared/dto';
import { outsideUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import {
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  integrationAccountServices,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { PrismaUserRepository } from '../../../packages/core-api/src/adapters';
import { type UserService } from '../../../packages/core-api/src/modules/users/user-service';
import { emailServiceInto } from '../../support/email-service';
import { rowLocksOver } from '../../support/lock-code';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const PASSWORD = 'TestPass123';

function errorCode(response: LightMyRequestResponse): string {
  return response.json<ErrorEnvelope>().error.code;
}

async function signIn(identifier: string) {
  return getApp().inject({ method: 'POST', url: '/api/v1/auth/login', payload: { identifier, password: PASSWORD } });
}

async function setStatus(headers: Record<string, string>, userId: string, status: string) {
  return getApp().inject({ method: 'PUT', url: `/api/v1/users/${userId}/status`, headers, payload: { status } });
}

/** A member signed in through the real sign-in route, holding its access and refresh tokens. */
async function signedInMember() {
  const member = await createTestUser();
  const response = await signIn(member.user.email);
  expect(response.statusCode).toBe(200);
  const tokens = response.json<AuthResponse>().tokens;
  return { ...member, bearer: { authorization: `Bearer ${tokens.accessToken}` }, refreshToken: tokens.refreshToken };
}

async function liveRefreshTokens(userId: string): Promise<number> {
  return getPrisma().refreshToken.count({ where: { userId, revokedAt: null } });
}

describe('a root admin suspends an account', () => {
  it('[leaves-others] UserService.moveStatus revokes its sessions and refuses its refresh and its sign-in, the sign-in with 403 ACCOUNT_SUSPENDED, leaving another member active and signed in', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await signedInMember();
    const bystander = await signedInMember();

    const suspended = await setStatus(admin.headers, member.user.id, 'SUSPENDED');

    expect(suspended.statusCode).toBe(200);
    expect(suspended.json<UserResponse>().user.status).toBe('SUSPENDED');
    expect(await liveRefreshTokens(member.user.id)).toBe(0);
    const refresh = await getApp().inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: member.refreshToken } });
    const signInAgain = await signIn(member.user.email);
    expect(refresh.statusCode).toBe(401);
    expect([signInAgain.statusCode, errorCode(signInAgain)]).toEqual([403, 'ACCOUNT_SUSPENDED']);
    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: bystander.user.id }, select: { status: true } })).resolves.toEqual({ status: 'ACTIVE' });
    expect(await liveRefreshTokens(bystander.user.id)).toBe(1);
  });

  it('restores sign-in once the root admin sets the account back to Active', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser({ password: PASSWORD });
    await setStatus(admin.headers, member.user.id, 'SUSPENDED');
    expect((await signIn(member.user.email)).statusCode).toBe(403);

    const restored = await setStatus(admin.headers, member.user.id, 'ACTIVE');

    expect(restored.json<UserResponse>().user.status).toBe('ACTIVE');
    expect((await signIn(member.user.email)).statusCode).toBe(200);
  });
});

describe('what a member may do with their own status', () => {
  it('refuses a member setting any account\'s status, their own included, with 403, changing nothing', async () => {
    const member = await createTestUser();
    const other = await createTestUser();

    const own = await setStatus(member.headers, 'me', 'SUSPENDED');
    const theirs = await setStatus(member.headers, other.user.id, 'INACTIVE');

    expect([own.statusCode, theirs.statusCode]).toEqual([403, 403]);
    const rows = await getPrisma().user.findMany({ where: { id: { in: [member.user.id, other.user.id] } }, select: { status: true } });
    expect(rows.map((row) => row.status)).toEqual(['ACTIVE', 'ACTIVE']);
  });

  it('refuses a root admin leaving or bringing back someone else\'s account through the member routes with 403 USER_WRITE_FORBIDDEN', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();

    const disable = await getApp().inject({ method: 'POST', url: `/api/v1/users/${member.user.id}/disable`, headers: withoutJsonBodyHeaders(admin.headers) });

    expect([disable.statusCode, errorCode(disable)]).toEqual([403, 'USER_WRITE_FORBIDDEN']);
    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id } })).status).toBe('ACTIVE');
  });

  it('lets an inactive member still sign in, so they can come back', async () => {
    const member = await createTestUser({ password: PASSWORD });
    await getApp().inject({ method: 'POST', url: '/api/v1/users/me/disable', headers: withoutJsonBodyHeaders(member.headers) });

    const response = await signIn(member.user.email);

    expect(response.statusCode).toBe(200);
    expect(response.json<AuthResponse>().user.status).toBe('INACTIVE');
  });
});

/**
 * A `UserService` whose read of `heldUserId` hands back the row as it was, after `meanwhile` has
 * committed: the member's request read the account, then another request changed it.
 */
function serviceReadingBefore(heldUserId: string, meanwhile: () => Promise<unknown>): UserService {
  const users = new PrismaUserRepository(getAppPrisma(), rowLocksOver(getAppPrisma()));
  const findById = users.findById.bind(users);
  let held = false;
  users.findById = async (id) => {
    const row = await findById(id);
    if (id === heldUserId && !held) {
      held = true;
      await outsideUnitOfWork(meanwhile);
    }
    return row;
  };
  return integrationAccountServices(getAppPrisma(), { users, email: emailServiceInto(), appBaseUrl: 'https://app.example.test' }).userService;
}

describe('a member\'s own move that read the account before a root admin suspended it', () => {
  it('leaves the suspension standing and refuses the member\'s coming back with 409 ACCOUNT_STATUS_CHANGED', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    await getPrisma().user.update({ where: { id: member.user.id }, data: { status: 'INACTIVE' } });
    const service = serviceReadingBefore(member.user.id, () => setStatus(admin.headers, member.user.id, 'SUSPENDED'));

    await expect(asWriteRoute(() => service.enableUser({ userId: member.user.id, isRootAdmin: false }, member.user.id)))
      .rejects.toMatchObject({ code: 'ACCOUNT_STATUS_CHANGED', statusCode: 409 });

    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id } })).status).toBe('SUSPENDED');
  });

  it('leaves the suspension standing and refuses the member\'s leaving with 409 ACCOUNT_STATUS_CHANGED', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    const service = serviceReadingBefore(member.user.id, () => setStatus(admin.headers, member.user.id, 'SUSPENDED'));

    await expect(asWriteRoute(() => service.disableUser({ userId: member.user.id, isRootAdmin: false }, member.user.id)))
      .rejects.toMatchObject({ code: 'ACCOUNT_STATUS_CHANGED', statusCode: 409 });

    expect((await getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id } })).status).toBe('SUSPENDED');
  });
});

describe('an account delete that read the account before it came back to Active', () => {
  it('keeps the account and refuses the delete with 409 ACCOUNT_STATUS_CHANGED when a root admin set it Active meanwhile', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const member = await createTestUser();
    await getPrisma().user.update({ where: { id: member.user.id }, data: { status: 'INACTIVE' } });
    const service = serviceReadingBefore(member.user.id, () => setStatus(admin.headers, member.user.id, 'ACTIVE'));

    await expect(asWriteRoute(() => service.deleteUser({ userId: member.user.id, isRootAdmin: false }, member.user.id, member.user.email)))
      .rejects.toMatchObject({ code: 'ACCOUNT_STATUS_CHANGED', statusCode: 409 });

    await expect(getPrisma().user.findUnique({ where: { id: member.user.id }, select: { status: true } })).resolves.toEqual({ status: 'ACTIVE' });
  });
});
