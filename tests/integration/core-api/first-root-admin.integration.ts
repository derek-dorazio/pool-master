/**
 * The API makes the platform's first root admin at start (#3293): through the account service,
 * in one unit of work, only when no active root admin exists, never changing an existing account,
 * and never writing the password where anyone can read it.
 */
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import type { UserRepository } from '@poolmaster/shared/db';
import { readFirstRootAdmin, type FirstRootAdmin } from '../../../packages/core-api/src/core/config';
import { systemClock } from '../../../packages/core-api/src/core/clock';
import { fakeLogger } from '../../support/fake-logger';
import { asWriteRoute, cleanupTestData, createTestUser, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { TEST_JWT_CREDENTIAL, TEST_TUNING } from '../../support/system-config';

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

/** Where in this task's start another task's root admin commits, on its own connection. */
const OtherCommits = {
  /** After this task found no root admin, before it reads who holds the sign-in's email and username. */
  AFTER_ROOT_ADMIN_CHECK: 'findActiveRootAdmins',
  /** After this task found the email and username free, before it creates the account. */
  BEFORE_CREATE: 'create',
} as const;
type OtherCommits = (typeof OtherCommits)[keyof typeof OtherCommits];

/**
 * The start's own users port, real, with another task's root admin committed at `at`, once: as a
 * second API task starting at the same moment does, on its own connection (#3543). The order is
 * fixed, not left to timing.
 */
function usersWithOtherStartAt(at: OtherCommits, other: FirstRootAdmin): UserRepository {
  // A fresh adapter of its own, so only this start's port is changed.
  const users = integrationAdapters().users;
  // The other task commits on a chain of its own, which only tells this start when it is done: no
  // promise links the two, so its statements are the test's own and never recorded as queries the
  // start's code sent (the repository query gate reads each query's async stack).
  const commitOther = async () => {
    const otherTask = new EventEmitter();
    const done = once(otherTask, 'done');
    setImmediate(() => {
      createTestUser({ email: other.email, username: other.username, isRootAdmin: true }).then(() => otherTask.emit('done'), (error: unknown) => otherTask.emit('error', error));
    });
    await done;
  };
  const commitsAt: { readonly [At in OtherCommits]: () => void } = {
    [OtherCommits.AFTER_ROOT_ADMIN_CHECK]: () => {
      const findActiveRootAdmins = users.findActiveRootAdmins.bind(users);
      users.findActiveRootAdmins = async () => {
        const answer = await findActiveRootAdmins();
        users.findActiveRootAdmins = findActiveRootAdmins;
        await commitOther();
        return answer;
      };
    },
    [OtherCommits.BEFORE_CREATE]: () => {
      const create = users.create.bind(users);
      users.create = async (user, credentials) => {
        users.create = create;
        await commitOther();
        return create(user, credentials);
      };
    },
  };
  commitsAt[at]();
  return users;
}

function starting(users = integrationAdapters().users) {
  const logger = fakeLogger();
  const adapters = integrationAdapters();
  const auth = new AuthService(users, adapters.refreshTokens, adapters.userCredentials, systemClock, TEST_JWT_CREDENTIAL, TEST_TUNING.session, logger);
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

  // Two API tasks start at once on a platform with none, with the same sign-in (#3543): whichever
  // order their reads and writes land in, the other's root admin stands, this one makes none, and both start.
  it.each([
    ['after this task found no root admin, before it reads who holds the sign-in', OtherCommits.AFTER_ROOT_ADMIN_CHECK],
    ['after this task found the sign-in free, before it creates the account', OtherCommits.BEFORE_CREATE],
  ])('starts, making none, when the other task\'s root admin commits %s', async (_order, at) => {
    const admin = signIn();

    await expect(starting(usersWithOtherStartAt(at, admin)).start(admin)).resolves.toBe(false);

    await expect(getPrisma().user.findMany({ where: { isRootAdmin: true, status: 'ACTIVE' }, select: { email: true } })).resolves.toEqual([{ email: admin.email }]);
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
