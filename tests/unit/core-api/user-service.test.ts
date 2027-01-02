/**
 * #202 step 3.4 — the `User` operations, one suite for one implementation.
 *
 * This replaces three: `admin-user-service.test.ts`, `account-service.test.ts` and
 * `user-profile-service.test.ts`. They tested the same operations twice over — disable,
 * enable, delete, revoke sessions, read — because the code implemented them twice, once per
 * caller. With one implementation there is one suite, and the thing most worth asserting
 * becomes visible: that **both callers reach the same operation**, and that the authority rule
 * decides who may.
 *
 * These assert returned values and typed errors. What each operation writes — the flag, the
 * revoked sessions, the delete cascade, and the no-ops that write nothing — is asserted against
 * Postgres in `tests/integration/core-api/accounts.integration.ts` and
 * `user-lifecycle.integration.ts` (#209); query shapes in `identity-repositories.integration.ts`.
 */
import { EmailChangedBy } from '@poolmaster/shared/domain';
import { TEST_PASSWORD_HASH_COST } from '../../support/system-config';
import { expect } from '@jest/globals';
import bcrypt from 'bcryptjs';
import { toUserDto } from '../../../packages/core-api/src/mappers/users.mapper';
import { UserService } from '../../../packages/core-api/src/modules/users/user-service';
import type { UserRepository } from '@poolmaster/shared/db';
import { fakePasswordResetTokenRepo, fakeRefreshTokenRepo, fakeUserCredentialsRepo, fakeUserDependents, fakeUserRepo } from '../../support/repo-fakes';
import { AccountDeleteRefusal, ColorScheme, PasswordResetLinkOutcome, TimeFormat, type User, UserStatus, type UserStatusMove } from '../../../packages/shared/domain';
import { stubInstance } from '../../support/stub-instance';
import { PasswordChangedNotifier } from '../../../packages/core-api/src/modules/auth/password-changed-notifier';
import type { EmailChange } from '../../../packages/core-api/src/modules/auth/email-change-undo-service';
import { hashRefreshToken } from '../../../packages/core-api/src/modules/auth/refresh-token-hash';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { takenKeyError } from '../../support/unique-key-taken';

/** A notifier that sends nothing: these tests are about the password write, not its email. */
function quietNotifier(): PasswordChangedNotifier {
  return stubInstance(PasswordChangedNotifier, { notify: jest.fn() });
}

/** Changes the address and tells nobody: the email and its undo link are tested on their own. */
function quietEmailChanged() {
  return { changeEmail: jest.fn((change: EmailChange) => Promise.resolve({ ...change.user, ...change.updates })) };
}

/** Sends no reset link: the link and its email are the password reset service's, tested on their own. */
function recordingResetLinks() {
  return { sendResetLink: jest.fn((_user: User) => Promise.resolve(PasswordResetLinkOutcome.SENT as PasswordResetLinkOutcome)) };
}

function buildUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    email: 'user@example.com',
    username: 'userone',
    firstName: 'Derek',
    lastName: 'Dorazio',
    status: 'ACTIVE',
    isRootAdmin: false,
    createdAt: new Date('2026-04-13T00:00:00.000Z'),
    updatedAt: new Date('2026-04-13T00:00:00.000Z'),
    ...overrides,
  };
}

/** The three callers every operation has to distinguish. */
const self = { userId: 'user-1', isRootAdmin: false };
const rootAdmin = { userId: 'admin-1', isRootAdmin: true };
const stranger = { userId: 'other-1', isRootAdmin: false };
/** buildUser's own name and email, with a new username: a profile save that only renames. */
const renamingTo = (username: string) => ({ firstName: 'Derek', lastName: 'Dorazio', email: 'user@example.com', username });

/** The password of the account under test, and its hash where a test changes the account's own email. */
const PASSWORD = 'CurrentPass123!';
const ownAccount = (extra: Parameters<typeof fakeUserRepo>[0] = {}, user = buildUser()) =>
  serviceFor(user, extra, [], undefined, bcrypt.hashSync(PASSWORD, TEST_PASSWORD_HASH_COST));

/**
 * The ports beside the user repository, each method a mock a test can script or inspect.
 * `passwordHash` is the stored hash the credentials read answers.
 */
function createPorts(passwordHash: string | null = null) {
  const setPasswordHash = jest.fn().mockResolvedValue(undefined);
  const revokeAllOfUser = jest.fn().mockResolvedValue(2);
  const cancelOpen = jest.fn().mockResolvedValue(0);
  return {
    setPasswordHash,
    revokeAllOfUser,
    cancelOpen,
    userCredentials: fakeUserCredentialsRepo({ findByUserId: jest.fn().mockResolvedValue({ passwordHash }), setPasswordHash }),
    refreshTokens: fakeRefreshTokenRepo({ revokeAllOfUser }),
    passwordResetTokens: fakePasswordResetTokenRepo({ cancelOpen }),
  };
}

function userServiceOver(users: UserRepository, ports: ReturnType<typeof createPorts>, emailChanged = quietEmailChanged(), resetLinks = recordingResetLinks(), dependents = fakeUserDependents()): UserService {
  return new UserService(users, ports.userCredentials, ports.refreshTokens, ports.passwordResetTokens, quietNotifier(), emailChanged, resetLinks, () => new Date(), dependents, TEST_PASSWORD_HASH_COST);
}

/** `activeRootAdminIds` are the active root admins the root admins' lock answers. */
function serviceFor(user: User | null, extra: Parameters<typeof fakeUserRepo>[0] = {}, activeRootAdminIds: readonly string[] = [], dependents = fakeUserDependents(), passwordHash: string | null = null) {
  const lockActiveRootAdmins = jest.fn().mockResolvedValue([...activeRootAdminIds]);
  // A status write matches while the account still has the status read (#3020): the user as moved.
  const moveStatus = jest.fn().mockImplementation(async (_id: string, move: UserStatusMove) => ({ ...(user ?? buildUser()), status: move.to }));
  const holdForDelete = jest.fn().mockResolvedValue('HELD');
  const users = fakeUserRepo({
    findById: jest.fn().mockResolvedValue(user),
    editProfile: jest.fn().mockImplementation(async (id: string, profile: Record<string, unknown>) => ({ ...(user ?? buildUser()), ...profile, id })),
    setPreferences: jest.fn().mockImplementation(async (id: string, preferences: Record<string, unknown>) => ({ ...(user ?? buildUser()), ...preferences, id })),
    setRootAdmin: jest.fn().mockImplementation(async (id: string, isRootAdmin: boolean) => ({ ...(user ?? buildUser()), isRootAdmin, id })),
    lockActiveRootAdmins,
    moveStatus,
    holdForDelete,
    ...extra,
  });
  const ports = createPorts(passwordHash);
  const emailChanged = quietEmailChanged();
  const resetLinks = recordingResetLinks();
  return { users, ports, lockActiveRootAdmins, holdForDelete, emailChanged, service: userServiceOver(users, ports, emailChanged, resetLinks, dependents), resetLinks };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('A6 — every User write is by the subject, or by a root admin', () => {
  it('lets a user write their own record', async () => {
    const { users, service } = serviceFor(buildUser());

    await expect(service.updateProfile(self, 'user-1', renamingTo('renamed')))
      .resolves.toMatchObject({ username: 'renamed' });
    expect(users.editProfile).toHaveBeenCalled();
  });

  it('lets a root admin write somebody else’s record', async () => {
    // The half that did not exist before #202: the document has always said root admin may
    // do it, and there was no code path.
    const { users, service } = serviceFor(buildUser());

    await expect(service.updateProfile(rootAdmin, 'user-1', renamingTo('corrected')))
      .resolves.toMatchObject({ username: 'corrected' });
    expect(users.editProfile).toHaveBeenCalled();
  });

  it('refuses an ordinary user writing somebody else’s record, before reading it', async () => {
    const { users, service } = serviceFor(buildUser());

    await expect(service.updateProfile(stranger, 'user-1', renamingTo('hijacked')))
      .rejects.toMatchObject({ code: 'USER_WRITE_FORBIDDEN' });
    // Rejected on authority alone — the subject is not even loaded.
    expect(users.findById).not.toHaveBeenCalled();
    expect(users.editProfile).not.toHaveBeenCalled();
  });

  it('refuses an ordinary user READING somebody else’s record', async () => {
    const { service } = serviceFor(buildUser());

    await expect(service.readUser(stranger, 'user-1'))
      .rejects.toMatchObject({ code: 'USER_READ_FORBIDDEN' });
    await expect(service.readUser(self, 'user-1')).resolves.toMatchObject({ id: 'user-1' });
    await expect(service.readUser(rootAdmin, 'user-1')).resolves.toMatchObject({ id: 'user-1' });
  });

  it('rejects a missing subject', async () => {
    const { service } = serviceFor(null);

    await expect(service.readUser(rootAdmin, 'missing'))
      .rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
  });

  it('writes an INACTIVE account, because INACTIVE is a read filter, not a write lock (A9)', async () => {
    // The old account path rejected this with 409 ACCOUNT_INACTIVE_READ_ONLY, which made the
    // obvious recovery — fix your details, then reactivate — impossible.
    const { emailChanged, service } = ownAccount({}, buildUser({ status: 'INACTIVE' }));

    await expect(service.updateProfile(self, 'user-1', {
      firstName: 'Derek',
      lastName: 'Dorazio',
      email: 'fixed@example.com',
      currentPassword: PASSWORD,
    })).resolves.toMatchObject({ email: 'fixed@example.com' });
    expect(emailChanged.changeEmail).toHaveBeenCalled();
  });

});

describe('one profile save writes every field together (#3132)', () => {
  it('writes a new username with the name and email in the one profile write, lower-cased', async () => {
    const { users, service } = serviceFor(buildUser());

    await service.updateProfile(self, 'user-1', { firstName: 'Dee', lastName: 'Dorazio', email: 'user@example.com', username: ' NewName ' });

    expect(users.editProfile).toHaveBeenCalledTimes(1);
    expect(users.editProfile).toHaveBeenCalledWith('user-1', { email: 'user@example.com', firstName: 'Dee', lastName: 'Dorazio', username: 'newname' });
  });

  it('checks a taken username before any write, so the name is not saved without it', async () => {
    const { users, service } = serviceFor(buildUser(), {
      findHolderOtherThan: jest.fn((identifier: string) => Promise.resolve(identifier === 'taken' ? buildUser({ id: 'someone-else' }) : null)),
    });

    await expect(service.updateProfile(self, 'user-1', { firstName: 'Dee', lastName: 'Dorazio', email: 'user@example.com', username: 'taken' }))
      .rejects.toMatchObject({ code: 'ACCOUNT_USERNAME_TAKEN', details: { field: 'username' } });
    expect(users.editProfile).not.toHaveBeenCalled();
  });

  it.each([
    [UniqueKey.USER_EMAIL, 'ACCOUNT_EMAIL_TAKEN', 'email'],
    [UniqueKey.USER_USERNAME, 'ACCOUNT_USERNAME_TAKEN', 'username'],
  ] as const)('answers a save that lost %s to another account\'s save of the same moment with 409 %s naming the field %s, as the check does', async (key, code, field) => {
    const { service } = serviceFor(buildUser(), { editProfile: jest.fn().mockRejectedValue(await takenKeyError(key)) });

    await expect(service.updateProfile(self, 'user-1', { firstName: 'Dee', lastName: 'Dorazio', email: 'user@example.com', username: 'racer' }))
      .rejects.toMatchObject({ code, details: { field } });
  });

  it('answers a lost save by the check run again, email first, when the other account now holds both the email and the username', async () => {
    const holder = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(buildUser({ id: 'someone-else' }));
    const { service } = serviceFor(buildUser(), { findHolderOtherThan: holder, editProfile: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.USER_USERNAME)) });

    await expect(service.updateProfile(self, 'user-1', { firstName: 'Dee', lastName: 'Dorazio', email: 'user@example.com', username: 'racer' }))
      .rejects.toMatchObject({ code: 'ACCOUNT_EMAIL_TAKEN', details: { field: 'email' } });
  });

  it('lets any other failure of the profile write go on as it was', async () => {
    const down = new Error('database down');
    const { service } = serviceFor(buildUser(), { editProfile: jest.fn().mockRejectedValue(down) });

    await expect(service.updateProfile(self, 'user-1', { firstName: 'Dee', lastName: 'Dorazio', email: 'user@example.com', username: 'racer' })).rejects.toBe(down);
  });

  it('refuses a role change from a caller who is not a root admin before reading or writing anything', async () => {
    const { users, service } = serviceFor(buildUser());

    await expect(service.updateProfile(self, 'user-1', { ...renamingTo('userone'), isRootAdmin: true }))
      .rejects.toMatchObject({ code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expect(users.findById).not.toHaveBeenCalled();
    expect(users.editProfile).not.toHaveBeenCalled();
    expect(users.setRootAdmin).not.toHaveBeenCalled();
  });

  it('changes the role before the profile in the same save, so the last-root-admin lock comes first, then writes the profile', async () => {
    const { users, service } = serviceFor(buildUser());

    await service.updateProfile(rootAdmin, 'user-1', { ...renamingTo('userone'), isRootAdmin: true });

    expect(users.setRootAdmin).toHaveBeenCalledWith('user-1', true);
    expect(users.editProfile).toHaveBeenCalledTimes(1);
    expect(jest.mocked(users.setRootAdmin).mock.invocationCallOrder[0]).toBeLessThan(jest.mocked(users.editProfile).mock.invocationCallOrder[0] ?? 0);
  });

  it('leaves the role alone when the save sends the role the user already has', async () => {
    const { users, lockActiveRootAdmins, service } = serviceFor(buildUser({ isRootAdmin: true }));

    await service.updateProfile(rootAdmin, 'user-1', { ...renamingTo('userone'), isRootAdmin: true });

    expect(users.setRootAdmin).not.toHaveBeenCalled();
    expect(lockActiveRootAdmins).not.toHaveBeenCalled();
  });
});

describe('profile, username and preferences', () => {
  it('trims the names and lowercases the email before writing, through the email change when the address is new', async () => {
    const { users, emailChanged, service } = ownAccount();

    await service.updateProfile(self, 'user-1', {
      firstName: '  Derek  ',
      lastName: '  Dorazio  ',
      email: '  Updated@Example.COM  ',
      currentPassword: PASSWORD,
    });
    await service.updateProfile(self, 'user-1', { firstName: '  Dee ', lastName: 'Dorazio', email: ' USER@example.com ' });

    expect(emailChanged.changeEmail).toHaveBeenCalledWith(expect.objectContaining({
      updates: { email: 'updated@example.com', firstName: 'Derek', lastName: 'Dorazio' },
    }));
    expect(users.editProfile).toHaveBeenCalledWith('user-1', { email: 'user@example.com', firstName: 'Dee', lastName: 'Dorazio' });
  });

  it('rejects an identifier another account holds — including as their EMAIL', async () => {
    // One check for both columns: login accepts either, so a username matching somebody
    // else's email address is just as unusable as a duplicate username.
    const { users, service } = ownAccount({
      findHolderOtherThan: jest.fn((identifier: string) => Promise.resolve(identifier === 'taken@example.com' ? buildUser({ id: 'someone-else' }) : null)),
    });

    await expect(service.updateProfile(self, 'user-1', renamingTo('taken@example.com')))
      .rejects.toMatchObject({ code: 'ACCOUNT_USERNAME_TAKEN', details: { field: 'username' } });
    await expect(service.updateProfile(self, 'user-1', {
      firstName: 'Derek',
      lastName: 'Dorazio',
      email: 'taken@example.com',
      currentPassword: PASSWORD,
    })).rejects.toMatchObject({ code: 'ACCOUNT_EMAIL_TAKEN', details: { field: 'email' } });
    expect(users.editProfile).not.toHaveBeenCalled();
  });

  it('asks only whether ANOTHER account holds the identifier, so re-saving your own email is allowed', async () => {
    // "Not me" is part of the question: a lookup that may return the subject's own row could
    // hide another account holding the same string in the other column (#1012).
    const { users, service } = serviceFor(buildUser());

    await expect(service.updateProfile(self, 'user-1', {
      firstName: 'Derek',
      lastName: 'Dorazio',
      email: 'user@example.com',
    })).resolves.toMatchObject({ id: 'user-1' });
    expect(users.findHolderOtherThan).toHaveBeenCalledWith('user@example.com', 'user-1');
    expect(users.editProfile).toHaveBeenCalled();
  });

  it('tells the old address when the account owner changes their email, naming the owner as who changed it', async () => {
    const { emailChanged, service } = ownAccount();

    await service.updateProfile(self, 'user-1', { firstName: 'Derek', lastName: 'Dorazio', email: 'New@Example.com', currentPassword: PASSWORD });

    expect(emailChanged.changeEmail).toHaveBeenCalledTimes(1);
    expect(emailChanged.changeEmail).toHaveBeenCalledWith(expect.objectContaining({
      changedBy: EmailChangedBy.ACCOUNT_OWNER,
      user: expect.objectContaining({ id: 'user-1', email: 'user@example.com' }),
      updates: { email: 'new@example.com', firstName: 'Derek', lastName: 'Dorazio' },
    }));
  });

  it('tells the old address when a root admin changes someone\'s email, naming the admin as who changed it', async () => {
    const { emailChanged, service } = serviceFor(buildUser());

    await service.updateProfile(rootAdmin, 'user-1', { firstName: 'Derek', lastName: 'Dorazio', email: 'new@example.com' });

    expect(emailChanged.changeEmail).toHaveBeenCalledWith(expect.objectContaining({
      user: expect.objectContaining({ email: 'user@example.com' }),
      changedBy: EmailChangedBy.ROOT_ADMIN,
    }));
  });

  it('tells nobody when a profile save keeps the same email, even typed in another case', async () => {
    const { emailChanged, service } = serviceFor(buildUser());

    await service.updateProfile(self, 'user-1', { firstName: 'Dee', lastName: 'Dorazio', email: ' USER@example.com ' });

    expect(emailChanged.changeEmail).not.toHaveBeenCalled();
  });

  it('refuses a time zone or locale the server does not know, and saves nothing', async () => {
    const { users, service } = serviceFor(buildUser());

    await expect(service.updatePreferences(self, 'user-1', { timezone: 'Mars/Olympus' }))
      .rejects.toMatchObject({ code: 'TIME_ZONE_UNKNOWN', details: { field: 'timezone' } });
    await expect(service.updatePreferences(self, 'user-1', { locale: 'not a locale' }))
      .rejects.toMatchObject({ code: 'LOCALE_UNKNOWN', details: { field: 'locale' } });
    expect(users.setPreferences).not.toHaveBeenCalled();
  });

  it('writes only the preferences the caller named, and clears the ones passed as null', async () => {
    const { users, service } = serviceFor(buildUser());

    await service.updatePreferences(self, 'user-1', {
      timezone: '  America/New_York  ',
      timeFormat: TimeFormat.TWELVE_HOUR,
    });
    // `locale` and `colorScheme` were not named, so they are absent rather than cleared.
    expect(users.setPreferences).toHaveBeenCalledWith('user-1', {
      timezone: 'America/New_York',
      timeFormat: TimeFormat.TWELVE_HOUR,
    });

    await service.updatePreferences(self, 'user-1', {
      timezone: null,
      locale: '   ',
      timeFormat: TimeFormat.TWENTY_FOUR_HOUR,
      colorScheme: ColorScheme.DARK,
    });
    // Blank counts as cleared; a domain enum passes through unmapped, because the adapter owns
    // the row mapping.
    expect(users.setPreferences).toHaveBeenLastCalledWith('user-1', {
      timezone: null,
      locale: null,
      timeFormat: TimeFormat.TWENTY_FOUR_HOUR,
      colorScheme: ColorScheme.DARK,
    });

    // A null Appearance clears the choice, which the website reads as Match my device.
    await service.updatePreferences(self, 'user-1', { colorScheme: null });
    expect(users.setPreferences).toHaveBeenLastCalledWith('user-1', { colorScheme: null });
  });
});

describe('a person changing their own email', () => {
  const toNewEmail = { firstName: 'Derek', lastName: 'Dorazio', email: 'new@example.com' };

  it('saves the new email with the right current password, then ends every session but the one that sent it', async () => {
    const { ports, emailChanged, service } = ownAccount();

    await expect(service.updateProfile(self, 'user-1', { ...toNewEmail, currentPassword: PASSWORD }, 'this-session'))
      .resolves.toMatchObject({ email: 'new@example.com' });

    expect(ports.revokeAllOfUser).toHaveBeenCalledTimes(1);
    expect(ports.revokeAllOfUser).toHaveBeenCalledWith('user-1', expect.any(Date), hashRefreshToken('this-session'));
    // The address's write holds the account's row before its sessions end, as a refresh takes them.
    expect(emailChanged.changeEmail.mock.invocationCallOrder[0]).toBeLessThan(ports.revokeAllOfUser.mock.invocationCallOrder[0] ?? 0);
  });

  it.each([
    ['no password', undefined, 'CURRENT_PASSWORD_REQUIRED'],
    ['a wrong password', 'WrongPass123!', 'INVALID_CURRENT_PASSWORD'],
  ])('refuses a new email sent with %s, naming the password field, before looking up who holds the address and with nothing saved or ended', async (_sent, currentPassword, code) => {
    const { users, ports, emailChanged, service } = ownAccount();

    await expect(service.updateProfile(self, 'user-1', { ...toNewEmail, currentPassword }, 'this-session'))
      .rejects.toMatchObject({ code, details: { field: 'currentPassword' } });

    expect(users.findHolderOtherThan).not.toHaveBeenCalled();
    expect(emailChanged.changeEmail).not.toHaveBeenCalled();
    expect(users.editProfile).not.toHaveBeenCalled();
    expect(ports.revokeAllOfUser).not.toHaveBeenCalled();
  });

  it('refuses a wrong password sent with the address the account already has, so it is never answered as a change', async () => {
    const { users, service } = ownAccount();

    await expect(service.updateProfile(self, 'user-1', { ...toNewEmail, email: 'user@example.com', currentPassword: 'WrongPass123!' }))
      .rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD', details: { field: 'currentPassword' } });

    expect(users.editProfile).not.toHaveBeenCalled();
  });

  it('asks a root admin for their own password too when the email is their own', async () => {
    const { service } = ownAccount({}, buildUser({ isRootAdmin: true }));

    await expect(service.updateProfile({ userId: 'user-1', isRootAdmin: true }, 'user-1', toNewEmail))
      .rejects.toMatchObject({ code: 'CURRENT_PASSWORD_REQUIRED' });
  });

  it.each([
    ['a name saved with the email as it is, typed in capitals', self, { ...toNewEmail, email: 'USER@Example.com' }],
    ['another account\'s email saved by a root admin', rootAdmin, toNewEmail],
  ])('asks for no password and ends no session for %s', async (_save, actor, updates) => {
    const { ports, service } = ownAccount();

    await expect(service.updateProfile(actor, 'user-1', updates, 'this-session')).resolves.toMatchObject({ id: 'user-1' });
    expect(ports.revokeAllOfUser).not.toHaveBeenCalled();
  });
});

describe('passwords', () => {
  it('refuses to let even a root admin change somebody else’s password this way', async () => {
    // A6 separates the two by SUBJECT: changing your own requires the current password,
    // resetting another's does not. They are two operations, and this is the self one.
    const users = fakeUserRepo({ findById: jest.fn().mockResolvedValue(buildUser()) });
    const service = userServiceOver(users, createPorts('hash'));

    await expect(service.changeOwnPassword(rootAdmin, 'user-1', {
      currentPassword: 'CurrentPass123!',
      newPassword: 'NewPass456!',
    })).rejects.toMatchObject({ code: 'USER_WRITE_FORBIDDEN' });
  });

  it('rejects a wrong current password and fails as a fault (a 500) on an account with no password hash', async () => {
    const users = fakeUserRepo({ findById: jest.fn().mockResolvedValue(buildUser()) });
    const hashed = await bcrypt.hash('CurrentPass123!', 10);

    await expect(userServiceOver(users, createPorts(hashed))
      .changeOwnPassword(self, 'user-1', {
        currentPassword: 'WrongPass123!',
        newPassword: 'NewPass456!',
      })).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD', details: { field: 'currentPassword' } });

    await expect(userServiceOver(users, createPorts(null))
      .changeOwnPassword(self, 'user-1', {
        currentPassword: 'AnyPass123!',
        newPassword: 'NewPass456!',
      })).rejects.toThrow(/has no password hash/);
  });

  it('has a root admin\'s reset email the person the reset link and answer what came of it, writing no password and ending no session', async () => {
    const user = buildUser();
    const { ports, service, resetLinks } = serviceFor(user);
    resetLinks.sendResetLink.mockResolvedValue(PasswordResetLinkOutcome.ACCOUNT_RATE_LIMITED);

    await expect(service.resetPassword(rootAdmin, 'user-1')).resolves.toEqual({ outcome: PasswordResetLinkOutcome.ACCOUNT_RATE_LIMITED });

    expect(resetLinks.sendResetLink).toHaveBeenCalledWith(user);
    expect(ports.setPasswordHash).not.toHaveBeenCalled();
    expect(ports.revokeAllOfUser).not.toHaveBeenCalled();
  });

  it('reserves the reset for a root admin', async () => {
    const { service } = serviceFor(buildUser());

    await expect(service.resetPassword(self, 'user-1'))
      .rejects.toMatchObject({ code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});

// A move out of ACTIVE and a demotion each end the account's sessions with the change. That the
// two land together or not at all is the request's unit of work, proven against Postgres in
// `tests/integration/core-api/account-writes-land-together.integration.ts`.
describe('writes that end the account\'s sessions with the change', () => {
  it.each([
    ['leave', (service: UserService) => service.disableUser(self, 'user-1'), buildUser()],
    ['suspension', (service: UserService) => service.setStatus(rootAdmin, 'user-1', 'SUSPENDED'), buildUser()],
    ['root-admin demotion', (service: UserService) => service.setRootAdmin(rootAdmin, 'user-1', false), buildUser({ isRootAdmin: true })],
  ] as const)('writes the %s change, then revokes the sessions', async (_name, operation, user) => {
    const { users, ports, service } = serviceFor(user, {}, [user.id, 'admin-2']);

    await operation(service);

    const changes = [...jest.mocked(users.moveStatus).mock.invocationCallOrder, ...jest.mocked(users.setRootAdmin).mock.invocationCallOrder];
    expect(changes).toHaveLength(1);
    expect(ports.revokeAllOfUser).toHaveBeenCalledTimes(1);
    expect(changes[0]).toBeLessThan(ports.revokeAllOfUser.mock.invocationCallOrder[0] ?? 0);
  });
});

describe('leaving and coming back — the member\'s own account only', () => {
  it('returns an already-inactive user as they are when they leave again', async () => {
    const { service } = serviceFor(buildUser({ status: 'INACTIVE' }));

    await expect(service.disableUser(self, 'user-1')).resolves.toMatchObject({
      status: 'INACTIVE',
    });
  });

  it('refuses the last remaining root admin leaving the site with 409 ACCOUNT_LAST_ROOT_ADMIN', async () => {
    const { service } = serviceFor(
      buildUser({ id: 'admin-1', isRootAdmin: true }),
      {},
      ['admin-1'],
    );

    await expect(service.disableUser(rootAdmin, 'admin-1'))
      .rejects.toMatchObject({ code: 'ACCOUNT_LAST_ROOT_ADMIN' });
  });

  it('brings an inactive user back to ACTIVE and is a no-op for an active one', async () => {
    const inactive = serviceFor(buildUser({ status: 'INACTIVE' }));
    await expect(inactive.service.enableUser(self, 'user-1'))
      .resolves.toMatchObject({ status: 'ACTIVE' });
    expect(inactive.users.moveStatus).toHaveBeenCalledWith('user-1', { from: ['INACTIVE'], to: 'ACTIVE' });

    const active = serviceFor(buildUser());
    await expect(active.service.enableUser(self, 'user-1')).resolves.toMatchObject({
      status: 'ACTIVE',
    });
    expect(active.users.moveStatus).not.toHaveBeenCalled();
  });

  it('refuses a root admin leaving or bringing back someone else\'s account with 403 USER_WRITE_FORBIDDEN: they set it with setStatus', async () => {
    const { service, users } = serviceFor(buildUser());

    await expect(service.disableUser(rootAdmin, 'user-1')).rejects.toMatchObject({ code: 'USER_WRITE_FORBIDDEN' });
    await expect(service.enableUser(rootAdmin, 'user-1')).rejects.toMatchObject({ code: 'USER_WRITE_FORBIDDEN' });
    expect(users.moveStatus).not.toHaveBeenCalled();
  });

  it('refuses a suspended member clearing their own suspension with 403 ACCOUNT_SUSPENDED, writing nothing', async () => {
    const { service, users } = serviceFor(buildUser({ status: 'SUSPENDED' }));

    await expect(service.enableUser(self, 'user-1')).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
    await expect(service.disableUser(self, 'user-1')).rejects.toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
    expect(users.moveStatus).not.toHaveBeenCalled();
  });

  it('refuses coming back with 409 ACCOUNT_STATUS_CHANGED when the account left INACTIVE between the read and the write', async () => {
    const { service } = serviceFor(buildUser({ status: 'INACTIVE' }), { moveStatus: jest.fn().mockResolvedValue(null) });

    await expect(service.enableUser(self, 'user-1')).rejects.toMatchObject({ code: 'ACCOUNT_STATUS_CHANGED' });
  });

  it('refuses leaving with 409 ACCOUNT_STATUS_CHANGED and revokes no session when the account left ACTIVE between the read and the write', async () => {
    const { service, users, ports } = serviceFor(buildUser(), { moveStatus: jest.fn().mockResolvedValue(null) });

    await expect(service.disableUser(self, 'user-1')).rejects.toMatchObject({ code: 'ACCOUNT_STATUS_CHANGED' });
    expect(users.moveStatus).toHaveBeenCalledWith('user-1', { from: ['ACTIVE'], to: 'INACTIVE' });
    expect(ports.revokeAllOfUser).not.toHaveBeenCalled();
  });
});

describe('what the account answer offers agrees with what the writes accept', () => {
  it.each(Object.values(UserStatus))('offers a member with an %s account Inactivate, Reactivate and Delete exactly when the service carries them out', async (status) => {
    const user = buildUser({ status });
    const offered = { ...toUserDto(user), deleteRefusal: await serviceFor(user).service.deletionRefusal(self, user.id) };
    const leaving = serviceFor(user);
    const coming = serviceFor(user);
    const going = serviceFor(user);

    // Leaving or coming back succeeds unchanged where there is nothing to change, so what counts is whether it moved the account.
    await leaving.service.disableUser(self, user.id).catch(() => undefined);
    expect(jest.mocked(leaving.users.moveStatus).mock.calls.length > 0).toBe(offered.canInactivate);

    await coming.service.enableUser(self, user.id).catch(() => undefined);
    expect(jest.mocked(coming.users.moveStatus).mock.calls.length > 0).toBe(offered.canReactivate);

    const deleted = await going.service.deleteUser(self, user.id, user.email).then(() => true, () => false);
    expect(deleted).toBe(offered.deleteRefusal === null);
  });
});

describe('why an account cannot be deleted yet, as its deletion read answers it (#4662)', () => {
  const otherAdmin = (count: number) => ({ countOtherActiveRootAdmins: jest.fn().mockResolvedValue(count) });

  it.each([
    { account: 'an active account', user: { status: UserStatus.ACTIVE }, others: 1, counts: {}, refusal: AccountDeleteRefusal.ACCOUNT_ACTIVE, code: 'ACCOUNT_DELETE_REQUIRES_INACTIVE' },
    { account: 'an inactive root admin with no other active one', user: { status: UserStatus.INACTIVE, isRootAdmin: true }, others: 0, counts: {}, refusal: AccountDeleteRefusal.LAST_ROOT_ADMIN, code: 'ACCOUNT_LAST_ROOT_ADMIN' },
    { account: 'a league member', user: { status: UserStatus.INACTIVE }, others: 1, counts: { leagueCount: 1 }, refusal: AccountDeleteRefusal.LEAGUE_RECORDS, code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST' },
    { account: 'an owner of a team', user: { status: UserStatus.INACTIVE }, others: 1, counts: { squadMembershipCount: 1 }, refusal: AccountDeleteRefusal.LEAGUE_RECORDS, code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST' },
    { account: 'the creator of a team', user: { status: UserStatus.SUSPENDED }, others: 1, counts: { createdSquadCount: 1 }, refusal: AccountDeleteRefusal.LEAGUE_RECORDS, code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST' },
  ])('answers $refusal for $account, and the delete refuses it with $code', async ({ user, others, counts, refusal, code }) => {
    const { service, users } = serviceFor(buildUser(user), otherAdmin(others), others === 0 ? [] : ['admin-9'], fakeUserDependents(counts));

    await expect(service.deletionRefusal(self, 'user-1')).resolves.toBe(refusal);
    await expect(service.deleteUser(self, 'user-1', 'user@example.com')).rejects.toMatchObject({ code });
    expect(users.deleteHeld).not.toHaveBeenCalled();
  });

  it.each([
    ['an inactive account nothing names', { status: UserStatus.INACTIVE }],
    ['an inactive root admin with another active one', { status: UserStatus.INACTIVE, isRootAdmin: true }],
  ])('answers null for %s, and the delete takes it', async (_account, user) => {
    const { service, users } = serviceFor(buildUser(user), otherAdmin(1), ['admin-9']);

    await expect(service.deletionRefusal(self, 'user-1')).resolves.toBeNull();
    await service.deleteUser(self, 'user-1', 'user@example.com');
    expect(users.deleteHeld).toHaveBeenCalled();
  });

  it('answers an active account from its status alone, reading neither the root admins nor its league records', async () => {
    const count = jest.fn().mockResolvedValue(0);
    const dependents = { leagueMemberships: { countOfUser: count }, squadMemberships: { countOfUser: count }, squads: { countCreatedBy: count } };
    const { service, users } = serviceFor(buildUser({ isRootAdmin: true }), otherAdmin(1), [], dependents);

    await service.deletionRefusal(self, 'user-1');

    expect(users.countOtherActiveRootAdmins).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
  });

  it('lets a root admin read another account\'s, and refuses a stranger', async () => {
    const { service } = serviceFor(buildUser({ status: UserStatus.INACTIVE }));

    await expect(service.deletionRefusal(rootAdmin, 'user-1')).resolves.toBeNull();
    await expect(service.deletionRefusal(stranger, 'user-1')).rejects.toMatchObject({ code: 'USER_READ_FORBIDDEN' });
  });
});

describe('setting a status — root admin only', () => {
  it('suspends an account behind the member\'s lock and revokes every one of its sessions', async () => {
    const { service, users, ports } = serviceFor(buildUser());

    await service.setStatus(rootAdmin, 'user-1', 'SUSPENDED');

    expect(users.lockForSessionChange).toHaveBeenCalledWith('user-1');
    expect(users.moveStatus).toHaveBeenCalledWith('user-1', { from: ['ACTIVE'], to: 'SUSPENDED' });
    expect(ports.revokeAllOfUser).toHaveBeenCalledWith('user-1', expect.any(Date), null);
  });

  it('sets a suspended account back to ACTIVE without touching sessions', async () => {
    const { service, users, ports } = serviceFor(buildUser({ status: 'SUSPENDED' }));

    await expect(service.setStatus(rootAdmin, 'user-1', 'ACTIVE')).resolves.toMatchObject({ status: 'ACTIVE' });
    expect(users.moveStatus).toHaveBeenCalledWith('user-1', { from: ['SUSPENDED'], to: 'ACTIVE' });
    expect(ports.revokeAllOfUser).not.toHaveBeenCalled();
  });

  it('refuses a member setting any status, their own included, with 403 ROOT_ADMIN_ACCESS_REQUIRED', async () => {
    const { service, users } = serviceFor(buildUser());

    await expect(service.setStatus(self, 'user-1', 'INACTIVE')).rejects.toMatchObject({ code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expect(users.moveStatus).not.toHaveBeenCalled();
  });

  it('refuses suspending the last remaining active root admin with 409 ACCOUNT_LAST_ROOT_ADMIN', async () => {
    const { service, users } = serviceFor(
      buildUser({ isRootAdmin: true }),
      {},
      ['user-1'],
    );

    await expect(service.setStatus(rootAdmin, 'user-1', 'SUSPENDED')).rejects.toMatchObject({ code: 'ACCOUNT_LAST_ROOT_ADMIN' });
    expect(users.moveStatus).not.toHaveBeenCalled();
  });

  it('is a no-op when the account already has the status', async () => {
    const { service, users } = serviceFor(buildUser({ status: 'SUSPENDED' }));

    await expect(service.setStatus(rootAdmin, 'user-1', 'SUSPENDED')).resolves.toMatchObject({ status: 'SUSPENDED' });
    expect(users.moveStatus).not.toHaveBeenCalled();
  });
});

describe('permanent delete — one operation, either caller', () => {
  const inactive = () => buildUser({ status: 'INACTIVE' });

  it('rejects an ACTIVE account — the one place the status gates a write (A9)', async () => {
    const { service } = serviceFor(buildUser());

    await expect(service.deleteUser(rootAdmin, 'user-1', 'user@example.com'))
      .rejects.toMatchObject({ code: 'ACCOUNT_DELETE_REQUIRES_INACTIVE' });
  });

  it('rejects a confirmation email that does not match exactly', async () => {
    const { service } = serviceFor(inactive());

    await expect(service.deleteUser(self, 'user-1', 'wrong@example.com'))
      .rejects.toMatchObject({ code: 'ACCOUNT_DELETE_CONFIRMATION_MISMATCH' });
  });

  it.each([
    ['a league membership', { leagueCount: 1 }],
    ['a squad membership', { squadMembershipCount: 1 }],
    ['a squad they created', { createdSquadCount: 1 }],
  ])('rejects an account that %s still names, counted behind the account\'s row lock, and deletes nothing', async (_dependent, counts) => {
    const { holdForDelete, users, ports, service } = serviceFor(inactive(), {}, [], fakeUserDependents(counts));

    await expect(service.deleteUser(self, 'user-1', 'user@example.com'))
      .rejects.toMatchObject({ code: 'ACCOUNT_DELETE_DEPENDENCIES_EXIST' });
    expect(holdForDelete).toHaveBeenCalled();
    expect(ports.refreshTokens.deleteAllOfUser).not.toHaveBeenCalled();
    expect(ports.passwordResetTokens.deleteAllOfUser).not.toHaveBeenCalled();
    expect(users.deleteHeld).not.toHaveBeenCalled();
  });

  it('deletes an account nothing names with its sessions and its reset links', async () => {
    const { users, ports, service } = serviceFor(inactive());

    await service.deleteUser(self, 'user-1', 'user@example.com');

    expect(ports.refreshTokens.deleteAllOfUser).toHaveBeenCalledWith('user-1');
    expect(ports.passwordResetTokens.deleteAllOfUser).toHaveBeenCalledWith('user-1');
    expect(users.deleteHeld).toHaveBeenCalledWith('user-1', ['INACTIVE', 'SUSPENDED']);
  });

  it('refuses with 409 ACCOUNT_STATUS_CHANGED when the delete finds the account ACTIVE again behind its lock, asking only for the deletable statuses', async () => {
    const { service, users } = serviceFor(inactive(), { holdForDelete: jest.fn().mockResolvedValue('STATUS_CHANGED') });

    await expect(service.deleteUser(self, 'user-1', 'user@example.com'))
      .rejects.toMatchObject({ code: 'ACCOUNT_STATUS_CHANGED' });
    expect(users.holdForDelete).toHaveBeenCalledWith('user-1', ['INACTIVE', 'SUSPENDED']);
    expect(users.deleteHeld).not.toHaveBeenCalled();
  });

  it('refuses with 404 USER_NOT_FOUND when another delete removed the account first, behind the same lock', async () => {
    const { service, users } = serviceFor(inactive(), { holdForDelete: jest.fn().mockResolvedValue('GONE') });

    await expect(service.deleteUser(self, 'user-1', 'user@example.com'))
      .rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
    expect(users.deleteHeld).not.toHaveBeenCalled();
  });

  it('refuses the last root admin, even though they are already inactive', async () => {
    // Belt and braces with the disable gate: a root admin who went inactive before that rule
    // existed can still reach delete, and this must not be the path that empties the
    // root-admin set.
    const { service } = serviceFor(
      buildUser({ status: 'INACTIVE', isRootAdmin: true }),
      {},
      [],
    );

    await expect(service.deleteUser(rootAdmin, 'user-1', 'user@example.com'))
      .rejects.toMatchObject({ code: 'ACCOUNT_LAST_ROOT_ADMIN' });
  });
});

describe('the root-admin role', () => {
  it('lets a root admin demote THEMSELVES while another remains', async () => {
    // #202 — the self-demotion block is gone. The only rule is that the platform keeps an
    // administrator, and that is the count; with two, one stepping down is legitimate.
    const { service } = serviceFor(
      buildUser({ id: 'admin-1', isRootAdmin: true }),
      {},
      ['admin-1', 'admin-2'],
    );

    await expect(service.setRootAdmin(rootAdmin, 'admin-1', false)).resolves.toBeUndefined();
  });

  it('refuses to remove the last remaining root admin', async () => {
    const { service } = serviceFor(
      buildUser({ isRootAdmin: true }),
      {},
      ['user-1'],
    );

    await expect(service.setRootAdmin(rootAdmin, 'user-1', false))
      .rejects.toMatchObject({ code: 'ACCOUNT_LAST_ROOT_ADMIN' });
  });

  it('treats an unchanged role as a no-op that never locks or counts the root admins', async () => {
    const { users, lockActiveRootAdmins, service } = serviceFor(buildUser({ isRootAdmin: true }));

    await expect(service.setRootAdmin(rootAdmin, 'user-1', true)).resolves.toBeUndefined();

    expect(users.setRootAdmin).not.toHaveBeenCalled();
    expect(lockActiveRootAdmins).not.toHaveBeenCalled();
  });

  it('is root-admin only', async () => {
    const { service } = serviceFor(buildUser());

    await expect(service.setRootAdmin(self, 'user-1', true))
      .rejects.toMatchObject({ code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });
});
