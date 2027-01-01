/**
 * Prisma adapter for LeagueMembershipRepository port.
 */

import type { LeagueMembership as PrismaLeagueMembership, Prisma } from '@prisma/client';
import type { BackgroundJobRepository, LeagueMembershipRepository, LeagueUser, MemberLeague, MembershipInLeague, MembershipReadOptions, NamedPerson } from '@poolmaster/shared/db';
import type { BackgroundJobRequest, LeagueMembership, LeagueMembershipStatusMove } from '@poolmaster/shared/domain';
import { LEAGUE_MEMBERSHIP_INITIAL_STATUS, LeagueMembershipStatus as MembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import type { LeagueMembershipCache } from '../core/league-membership-cache';
import { forgetReads, forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { ClientFor } from '../composition/model-owners';
import { namedPersonOf, PERSON_NAME_SELECT } from './person-name-select';
import type { RowLocks } from './row-locks';

/** A join that lost to the same person's join sent at the same moment names the membership (#2869). */
const LEAGUE_MEMBERSHIP_UNIQUE_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'user_id'], key: UniqueKey.LEAGUE_MEMBERSHIP }];

/** A join: an ACTIVE membership that is not a commissioner's. */
const ACTIVE_MEMBER = { role: LeagueRole.MEMBER, status: MembershipStatus.ACTIVE } as const;

export class PrismaLeagueMembershipRepository implements LeagueMembershipRepository {
  constructor(
    private readonly prisma: ClientFor<'leagues'>,
    private readonly cache: LeagueMembershipCache,
    private readonly locks: Pick<RowLocks, 'leagueForMembership'>,
    private readonly jobQueue: Pick<BackgroundJobRepository, 'enqueueAll'>,
  ) {}

  async findByLeague(leagueId: string): Promise<LeagueMembership[]> {
    const rows = await this.prisma.leagueMembership.findMany({
      where: { leagueId, status: MembershipStatus.ACTIVE },
      orderBy: { joinedAt: 'asc' },
    });
    return rows.map(mapToMembership);
  }

  async findCommissioners(leagueId: string): Promise<LeagueMembership[]> {
    const rows = await this.prisma.leagueMembership.findMany({
      where: { leagueId, role: LeagueRole.COMMISSIONER, status: MembershipStatus.ACTIVE },
      orderBy: { joinedAt: 'asc' },
    });
    return rows.map(mapToMembership);
  }

  async lockLeague(leagueId: string): Promise<void> {
    await this.locks.leagueForMembership(leagueId);
    // What the request read before the lock may have changed while it waited for it.
    for (const read of [ReadMemoKey.leagueMembership, ReadMemoKey.squad, ReadMemoKey.squadMembership]) forgetReads(read);
  }

  async countActiveByLeagues(leagueIds: string[]): Promise<Map<string, number>> {
    if (leagueIds.length === 0) {
      return new Map();
    }
    const grouped = await this.prisma.leagueMembership.groupBy({
      by: ['leagueId'],
      where: { leagueId: { in: leagueIds }, status: MembershipStatus.ACTIVE },
      _count: { _all: true },
    });
    return new Map(grouped.map((row) => [row.leagueId, row._count._all]));
  }

  async findByUser(userId: string): Promise<LeagueMembership[]> {
    const rows = await this.prisma.leagueMembership.findMany({
      where: { userId, status: MembershipStatus.ACTIVE },
      orderBy: { joinedAt: 'desc' },
    });
    return rows.map(mapToMembership);
  }

  /**
   * Remembered for the request (#1176): the permission gate and the handler both ask for it.
   * An ACTIVE membership is also kept by this task for the cache's TTL (#1438); "not a member"
   * never is. `fresh` skips the
   * cache for a precondition that decides a write, so a member who left on another task can rejoin
   * here at once; it is remembered for the request under its own key.
   */
  async findByLeagueAndUser(leagueId: string, userId: string, options?: MembershipReadOptions): Promise<LeagueMembership | null> {
    const load = async () => {
      const row = await this.prisma.leagueMembership.findUnique({
        where: { leagueId_userId: { leagueId, userId } },
      });
      return row ? mapToMembership(row) : null;
    };
    if (options?.fresh) {
      return memoizedRead(this.prisma, `${ReadMemoKey.leagueMembership}fresh:${leagueId}:${userId}`, load);
    }
    return memoizedRead(this.prisma, `${ReadMemoKey.leagueMembership}${leagueId}:${userId}`, () =>
      this.cache.read(leagueId, userId, load));
  }

  async findByLeagueAndUsers(leagueId: string, userIds: readonly string[]): Promise<LeagueMembership[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.leagueMembership.findMany({ where: { leagueId, userId: { in: [...new Set(userIds)] } } });
    return rows.map(mapToMembership);
  }

  async countOfUser(userId: string): Promise<number> {
    return this.prisma.leagueMembership.count({ where: { userId } });
  }

  async findCommissionersOfLeagues(leagueIds: readonly string[]): Promise<LeagueUser[]> {
    if (leagueIds.length === 0) return [];
    // Names are never null, so an account with no name (shown by its username or email) has empty
    // names and sorts first.
    return this.prisma.leagueMembership.findMany({
      where: { leagueId: { in: [...leagueIds] }, role: LeagueRole.COMMISSIONER, status: MembershipStatus.ACTIVE },
      select: { leagueId: true, userId: true },
      orderBy: [{ user: { lastName: 'asc' } }, { user: { firstName: 'asc' } }, { userId: 'asc' }],
    });
  }

  async findCommissionerNames(leagueId: string): Promise<NamedPerson[]> {
    const rows = await this.prisma.leagueMembership.findMany({
      where: { leagueId, role: LeagueRole.COMMISSIONER, status: MembershipStatus.ACTIVE },
      select: { user: PERSON_NAME_SELECT },
      orderBy: { joinedAt: 'asc' },
    });
    return rows.map(({ user }) => namedPersonOf(user));
  }

  async findLeaguesOfActiveMembers(userIds: readonly string[]): Promise<MemberLeague[]> {
    if (userIds.length === 0) return [];
    return this.prisma.leagueMembership.findMany({
      where: { userId: { in: [...userIds] }, status: MembershipStatus.ACTIVE },
      select: { userId: true, league: { select: { id: true, leagueCode: true, name: true } } },
      orderBy: { league: { name: 'asc' } },
    });
  }

  async findMembersJoinedBetween({ from, to }: { from: Date; to: Date }): Promise<LeagueMembership[]> {
    const rows = await this.prisma.leagueMembership.findMany({
      where: { ...ACTIVE_MEMBER, joinedAt: { gte: from, lt: to } },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapToMembership);
  }

  async findLeagueMembersJoinedBetween(leagueId: string, { from, to }: { from: Date; to: Date }): Promise<LeagueMembership[]> {
    const rows = await this.prisma.leagueMembership.findMany({
      where: { leagueId, ...ACTIVE_MEMBER, joinedAt: { gte: from, lt: to } },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapToMembership);
  }

  countMemberJoinsBefore({ id, leagueId, joinedAt }: Pick<LeagueMembership, 'id' | 'leagueId' | 'joinedAt'>, since: Date): Promise<number> {
    return this.prisma.leagueMembership.count({
      where: { leagueId, ...ACTIVE_MEMBER, joinedAt: { gte: since }, OR: [{ joinedAt: { lt: joinedAt } }, { joinedAt, id: { lt: id } }] },
    });
  }

  async create(
    membership: Omit<LeagueMembership, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
    jobs: readonly BackgroundJobRequest[] = [],
  ): Promise<LeagueMembership> {
    await this.locks.leagueForMembership(membership.leagueId);
    const row = await this.cache.writing(() => forgettingReads(ReadMemoKey.leagueMembership, () => refusingTakenKeys(LEAGUE_MEMBERSHIP_UNIQUE_KEYS, () => this.prisma.leagueMembership.create({
      data: {
        leagueId: membership.leagueId,
        userId: membership.userId,
        role: membership.role,
        status: LEAGUE_MEMBERSHIP_INITIAL_STATUS,
        joinedAt: membership.joinedAt,
      },
    }))));
    this.cache.forget(row.leagueId, row.userId);
    await this.jobQueue.enqueueAll(jobs);
    return mapToMembership(row);
  }

  async changeRole({ id, leagueId }: MembershipInLeague, role: LeagueRole): Promise<LeagueMembership | null> {
    await this.locks.leagueForMembership(leagueId);
    const rows = await this.cache.writing(() => forgettingReads(ReadMemoKey.leagueMembership, () =>
      this.prisma.leagueMembership.updateManyAndReturn({ where: { id, leagueId, status: MembershipStatus.ACTIVE }, data: { role } })));
    return this.forgotten(rows);
  }

  async rejoinAsMember(membership: MembershipInLeague, joinedAt: Date, jobs: readonly BackgroundJobRequest[] = []): Promise<LeagueMembership | null> {
    const rejoined = await this.moveStatus(membership, { from: [MembershipStatus.INACTIVE], to: MembershipStatus.ACTIVE }, { role: LeagueRole.MEMBER, joinedAt });
    if (rejoined) await this.jobQueue.enqueueAll(jobs);
    return rejoined;
  }

  async inactivate(membership: MembershipInLeague): Promise<LeagueMembership | null> {
    return this.moveStatus(membership, { from: [MembershipStatus.ACTIVE], to: MembershipStatus.INACTIVE });
  }

  /**
   * The one writer of a league membership's status (#3160): one write that moves it by a declared
   * move of `LEAGUE_MEMBERSHIP_STATUS_MOVES`, with the columns that ride along, only while it still
   * has a status the move starts from; null when it did not. The league's membership lock comes
   * first (#3503), as it does for `create`.
   */
  private async moveStatus(
    { id, leagueId }: MembershipInLeague,
    move: LeagueMembershipStatusMove,
    riders: Pick<Prisma.LeagueMembershipUpdateManyMutationInput, 'role' | 'joinedAt'> = {},
  ): Promise<LeagueMembership | null> {
    await this.locks.leagueForMembership(leagueId);
    const rows = await this.cache.writing(() => forgettingReads(ReadMemoKey.leagueMembership, () =>
      this.prisma.leagueMembership.updateManyAndReturn({ where: { id, leagueId, status: { in: [...move.from] } }, data: { ...riders, status: move.to } })));
    return this.forgotten(rows);
  }

  /** The one row a guarded write by id answered, forgotten by this task's cache; null when none. */
  private forgotten(rows: readonly PrismaLeagueMembership[]): LeagueMembership | null {
    // One row at most: the update names the membership by its id.
    const [row] = rows;
    if (row === undefined) return null;
    // A role change or a leave/removal: this task stops granting the old access at once (#1438).
    this.cache.forget(row.leagueId, row.userId);
    return mapToMembership(row);
  }

}

function mapToMembership(row: PrismaLeagueMembership): LeagueMembership {
  return {
    id: row.id,
    leagueId: row.leagueId,
    userId: row.userId,
    role: row.role,
    status: row.status,
    joinedAt: row.joinedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
