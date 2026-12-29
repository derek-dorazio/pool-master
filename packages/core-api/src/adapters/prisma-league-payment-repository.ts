import type { LeaguePaymentLine, LeaguePaymentRepository, PayerPaymentLine } from '@poolmaster/shared/db';
import type { LeaguePaymentKind } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';

/** A league's payment history, and a user's payments across leagues (#987). */
export class PrismaLeaguePaymentRepository implements LeaguePaymentRepository {
  constructor(private readonly prisma: ClientFor<'billing'>) {}

  async listForLeague(leagueId: string): Promise<LeaguePaymentLine[]> {
    const rows = await this.prisma.leaguePayment.findMany({
      where: { leagueId },
      orderBy: [{ paidAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        kind: true,
        contestId: true,
        payerId: true,
        amountCents: true,
        description: true,
        grant: { select: { reason: true } },
        paidAt: true,
      },
    });
    return rows.map(({ grant, ...row }) => ({ ...row, grantReason: grant?.reason ?? null }));
  }

  async listForPayer(userId: string, kinds: readonly LeaguePaymentKind[]): Promise<PayerPaymentLine[]> {
    return this.prisma.leaguePayment.findMany({
      where: { payerId: userId, kind: { in: [...kinds] } },
      orderBy: [{ paidAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        leagueId: true,
        amountCents: true,
        description: true,
        paidAt: true,
      },
    });
  }
}
