import type { Prisma, SquadMembership as PrismaSquadMembership } from '@prisma/client';
import type { LeagueUser, SeatMove, SeatOnSquad, SeatWritten, SquadMembershipRepository, SquadMembershipWithSquadName } from '@poolmaster/shared/db';
import type { SquadMembership, SquadMembershipStatusMove } from '@poolmaster/shared/domain';
import { SQUAD_MEMBERSHIP_INITIAL_STATUS, SquadMembershipStatus as SharedSquadMembershipStatus } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

/**
 * A seat that lost to the same person's seat made at the same moment names their one team per
 * league (#2869); one team per person per team implies it, so either index stands for it.
 */
const SQUAD_MEMBERSHIP_UNIQUE_KEYS: readonly UniqueIndexKey[] = [
  { columns: ['league_id', 'user_id'], key: UniqueKey.SQUAD_MEMBERSHIP },
  { columns: ['squad_id', 'user_id'], key: UniqueKey.SQUAD_MEMBERSHIP },
];

export class PrismaSquadMembershipRepository implements SquadMembershipRepository {
  constructor(private readonly prisma: ClientFor<'squads'>, private readonly locks: RowLocks) {}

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

  async countOfUser(userId: string): Promise<number> {
    return this.prisma.squadMembership.count({ where: { userId } });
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

  /**
   * Seats an owner, under the team's row lock (#3024). A team must exist: the seat's foreign key
   * names it, so a missing one is a broken call, not a refusal.
   */
  async create(
    membership: Omit<SquadMembership, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
  ): Promise<SeatWritten> {
    const squadStatus = await this.locks.squadForSeats(membership.squadId);
    if (squadStatus === null) throw new Error(`Squad ${membership.squadId} does not exist, so no owner can be seated on it.`);
    const row = await forgettingReads(ReadMemoKey.squadMembership, () => refusingTakenKeys(SQUAD_MEMBERSHIP_UNIQUE_KEYS, () => this.prisma.squadMembership.create({
      data: {
        squadId: membership.squadId,
        leagueId: membership.leagueId,
        userId: membership.userId,
        status: SQUAD_MEMBERSHIP_INITIAL_STATUS,
        joinedAt: membership.joinedAt,
      },
    })));
    return { seat: mapToSquadMembership(row), squadStatus };
  }

  async reactivate(seat: SeatOnSquad, joinedAt: Date): Promise<SeatMove> {
    return this.moveStatus(seat, seat.squadId, { from: [SharedSquadMembershipStatus.INACTIVE], to: SharedSquadMembershipStatus.ACTIVE }, { joinedAt });
  }

  async reseat(seat: Pick<SquadMembership, 'id'>, squadId: string, joinedAt: Date): Promise<SeatMove> {
    // The seat leaves its old team INACTIVE, so only the team it moves to depends on it.
    return this.moveStatus(seat, squadId, { from: [SharedSquadMembershipStatus.INACTIVE], to: SharedSquadMembershipStatus.ACTIVE }, { squadId, joinedAt });
  }

  async inactivate(seat: SeatOnSquad): Promise<SeatMove> {
    return this.moveStatus(seat, seat.squadId, { from: [SharedSquadMembershipStatus.ACTIVE], to: SharedSquadMembershipStatus.INACTIVE });
  }

  /**
   * The one writer of a squad membership's status (#3160): takes the row lock of the team the
   * seat is on afterwards (#3024), then one write that moves it by a declared move of
   * `SQUAD_MEMBERSHIP_STATUS_MOVES`, with the columns that ride along, only while it still has a
   * status the move starts from. Answers the seat, null when it did not move, with the team's
   * status as the lock read it.
   *
   * A seat that stays on its team is named by its id and that team's id together, so a seat on
   * another team than the one locked writes nothing; a reseat names the team it moves to.
   */
  private async moveStatus(
    seat: Pick<SquadMembership, 'id'>,
    lockedSquadId: string,
    move: SquadMembershipStatusMove,
    riders: Pick<Prisma.SquadMembershipUncheckedUpdateManyInput, 'squadId' | 'joinedAt'> = {},
  ): Promise<SeatMove> {
    const squadStatus = await this.locks.squadForSeats(lockedSquadId);
    const onTeam = riders.squadId === undefined ? { squadId: lockedSquadId } : {};
    const rows = await forgettingReads(ReadMemoKey.squadMembership, () =>
      this.prisma.squadMembership.updateManyAndReturn({ where: { id: seat.id, ...onTeam, status: { in: [...move.from] } }, data: { ...riders, status: move.to } }));
    // One row at most: the update names the row by its id.
    const [row] = rows;
    return { seat: row === undefined ? null : mapToSquadMembership(row), squadStatus };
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
