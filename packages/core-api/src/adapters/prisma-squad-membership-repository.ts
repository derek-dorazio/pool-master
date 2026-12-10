import type { Prisma, PrismaClient, SquadMembership as PrismaSquadMembership } from '@prisma/client';
import type { LeagueUser, SquadMembershipRepository, SquadMembershipWithSquadName } from '@poolmaster/shared/db';
import type { SquadMembership } from '@poolmaster/shared/domain';
import { SquadMembershipStatus as SharedSquadMembershipStatus } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';

/**
 * A seat that lost to the same person's seat made at the same moment names their one team per
 * league (#2869); one team per person per team implies it, so either index stands for it.
 */
const SQUAD_MEMBERSHIP_UNIQUE_KEYS: readonly UniqueIndexKey[] = [
  { columns: ['league_id', 'user_id'], key: UniqueKey.SQUAD_MEMBERSHIP },
  { columns: ['squad_id', 'user_id'], key: UniqueKey.SQUAD_MEMBERSHIP },
];

export class PrismaSquadMembershipRepository implements SquadMembershipRepository {
  constructor(private readonly prisma: PrismaClient | Prisma.TransactionClient) {}

  async findBySquad(squadId: string): Promise<SquadMembership[]> {
    const rows = await this.prisma.squadMembership.findMany({
      where: { squadId, status: SharedSquadMembershipStatus.ACTIVE },
      orderBy: { joinedAt: 'asc' },
    });
    return rows.map(mapToSquadMembership);
  }

  async findBySquads(squadIds: readonly string[]): Promise<SquadMembership[]> {
    if (squadIds.length === 0) return [];
    const rows = await this.prisma.squadMembership.findMany({
      where: { squadId: { in: [...squadIds] }, status: SharedSquadMembershipStatus.ACTIVE },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(mapToSquadMembership);
  }

  async findBySquadAndUser(squadId: string, userId: string): Promise<SquadMembership | null> {
    const row = await this.prisma.squadMembership.findUnique({
      where: { squadId_userId: { squadId, userId } },
    });
    return row ? mapToSquadMembership(row) : null;
  }

  async findByLeagueAndUser(leagueId: string, userId: string): Promise<SquadMembership | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.squadMembership}${leagueId}:${userId}`, async () => {
      const row = await this.prisma.squadMembership.findUnique({
        where: { leagueId_userId: { leagueId, userId } },
      });
      return row ? mapToSquadMembership(row) : null;
    });
  }

  async findByLeagueAndUserWithSquadName(
    leagueId: string,
    userId: string,
  ): Promise<SquadMembershipWithSquadName | null> {
    const row = await this.prisma.squadMembership.findUnique({
      where: { leagueId_userId: { leagueId, userId } },
      include: { squad: { select: { name: true } } },
    });
    return row ? { ...mapToSquadMembership(row), squadName: row.squad.name } : null;
  }

  async findByLeagueUsersWithSquadName(people: readonly LeagueUser[]): Promise<SquadMembershipWithSquadName[]> {
    if (people.length === 0) return [];
    // An OR of the pairs, not a league list by a user list, which would match their cross product.
    const rows = await this.prisma.squadMembership.findMany({
      where: { OR: people.map(({ leagueId, userId }) => ({ leagueId, userId })) },
      include: { squad: { select: { name: true } } },
    });
    return rows.map((row) => ({ ...mapToSquadMembership(row), squadName: row.squad.name }));
  }

  async create(
    membership: Omit<SquadMembership, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<SquadMembership> {
    const row = await forgettingReads(ReadMemoKey.squadMembership, () => refusingTakenKeys(SQUAD_MEMBERSHIP_UNIQUE_KEYS, () => this.prisma.squadMembership.create({
      data: {
        squadId: membership.squadId,
        leagueId: membership.leagueId,
        userId: membership.userId,
        status: membership.status,
        joinedAt: membership.joinedAt,
      },
    })));
    return mapToSquadMembership(row);
  }

  async reactivate(id: string, joinedAt: Date): Promise<SquadMembership | null> {
    return this.movedFrom(id, SharedSquadMembershipStatus.INACTIVE, { status: SharedSquadMembershipStatus.ACTIVE, joinedAt });
  }

  async reseat(id: string, squadId: string, joinedAt: Date): Promise<SquadMembership | null> {
    return this.movedFrom(id, SharedSquadMembershipStatus.INACTIVE, { squadId, status: SharedSquadMembershipStatus.ACTIVE, joinedAt });
  }

  async inactivate(id: string): Promise<SquadMembership | null> {
    return this.movedFrom(id, SharedSquadMembershipStatus.ACTIVE, { status: SharedSquadMembershipStatus.INACTIVE });
  }

  /** One write that moves the membership only while it still has status `from`; null when it did not. */
  private async movedFrom(
    id: string,
    from: SharedSquadMembershipStatus,
    data: Prisma.SquadMembershipUncheckedUpdateManyInput,
  ): Promise<SquadMembership | null> {
    const rows = await forgettingReads(ReadMemoKey.squadMembership, () =>
      this.prisma.squadMembership.updateManyAndReturn({ where: { id, status: from }, data }));
    return rows.length > 0 ? mapToSquadMembership(rows[0]) : null;
  }

}

export function mapToSquadMembership(row: PrismaSquadMembership): SquadMembership {
  return {
    id: row.id,
    squadId: row.squadId,
    leagueId: row.leagueId,
    userId: row.userId,
    status: row.status,
    joinedAt: row.joinedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
