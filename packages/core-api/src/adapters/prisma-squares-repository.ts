/**
 * Prisma adapter for squares contests' boxes, digits and frozen winners (#711).
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  ContestEntrySquareClaim,
  ContestEntrySquareClaimResult,
  ContestEntrySquareClearResult,
  ContestEntrySquareKey,
  ContestSquaresDrawWrite,
  ContestSquaresRepository,
} from '@poolmaster/shared/db';
import { ContestEntryStatus, MatchStatus, ContestType, PeriodKind, SQUARES_GRID_SIZE, type ContestEntrySquare, type ContestSquaresDraw, type ContestSquaresWinner, ACTIVE_LEAGUE_CONTEST_STATUSES, DECIDED_MATCH_STATUSES } from '@poolmaster/shared/domain';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { lockContestRow } from './contest-row-lock';
import { gameKickoffWhere } from './prisma-game-kickoff';

/**
 * A Game with no kickoff of its own goes by its slot's start (#2985): a synced slot's own start (its
 * first game's), a test slot's event's, since no sync schedules a test slot. Never the event's
 * computed start, which on an event of many slots is its first slot's.
 */
function slotStartWhere(start: Prisma.DateTimeFilter): Prisma.SportEventSlotWhereInput {
  return { seasonSlot: { OR: [{ isTestData: false, startsAt: start }, { isTestData: true, eventSlot: { sportEvent: { startDate: start } } }] } };
}

export class PrismaSquaresRepository implements ContestSquaresRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findSquares(contestId: string): Promise<ContestEntrySquare[]> {
    return squaresOf(this.prisma, contestId);
  }

  async claim(claim: ContestEntrySquareClaim): Promise<ContestEntrySquareClaimResult> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockContestRow(tx, claim.contestId);
        if (await tx.contestSquaresDraw.count({ where: { contestId: claim.contestId } }) > 0) return 'drawn';
        const held = await tx.contestEntrySquare.count({ where: { contestEntryId: claim.contestEntryId } });
        if (held >= claim.maxSquaresPerEntry) return 'limitReached';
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
      });
    } catch (error) {
      // The unique key on (contest, row, column) is what settles two claims of one box.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'taken';
      throw error;
    }
  }

  async clear(box: ContestEntrySquareKey): Promise<ContestEntrySquareClearResult> {
    const { contestId, contestEntryId, rowIndex, columnIndex } = box;
    return this.prisma.$transaction(async (tx) => {
      await lockContestRow(tx, contestId);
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

  async recordDraw(draw: ContestSquaresDrawWrite): Promise<ContestEntrySquare[] | 'alreadyDrawn'> {
    try {
      // The contest's read carries its draw time, so the request's remembered contests are forgotten.
      return await forgettingReads(ReadMemoKey.contest, () => this.prisma.$transaction(async (tx) => {
        await lockContestRow(tx, draw.contestId);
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
        await tx.contestEntrySlot.updateMany({
          where: { contestEntryId: { in: [...new Set(boxes.map((box) => box.contestEntryId))] } },
          data: { status: ContestEntryStatus.SUBMITTED, submittedAt: draw.drawnAt },
        });
        return boxes;
      }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 'alreadyDrawn';
      throw error;
    }
  }

  async findDueForAutoDraw(now: Date, kickoffBy: Date): Promise<string[]> {
    // The draw is still open (#1773), as `isDrawOpen` in the squares service has it: the game is not
    // over or cancelled, and its first period is not scored. A closed board is not due, so the sweep
    // queues no job for it every minute.
    const drawOpenGame = {
      status: { notIn: [...DECIDED_MATCH_STATUSES] },
      sideResults: { none: { periodScores: { some: { kind: PeriodKind.REGULAR, periodNumber: 1 } } } },
    } satisfies Prisma.SportEventRoundMatchGameWhereInput;
    const undrawn = {
      contestType: ContestType.SQUARES,
      status: { in: [...ACTIVE_LEAGUE_CONTEST_STATUSES] },
      squaresDraw: { is: null },
      squaresGame: { is: { game: drawOpenGame } },
    } satisfies Prisma.ContestWhereInput;
    const [kickoffDue, full] = await Promise.all([this.prisma.contest.findMany({
      where: {
        ...undrawn,
        squaresGame: {
          is: {
            game: {
              ...drawOpenGame,
              OR: [
                { status: MatchStatus.IN_PROGRESS },
                // By the Game's kickoff (`gameKickoffWhere`: Game 1's is its match's), else its slot's start.
                { status: MatchStatus.SCHEDULED, AND: [gameKickoffWhere({ lte: kickoffBy })] },
                { status: MatchStatus.SCHEDULED, AND: [gameKickoffWhere(null)], eventSlot: slotStartWhere({ lte: kickoffBy }) },
                // A postponed game (#1791) draws before its new kickoff as a scheduled one does, but
                // one whose kickoff has passed waits for its new date (`gameWindow`, #2701).
                { status: MatchStatus.POSTPONED, AND: [gameKickoffWhere({ gt: now, lte: kickoffBy })] },
                { status: MatchStatus.POSTPONED, AND: [gameKickoffWhere(null)], eventSlot: slotStartWhere({ gt: now, lte: kickoffBy }) },
              ],
            },
          },
        },
      },
      select: { id: true },
    }),
    // A full board whose draw at the claim that filled it failed (#1760).
    this.prisma.contestEntrySquare.groupBy({
      by: ['contestId'],
      where: { contest: undrawn },
      having: { contestId: { _count: { equals: SQUARES_GRID_SIZE * SQUARES_GRID_SIZE } } },
    })]);
    return [...new Set([...kickoffDue.map((row) => row.id), ...full.map((row) => row.contestId)])].sort();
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
async function squaresOf(db: Pick<PrismaClient, 'contestEntrySquare'>, contestId: string): Promise<ContestEntrySquare[]> {
  const rows = await db.contestEntrySquare.findMany({
    where: { contestId },
    orderBy: [{ rowIndex: 'asc' }, { columnIndex: 'asc' }],
  });
  return rows.map((row) => ({
    contestId: row.contestId,
    contestEntryId: row.contestEntryId,
    rowIndex: row.rowIndex,
    columnIndex: row.columnIndex,
    claimedByUserId: row.claimedByUserId,
    claimedAt: row.claimedAt,
  }));
}
