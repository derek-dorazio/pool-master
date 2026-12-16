import type { Prisma, SquadMembership as PrismaSquadMembership } from '@prisma/client';
import type { LeagueUser, SquadMembershipRepository, SquadMembershipWithSquadName } from '@poolmaster/shared/db';
import type { SquadMembership, SquadMembershipStatusMove } from '@poolmaster/shared/domain';
import { SQUAD_MEMBERSHIP_INITIAL_STATUS, SquadMembershipStatus as SharedSquadMembershipStatus } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/**
 * A seat that lost to the same person's seat made at the same moment names their one team per
 * league (#2869); one team per person per team implies it, so either index stands for it.
 */
const SQUAD_MEMBERSHIP_UNIQUE_KEYS: readonly UniqueIndexKey[] = [
  { columns: ['league_id', 'user_id'], key: UniqueKey.SQUAD_MEMBERSHIP },
  { columns: ['squad_id', 'user_id'], key: UniqueKey.SQUAD_MEMBERSHIP },
];

export class PrismaSquadMembershipRepository implements SquadMembershipRepository {
  constructor(private readonly prisma: RepositoryClient | RepositoryTransactionClient) {}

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
    membership: Omit<SquadMembership, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
  ): Promise<SquadMembership> {
    const row = await forgettingReads(ReadMemoKey.squadMembership, () => refusingTakenKeys(SQUAD_MEMBERSHIP_UNIQUE_KEYS, () => this.prisma.squadMembership.create({
      data: {
        squadId: membership.squadId,
        leagueId: membership.leagueId,
        userId: membership.userId,
        status: SQUAD_MEMBERSHIP_INITIAL_STATUS,
        joinedAt: membership.joinedAt,
      },
    })));
    return mapToSquadMembership(row);
  }

  async reactivate(id: string, joinedAt: Date): Promise<SquadMembership | null> {
    return this.moveStatus(id, { from: [SharedSquadMembershipStatus.INACTIVE], to: SharedSquadMembershipStatus.ACTIVE }, { joinedAt });
  }

  async reseat(id: string, squadId: string, joinedAt: Date): Promise<SquadMembership | null> {
    return this.moveStatus(id, { from: [SharedSquadMembershipStatus.INACTIVE], to: SharedSquadMembershipStatus.ACTIVE }, { squadId, joinedAt });
  }

  async inactivate(id: string): Promise<SquadMembership | null> {
    return this.moveStatus(id, { from: [SharedSquadMembershipStatus.ACTIVE], to: SharedSquadMembershipStatus.INACTIVE });
  }

  /**
   * The one writer of a squad membership's status (#3160): one write that moves it by a declared
   * move of `SQUAD_MEMBERSHIP_STATUS_MOVES`, with the columns that ride along, only while it still
   * has a status the move starts from; null when it did not.
   */
  private async moveStatus(
    id: string,
    move: SquadMembershipStatusMove,
    riders: Pick<Prisma.SquadMembershipUncheckedUpdateManyInput, 'squadId' | 'joinedAt'> = {},
  ): Promise<SquadMembership | null> {
    const rows = await forgettingReads(ReadMemoKey.squadMembership, () =>
      this.prisma.squadMembership.updateManyAndReturn({ where: { id, status: { in: [...move.from] } }, data: { ...riders, status: move.to } }));
    // One row at most: the update names the row by its id.
    const [row] = rows;
    return row === undefined ? null : mapToSquadMembership(row);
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
