import type { Prisma, SquadOwnerInvitation as PrismaSquadOwnerInvitation } from '@prisma/client';
import type { SquadOwnerInvitationRepository } from '@poolmaster/shared/db';
import type {
  SquadOwnerInvitation,
  SquadOwnerInvitationCreatedIn,
  SquadOwnerInvitationStatusMove,
} from '@poolmaster/shared/domain';
import { SquadOwnerInvitationStatus as SharedSquadOwnerInvitationStatus } from '@poolmaster/shared/domain';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { RepositoryClient, RepositoryTransactionClient } from '../core/repository-client';

/** One PENDING invitation per address in a league: the migration's partial unique index (#2870). */
const PENDING_INVITATION_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'email'], key: UniqueKey.PENDING_INVITATION }];

/** The declared moves a team-owner invitation makes: revoked or accepted while still pending. */
const REVOKE: SquadOwnerInvitationStatusMove<typeof SharedSquadOwnerInvitationStatus.REVOKED> = { from: [SharedSquadOwnerInvitationStatus.PENDING], to: SharedSquadOwnerInvitationStatus.REVOKED };
const ACCEPT: SquadOwnerInvitationStatusMove<typeof SharedSquadOwnerInvitationStatus.ACCEPTED> = { from: [SharedSquadOwnerInvitationStatus.PENDING], to: SharedSquadOwnerInvitationStatus.ACCEPTED };

export class PrismaSquadOwnerInvitationRepository
  implements SquadOwnerInvitationRepository
{
  constructor(private readonly prisma: RepositoryClient | RepositoryTransactionClient) {}

  async findById(id: string): Promise<SquadOwnerInvitation | null> {
    const row = await this.prisma.squadOwnerInvitation.findUnique({ where: { id } });
    return row ? mapToInvitation(row) : null;
  }

  async findByLeague(leagueId: string): Promise<SquadOwnerInvitation[]> {
    const rows = await this.prisma.squadOwnerInvitation.findMany({
      where: { leagueId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(mapToInvitation);
  }

  async findBySquad(squadId: string): Promise<SquadOwnerInvitation[]> {
    const rows = await this.prisma.squadOwnerInvitation.findMany({
      where: { squadId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(mapToInvitation);
  }

  async revokePendingBySquad(squadId: string): Promise<number> {
    const { count } = await this.prisma.squadOwnerInvitation.updateMany({
      where: { squadId, status: { in: [...REVOKE.from] } },
      data: { status: REVOKE.to },
    });
    return count;
  }

  async findByCode(inviteCode: string): Promise<SquadOwnerInvitation | null> {
    const row = await this.prisma.squadOwnerInvitation.findUnique({
      where: { inviteCode },
    });
    return row ? mapToInvitation(row) : null;
  }

  async findPendingByLeagueAndEmail(
    leagueId: string,
    email: string,
  ): Promise<SquadOwnerInvitation | null> {
    const row = await this.prisma.squadOwnerInvitation.findFirst({
      where: {
        leagueId,
        email,
        status: SharedSquadOwnerInvitationStatus.PENDING,
      },
      orderBy: { createdAt: 'desc' },
    });
    return row ? mapToInvitation(row) : null;
  }

  async create(
    invitation: Omit<SquadOwnerInvitation, 'id' | 'createdAt' | 'updatedAt' | 'status'> & { status: SquadOwnerInvitationCreatedIn },
  ): Promise<SquadOwnerInvitation> {
    const row = await refusingTakenKeys(PENDING_INVITATION_KEYS, () => this.prisma.squadOwnerInvitation.create({
      data: {
        leagueId: invitation.leagueId,
        squadId: invitation.squadId,
        email: invitation.email,
        inviteCode: invitation.inviteCode,
        status: invitation.status,
        invitedBy: invitation.invitedBy,
        expiresAt: invitation.expiresAt ?? null,
        acceptedAt: invitation.acceptedAt ?? null,
        acceptedBy: invitation.acceptedBy ?? null,
        replacementForUserId: invitation.replacementForUserId ?? null,
      },
    }));
    return mapToInvitation(row);
  }

  async revokePending(id: string): Promise<SquadOwnerInvitation | null> {
    return this.moveStatus(id, REVOKE);
  }

  async acceptPending(id: string, acceptance: { acceptedBy: string; acceptedAt: Date }): Promise<SquadOwnerInvitation | null> {
    return this.moveStatus(id, ACCEPT, { acceptedBy: acceptance.acceptedBy, acceptedAt: acceptance.acceptedAt });
  }

  /**
   * The one writer of a team-owner invitation's status (#3160): one write that moves it by a
   * declared move of `SQUAD_OWNER_INVITATION_STATUS_MOVES`, with the acceptance that rides along,
   * only while it still has a status the move starts from (#2981): a request that read it PENDING
   * before another committed its acceptance or revoke matches no row, so it answers null.
   */
  private async moveStatus(
    id: string,
    move: SquadOwnerInvitationStatusMove,
    riders: Pick<Prisma.SquadOwnerInvitationUncheckedUpdateManyInput, 'acceptedBy' | 'acceptedAt'> = {},
  ): Promise<SquadOwnerInvitation | null> {
    const rows = await this.prisma.squadOwnerInvitation.updateManyAndReturn({
      where: { id, status: { in: [...move.from] } },
      data: { ...riders, status: move.to },
    });
    // One row at most: the update names the row by its id.
    const [row] = rows;
    return row === undefined ? null : mapToInvitation(row);
  }
}

function mapToInvitation(row: PrismaSquadOwnerInvitation): SquadOwnerInvitation {
  return {
    id: row.id,
    leagueId: row.leagueId,
    squadId: row.squadId,
    email: row.email,
    inviteCode: row.inviteCode,
    status: row.status,
    invitedBy: row.invitedBy,
    expiresAt: row.expiresAt ?? undefined,
    acceptedAt: row.acceptedAt ?? undefined,
    acceptedBy: row.acceptedBy ?? undefined,
    replacementForUserId: row.replacementForUserId ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
