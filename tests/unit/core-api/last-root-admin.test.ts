/**
 * The last-root-admin guard, against a stateful user table.
 *
 * The guard keeps at least one ACTIVE root admin, so administering the platform never depends
 * on someone first reactivating an account. "Another root admin exists" therefore means
 * another active one, or two admins could switch each other off in turn.
 *
 * The fake repository below answers the active root admins as the root admins' lock does, and the
 * service's own writes land in it, so each case reads as a sequence of real operations.
 */
import { TEST_PASSWORD_HASH_COST } from '../../support/system-config';
import { expect } from '@jest/globals';
import type { UserRepository } from '@poolmaster/shared/db';
import type { User } from '@poolmaster/shared/domain';
import { UserService } from '../../../packages/core-api/src/modules/users/user-service';
import { fakePasswordResetTokenRepo, fakeRefreshTokenRepo, fakeUserCredentialsRepo, fakeUserDependents, fakeUserRepo } from '../../support/repo-fakes';
import { expectDefined } from '../../support/expect-defined';
import { stubInstance } from '../../support/stub-instance';
import { PasswordChangedNotifier } from '../../../packages/core-api/src/modules/auth/password-changed-notifier';
import { instanceOf } from '../../support/narrow';
import { CodedError } from '@poolmaster/shared/domain';

/** A notifier that sends nothing: these tests are about the password write, not its email. */
function quietNotifier(): PasswordChangedNotifier {
  return stubInstance(PasswordChangedNotifier, { notify: jest.fn() });
}

/** No email change happens in these tests, so one would fail loudly. */
function quietEmailChanged() {
  return { changeEmail: jest.fn(() => Promise.reject(new Error('no email change in these tests'))) };
}

function buildUser(id: string, overrides: Partial<User> = {}): User {
  return {
    id,
    email: `${id}@example.com`,
    username: id,
    firstName: 'Root',
    lastName: 'Admin',
    status: 'ACTIVE',
    isRootAdmin: true,
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date('2026-10-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createUserWorld(seed: User[]) {
  const rows = new Map(seed.map((user) => [user.id, { ...user }]));

  const users: UserRepository = fakeUserRepo({
    findById: async (id) => {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    setRootAdmin: async (id, isRootAdmin) => {
      const next = { ...expectDefined(rows.get(id)), isRootAdmin };
      rows.set(id, next);
      return { ...next };
    },
    // A status move matches only while the row still has the status it moves from (#3020).
    moveStatus: async (id, move) => {
      const row = expectDefined(rows.get(id));
      if (!move.from.some((from) => from === row.status)) return null;
      const next = { ...row, status: move.to };
      rows.set(id, next);
      return { ...next };
    },
    // The hold answers STATUS_CHANGED once the account has left the statuses it may be deleted from (#3048), and GONE once it is deleted.
    holdForDelete: async (id, whileStatusIn) => {
      const row = rows.get(id);
      if (row === undefined) return 'GONE';
      return whileStatusIn.includes(row.status) ? 'HELD' : 'STATUS_CHANGED';
    },
    deleteHeld: async (id) => {
      rows.delete(id);
    },
    /** The root admins' row lock answers the active ones' ids; its ordering is proven against Postgres. */
    lockActiveRootAdmins: async () => [...rows.values()]
      .filter((user) => user.isRootAdmin === true && user.status === 'ACTIVE')
      .map((user) => user.id),
    countOtherActiveRootAdmins: async (id) => [...rows.values()]
      .filter((user) => user.id !== id && user.isRootAdmin === true && user.status === 'ACTIVE').length,
  });

  return {
    service: new UserService(users, fakeUserCredentialsRepo(), fakeRefreshTokenRepo(), fakePasswordResetTokenRepo(), quietNotifier(), quietEmailChanged(), { sendResetLink: jest.fn() }, () => new Date(), fakeUserDependents(), TEST_PASSWORD_HASH_COST),
    row: (id: string) => rows.get(id),
  };
}

const actorFor = (id: string) => ({ userId: id, isRootAdmin: true });

async function rejection(work: Promise<unknown>): Promise<CodedError> {
  const error = await work.then(() => null, (caught: unknown) => caught);
  return instanceOf(error, CodedError);
}

describe('last-root-admin guard counts only active root admins', () => {
  it('refuses to let the only active root admin disable themselves when the other root admin is inactive', async () => {
    const world = createUserWorld([
      buildUser('admin-active'),
      buildUser('admin-inactive', { status: 'INACTIVE' }),
    ]);

    const error = await rejection(world.service.disableUser(actorFor('admin-active'), 'admin-active'));

    expect(error.code).toBe('ACCOUNT_LAST_ROOT_ADMIN');
    expect(world.row('admin-active')?.status).toBe('ACTIVE');
  });

  it('refuses the second of two root admins setting each other inactive, leaving one active', async () => {
    const world = createUserWorld([buildUser('admin-a'), buildUser('admin-b')]);

    await world.service.setStatus(actorFor('admin-a'), 'admin-b', 'INACTIVE');
    const error = await rejection(world.service.setStatus(actorFor('admin-a'), 'admin-a', 'INACTIVE'));

    expect(error.code).toBe('ACCOUNT_LAST_ROOT_ADMIN');
    expect(world.row('admin-a')?.status).toBe('ACTIVE');
    expect(world.row('admin-b')?.status).toBe('INACTIVE');
  });

  it('refuses to demote the only active root admin when the other root admin is inactive', async () => {
    const world = createUserWorld([
      buildUser('admin-active'),
      buildUser('admin-inactive', { status: 'INACTIVE' }),
    ]);

    const error = await rejection(world.service.setRootAdmin(actorFor('admin-active'), 'admin-active', false));

    expect(error.code).toBe('ACCOUNT_LAST_ROOT_ADMIN');
    expect(world.row('admin-active')?.isRootAdmin).toBe(true);
  });

  it('lets an active root admin delete an inactive root admin, because an active one remains', async () => {
    const world = createUserWorld([
      buildUser('admin-active'),
      buildUser('admin-inactive', { status: 'INACTIVE' }),
    ]);

    await world.service.deleteUser(actorFor('admin-active'), 'admin-inactive', 'admin-inactive@example.com');

    expect(world.row('admin-inactive')).toBeUndefined();
  });

  it('refuses to delete an inactive root admin when no active root admin would remain', async () => {
    const world = createUserWorld([buildUser('admin-inactive', { status: 'INACTIVE' })]);

    const error = await rejection(
      world.service.deleteUser(actorFor('admin-inactive'), 'admin-inactive', 'admin-inactive@example.com'),
    );

    expect(error.code).toBe('ACCOUNT_LAST_ROOT_ADMIN');
    expect(world.row('admin-inactive')).toBeDefined();
  });

  it('lets an inactive root admin be demoted while an active root admin remains', async () => {
    const world = createUserWorld([
      buildUser('admin-active'),
      buildUser('admin-inactive', { status: 'INACTIVE' }),
    ]);

    await world.service.setRootAdmin(actorFor('admin-active'), 'admin-inactive', false);

    expect(world.row('admin-inactive')?.isRootAdmin).toBe(false);
  });
});
