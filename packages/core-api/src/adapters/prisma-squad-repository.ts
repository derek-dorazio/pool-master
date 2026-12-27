import type { Prisma, Squad as PrismaSquad } from '@prisma/client';
import type { SquadDetails, SquadDetailsEdit, SquadRepository } from '@poolmaster/shared/db';
import { SQUAD_INITIAL_STATUS, SquadMembershipStatus, SquadStatus, type Squad, type SquadStatusMove } from '@poolmaster/shared/domain';
import { forgettingReads, memoizedRead, ReadMemoKey } from '../core/request-read-memo';
import { mapToSquadMembership } from './prisma-squad-membership-repository';
import { mapToUser } from './prisma-user-repository';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/** A team created or renamed at the same moment as another of its name names the name it lost (#2869, #3131). */
const SQUAD_UNIQUE_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'name'], key: UniqueKey.SQUAD_NAME }];

/**
 * A squad's owners, in join order, each with their user and their role in the squad's league
 * (#1165, #1202). Prisma reads the relation in one statement per level for however many squads
 * match, so a league's whole team list is four statements rather than four per team.
 * `passwordHash` is never read for an embedded user.
 *
 * `leagueMembership` picks the owner's one membership in the squad's league
 * (`@@unique([leagueId, userId])`); a team page names a commissioner owner from it rather than
 * reading the league's whole roster.
 */
function squadDetailsInclude(leagueMembership: Prisma.LeagueMembershipWhereInput) {
  return {
    memberships: {
      orderBy: { joinedAt: 'asc' },
      include: {
        user: {
          omit: { passwordHash: true },
          include: { memberships: { where: leagueMembership, select: { role: true, status: true } } },
        },
      },
    },
  } satisfies Prisma.SquadInclude;
}

type SquadDetailsRow = Prisma.SquadGetPayload<{ include: ReturnType<typeof squadDetailsInclude> }>;

export class PrismaSquadRepository implements SquadRepository {
  constructor(private readonly prisma: RepositoryClient | RepositoryTransactionClient, private readonly locks: RowLocks) {}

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

  async findAllOfLeague(leagueId: string): Promise<Squad[]> {
    const rows = await this.prisma.squad.findMany({ where: { leagueId }, orderBy: { createdAt: 'asc' } });
    return rows.map(mapToSquad);
  }

  async findActiveOfLeague(leagueId: string): Promise<Squad[]> {
    const rows = await this.prisma.squad.findMany({ where: { leagueId, status: SquadStatus.ACTIVE }, orderBy: { createdAt: 'asc' } });
    return rows.map(mapToSquad);
  }

  async findDetailsById(id: string): Promise<SquadDetails | null> {
    const row = await this.prisma.squad.findUnique({
      where: { id },
      include: squadDetailsInclude({ league: { squads: { some: { id } } } }),
    });
    return row ? mapToSquadDetails(row) : null;
  }

  async findDetailsByLeague(leagueId: string): Promise<SquadDetails[]> {
    const rows = await this.prisma.squad.findMany({
      where: { leagueId },
      orderBy: { createdAt: 'asc' },
      include: squadDetailsInclude({ leagueId }),
    });
    return rows.map(mapToSquadDetails);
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

  async lockEnteredContests(squadId: string): Promise<void> {
    // The team before its contests, the one lock order (architecture-rules §5): a seat write
    // holds the team's row, so this waits for it rather than holding a contest it might need.
    await this.locks.squadForDelete(squadId);
    const entries = await this.prisma.contestEntry.findMany({ where: { squadId }, select: { contestId: true } });
    await this.locks.contests(entries.map((entry) => entry.contestId));
  }

  async deleteSquadCascade(squadId: string): Promise<boolean> {
    // Behind the team's row lock: an owner seated since the caller's read made it ACTIVE (#3024).
    if (await this.locks.squadForDelete(squadId) !== SquadStatus.INACTIVE) return false;
    await this.prisma.contestEntryPick.deleteMany({ where: { entry: { squadId } } });
    await this.prisma.contestEntrySeasonTeamPick.deleteMany({ where: { entry: { squadId } } });
    await this.prisma.contestEntry.deleteMany({ where: { squadId } });
    await this.prisma.squadOwnerInvitation.deleteMany({ where: { squadId } });
    await this.prisma.squadMembership.deleteMany({ where: { squadId } });
    await this.prisma.squad.delete({ where: { id: squadId }, select: { id: true } });
    return true;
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

function mapToSquadDetails(row: SquadDetailsRow): SquadDetails {
  return {
    ...mapToSquad(row),
    members: row.memberships.map((membership) => ({
      membership: mapToSquadMembership(membership),
      user: mapToUser(membership.user),
      leagueRole: membership.user.memberships[0]?.role ?? null,
      leagueMembershipStatus: membership.user.memberships[0]?.status ?? null,
    })),
  };
}
