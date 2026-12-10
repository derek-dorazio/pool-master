import type {
  Prisma,
  PrismaClient,
  SquadOwnerInvitation as PrismaSquadOwnerInvitation,
} from '@prisma/client';
import type { SquadOwnerInvitationRepository } from '@poolmaster/shared/db';
import type {
  SquadOwnerInvitation,
} from '@poolmaster/shared/domain';
import { SquadOwnerInvitationStatus as SharedSquadOwnerInvitationStatus } from '@poolmaster/shared/domain';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';

/** One PENDING invitation per address in a league: the migration's partial unique index (#2870). */
const PENDING_INVITATION_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'email'], key: UniqueKey.PENDING_INVITATION }];

export class PrismaSquadOwnerInvitationRepository
  implements SquadOwnerInvitationRepository
{
  constructor(private readonly prisma: PrismaClient | Prisma.TransactionClient) {}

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

  async revokePendingBySquad(squadId: string): Promise<number> {
    const { count } = await this.prisma.squadOwnerInvitation.updateMany({
      where: { squadId, status: SharedSquadOwnerInvitationStatus.PENDING },
      data: { status: SharedSquadOwnerInvitationStatus.REVOKED },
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
    invitation: Omit<SquadOwnerInvitation, 'id' | 'createdAt' | 'updatedAt'>,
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
    return this.movePending(id, { status: SharedSquadOwnerInvitationStatus.REVOKED });
  }

  async acceptPending(id: string, acceptance: { acceptedBy: string; acceptedAt: Date }): Promise<SquadOwnerInvitation | null> {
    return this.movePending(id, {
      status: SharedSquadOwnerInvitationStatus.ACCEPTED,
      acceptedBy: acceptance.acceptedBy,
      acceptedAt: acceptance.acceptedAt,
    });
  }

  /**
   * One write that applies only while the invitation is still PENDING (#2981): a request that read
   * it PENDING before another committed its acceptance or revoke matches no row, so it answers null.
   */
  private async movePending(
    id: string,
    data: Prisma.SquadOwnerInvitationUncheckedUpdateManyInput,
  ): Promise<SquadOwnerInvitation | null> {
    const rows = await this.prisma.squadOwnerInvitation.updateManyAndReturn({
      where: { id, status: SharedSquadOwnerInvitationStatus.PENDING },
      data,
    });
    return rows.length > 0 ? mapToInvitation(rows[0]) : null;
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
