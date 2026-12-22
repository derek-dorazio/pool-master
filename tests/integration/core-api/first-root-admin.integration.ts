/**
 * The API makes the platform's first root admin at start (#3293): through the account service,
 * in one unit of work, only when no active root admin exists, never changing an existing account,
 * and never writing the password where anyone can read it.
 */
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { readFirstRootAdmin, type FirstRootAdmin } from '../../../packages/core-api/src/core/config';
import { systemClock } from '../../../packages/core-api/src/core/clock';
import { fakeLogger } from '../../support/fake-logger';
import { asWriteRoute, cleanupTestData, createTestUser, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
  // Each case starts on a platform with no root admin, as a rebuilt QA does.
  const left = await getPrisma().user.count({ where: { isRootAdmin: true, status: 'ACTIVE' } });
  if (left > 0) throw new Error(`${String(left)} root admin(s) outlived the clean-up; these cases need a platform with none.`);
});

/** A sign-in only this case uses; the password is long and random so a log line holding it is unmistakable. */
function signIn(): FirstRootAdmin {
  const stamp = randomUUID().slice(0, 8);
  return { email: `first-admin-${stamp}@integration.test`, username: `first-admin-${stamp}`, password: `pw-${randomUUID()}` };
}

function starting() {
  const logger = fakeLogger();
  const adapters = integrationAdapters();
  const auth = new AuthService(adapters.users, adapters.refreshTokens, adapters.userCredentials, systemClock, logger);
  return { logger, start: (firstRootAdmin: FirstRootAdmin | null) => asWriteRoute(() => auth.makeFirstRootAdmin(firstRootAdmin)) };
}

/** Everything the logger was handed, as one string. */
const loggedText = (logger: ReturnType<typeof fakeLogger>) => JSON.stringify([logger.trace, logger.debug, logger.info, logger.warn, logger.error, logger.fatal].map((method) => method.mock.calls));

describe('the first root admin, made at start (#3293)', () => {
  it('makes an active root admin from the sign-in when none exists, who signs in with that password, and logs only their id', async () => {
    const { logger, start } = starting();
    const admin = signIn();

    await expect(start(admin)).resolves.toBe(true);

    const made = await getPrisma().user.findUniqueOrThrow({ where: { email: admin.email }, select: { id: true, username: true, isRootAdmin: true, status: true, passwordHash: true } });
    expect(made).toMatchObject({ username: admin.username, isRootAdmin: true, status: 'ACTIVE' });
    await expect(bcrypt.compare(admin.password, made.passwordHash ?? '')).resolves.toBe(true);
    expect(logger.info).toHaveBeenCalledWith({ action: 'authService.firstRootAdmin.made', data: { userId: made.id } }, 'Made the first root admin');
    expect(loggedText(logger)).not.toContain(admin.password);
    expect(loggedText(logger)).not.toContain(made.passwordHash);
  });

  it('makes none on a second start, even with another sign-in, leaving the first admin\'s password as it was', async () => {
    const first = signIn();
    await starting().start(first);
    const before = await getPrisma().user.findMany({ select: { id: true, passwordHash: true }, orderBy: { id: 'asc' } });

    const second = signIn();
    await expect(starting().start({ ...second, email: first.email, username: first.username })).resolves.toBe(false);
    await expect(starting().start(second)).resolves.toBe(false);

    await expect(getPrisma().user.findMany({ select: { id: true, passwordHash: true }, orderBy: { id: 'asc' } })).resolves.toEqual(before);
    await expect(getPrisma().user.count({ where: { email: second.email } })).resolves.toBe(0);
  });

  it('makes exactly one root admin when two tasks start at once on a platform with none, and both start', async () => {
    const admin = signIn();

    const outcomes = await Promise.all([starting().start(admin), starting().start(admin)]);

    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(outcomes).toHaveLength(2);
    await expect(getPrisma().user.count({ where: { isRootAdmin: true, status: 'ACTIVE' } })).resolves.toBe(1);
  });

  it('makes none and starts where a root admin exists and no sign-in is set', async () => {
    await createTestUser({ isRootAdmin: true });
    await expect(starting().start(null)).resolves.toBe(false);
  });

  it('refuses to start with no root admin and no sign-in set, naming the settings and making no account', async () => {
    const users = await getPrisma().user.count();
    await expect(starting().start(null)).rejects.toThrow('No root admin exists and the first one\'s sign-in is not set: set FIRST_ROOT_ADMIN_EMAIL, FIRST_ROOT_ADMIN_USERNAME, FIRST_ROOT_ADMIN_PASSWORD.');
    await expect(getPrisma().user.count()).resolves.toBe(users);
  });

  it('refuses to start, leaving the account untouched and the password out of the message, when the sign-in\'s email or username belongs to another account', async () => {
    const member = await createTestUser();
    const stored = await getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id }, select: { email: true, username: true, isRootAdmin: true, updatedAt: true, passwordHash: true } });
    const admin = signIn();

    const byEmail = starting().start({ ...admin, email: stored.email });
    await expect(byEmail).rejects.toThrow('the first root admin\'s email belongs to another account, which is never changed');
    await expect(byEmail.catch((error: unknown) => String(error))).resolves.not.toContain(admin.password);
    await expect(starting().start({ ...admin, username: stored.username })).rejects.toThrow('the first root admin\'s username belongs to another account');

    await expect(getPrisma().user.findUniqueOrThrow({ where: { id: member.user.id }, select: { email: true, username: true, isRootAdmin: true, updatedAt: true, passwordHash: true } })).resolves.toEqual(stored);
    await expect(getPrisma().user.count({ where: { isRootAdmin: true } })).resolves.toBe(0);
  });
});

describe('the first root admin\'s settings (#3293)', () => {
  const env = (values: Record<string, string>) => ({ ...values }) as NodeJS.ProcessEnv;

  it('read as none when none of the three is set, and as the sign-in when all three are', () => {
    expect(readFirstRootAdmin(env({}))).toBeNull();
    expect(readFirstRootAdmin(env({ FIRST_ROOT_ADMIN_EMAIL: ' a@b.test ', FIRST_ROOT_ADMIN_USERNAME: 'admin', FIRST_ROOT_ADMIN_PASSWORD: 'secret value' })))
      .toEqual({ email: 'a@b.test', username: 'admin', password: 'secret value' });
  });

  it.each([
    ['a password shorter than sign-up allows', { FIRST_ROOT_ADMIN_PASSWORD: 'short7!' }, 'FIRST_ROOT_ADMIN_PASSWORD'],
    ['a username with a space', { FIRST_ROOT_ADMIN_USERNAME: 'qzx vwj' }, 'FIRST_ROOT_ADMIN_USERNAME'],
    ['a username shorter than sign-up allows', { FIRST_ROOT_ADMIN_USERNAME: 'qz' }, 'FIRST_ROOT_ADMIN_USERNAME'],
    ['an email that is not an email', { FIRST_ROOT_ADMIN_EMAIL: 'not-an-email' }, 'FIRST_ROOT_ADMIN_EMAIL'],
  ])('refuse %s, as sign-up does, naming the setting and never its value', (_case, broken, setting) => {
    const values = { FIRST_ROOT_ADMIN_EMAIL: 'a@b.test', FIRST_ROOT_ADMIN_USERNAME: 'admin', FIRST_ROOT_ADMIN_PASSWORD: 'secret value', ...broken };
    const refusal = (() => {
      try {
        readFirstRootAdmin(env(values));
        return null;
      } catch (error: unknown) {
        return error;
      }
    })();
    if (!(refusal instanceof Error)) throw new Error('Expected the sign-in to be refused');
    expect(refusal.message).toContain('breaks the rules every account\'s does');
    expect(refusal.message).toContain(setting);
    for (const value of Object.values(broken)) expect(refusal.message).not.toContain(value);
  });

  it('read the sign-in as sign-up would store it: the email trimmed and lower-cased', () => {
    expect(readFirstRootAdmin(env({ FIRST_ROOT_ADMIN_EMAIL: ' Admin@B.Test ', FIRST_ROOT_ADMIN_USERNAME: 'admin', FIRST_ROOT_ADMIN_PASSWORD: 'secret value' })))
      .toEqual({ email: 'admin@b.test', username: 'admin', password: 'secret value' });
  });

  it('refuse a sign-in set in part, naming the missing settings and no value', () => {
    expect(() => readFirstRootAdmin(env({ FIRST_ROOT_ADMIN_EMAIL: 'a@b.test', FIRST_ROOT_ADMIN_PASSWORD: 'secret value' })))
      .toThrow('The first root admin is set only in part: FIRST_ROOT_ADMIN_USERNAME is not set.');
  });
});
