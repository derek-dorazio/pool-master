import type { Prisma, User as PrismaUser, UserAuthProvider as PrismaUserAuthProvider, UserTimeFormat as PrismaUserTimeFormat, UserColorScheme as PrismaUserColorScheme } from '@prisma/client';
import type { ActorHold, UserDeleteHold, UserPreferencesWrite, UserProfileEdit, UserRepository } from '@poolmaster/shared/db';
import { AuthProvider, ColorScheme, LeagueMembershipStatus, LeagueRole, TimeFormat, USER_INITIAL_STATUS, UserStatus, type User, type UserStatusMove } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, memoizedReadMany, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, takenKeyOf, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { WithoutStatus } from './without-status';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/** A sign-up that lost to one sent at the same moment names the address or username it lost (#2869). */
const USER_UNIQUE_KEYS: readonly UniqueIndexKey[] = [
  { columns: ['email'], key: UniqueKey.USER_EMAIL },
  { columns: ['username'], key: UniqueKey.USER_USERNAME },
];

/**
 * What every read of an account leaves out (#3992): the password hash. `User` never carries it, so
 * no read here selects it; `PrismaUserCredentialsRepository` is the one place it is read.
 */
const USER_ROW_OMIT = { passwordHash: true } as const;

/**
 * Prisma adapter for `UserRepository`.
 *
 * **The port existed with no implementation.** It has been declared in
 * `packages/shared/db/ports.ts` and re-exported from the barrel since early on, with zero
 * adapters and zero consumers — so every user query in the codebase went straight to
 * `prisma.user`, and from there to a hand-rolled result shape. `admin/user-service.ts`
 * accumulated 36 raw calls that way and `account/service.ts` 26 (#202, §2y, §15).
 *
 * Note the enum mapping below is real work, not a cast. The Prisma client surfaces enum
 * MEMBER names (`'EMAIL'`, `'TWELVE_HOUR'`) while the domain enums hold the mapped
 * database values (`'email'`, `'12H'`), so the two differ at the type level. Three copies
 * of this mapping exist today — here, in `admin/user-service.ts` and in
 * `account.mapper.ts`. This is the row→domain boundary, so this is where it belongs; the
 * service copies go when their callers move onto the port.
 */
export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: RepositoryClient | RepositoryTransactionClient, private readonly locks: RowLocks) {}

  /** Remembered for the request (#1355): a join reads the joiner for the check, the team and each email. */
  async findById(id: string): Promise<User | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.user}${id}`, async () => {
      const row = await this.prisma.user.findUnique({ where: { id }, omit: USER_ROW_OMIT });
      return row ? mapToUser(row) : null;
    });
  }

  /**
   * The users under `ids`, each remembered for the request as `findById` remembers one (#2426): a
   * user already read in the request costs no second query.
   */
  async findByIds(ids: readonly string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    return memoizedReadMany(this.prisma, ReadMemoKey.user, ids, async (missing) => {
      const rows = await this.prisma.user.findMany({ where: { id: { in: [...missing] } }, omit: USER_ROW_OMIT });
      return rows.map(mapToUser);
    });
  }

  async holdActor(id: string, purpose: ActorHold): Promise<boolean> {
    if (purpose === 'WRITE') return this.locks.actor(id);
    // A delete takes the active root admins' rows before the account's (#2474, #3561), whoever
    // sends it: an account deleting itself does too, or a root admin's delete of it, holding the
    // admins and waiting on the account, deadlocks with it. Taken whatever the actor's role, as the
    // token's role can be stale and the delete reads the role from the row.
    await this.locks.activeRootAdmins();
    return this.locks.memberForDelete(id);
  }

  async findByEmail(email: string): Promise<User | null> {
    const row = await this.prisma.user.findUnique({ where: { email }, omit: USER_ROW_OMIT });
    return row ? mapToUser(row) : null;
  }

  async findActiveRootAdmins(): Promise<User[]> {
    const rows = await this.prisma.user.findMany({
      where: { isRootAdmin: true, status: UserStatus.ACTIVE },
      orderBy: { createdAt: 'desc' },
      omit: USER_ROW_OMIT,
    });
    return rows.map(mapToUser);
  }

  async findActiveByLeague(leagueId: string): Promise<User[]> {
    // The league join IS the scope (A4 + A6) — there is no way to call this unscoped.
    const rows = await this.prisma.user.findMany({
      where: { memberships: { some: { leagueId, status: LeagueMembershipStatus.ACTIVE } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      omit: USER_ROW_OMIT,
    });
    return rows.map(mapToUser);
  }

  async findActiveCommissioners(leagueId: string): Promise<User[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        status: UserStatus.ACTIVE,
        memberships: { some: { leagueId, status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER } },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      omit: USER_ROW_OMIT,
    });
    return rows.map(mapToUser);
  }

  async findActiveCommissionersAnd(leagueId: string, userIds: readonly string[]): Promise<User[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        status: UserStatus.ACTIVE,
        memberships: {
          some: {
            leagueId,
            status: LeagueMembershipStatus.ACTIVE,
            OR: [{ role: LeagueRole.COMMISSIONER }, { userId: { in: [...new Set(userIds)] } }],
          },
        },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      omit: USER_ROW_OMIT,
    });
    return rows.map(mapToUser);
  }

  async findActiveMembersAmong(leagueId: string, userIds: readonly string[]): Promise<User[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.user.findMany({
      where: {
        id: { in: [...new Set(userIds)] },
        status: UserStatus.ACTIVE,
        memberships: { some: { leagueId, status: LeagueMembershipStatus.ACTIVE } },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      omit: USER_ROW_OMIT,
    });
    return rows.map(mapToUser);
  }

  async findByIdentifier(identifier: string): Promise<User | null> {
    // Each column is @unique on its own, so up to two rows can match: one by email, one by
    // username. The email holder wins (#1028).
    const rows = await this.prisma.user.findMany({
      where: { OR: [{ email: identifier }, { username: identifier }] },
      take: 2,
      omit: USER_ROW_OMIT,
    });
    const row = rows.find((candidate) => candidate.email === identifier) ?? rows.at(0);
    return row ? mapToUser(row) : null;
  }

  async findHolderOtherThan(identifier: string, exceptUserId: string): Promise<User | null> {
    const row = await this.prisma.user.findFirst({
      where: { id: { not: exceptUserId }, OR: [{ email: identifier }, { username: identifier }] },
      omit: USER_ROW_OMIT,
    });
    return row ? mapToUser(row) : null;
  }

  /**
   * `credentials` is a second parameter rather than a field on `User` because the domain
   * `User` deliberately carries no `passwordHash` — it is a secret, and no caller that
   * reads a user should be handed one. Registration still has to set it, so the create
   * operation accepts it separately. Omit it for a provider-authenticated account.
   */
  async create(
    user: Omit<User, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
    credentials?: { passwordHash?: string },
  ): Promise<User> {
    const row = await refusingTakenKeys(USER_UNIQUE_KEYS, () => this.prisma.user.create({
      data: {
        email: user.email,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        status: USER_INITIAL_STATUS,
        isRootAdmin: user.isRootAdmin ?? false,
        ...(credentials?.passwordHash !== undefined
          ? { passwordHash: credentials.passwordHash }
          : {}),
        ...(user.authProvider !== undefined
          ? { authProvider: toPrismaAuthProvider(user.authProvider) }
          : {}),
        ...(user.timezone !== undefined ? { timezone: user.timezone } : {}),
        ...(user.locale !== undefined ? { locale: user.locale } : {}),
        ...(user.timeFormat !== undefined
          ? { timeFormat: toPrismaTimeFormat(user.timeFormat) }
          : {}),
      },
      omit: USER_ROW_OMIT,
    }));
    return mapToUser(row);
  }

  async recordSignIn(id: string, at: Date): Promise<void> {
    // `updateMany`, so a user deleted meanwhile is no error: there is nobody left to stamp.
    await forgettingReads(ReadMemoKey.user, () => this.prisma.user.updateMany({
      where: { id },
      data: { lastSignInAt: at },
    }));
  }

  /** An email or username another account took after the caller's check refuses the write with that key (`takenKeyOf`, #3211). */
  async editProfile(id: string, profile: UserProfileEdit): Promise<User> {
    const row = await forgettingReads(ReadMemoKey.user, () => refusingTakenKeys(USER_UNIQUE_KEYS, () => this.prisma.user.update({
      where: { id },
      data: {
        email: profile.email,
        firstName: profile.firstName,
        lastName: profile.lastName,
        ...(profile.username !== undefined && { username: profile.username }),
      },
      omit: USER_ROW_OMIT,
    })));
    return mapToUser(row);
  }

  /**
   * A preference left out is untouched; one set to `null` is cleared. The `=== null ? null :
   * toPrisma…` arms are the point: mapping a `null` through the enum `Record` would answer
   * `undefined`, which Prisma reads as "no change", so clearing would silently do nothing.
   */
  async setPreferences(id: string, preferences: UserPreferencesWrite): Promise<User> {
    const row = await forgettingReads(ReadMemoKey.user, () => this.prisma.user.update({
      where: { id },
      data: {
        ...(preferences.timezone !== undefined && { timezone: preferences.timezone }),
        ...(preferences.locale !== undefined && { locale: preferences.locale }),
        ...(preferences.timeFormat !== undefined && {
          timeFormat: preferences.timeFormat === null ? null : toPrismaTimeFormat(preferences.timeFormat),
        }),
        ...(preferences.colorScheme !== undefined && {
          colorScheme: preferences.colorScheme === null ? null : COLOR_SCHEME_TO_PRISMA[preferences.colorScheme],
        }),
      },
      omit: USER_ROW_OMIT,
    }));
    return mapToUser(row);
  }

  async setRootAdmin(id: string, isRootAdmin: boolean): Promise<User> {
    const row = await forgettingReads(ReadMemoKey.user, () => this.prisma.user.update({ where: { id }, data: { isRootAdmin }, omit: USER_ROW_OMIT }));
    return mapToUser(row);
  }

  async moveStatus(id: string, move: UserStatusMove): Promise<User | null> {
    const row = await forgettingReads(ReadMemoKey.user, () => moveUserStatus(this.prisma, id, move));
    return row === null ? null : mapToUser(row);
  }

  async restoreEmail(id: string, email: string): Promise<boolean> {
    try {
      await forgettingReads(ReadMemoKey.user, () => refusingTakenKeys(USER_UNIQUE_KEYS, () => this.prisma.user.update({
        where: { id },
        select: { id: true },
        data: { email },
      })));
      return true;
    } catch (error) {
      if (takenKeyOf(error) === UniqueKey.USER_EMAIL) return false;
      throw error;
    }
  }

  lockForSessionChange(id: string): Promise<void> {
    return this.locks.member(id);
  }

  lockActiveRootAdmins(): Promise<string[]> {
    return this.locks.activeRootAdmins();
  }

  async holdForDelete(id: string, whileStatusIn: readonly UserStatus[]): Promise<UserDeleteHold> {
    // The account's row before its tokens, in the order a refresh takes them (#1264): the other
    // order deadlocks with a refresh under way. FOR UPDATE, not the member's FOR NO KEY UPDATE, so
    // that it also waits for and then blocks the key-share lock a join's or a seat's insert takes
    // on the account (#3561). No row behind it: a delete that ran first removed the account.
    if (!(await this.locks.memberForDelete(id))) return { outcome: 'GONE' };
    // Read behind the lock, which a status write also takes, so the status cannot move between
    // this read and the delete (#3048).
    const deletable = await this.prisma.user.count({ where: { id, status: { in: [...whileStatusIn] } } });
    if (deletable === 0) return { outcome: 'STATUS_CHANGED' };
    const [leagueCount, squadMembershipCount, createdSquadCount] = await Promise.all([
      this.prisma.leagueMembership.count({ where: { userId: id } }),
      this.prisma.squadMembership.count({ where: { userId: id } }),
      this.prisma.squad.count({ where: { createdBy: id } }),
    ]);
    return { outcome: 'HELD', counts: { leagueCount, squadMembershipCount, createdSquadCount } };
  }

  async deleteUserCascade(id: string, whileStatusIn: readonly UserStatus[]): Promise<void> {
    await this.prisma.refreshToken.deleteMany({ where: { userId: id } });
    await this.prisma.passwordResetToken.deleteMany({ where: { userId: id } });
    // Invitations they sent or accepted outlive them (#2406): the schema clears the sender and the
    // accepter, so a shared join link and a still-pending email invite keep working.
    // Guarded as well (#3048): should the caller's hold ever be dropped or moved, an account that
    // came back to Active is still never deleted; the throw rolls the token deletes back with it.
    const { count } = await forgettingReads(ReadMemoKey.user, () => this.prisma.user.deleteMany({ where: { id, status: { in: [...whileStatusIn] } } }));
    if (count !== 1) throw new Error(`Account ${id} left a deletable status while its delete held the account's row`);
  }
}

/**
 * Row → domain. `passwordHash` is the one column the canonical `User` never carries: it is
 * dropped here and nowhere else. A read that embeds users
 * through a relation (a squad's owners, #1165) omits `passwordHash` in the query and maps the
 * rest here, which is why the row type leaves it out.
 */
export function mapToUser(row: Omit<PrismaUser, 'passwordHash'>): User {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    firstName: row.firstName,
    lastName: row.lastName,
    status: row.status,
    isRootAdmin: row.isRootAdmin,
    authProvider: fromPrismaAuthProvider(row.authProvider),
    timezone: row.timezone ?? undefined,
    locale: row.locale ?? undefined,
    timeFormat: fromPrismaTimeFormat(row.timeFormat),
    colorScheme: row.colorScheme === null ? undefined : COLOR_SCHEME_FROM_PRISMA[row.colorScheme],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// The two directions are written as exhaustive Records rather than switches so that
// adding an enum member fails the build here instead of silently falling through
// (rules/model-change-rules.md, and the model-change skill's first failure mode).
const AUTH_PROVIDER_FROM_PRISMA: Record<PrismaUserAuthProvider, AuthProvider> = {
  EMAIL: AuthProvider.EMAIL,
  GOOGLE: AuthProvider.GOOGLE,
  APPLE: AuthProvider.APPLE,
};

const AUTH_PROVIDER_TO_PRISMA: Record<AuthProvider, PrismaUserAuthProvider> = {
  [AuthProvider.EMAIL]: 'EMAIL',
  [AuthProvider.GOOGLE]: 'GOOGLE',
  [AuthProvider.APPLE]: 'APPLE',
};

const TIME_FORMAT_FROM_PRISMA: Record<PrismaUserTimeFormat, TimeFormat> = {
  TWELVE_HOUR: TimeFormat.TWELVE_HOUR,
  TWENTY_FOUR_HOUR: TimeFormat.TWENTY_FOUR_HOUR,
};

const TIME_FORMAT_TO_PRISMA: Record<TimeFormat, PrismaUserTimeFormat> = {
  [TimeFormat.TWELVE_HOUR]: 'TWELVE_HOUR',
  [TimeFormat.TWENTY_FOUR_HOUR]: 'TWENTY_FOUR_HOUR',
};

const COLOR_SCHEME_FROM_PRISMA: Record<PrismaUserColorScheme, ColorScheme> = {
  DEVICE: ColorScheme.DEVICE,
  LIGHT: ColorScheme.LIGHT,
  DARK: ColorScheme.DARK,
};

const COLOR_SCHEME_TO_PRISMA: Record<ColorScheme, PrismaUserColorScheme> = {
  [ColorScheme.DEVICE]: 'DEVICE',
  [ColorScheme.LIGHT]: 'LIGHT',
  [ColorScheme.DARK]: 'DARK',
};

function fromPrismaAuthProvider(value: PrismaUserAuthProvider | null): AuthProvider | undefined {
  return value === null ? undefined : AUTH_PROVIDER_FROM_PRISMA[value];
}

function toPrismaAuthProvider(value: AuthProvider): PrismaUserAuthProvider {
  return AUTH_PROVIDER_TO_PRISMA[value];
}

function fromPrismaTimeFormat(value: PrismaUserTimeFormat | null): TimeFormat | undefined {
  return value === null ? undefined : TIME_FORMAT_FROM_PRISMA[value];
}

function toPrismaTimeFormat(value: TimeFormat): PrismaUserTimeFormat {
  return TIME_FORMAT_TO_PRISMA[value];
}

/**
 * The one writer of `User.status` besides create (#3160): an account's status moves only here, by
 * a declared move of `USER_STATUS_MOVES`, while it still has a status the move starts from.
 * `moveStatus` calls it; the user service's move out of ACTIVE reaches it through the port, in the
 * unit of work that revokes the account's sessions. Answers the moved row, or null when another
 * writer moved it first.
 */
async function moveUserStatus(tx: RepositoryTransactionClient, id: string, move: UserStatusMove): Promise<Omit<PrismaUser, 'passwordHash'> | null> {
  const rows = await tx.user.updateManyAndReturn({ where: { id, status: { in: [...move.from] } }, data: { status: move.to }, omit: USER_ROW_OMIT });
  return rows.at(0) ?? null;
}

/** A write of an account's columns other than its status, which moves only through `moveUserStatus`. */
export type UserColumns = WithoutStatus<Prisma.UserUncheckedUpdateManyInput>;

/**
 * Writes one account's other columns (#3223): the auth and user services call it inside the
 * transaction that also revokes the account's sessions.
 */
export async function updateUser(db: RepositoryClient | RepositoryTransactionClient, id: string, data: UserColumns): Promise<void> {
  await db.user.update({ where: { id }, data, select: { id: true } });
}

/** Writes the other columns of the accounts the caller's filter picks; answers how many it wrote. */
export async function updateUsersWhere(db: RepositoryClient | RepositoryTransactionClient, where: Prisma.UserWhereInput, data: UserColumns): Promise<number> {
  return (await db.user.updateMany({ where, data })).count;
}
