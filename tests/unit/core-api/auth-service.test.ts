/**
 * `AuthService` against its ports: the fake user repository is the user table, the refresh-token
 * store and the one `passwordHash` read are scripted doubles. What is asserted is behaviour: the
 * normalization, the typed errors, the token pair, and the guards. That a rotation and its new
 * token land together, behind the member's lock, is proven against Postgres
 * (`tests/integration/core-api/refresh-token-rotation.integration.ts`).
 */
import { Credential } from '../../../packages/core-api/src/core/config';
import { expect } from '@jest/globals';
import bcrypt from 'bcryptjs';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { hashRefreshToken } from '../../../packages/core-api/src/modules/auth/refresh-token-hash';
import type { FastifyBaseLogger } from 'fastify';
import type { UserRepository } from '@poolmaster/shared/db';
import { fakeRefreshTokenRepo, fakeUserCredentialsRepo, fakeUserRepo } from '../../support/repo-fakes';
import { AuthProvider, type User } from '../../../packages/shared/domain';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { takenKeyError } from '../../support/unique-key-taken';
import { fakeLogger } from '../../support/fake-logger';
import { expectDefined } from '../../support/expect-defined';
import { TEST_JWT_CREDENTIAL, TEST_PASSWORD_HASH_COST, TEST_TUNING } from '../../support/system-config';

function buildUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    email: 'user@example.com',
    username: 'userone',
    firstName: 'User',
    lastName: 'One',
    status: 'ACTIVE',
    isRootAdmin: false,
    authProvider: AuthProvider.EMAIL,
    createdAt: new Date('2026-04-21T00:00:00.000Z'),
    updatedAt: new Date('2026-04-21T00:00:00.000Z'),
    ...overrides,
  };
}

/** The refresh-token store and the credentials read, each method a mock a test can script or inspect. */
function createPorts(passwordHash: string | null = null) {
  const findByTokenHash = jest.fn();
  const issue = jest.fn().mockResolvedValue(undefined);
  const rotate = jest.fn().mockResolvedValue(true);
  const revokeSession = jest.fn().mockResolvedValue(1);
  return {
    findByTokenHash,
    issue,
    rotate,
    revokeSession,
    refreshTokens: fakeRefreshTokenRepo({ findByTokenHash, issue, rotate, revokeSession }),
    userCredentials: fakeUserCredentialsRepo({ findByUserId: jest.fn().mockResolvedValue({ passwordHash }) }),
  };
}

/** The user table with the one account the refreshed session is for, in the status given. */
function signedInAs(status: User['status']): UserRepository {
  return fakeUserRepo({ findById: jest.fn(async (id: string) => (id === 'user-1' ? buildUser({ id, status }) : null)) });
}

function authServiceOver(users: UserRepository, ports: ReturnType<typeof createPorts> = createPorts(), logger?: FastifyBaseLogger): AuthService {
  return new AuthService(users, ports.refreshTokens, ports.userCredentials, () => new Date(), TEST_JWT_CREDENTIAL, TEST_TUNING.session, TEST_PASSWORD_HASH_COST, logger);
}

describe('AuthService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('register', () => {
    it('normalizes the username and email, and issues a token pair', async () => {
      const users = fakeUserRepo({
        create: jest.fn().mockImplementation(async (input: Omit<User, 'id' | 'createdAt' | 'updatedAt'>) =>
          buildUser({ ...input })),
      });
      const service = authServiceOver(users);

      const result = await service.register(' NewUser ', ' New@Example.com ', 'Password123!', 'New', 'User');

      expect(result.user.email).toBe('new@example.com');
      expect(result.user.username).toBe('newuser');
      expect(result.tokens.accessToken).toBeTruthy();
      // #206 — the session id lives on the token pair only; it is never duplicated onto the
      // user and never reaches a response body.
      expect(result.tokens.sessionId).toBeTruthy();
    });

    it('stores a hash of the password, never the password', async () => {
      let stored: string | undefined;
      const users = fakeUserRepo({
        create: jest.fn().mockImplementation(async (
          input: Omit<User, 'id' | 'createdAt' | 'updatedAt'>,
          credentials?: { passwordHash?: string },
        ) => {
          stored = credentials?.passwordHash;
          return buildUser({ ...input });
        }),
      });
      const service = authServiceOver(users);

      await service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User');

      expect(stored).toBeTruthy();
      expect(stored).not.toBe('Password123!');
      await expect(bcrypt.compare('Password123!', stored as string)).resolves.toBe(true);
    });

    it('keeps the time zone and locale the signup form read from the browser', async () => {
      const users = fakeUserRepo({
        create: jest.fn().mockImplementation(async (input: Omit<User, 'id' | 'createdAt' | 'updatedAt'>) =>
          buildUser({ ...input })),
      });
      const service = authServiceOver(users);

      await service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User', { timezone: 'America/Chicago', locale: 'en-GB' });

      expect(users.create).toHaveBeenCalledWith(
        expect.objectContaining({ timezone: 'America/Chicago', locale: 'en-GB' }),
        expect.anything(),
      );
    });

    it('refuses a time zone or locale the server does not know, and creates no account', async () => {
      const users = fakeUserRepo();
      const service = authServiceOver(users);

      await expect(
        service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User', { timezone: 'Mars/Olympus' }),
      ).rejects.toMatchObject({ code: 'TIME_ZONE_UNKNOWN', details: { field: 'timezone' } });
      await expect(
        service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User', { locale: 'not a locale' }),
      ).rejects.toMatchObject({ code: 'LOCALE_UNKNOWN', details: { field: 'locale' } });
      expect(users.create).not.toHaveBeenCalled();
    });

    it('rejects a normalized email somebody already holds', async () => {
      const users = fakeUserRepo({
        findByIdentifier: jest.fn().mockResolvedValue(buildUser()),
      });
      const service = authServiceOver(users);

      await expect(
        service.register('NewUser', 'user@example.com', 'Password123!', 'New', 'User'),
      ).rejects.toMatchObject({
        code: 'ACCOUNT_EMAIL_TAKEN',
        details: { field: 'email' },
      });
      expect(users.create).not.toHaveBeenCalled();
    });

    it('rejects a normalized username somebody already holds', async () => {
      const users = fakeUserRepo({
        // The email is free; the username is taken.
        findByIdentifier: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(buildUser()),
      });
      const service = authServiceOver(users);

      await expect(
        service.register('TakenUser', 'new@example.com', 'Password123!', 'New', 'User'),
      ).rejects.toMatchObject({
        code: 'ACCOUNT_USERNAME_TAKEN',
        details: { field: 'username' },
      });
      expect(users.create).not.toHaveBeenCalled();
    });

    it.each([
      [UniqueKey.USER_EMAIL, 'ACCOUNT_EMAIL_TAKEN', 'email'],
      [UniqueKey.USER_USERNAME, 'ACCOUNT_USERNAME_TAKEN', 'username'],
    ] as const)('answers a sign-up sent at the same moment as another that lost %s with 409 %s naming the field %s, as the check does', async (key, code, field) => {
      const users = fakeUserRepo({ create: jest.fn().mockRejectedValue(await takenKeyError(key)) });
      const service = authServiceOver(users);

      await expect(service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User'))
        .rejects.toMatchObject({ code, details: { field } });
    });

    it('lets any other failure of the account write go on as it was', async () => {
      const down = new Error('database down');
      const users = fakeUserRepo({ create: jest.fn().mockRejectedValue(down) });
      const service = authServiceOver(users);

      await expect(service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User')).rejects.toBe(down);
    });
  });

  describe('the first root admin, made at start', () => {
    const PASSWORD = 'first-admin-secret-9';
    const SECRET = { email: ' Admin@Example.com ', username: ' RootAdmin ', password: new Credential(PASSWORD) };

    it('makes nothing and reads no secret when a root admin already exists, so a second start never resets a password', async () => {
      const create = jest.fn();
      const users = fakeUserRepo({ findActiveRootAdmins: jest.fn().mockResolvedValue([buildUser({ isRootAdmin: true })]), create });

      await expect(authServiceOver(users).makeFirstRootAdmin(null)).resolves.toBe(false);
      await expect(authServiceOver(users).makeFirstRootAdmin(SECRET)).resolves.toBe(false);
      expect(create).not.toHaveBeenCalled();
    });

    it('refuses to start, naming the settings and never a value, when no root admin exists and no sign-in is set', async () => {
      const users = fakeUserRepo({ findActiveRootAdmins: jest.fn().mockResolvedValue([]) });

      await expect(authServiceOver(users).makeFirstRootAdmin(null)).rejects.toThrow(/No root admin exists and the first one's sign-in is not set/);
    });

    it('makes a root admin with the normalized email and username and a hash of the password, and logs only its id', async () => {
      const create = jest.fn<Promise<User>, [Omit<User, 'id' | 'createdAt' | 'updatedAt'>, { passwordHash: string }]>()
        .mockImplementation(async (input) => buildUser({ ...input, id: 'admin-1' }));
      const users = fakeUserRepo({ findActiveRootAdmins: jest.fn().mockResolvedValue([]), findByIdentifier: jest.fn().mockResolvedValue(null), create });
      const logger = fakeLogger();

      await expect(authServiceOver(users, createPorts(), logger).makeFirstRootAdmin(SECRET)).resolves.toBe(true);

      const [input, credentials] = expectDefined(create.mock.calls[0]);
      expect(input).toMatchObject({ email: 'admin@example.com', username: 'rootadmin', isRootAdmin: true, authProvider: AuthProvider.EMAIL });
      expect(credentials.passwordHash).not.toBe(PASSWORD);
      await expect(bcrypt.compare(PASSWORD, credentials.passwordHash)).resolves.toBe(true);
      const logged = JSON.stringify([...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls, ...logger.debug.mock.calls]);
      expect(logged).toContain('admin-1');
      expect(logged).not.toContain(PASSWORD);
    });

    it.each([
      ['email', (identifier: string) => identifier === 'admin@example.com'],
      ['username', (identifier: string) => identifier === 'rootadmin'],
    ] as const)('refuses to start, and changes no account, when the first root admin\'s %s belongs to another account', async (which, owned) => {
      const create = jest.fn();
      const users = fakeUserRepo({
        findActiveRootAdmins: jest.fn().mockResolvedValue([]),
        findByIdentifier: jest.fn().mockImplementation(async (identifier: string) => owned(identifier) ? buildUser() : null),
        create,
      });

      const refusal: unknown = await authServiceOver(users).makeFirstRootAdmin(SECRET).catch((error: unknown) => error);
      if (!(refusal instanceof Error)) throw new Error('Expected the start to be refused');
      expect(refusal.message).toContain(`first root admin's ${which} belongs to another account`);
      expect(refusal.message).not.toContain(PASSWORD);
      expect(create).not.toHaveBeenCalled();
    });

    it('lets another task that made the first root admin at the same moment stand, and makes none itself', async () => {
      const users = fakeUserRepo({
        findActiveRootAdmins: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([buildUser({ isRootAdmin: true })]),
        findByIdentifier: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.USER_EMAIL)),
      });

      await expect(authServiceOver(users).makeFirstRootAdmin(SECRET)).resolves.toBe(false);
    });

    it('passes on a failed save that is not a race with another start', async () => {
      const users = fakeUserRepo({
        findActiveRootAdmins: jest.fn().mockResolvedValue([]),
        findByIdentifier: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue(new Error('connection lost')),
      });

      await expect(authServiceOver(users).makeFirstRootAdmin(SECRET)).rejects.toThrow('connection lost');
    });
  });

  describe('login', () => {
    it('accepts either the email or the username, through one lookup', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({ findByIdentifier: jest.fn().mockResolvedValue(buildUser()) });
      const service = authServiceOver(users, createPorts(passwordHash));

      await expect(service.login(' User@Example.com ', 'Password123!'))
        .resolves.toMatchObject({ user: { id: 'user-1' } });
      // Normalized before the lookup, so the identifier the port sees is lower-cased and
      // trimmed — and it is ONE question, because email and username are both @unique.
      expect(users.findByIdentifier).toHaveBeenCalledTimes(1);
      expect(users.findByIdentifier).toHaveBeenCalledWith('user@example.com');
    });

    it('signs in with a password hash bcryptjs 2.x stored before the upgrade to 3', async () => {
      // Generated once with bcryptjs 2.4.3 (cost 10) for 'Password123!'. bcryptjs 3 writes
      // $2b$ hashes; every row created before #138's upgrade holds a $2a$ one like this, and
      // those users must still be able to sign in.
      const legacyHash = '$2a$10$j426yAoe9I2O0y4PPGTFluzmby6twgj1o8GZOQz0bppD755D5DYKe';
      const users = fakeUserRepo({ findByIdentifier: jest.fn().mockResolvedValue(buildUser()) });
      const service = authServiceOver(users, createPorts(legacyHash));

      await expect(service.login('userone', 'Password123!'))
        .resolves.toMatchObject({ user: { id: 'user-1' } });
      await expect(service.login('userone', 'WrongPassword123!')).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    });

    it('signs in an inactive account, because the user must be able to reactivate it (A9)', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({
        findByIdentifier: jest.fn().mockResolvedValue(buildUser({ status: 'INACTIVE' })),
      });
      const service = authServiceOver(users, createPorts(passwordHash));

      await expect(service.login('user@example.com', 'Password123!')).resolves.toMatchObject({
        user: { id: 'user-1', status: 'INACTIVE' },
        tokens: { accessToken: expect.any(String) },
      });
    });

    it('still refuses an inactive account with the wrong password', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({
        findByIdentifier: jest.fn().mockResolvedValue(buildUser({ status: 'INACTIVE' })),
      });
      const service = authServiceOver(users, createPorts(passwordHash));

      await expect(service.login('user@example.com', 'WrongPassword123!')).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    });

    it('refuses a suspended account the right password with 403 ACCOUNT_SUSPENDED, issuing no session', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const ports = createPorts(passwordHash);
      const users = fakeUserRepo({
        findByIdentifier: jest.fn().mockResolvedValue(buildUser({ status: 'SUSPENDED' })),
      });
      const service = authServiceOver(users, ports);

      await expect(service.login('user@example.com', 'Password123!')).rejects.toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      expect(ports.issue).not.toHaveBeenCalled();
    });

    it('answers a suspended account with the wrong password as any wrong password, so a stranger learns nothing', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({
        findByIdentifier: jest.fn().mockResolvedValue(buildUser({ status: 'SUSPENDED' })),
      });
      const service = authServiceOver(users, createPorts(passwordHash));

      await expect(service.login('user@example.com', 'WrongPassword123!')).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    });

    it('rejects a wrong password', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({ findByIdentifier: jest.fn().mockResolvedValue(buildUser()) });
      const service = authServiceOver(users, createPorts(passwordHash));

      await expect(service.login('userone', 'WrongPassword123!')).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    });

    it.each([
      ['no account matches', null],
      ['the account has no password', buildUser()],
    ])('makes one password check at the cost passwords are stored at when %s, so the answer takes as long as a wrong password\'s', async (_case, found) => {
      const compare = jest.spyOn(bcrypt, 'compare');
      const service = authServiceOver(fakeUserRepo({ findByIdentifier: jest.fn().mockResolvedValue(found) }), createPorts(null));

      await expect(service.login('someone', 'Password123!')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

      expect(compare.mock.calls).toHaveLength(1);
      const [password, hash] = expectDefined(compare.mock.calls[0]);
      expect(password).toBe('Password123!');
      // A whole hash: bcrypt answers a malformed one at once, without doing the work.
      expect(hash).toHaveLength(60);
      expect(bcrypt.getRounds(hash)).toBe(TEST_PASSWORD_HASH_COST);
      compare.mockRestore();
    });

    it('rejects a passwordless account without revealing that it exists', async () => {
      const users = fakeUserRepo({ findByIdentifier: jest.fn().mockResolvedValue(buildUser()) });
      const service = authServiceOver(users, createPorts(null));

      await expect(service.login('userone', 'Password123!')).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    });
  });

  describe('last sign-in', () => {
    it('stamps the user\'s last sign-in when they sign in, sign up or are issued a session, and not on a wrong password', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({
        // Only the existing account's identifier finds anyone, so the new one is free to sign up.
        findByIdentifier: jest.fn().mockImplementation(async (identifier: string) => (identifier === 'userone' ? buildUser() : null)),
        findById: jest.fn().mockResolvedValue(buildUser()),
        create: jest.fn().mockImplementation(async (input: Omit<User, 'id' | 'createdAt' | 'updatedAt'>) => buildUser({ ...input, id: 'user-new' })),
      });
      const service = authServiceOver(users, createPorts(passwordHash));
      const before = Date.now();

      await expect(service.login('userone', 'WrongPassword123!')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
      expect(users.recordSignIn).not.toHaveBeenCalled();

      await service.login('userone', 'Password123!');
      await service.register('newuser', 'new@example.com', 'Password123!', 'New', 'User');
      await service.issueSessionForUser('user-1');

      expect(jest.mocked(users.recordSignIn).mock.calls.map(([userId]) => userId)).toEqual(['user-1', 'user-new', 'user-1']);
      for (const [, at] of jest.mocked(users.recordSignIn).mock.calls) {
        expect(at.getTime()).toBeGreaterThanOrEqual(before);
      }
    });

    it('still signs the user in, and logs a warning, when stamping the last sign-in fails', async () => {
      const passwordHash = await bcrypt.hash('Password123!', 10);
      const users = fakeUserRepo({
        findByIdentifier: jest.fn().mockResolvedValue(buildUser()),
        recordSignIn: jest.fn().mockRejectedValue(new Error('connection reset')),
      });
      const logger = fakeLogger();
      const { warn } = logger;

      const result = await authServiceOver(users, createPorts(passwordHash), logger).login('userone', 'Password123!');

      expect(result.tokens.accessToken).toEqual(expect.any(String));
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'authService.signIn.stampFailed', data: { userId: 'user-1' } }),
        'Could not record the last sign-in',
      );
    });

    it('does not stamp a sign-in when a refresh continues a session', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        tokenHash: hashRefreshToken('refresh-token'),
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
      });
      const users = signedInAs('ACTIVE');

      await authServiceOver(users, ports).refresh('refresh-token');

      expect(users.recordSignIn).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    it('returns a fresh token pair on the same session id', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        tokenHash: hashRefreshToken('refresh-token'),
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
      });
      const service = authServiceOver(signedInAs('ACTIVE'), ports);

      const result = await service.refresh('refresh-token');

      expect(result.sessionId).toBe('session-1');
      expect(result.refreshToken).toBeTruthy();
      expect(result.accessToken).toBeTruthy();
    });

    it('rotates the old token, then stores the new one for the same session and user', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        tokenHash: hashRefreshToken('refresh-token'),
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
      });
      const service = authServiceOver(signedInAs('ACTIVE'), ports);

      const result = await service.refresh('refresh-token');

      expect(ports.rotate).toHaveBeenCalledWith('refresh-1', expect.any(Date));
      expect(ports.issue).toHaveBeenCalledTimes(1);
      expect(ports.issue).toHaveBeenCalledWith(expect.objectContaining({ tokenHash: hashRefreshToken(result.refreshToken), sessionId: 'session-1', userId: 'user-1' }));
      expect(expectDefined(ports.rotate.mock.invocationCallOrder[0])).toBeLessThan(expectDefined(ports.issue.mock.invocationCallOrder[0]));
    });

    it('refreshes the session of an inactive account, which stays signed in to reactivate (A9)', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        tokenHash: hashRefreshToken('refresh-token'),
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
      });
      const service = authServiceOver(signedInAs('INACTIVE'), ports);

      await expect(service.refresh('refresh-token')).resolves.toMatchObject({ sessionId: 'session-1' });
    });

    it('refuses to refresh the session of a suspended account with 403 ACCOUNT_SUSPENDED, rotating nothing', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        tokenHash: hashRefreshToken('refresh-token'),
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        userId: 'user-1',
      });
      const service = authServiceOver(signedInAs('SUSPENDED'), ports);

      await expect(service.refresh('refresh-token')).rejects.toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
      expect(ports.rotate).not.toHaveBeenCalled();
      expect(ports.issue).not.toHaveBeenCalled();
    });

    it('refuses a live token whose account was deleted, rotating nothing', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        userId: 'user-gone',
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const service = authServiceOver(fakeUserRepo({ findById: jest.fn().mockResolvedValue(null) }), ports);

      await expect(service.refresh('refresh-token')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
      expect(ports.rotate).not.toHaveBeenCalled();
      expect(ports.issue).not.toHaveBeenCalled();
    });

    it('rejects a missing token and an expired one alike', async () => {
      const ports = createPorts();
      ports.findByTokenHash
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'refresh-1',
          tokenHash: hashRefreshToken('expired-token'),
          sessionId: 'session-1',
          revokedAt: null,
          expiresAt: new Date(Date.now() - 60_000),
          userId: 'user-1',
        });
      const service = authServiceOver(signedInAs('ACTIVE'), ports);

      await expect(service.refresh('missing-token')).rejects.toMatchObject({
        code: 'INVALID_REFRESH_TOKEN',
      });
      await expect(service.refresh('expired-token')).rejects.toMatchObject({
        code: 'INVALID_REFRESH_TOKEN',
      });
    });

    it('ends the whole session when a rotated token comes back after the grace window, and issues nothing', async () => {
      const ports = createPorts();
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        userId: 'user-1',
        sessionId: 'session-1',
        revokedAt: new Date(Date.now() - 600_000),
        rotatedAt: new Date(Date.now() - 600_000),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const service = authServiceOver(signedInAs('ACTIVE'), ports);

      await expect(service.refresh('stolen-token')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });

      expect(ports.revokeSession).toHaveBeenCalledWith('user-1', 'session-1', expect.any(Date));
      expect(ports.issue).not.toHaveBeenCalled();
    });

    it('refuses a token another refresh rotated first, issuing nothing', async () => {
      const ports = createPorts();
      ports.rotate.mockResolvedValue(false);
      ports.findByTokenHash.mockResolvedValue({
        id: 'refresh-1',
        userId: 'user-1',
        sessionId: 'session-1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const service = authServiceOver(signedInAs('ACTIVE'), ports);

      await expect(service.refresh('refresh-token')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
      expect(ports.issue).not.toHaveBeenCalled();
    });
  });

  describe('sessions and profile', () => {
    it('issues a session for an active user, and for an inactive one, which may still sign in (A9)', async () => {
      const users = fakeUserRepo({
        findById: jest.fn()
          .mockResolvedValueOnce(buildUser())
          .mockResolvedValueOnce(buildUser({ status: 'INACTIVE' })),
      });
      const service = authServiceOver(users);

      await expect(service.issueSessionForUser('user-1')).resolves.toEqual(
        expect.objectContaining({
          accessToken: expect.any(String),
          refreshToken: expect.any(String),
        }),
      );
      await expect(service.issueSessionForUser('user-1')).resolves.toEqual(
        expect.objectContaining({ accessToken: expect.any(String), refreshToken: expect.any(String) }),
      );
    });

    it('refuses to issue a session for a suspended user with 403 ACCOUNT_SUSPENDED', async () => {
      const users = fakeUserRepo({ findById: jest.fn().mockResolvedValue(buildUser({ status: 'SUSPENDED' })) });
      const service = authServiceOver(users);

      await expect(service.issueSessionForUser('user-1')).rejects.toMatchObject({
        code: 'ACCOUNT_SUSPENDED',
      });
    });

    it('refuses to issue a session for a user who does not exist', async () => {
      const service = authServiceOver(fakeUserRepo());

      await expect(service.issueSessionForUser('missing-user')).rejects.toMatchObject({
        code: 'USER_NOT_FOUND',
      });
    });
  });
});
