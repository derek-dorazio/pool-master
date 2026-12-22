import type {
  ContestExpansionRepository,
  ContestExpansionState,
  ContestExpansionWrite,
  ContestExpansionWriteResult,
} from '@poolmaster/shared/db';
import type { RepositoryClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/** Contest expansions and their payment history lines (#980, #987). */
export class PrismaContestExpansionRepository implements ContestExpansionRepository {
  constructor(private readonly prisma: RepositoryClient, private readonly locks: RowLocks) {}

  async findState(contestId: string): Promise<ContestExpansionState> {
    const [expansion, entryCount, paid] = await Promise.all([
      this.prisma.contestExpansion.aggregate({ where: { contestId }, _max: { entriesPerContest: true } }),
      this.prisma.contestEntry.count({ where: { contestId } }),
      this.prisma.leaguePayment.aggregate({ where: { expansion: { contestId } }, _sum: { amountCents: true } }),
    ]);
    return { expandedTo: expansion._max.entriesPerContest, entryCount, paidCents: paid._sum.amountCents ?? 0 };
  }

  async findHighestBands(contestIds: readonly string[]): Promise<Map<string, number>> {
    if (contestIds.length === 0) return new Map();
    const rows = await this.prisma.contestExpansion.groupBy({
      by: ['contestId'],
      where: { contestId: { in: [...contestIds] } },
      _max: { entriesPerContest: true },
    });
    return new Map(rows.flatMap((row) => (row._max.entriesPerContest === null ? [] : [[row.contestId, row._max.entriesPerContest]])));
  }

  async expand(write: ContestExpansionWrite): Promise<ContestExpansionWriteResult> {
    return this.prisma.$transaction(async (tx) => {
      // The league's row first, `FOR UPDATE` (#3571): the payment line names the league, and a
      // league's delete holds it and then its teams and contests (`architecture-rules.md` §5), so a
      // delete and an expansion take turns there; and a status move waits for it too, so the status
      // read here is the one the expansion is written under. A league a delete took first is gone.
      const leagueStatus = await this.locks.league(write.leagueId);
      if (leagueStatus === null) return { status: 'leagueGone' };
      if (!write.whileLeagueStatusIn.includes(leagueStatus)) return { status: 'leagueNotIn', leagueStatus };
      // The lock entries are counted under, so an entry waiting on it sees the new cap.
      await this.locks.contest(write.contestId);
      const highest = await tx.contestExpansion.aggregate({
        where: { contestId: write.contestId },
        _max: { entriesPerContest: true },
      });
      const expandedTo = highest._max.entriesPerContest;
      if (expandedTo !== null && expandedTo >= write.entriesPerContest) {
        return { status: 'notAbove', expandedTo };
      }
      const payment = await tx.leaguePayment.create({
        data: {
          leagueId: write.leagueId,
          contestId: write.contestId,
          payerId: write.payerId,
          kind: write.kind,
          amountCents: write.amountCents,
          description: write.describe(expandedTo),
          // A grant's reason in its own row, written with the line (#1080).
          ...(write.grantReason === null ? {} : { grant: { create: { reason: write.grantReason } } }),
        },
      });
      await tx.contestExpansion.create({
        data: { contestId: write.contestId, entriesPerContest: write.entriesPerContest, paymentId: payment.id },
      });
      return { status: 'expanded', expandedTo: write.entriesPerContest };
    });
  }
}
