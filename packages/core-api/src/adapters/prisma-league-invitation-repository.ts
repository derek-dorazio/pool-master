/**
 * Prisma adapter for LeagueInvitationRepository port.
 */

import { Prisma, type LeagueInvitation as PrismaLeagueInvitation, type PrismaClient } from '@prisma/client';
import type { LeagueInvitationRepository } from '@poolmaster/shared/db';
import type { LeagueInvitation } from '@poolmaster/shared/domain';
import { InvitationStatus as SharedInvitationStatus, LEAGUE_INVITATION_INITIAL_STATUS } from '@poolmaster/shared/domain';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';

/** One PENDING invitation per address in a league: the migration's partial unique index (#2870). */
const PENDING_INVITATION_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'email'], key: UniqueKey.PENDING_INVITATION }];

export class PrismaLeagueInvitationRepository implements LeagueInvitationRepository {
  constructor(private readonly prisma: PrismaClient | Prisma.TransactionClient) {}

  async findById(id: string): Promise<LeagueInvitation | null> {
    const row = await this.prisma.leagueInvitation.findUnique({ where: { id } });
    return row ? mapToInvitation(row) : null;
  }

  async findOutstandingByLeague(leagueId: string): Promise<LeagueInvitation[]> {
    const rows = await this.prisma.leagueInvitation.findMany({
      where: {
        leagueId,
        status: SharedInvitationStatus.PENDING,
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(mapToInvitation);
  }

  async findByCode(inviteCode: string): Promise<LeagueInvitation | null> {
    const row = await this.prisma.leagueInvitation.findUnique({
      where: { inviteCode },
    });
    return row ? mapToInvitation(row) : null;
  }

  async findPendingByEmails(leagueId: string, emails: readonly string[]): Promise<LeagueInvitation[]> {
    if (emails.length === 0) return [];
    const rows = await this.prisma.leagueInvitation.findMany({
      where: { leagueId, email: { in: [...new Set(emails)] }, status: SharedInvitationStatus.PENDING },
    });
    return rows.map(mapToInvitation);
  }

  async create(
    invitation: Omit<LeagueInvitation, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
  ): Promise<LeagueInvitation> {
    const row = await refusingTakenKeys(PENDING_INVITATION_KEYS, () => this.prisma.leagueInvitation.create({ data: toCreateData(invitation) }));
    return mapToInvitation(row);
  }

  async createMany(
    invitations: readonly Omit<LeagueInvitation, 'createdAt' | 'updatedAt' | 'status'>[],
  ): Promise<LeagueInvitation[]> {
    if (invitations.length === 0) return [];
    const rows = await refusingTakenKeys(PENDING_INVITATION_KEYS, () => this.prisma.leagueInvitation.createManyAndReturn({
      data: invitations.map((invitation) => ({ id: invitation.id, ...toCreateData(invitation) })),
    }));
    // Each invite code is unique, so it names the row written for each invitation given.
    const byCode = new Map(rows.map((row) => [row.inviteCode, mapToInvitation(row)]));
    return invitations.map((invitation) => {
      const written = byCode.get(invitation.inviteCode);
      if (!written) throw new Error(`Invitation ${invitation.inviteCode} was not written`);
      return written;
    });
  }

  async revokePending(id: string): Promise<LeagueInvitation | null> {
    return this.movePending(id, { status: SharedInvitationStatus.REVOKED });
  }

  async renewPending(id: string, terms: { inviteCode: string; expiresAt: Date }): Promise<LeagueInvitation | null> {
    return this.movePending(id, { inviteCode: terms.inviteCode, expiresAt: terms.expiresAt });
  }

  /**
   * One write that applies only while the invitation is still PENDING (#2981): a request that read
   * it PENDING before another committed its acceptance or revoke matches no row, so it answers null.
   */
  private async movePending(id: string, data: Prisma.LeagueInvitationUpdateManyMutationInput): Promise<LeagueInvitation | null> {
    const rows = await this.prisma.leagueInvitation.updateManyAndReturn({
      where: { id, status: SharedInvitationStatus.PENDING },
      data,
    });
    return rows.length > 0 ? mapToInvitation(rows[0]) : null;
  }

  async recordUse(
    invitation: LeagueInvitation,
    acceptance: { acceptedBy: string; acceptedAt: Date } | null,
  ): Promise<LeagueInvitation | null> {
    // Counted against the row as last seen, in one statement that also marks the last use: a
    // second taker whose count is stale waits on the first's row, finds no match, reads it again
    // and tries once more, so a used-up invitation refuses it and an open one counts it too.
    // The loop ends: each pass that finds no match follows another taker's committed use, so the
    // count only rises, and a limited link runs out of uses (an unlimited one matches once the
    // takers ahead of this one have committed).
    let seen: Pick<LeagueInvitation, 'status' | 'maxUses' | 'currentUses'> = invitation;
    for (;;) {
      if (seen.status !== SharedInvitationStatus.PENDING) return null;
      const limited = seen.maxUses > 0;
      if (limited && seen.currentUses >= seen.maxUses) return null;
      const currentUses = seen.currentUses + 1;
      try {
        // poolmaster-allow-query-in-loop: one row, tried again only after another taker's use committed
        return mapToInvitation(await this.prisma.leagueInvitation.update({
          where: { id: invitation.id, status: SharedInvitationStatus.PENDING, maxUses: seen.maxUses, currentUses: seen.currentUses },
          data: {
            currentUses,
            ...(acceptance ?? {}),
            ...(limited && currentUses >= seen.maxUses ? { status: SharedInvitationStatus.ACCEPTED } : {}),
          },
        }));
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025')) throw error;
      }
      // poolmaster-allow-query-in-loop: the same row read again after another taker's use committed
      const current = await this.prisma.leagueInvitation.findUnique({ where: { id: invitation.id } });
      if (!current) return null;
      seen = current;
    }
  }
}

function mapToInvitation(row: PrismaLeagueInvitation): LeagueInvitation {
  return {
    id: row.id,
    leagueId: row.leagueId,
    email: row.email ?? undefined,
    inviteCode: row.inviteCode,
    inviteType: row.inviteType,
    status: row.status,
    maxUses: row.maxUses,
    currentUses: row.currentUses,
    invitedBy: row.invitedBy,
    expiresAt: row.expiresAt ?? undefined,
    acceptedAt: row.acceptedAt ?? undefined,
    acceptedBy: row.acceptedBy ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toCreateData(invitation: Omit<LeagueInvitation, 'id' | 'createdAt' | 'updatedAt' | 'status'>) {
  return {
    leagueId: invitation.leagueId,
    email: invitation.email ?? null,
    inviteCode: invitation.inviteCode,
    inviteType: invitation.inviteType,
    status: LEAGUE_INVITATION_INITIAL_STATUS,
    maxUses: invitation.maxUses,
    currentUses: invitation.currentUses,
    invitedBy: invitation.invitedBy,
    expiresAt: invitation.expiresAt ?? null,
    acceptedAt: invitation.acceptedAt ?? null,
    acceptedBy: invitation.acceptedBy ?? null,
  };
}
