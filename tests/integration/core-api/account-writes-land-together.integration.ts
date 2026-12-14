/**
 * The account changes that write several rows, against Postgres (#3004): each lands whole or not
 * at all. The services make plain repository calls and open no transaction; the unit of work of
 * the write route that calls them is the transaction. So each test runs the service call as a
 * write route does, makes the database refuse a later write of the change, and shows the earlier
 * writes did not stick.
 */
import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  asWriteRouteCalls,
  createTestUser,
  getAppPrisma,
  getPrisma,
  integrationAccountServices,
  integrationAdapters,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { whileTableRefuses } from '../refused-writes';
import { emailServiceInto } from '../../support/email-service';
import { hashRefreshToken } from '../../../packages/core-api/src/modules/auth/refresh-token-hash';
import { hashResetToken } from '../../../packages/core-api/src/modules/auth/password-reset-service';

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

const HOUR_MS = 60 * 60_000;
const ROOT_ADMIN = { userId: randomUUID(), isRootAdmin: true };

/** The account services, each call one unit of work, as a write route gives its handler. */
function accounts() {
  const services = integrationAccountServices(getAppPrisma(), { email: emailServiceInto(), appBaseUrl: 'https://app.example.test' });
  return {
    auth: asWriteRouteCalls(services.authService),
    resets: asWriteRouteCalls(services.passwordResetService),
    undo: asWriteRouteCalls(services.emailChangeUndoService),
    users: asWriteRouteCalls(services.userService),
  };
}

async function seedSession(userId: string): Promise<{ token: string; id: string }> {
  const token = `session-${randomUUID()}`;
  const row = await getPrisma().refreshToken.create({
    data: { tokenHash: hashRefreshToken(token), userId, expiresAt: new Date(Date.now() + HOUR_MS) },
  });
  return { token, id: row.id };
}

async function seedResetLink(userId: string): Promise<{ token: string; id: string }> {
  const token = `reset-${randomUUID()}`;
  const row = await getPrisma().passwordResetToken.create({
    data: { tokenHash: hashResetToken(token), userId, expiresAt: new Date(Date.now() + HOUR_MS) },
  });
  return { token, id: row.id };
}

const liveSessions = (userId: string) => getPrisma().refreshToken.count({ where: { userId, revokedAt: null } });
const account = (userId: string) => getPrisma().user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, status: true, isRootAdmin: true, passwordHash: true } });
const resetLink = (id: string) => getPrisma().passwordResetToken.findUniqueOrThrow({ where: { id }, select: { usedAt: true, cancelledAt: true } });

describe('account changes that write several rows land whole or not at all', () => {
  it('leaves the old refresh token live when the next one cannot be stored, so a failed refresh signs nobody out', async () => {
    const { user } = await createTestUser();
    const session = await seedSession(user.id);

    await expect(whileTableRefuses(getPrisma(), 'refresh_tokens', 'INSERT', () => accounts().auth.refresh(session.token)))
      .rejects.toThrow('test refuses INSERT on refresh_tokens');

    await expect(getPrisma().refreshToken.findUniqueOrThrow({ where: { id: session.id }, select: { revokedAt: true, rotatedAt: true } }))
      .resolves.toEqual({ revokedAt: null, rotatedAt: null });
  });

  it('leaves the earlier reset link open when the new one cannot be stored', async () => {
    const { user } = await createTestUser();
    const earlier = await seedResetLink(user.id);
    const stored = await integrationAdapters().users.findById(user.id);
    if (stored === null) throw new Error('the test user was not stored');

    await expect(whileTableRefuses(getPrisma(), 'password_reset_tokens', 'INSERT', () => accounts().resets.sendResetLink(stored)))
      .rejects.toThrow('test refuses INSERT on password_reset_tokens');

    await expect(resetLink(earlier.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
  });

  it('keeps the old password and the reset link unused when the reset cannot sign the account out', async () => {
    const { user } = await createTestUser();
    const before = await account(user.id);
    await seedSession(user.id);
    const link = await seedResetLink(user.id);

    await expect(whileTableRefuses(getPrisma(), 'refresh_tokens', 'UPDATE', () => accounts().resets.confirmReset(link.token, 'NewPass-1234', 'NewPass-1234')))
      .rejects.toThrow('test refuses UPDATE on refresh_tokens');

    await expect(account(user.id)).resolves.toMatchObject({ passwordHash: before.passwordHash });
    await expect(resetLink(link.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
    await expect(liveSessions(user.id)).resolves.toBe(1);
  });

  it('keeps the old password and every session when a password change cannot cancel the open reset links', async () => {
    const { user } = await createTestUser({ password: 'CurrentPass123' });
    const before = await account(user.id);
    await seedSession(user.id);
    const link = await seedResetLink(user.id);

    await expect(whileTableRefuses(getPrisma(), 'password_reset_tokens', 'UPDATE', () => accounts().users.changeOwnPassword(
      { userId: user.id, isRootAdmin: false },
      user.id,
      { currentPassword: 'CurrentPass123', newPassword: 'NewPass-1234', confirmNewPassword: 'NewPass-1234' },
    ))).rejects.toThrow('test refuses UPDATE on password_reset_tokens');

    const after = await account(user.id);
    expect(after.passwordHash).toBe(before.passwordHash);
    await expect(bcrypt.compare('CurrentPass123', after.passwordHash ?? '')).resolves.toBe(true);
    await expect(liveSessions(user.id)).resolves.toBe(1);
    await expect(resetLink(link.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
  });

  it('keeps the new address, the password and the undo link unused when the undo cannot sign the account out', async () => {
    const { user } = await createTestUser();
    const before = await account(user.id);
    await seedSession(user.id);
    const token = `undo-${randomUUID()}`;
    const link = await getPrisma().emailChangeUndoToken.create({
      data: {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        userId: user.id,
        oldEmail: `old-${randomUUID()}@integration.test`,
        expiresAt: new Date(Date.now() + HOUR_MS),
      },
    });

    await expect(whileTableRefuses(getPrisma(), 'refresh_tokens', 'UPDATE', () => accounts().undo.undo(token)))
      .rejects.toThrow('test refuses UPDATE on refresh_tokens');

    await expect(account(user.id)).resolves.toMatchObject({ email: user.email, passwordHash: before.passwordHash });
    await expect(getPrisma().emailChangeUndoToken.findUniqueOrThrow({ where: { id: link.id }, select: { usedAt: true, cancelledAt: true } }))
      .resolves.toEqual({ usedAt: null, cancelledAt: null });
  });

  it('leaves an account ACTIVE when its suspension cannot end its sessions, so it is never suspended with a live session', async () => {
    const { user } = await createTestUser();
    await seedSession(user.id);

    await expect(whileTableRefuses(getPrisma(), 'refresh_tokens', 'UPDATE', () => accounts().users.setStatus(ROOT_ADMIN, user.id, 'SUSPENDED')))
      .rejects.toThrow('test refuses UPDATE on refresh_tokens');

    await expect(account(user.id)).resolves.toMatchObject({ status: 'ACTIVE' });
    await expect(liveSessions(user.id)).resolves.toBe(1);
  });

  it('leaves a root admin a root admin when the demotion cannot end their sessions', async () => {
    const { user } = await createTestUser({ isRootAdmin: true });
    // Another active root admin, so the last-root-admin rule lets the demotion through.
    await createTestUser({ isRootAdmin: true });
    await seedSession(user.id);

    await expect(whileTableRefuses(getPrisma(), 'refresh_tokens', 'UPDATE', () => accounts().users.setRootAdmin(ROOT_ADMIN, user.id, false)))
      .rejects.toThrow('test refuses UPDATE on refresh_tokens');

    await expect(account(user.id)).resolves.toMatchObject({ isRootAdmin: true });
    await expect(liveSessions(user.id)).resolves.toBe(1);
  });

  it('keeps an account\'s sessions and reset links when the account itself cannot be deleted', async () => {
    const { user } = await createTestUser();
    await getPrisma().user.update({ where: { id: user.id }, data: { status: 'INACTIVE' } });
    await seedSession(user.id);
    const link = await seedResetLink(user.id);

    await expect(whileTableRefuses(getPrisma(), 'users', 'DELETE', () => accounts().users.deleteUser(ROOT_ADMIN, user.id, user.email)))
      .rejects.toThrow('test refuses DELETE on users');

    await expect(liveSessions(user.id)).resolves.toBe(1);
    await expect(resetLink(link.id)).resolves.toEqual({ usedAt: null, cancelledAt: null });
  });
});
