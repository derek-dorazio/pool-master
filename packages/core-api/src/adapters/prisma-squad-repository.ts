import type { Prisma, Squad as PrismaSquad } from '@prisma/client';
import type { SquadDetailsEdit, SquadNameWithOwners, SquadRepository, SquadWithSeats } from '@poolmaster/shared/db';
import { SQUAD_INITIAL_STATUS, SquadMembershipStatus, SquadStatus, type Squad, type SquadStatusMove } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { mapToSquadMembership } from './prisma-squad-membership-repository';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { ClientFor } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

/** A team created or renamed at the same moment as another of its name names the name it lost (#2869, #3131). */
const SQUAD_UNIQUE_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'name'], key: UniqueKey.SQUAD_NAME }];

/**
 * A squad's active seats, in join order (#1165, #4390). Prisma reads the relation in one statement
 * for however many squads match, so a league's whole team list is two statements here.
 */
const WITH_SEATS = { memberships: { where: { status: SquadMembershipStatus.ACTIVE }, orderBy: { joinedAt: 'asc' } } } as const satisfies Prisma.SquadInclude;

type SquadWithSeatsRow = Prisma.SquadGetPayload<{ include: typeof WITH_SEATS }>;

export class PrismaSquadRepository implements SquadRepository {
  constructor(private readonly prisma: ClientFor<'squads'>, private readonly locks: RowLocks) {}

  /** Remembered for the request (#1355): the gate, the service and the reply each ask for the team. */
  async findById(id: string): Promise<Squad | null> {
    return memoizedRead(this.prisma, `${ReadMemoKey.squad}${id}`, async () => {
      const row = await this.prisma.squad.findUnique({ where: { id } });
      return row ? mapToSquad(row) : null;
    });
  }

  async findByIds(ids: readonly string[]): Promise<Squad[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.squad.findMany({ where: { id: { in: [...new Set(ids)] } } });
    return rows.map(mapToSquad);
  }

  async findNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.squad.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } });
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async findAllOfLeague(leagueId: string): Promise<Squad[]> {
    const rows = await this.prisma.squad.findMany({ where: { leagueId }, orderBy: { createdAt: 'asc' } });
    return rows.map(mapToSquad);
  }

  async findActiveNames(leagueId: string): Promise<Pick<Squad, 'id' | 'name'>[]> {
    return this.prisma.squad.findMany({ where: { leagueId, status: SquadStatus.ACTIVE }, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true } });
  }

  async findNameWithOwners(id: string): Promise<SquadNameWithOwners | null> {
    const row = await this.prisma.squad.findUnique({
      where: { id },
      relationLoadStrategy: 'join',
      select: { name: true, memberships: { where: { status: SquadMembershipStatus.ACTIVE }, orderBy: { joinedAt: 'asc' } } },
    });
    return row ? { name: row.name, owners: row.memberships.map(mapToSquadMembership) } : null;
  }

  async findWithSeatsById(id: string): Promise<SquadWithSeats | null> {
    const row = await this.prisma.squad.findUnique({ where: { id }, include: WITH_SEATS });
    return row ? mapToSquadWithSeats(row) : null;
  }

  async findAllWithSeatsOfLeague(leagueId: string): Promise<SquadWithSeats[]> {
    const rows = await this.prisma.squad.findMany({ where: { leagueId }, orderBy: { createdAt: 'asc' }, include: WITH_SEATS });
    return rows.map(mapToSquadWithSeats);
  }

  async countActiveByLeague(leagueId: string): Promise<number> {
    return this.prisma.squad.count({ where: { leagueId, status: SquadStatus.ACTIVE } });
  }

  async create(squad: Omit<Squad, 'id' | 'createdAt' | 'updatedAt' | 'status'>): Promise<Squad> {
    const row = await refusingTakenKeys(SQUAD_UNIQUE_KEYS, () => this.prisma.squad.create({
      data: {
        leagueId: squad.leagueId,
        createdBy: squad.createdBy,
        name: squad.name,
        iconKey: squad.iconKey,
        status: SQUAD_INITIAL_STATUS,
      },
    }));
    return mapToSquad(row);
  }

  async editDetails(id: string, details: SquadDetailsEdit): Promise<Squad> {
    // A rename the league's name key refuses (another team holds the name, or took it at the same
    // moment) names the key it lost to (#3131, #3151).
    return refusingTakenKeys(SQUAD_UNIQUE_KEYS, () => this.written(id, {
      ...(details.name !== undefined && { name: details.name }),
      ...(details.iconKey !== undefined && { iconKey: details.iconKey }),
    }));
  }

  async countCreatedBy(userId: string): Promise<number> {
    return this.prisma.squad.count({ where: { createdBy: userId } });
  }

  async holdForDelete(id: string): Promise<boolean> {
    return await this.locks.squadForDelete(id) === SquadStatus.INACTIVE;
  }

  async deleteHeld(id: string): Promise<void> {
    await this.prisma.squadOwnerInvitation.deleteMany({ where: { squadId: id } });
    await this.prisma.squadMembership.deleteMany({ where: { squadId: id } });
    await forgettingReads([ReadMemoKey.squad, ReadMemoKey.squadMembership], () =>
      this.prisma.squad.delete({ where: { id, status: SquadStatus.INACTIVE }, select: { id: true } }));
  }

  async lockAllOfLeagueForDelete(leagueId: string): Promise<void> {
    const squads = await this.prisma.squad.findMany({ where: { leagueId }, select: { id: true }, orderBy: { id: 'asc' } });
    for (const squad of squads) {
      await this.locks.squadForDelete(squad.id);
    }
  }

  async deleteAllOfLeague(leagueId: string): Promise<void> {
    await this.prisma.squadOwnerInvitation.deleteMany({ where: { leagueId } });
    await this.prisma.squadMembership.deleteMany({ where: { leagueId } });
    await forgettingReads([ReadMemoKey.squad, ReadMemoKey.squadMembership], () => this.prisma.squad.deleteMany({ where: { leagueId } }));
  }

  async activate(id: string): Promise<boolean> {
    // Its guard reads only the team's own status, which the write's row lock re-checks once any
    // seat write holding the row commits, so it takes no lock read first.
    return this.moveStatus(id, { from: [SquadStatus.INACTIVE], to: SquadStatus.ACTIVE }, { readsSeats: false });
  }

  async inactivateIfOwnerless(id: string): Promise<boolean> {
    return this.moveStatus(id, { from: [SquadStatus.ACTIVE], to: SquadStatus.INACTIVE }, {
      readsSeats: true,
      where: { memberships: { none: { status: SquadMembershipStatus.ACTIVE } } },
    });
  }

  /**
   * The one writer of a squad's status after it is created (#3024): one write that moves it by a
   * declared move of `SQUAD_STATUS_MOVES`, only while it still has a status the move starts from
   * and matches `where`. True when it moved.
   *
   * A move whose guard reads the team's seats takes the team's row lock first, so the team waits
   * for any seat write in flight on it and the write's own read of its seats, a new statement,
   * sees that seat committed. Postgres re-checks only the written row itself after waiting on it,
   * never a subquery over another table, so the lock read cannot be left to the write. A move
   * whose guard reads only the team's own status needs no lock read: the write waits on the row
   * and re-checks its status.
   */
  private async moveStatus(id: string, move: SquadStatusMove, guard: { readsSeats: boolean; where?: Prisma.SquadWhereInput }): Promise<boolean> {
    if (guard.readsSeats) await this.locks.squadForSeats(id);
    const { count } = await forgettingReads(ReadMemoKey.squad, () =>
      this.prisma.squad.updateMany({ where: { id, status: { in: [...move.from] }, ...guard.where }, data: { status: move.to } }));
    return count > 0;
  }

  private async written(id: string, data: Prisma.SquadUncheckedUpdateManyInput): Promise<Squad> {
    return mapToSquad(await forgettingReads(ReadMemoKey.squad, () => this.prisma.squad.update({ where: { id }, data })));
  }

}

function mapToSquad(row: PrismaSquad): Squad {
  return {
    id: row.id,
    leagueId: row.leagueId,
    createdBy: row.createdBy,
    name: row.name,
    iconKey: row.iconKey,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapToSquadWithSeats(row: SquadWithSeatsRow): SquadWithSeats {
  return { ...mapToSquad(row), seats: row.memberships.map(mapToSquadMembership) };
}
