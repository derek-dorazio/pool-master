/**
 * Prisma adapter for squares contests' boxes, digits and frozen winners (#711).
 */

import { Prisma } from '@prisma/client';
import type {
  ContestEntrySquareClaim,
  ContestEntrySquareClaimResult,
  ContestEntrySquareClearResult,
  ContestEntrySquareKey,
  ContestSquaresDrawWrite,
  ContestSquaresRepository,
} from '@poolmaster/shared/db';
import { ContestEntryStatus, contestEntryStatusMoveTo, hasRoomForSquare, type ContestEntrySquare, type ContestSquaresDraw, type ContestSquaresWinner } from '@poolmaster/shared/domain';
import { moveEntrySlotStatus } from './contest-entry-slot-status';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { mayFailOnConstraint } from '../core/unit-of-work';
import type { ContestClient } from '../composition/model-owners';
import type { RowLocks } from './row-locks';

export class PrismaSquaresRepository implements ContestSquaresRepository {
  constructor(private readonly prisma: ContestClient, private readonly locks: Pick<RowLocks, 'contest'>) {}

  async findSquares(contestId: string): Promise<ContestEntrySquare[]> {
    return squaresOf(this.prisma, contestId);
  }

  async countSquares(contestId: string): Promise<number> {
    return this.prisma.contestEntrySquare.count({ where: { contestId } });
  }

  async findSquareAt(contestId: string, rowIndex: number, columnIndex: number): Promise<ContestEntrySquare | null> {
    const row = await this.prisma.contestEntrySquare.findUnique({ where: { contestId_rowIndex_columnIndex: { contestId, rowIndex, columnIndex } } });
    return row && toSquare(row);
  }

  async claim(claim: ContestEntrySquareClaim): Promise<ContestEntrySquareClaimResult> {
    try {
      return await mayFailOnConstraint(() => this.prisma.$transaction(async (tx) => {
        await this.locks.contest(claim.contestId);
        if (await tx.contestSquaresDraw.count({ where: { contestId: claim.contestId } }) > 0) return 'drawn';
        const held = await tx.contestEntrySquare.count({ where: { contestEntryId: claim.contestEntryId } });
        if (!hasRoomForSquare(held, claim.maxSquaresPerEntry)) return 'limitReached';
        await tx.contestEntrySquare.create({
          data: {
            contestId: claim.contestId,
            contestEntryId: claim.contestEntryId,
            rowIndex: claim.rowIndex,
            columnIndex: claim.columnIndex,
            claimedByUserId: claim.claimedByUserId,
          },
        });
        return 'claimed';
      }));
    } catch (error) {
      // The unique key on (contest, row, column) is what settles two claims of one box.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'taken';
      throw error;
    }
  }

  async clear(box: ContestEntrySquareKey): Promise<ContestEntrySquareClearResult> {
    const { contestId, contestEntryId, rowIndex, columnIndex } = box;
    return this.prisma.$transaction(async (tx) => {
      await this.locks.contest(contestId);
      if (await tx.contestSquaresDraw.count({ where: { contestId } }) > 0) return 'drawn';
      const { count } = await tx.contestEntrySquare.deleteMany({ where: { contestId, contestEntryId, rowIndex, columnIndex } });
      return count > 0 ? 'cleared' : 'empty';
    });
  }

  async findDraw(contestId: string): Promise<ContestSquaresDraw | null> {
    const row = await this.prisma.contestSquaresDraw.findUnique({ where: { contestId } });
    return row && {
      contestId: row.contestId,
      seed: row.seed,
      rowDigits: row.rowDigits,
      columnDigits: row.columnDigits,
      drawnByUserId: row.drawnByUserId,
      drawnAt: row.drawnAt,
    };
  }

  /**
   * Under the contest's row lock, which every entry write takes, the draw submits every entry by
   * the entry owner's declared move.
   */
  async recordDraw(draw: ContestSquaresDrawWrite): Promise<ContestEntrySquare[] | 'alreadyDrawn'> {
    try {
      // The contest's read carries its draw time, so the request's remembered contests are forgotten.
      return await mayFailOnConstraint(() => forgettingReads(ReadMemoKey.contest, () => this.prisma.$transaction(async (tx) => {
        await this.locks.contest(draw.contestId);
        await tx.contestSquaresDraw.create({
          data: {
            contestId: draw.contestId,
            seed: draw.seed,
            rowDigits: [...draw.rowDigits],
            columnDigits: [...draw.columnDigits],
            drawnByUserId: draw.drawnByUserId,
            drawnAt: draw.drawnAt,
          },
        });
        // Read under the lock, so no box is claimed or cleared between this and the draw.
        const boxes = await squaresOf(tx, draw.contestId);
        // Squares keeps one row per entry (#2016): the draw submits it.
        await moveEntrySlotStatus(tx, [...new Set(boxes.map((box) => box.contestEntryId))], contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), draw.drawnAt);
        return boxes;
      })));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'alreadyDrawn';
      throw error;
    }
  }

  async findWinners(contestId: string): Promise<ContestSquaresWinner[]> {
    const rows = await this.prisma.contestSquaresWinner.findMany({ where: { contestId }, orderBy: { periodNumber: 'asc' } });
    return rows.map((row) => ({
      contestId: row.contestId,
      periodNumber: row.periodNumber,
      isFinal: row.isFinal,
      rowIndex: row.rowIndex,
      columnIndex: row.columnIndex,
      contestEntryId: row.contestEntryId,
      settledAt: row.settledAt,
    }));
  }

  async replaceWinners(contestId: string, winners: readonly ContestSquaresWinner[]): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.contestSquaresWinner.deleteMany({ where: { contestId } }),
      this.prisma.contestSquaresWinner.createMany({
        data: winners.map((winner) => ({
          contestId,
          periodNumber: winner.periodNumber,
          isFinal: winner.isFinal,
          rowIndex: winner.rowIndex,
          columnIndex: winner.columnIndex,
          contestEntryId: winner.contestEntryId,
          settledAt: winner.settledAt,
        })),
      }),
    ]);
  }
}

/** A contest's claimed boxes, row by row, through `db` (the client, or a transaction holding the contest lock). */
async function squaresOf(db: Pick<ContestClient, 'contestEntrySquare'>, contestId: string): Promise<ContestEntrySquare[]> {
  const rows = await db.contestEntrySquare.findMany({
    where: { contestId },
    orderBy: [{ rowIndex: 'asc' }, { columnIndex: 'asc' }],
  });
  return rows.map(toSquare);
}

function toSquare(row: Prisma.ContestEntrySquareGetPayload<object>): ContestEntrySquare {
  return {
    contestId: row.contestId,
    contestEntryId: row.contestEntryId,
    rowIndex: row.rowIndex,
    columnIndex: row.columnIndex,
    claimedByUserId: row.claimedByUserId,
    claimedAt: row.claimedAt,
  };
}
