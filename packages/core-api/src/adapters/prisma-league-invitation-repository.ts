/**
 * Prisma adapter for LeagueInvitationRepository port.
 */

import { Prisma, type LeagueInvitation as PrismaLeagueInvitation } from '@prisma/client';
import type { LeagueInvitationRepository, SentLeagueInvitation } from '@poolmaster/shared/db';
import type { LeagueInvitation, LeagueInvitationStatusMove } from '@poolmaster/shared/domain';
import { InvitationStatus as SharedInvitationStatus, LEAGUE_INVITATION_INITIAL_STATUS } from '@poolmaster/shared/domain';
import { refusingTakenKeys, UniqueKey, type UniqueIndexKey } from '../core/unique-key-taken';
import type { ClientFor } from '../composition/model-owners';
import { namedPersonOf, PERSON_NAME_SELECT } from './person-name-select';

/** The declared moves a league invitation makes: revoked, or accepted by its last use, while still pending. */
const REVOKE: LeagueInvitationStatusMove<typeof SharedInvitationStatus.REVOKED> = { from: [SharedInvitationStatus.PENDING], to: SharedInvitationStatus.REVOKED };
const ACCEPT: LeagueInvitationStatusMove<typeof SharedInvitationStatus.ACCEPTED> = { from: [SharedInvitationStatus.PENDING], to: SharedInvitationStatus.ACCEPTED };

/** One PENDING invitation per address in a league: the migration's partial unique index (#2870). */
const PENDING_INVITATION_KEYS: readonly UniqueIndexKey[] = [{ columns: ['league_id', 'email'], key: UniqueKey.PENDING_INVITATION }];

/** An invitation read with its sender's name, joined up through the users owner's select. */
const WITH_SENDER = { inviter: PERSON_NAME_SELECT } as const satisfies Prisma.LeagueInvitationInclude;

export class PrismaLeagueInvitationRepository implements LeagueInvitationRepository {
  constructor(private readonly prisma: ClientFor<'leagues'>) {}

  async findById(id: string): Promise<LeagueInvitation | null> {
    const row = await this.prisma.leagueInvitation.findUnique({ where: { id } });
    return row ? mapToInvitation(row) : null;
  }

  async findOutstandingByLeague(leagueId: string): Promise<SentLeagueInvitation[]> {
    const rows = await this.prisma.leagueInvitation.findMany({
      where: {
        leagueId,
        status: SharedInvitationStatus.PENDING,
      },
      include: WITH_SENDER,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(mapToSentInvitation);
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
  ): Promise<SentLeagueInvitation> {
    const row = await refusingTakenKeys(PENDING_INVITATION_KEYS, () => this.prisma.leagueInvitation.create({ data: toCreateData(invitation), include: WITH_SENDER }));
    return mapToSentInvitation(row);
  }

  async createMany(
    invitations: readonly Omit<LeagueInvitation, 'createdAt' | 'updatedAt' | 'status'>[],
  ): Promise<SentLeagueInvitation[]> {
    if (invitations.length === 0) return [];
    const rows = await refusingTakenKeys(PENDING_INVITATION_KEYS, () => this.prisma.leagueInvitation.createManyAndReturn({
      data: invitations.map((invitation) => ({ id: invitation.id, ...toCreateData(invitation) })),
      include: WITH_SENDER,
    }));
    // Each invite code is unique, so it names the row written for each invitation given.
    const byCode = new Map(rows.map((row) => [row.inviteCode, mapToSentInvitation(row)]));
    return invitations.map((invitation) => {
      const written = byCode.get(invitation.inviteCode);
      if (!written) throw new Error(`Invitation ${invitation.inviteCode} was not written`);
      return written;
    });
  }

  async revokePending(id: string): Promise<LeagueInvitation | null> {
    return this.moveStatus(id, REVOKE);
  }

  /**
   * Gives a still-PENDING invitation a new code and expiry (#2981): a request that read it PENDING
   * before another committed its acceptance or revoke matches no row, so it answers null. Its
   * status does not move.
   */
  async renewPending(id: string, terms: { inviteCode: string; expiresAt: Date }): Promise<SentLeagueInvitation | null> {
    const rows = await this.prisma.leagueInvitation.updateManyAndReturn({
      where: { id, status: SharedInvitationStatus.PENDING },
      data: { inviteCode: terms.inviteCode, expiresAt: terms.expiresAt },
      include: WITH_SENDER,
    });
    // One row at most: the update names the row by its id.
    const [row] = rows;
    return row === undefined ? null : mapToSentInvitation(row);
  }

  /**
   * The one writer of a league invitation's status outside `recordUse`'s last use: one write that
   * applies only while the invitation is still in a status the move starts from (#2981), so a
   * request that read it PENDING before another committed its acceptance or revoke answers null.
   */
  private async moveStatus(id: string, move: LeagueInvitationStatusMove): Promise<LeagueInvitation | null> {
    const rows = await this.prisma.leagueInvitation.updateManyAndReturn({
      where: { id, status: { in: [...move.from] } },
      data: { status: move.to },
    });
    // One row at most: the update names the row by its id.
    const [row] = rows;
    return row === undefined ? null : mapToInvitation(row);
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
      // A use is counted only while the invitation is in a status its acceptance moves from.
      if (!(ACCEPT.from as readonly string[]).includes(seen.status)) return null;
      const limited = seen.maxUses > 0;
      if (limited && seen.currentUses >= seen.maxUses) return null;
      const currentUses = seen.currentUses + 1;
      try {
        // poolmaster-allow-query-in-loop: one row, tried again only after another taker's use committed
        return mapToInvitation(await this.prisma.leagueInvitation.update({
          where: { id: invitation.id, status: { in: [...ACCEPT.from] }, maxUses: seen.maxUses, currentUses: seen.currentUses },
          data: {
            currentUses,
            ...(acceptance ?? {}),
            ...(limited && currentUses >= seen.maxUses ? { status: ACCEPT.to } : {}),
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

function mapToSentInvitation(row: Prisma.LeagueInvitationGetPayload<{ include: typeof WITH_SENDER }>): SentLeagueInvitation {
  return { ...mapToInvitation(row), sender: row.inviter === null ? null : namedPersonOf(row.inviter) };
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
