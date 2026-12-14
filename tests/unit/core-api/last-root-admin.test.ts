/**
 * The last-root-admin guard, against a stateful user table.
 *
 * The guard keeps at least one ACTIVE root admin, so administering the platform never depends
 * on someone first reactivating an account. "Another root admin exists" therefore means
 * another active one, or two admins could switch each other off in turn.
 *
 * The fake below answers the active root admins exactly as the Prisma lock query does, and the
 * service's own writes land in it, so each case reads as a sequence of real operations.
 */
import { expect } from '@jest/globals';
import type { UserRepository } from '@poolmaster/shared/db';
import type { User } from '@poolmaster/shared/domain';
import { UserService } from '../../../packages/core-api/src/modules/users/user-service';
import { UserOperationError } from '../../../packages/core-api/src/modules/users/user-errors';
import { asPrismaClient } from '../../support/prisma-double';
import { fakeUserRepo } from '../../support/repo-fakes';
import { expectDefined } from '../../support/expect-defined';
import { stubInstance } from '../../support/stub-instance';
import { PasswordChangedNotifier } from '../../../packages/core-api/src/modules/auth/password-changed-notifier';
import { instanceOf } from '../../support/narrow';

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
    update: async (id, updates) => {
      const next = { ...expectDefined(rows.get(id)), ...updates } as User;
      rows.set(id, next);
      return { ...next };
    },
  });

  const tx = {
    user: {
      update: async ({ where, data }: { where: { id: string }; data: Partial<User> }) => {
        rows.set(where.id, { ...expectDefined(rows.get(where.id)), ...data });
      },
      // A status move matches only while the row still has the status it moves from (#3020).
      updateManyAndReturn: async ({ where, data }: { where: { id: string; status: { in: User['status'][] } }; data: Partial<User> }) => {
        const row = expectDefined(rows.get(where.id));
        if (!where.status.in.includes(row.status)) return [];
        const moved = { ...row, ...data };
        rows.set(where.id, moved);
        return [moved];
      },
      delete: async ({ where }: { where: { id: string } }) => {
        rows.delete(where.id);
      },
    },
    refreshToken: {
      updateMany: async () => ({ count: 0 }),
      deleteMany: async () => ({ count: 0 }),
    },
    passwordResetToken: { deleteMany: async () => ({ count: 0 }) },
    leagueInvitation: { deleteMany: async () => ({ count: 0 }) },
    /**
     * The row locks: the active root admins' (answered with their ids, as the Prisma lock query
     * answers) and the member's. Their ordering is proven against Postgres.
     */
    $queryRaw: async () => [...rows.values()]
      .filter((user) => user.isRootAdmin === true && user.status === 'ACTIVE')
      .map((user) => ({ id: user.id })),
  };
  const prisma = {
    leagueMembership: { count: async () => 0 },
    squadMembership: { count: async () => 0 },
    squad: { count: async () => 0 },
    $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
  };

  return {
    service: new UserService(users, asPrismaClient(prisma), quietNotifier(), quietEmailChanged(), { sendResetLink: jest.fn() }, () => new Date()),
    row: (id: string) => rows.get(id),
  };
}

const actorFor = (id: string) => ({ userId: id, isRootAdmin: true });

async function rejection(work: Promise<unknown>): Promise<UserOperationError> {
  const error = await work.then(() => null, (caught: unknown) => caught);
  return instanceOf(error, UserOperationError);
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
