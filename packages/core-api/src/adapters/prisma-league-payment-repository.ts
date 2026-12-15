import type { LeaguePaymentRecord, LeaguePaymentRepository, PayerPaymentRecord } from '@poolmaster/shared/db';
import type { LeaguePaymentKind } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';

/** A league's payment history, and a user's payments across leagues (#987). */
export class PrismaLeaguePaymentRepository implements LeaguePaymentRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async listForLeague(leagueId: string): Promise<LeaguePaymentRecord[]> {
    const rows = await this.prisma.leaguePayment.findMany({
      where: { leagueId },
      orderBy: [{ paidAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        kind: true,
        contest: { select: { id: true, status: true } },
        amountCents: true,
        description: true,
        grant: { select: { reason: true } },
        paidAt: true,
        payer: { select: { id: true, firstName: true, lastName: true, username: true, email: true } },
      },
    });
    return rows.map(({ grant, ...row }) => ({ ...row, grantReason: grant?.reason ?? null }));
  }

  async listForPayer(userId: string, kinds: readonly LeaguePaymentKind[]): Promise<PayerPaymentRecord[]> {
    return this.prisma.leaguePayment.findMany({
      where: { payerId: userId, kind: { in: [...kinds] } },
      orderBy: [{ paidAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        amountCents: true,
        description: true,
        paidAt: true,
        league: { select: { id: true, name: true, leagueCode: true } },
      },
    });
  }
}
