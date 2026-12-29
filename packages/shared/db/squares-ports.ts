import type { ContestEntrySquare, ContestSquaresDraw, ContestSquaresWinner } from '../domain';

/** A box claimed for an entry (#711), with the cap it may not pass. */
export interface ContestEntrySquareClaim {
  contestId: string;
  contestEntryId: string;
  rowIndex: number;
  columnIndex: number;
  claimedByUserId: string;
  /** The contest's box limit per entry: a claim past it is refused. */
  maxSquaresPerEntry: number;
}

/**
 * How a claim ended. A claim and the draw take the contest row lock, so they never interleave: a
 * claim either lands before the digits or is refused as drawn.
 */
export type ContestEntrySquareClaimResult = 'claimed' | 'taken' | 'limitReached' | 'drawn';

/** One claimed box: which contest, which entry holds it, and where it is on the grid. */
export type ContestEntrySquareKey = Pick<ContestEntrySquare, 'contestId' | 'contestEntryId' | 'rowIndex' | 'columnIndex'>;

/** How clearing a box ended: refused once the digits are drawn, or nothing there to clear. */
export type ContestEntrySquareClearResult = 'cleared' | 'empty' | 'drawn';

/** The digits being recorded; the draw submits each box holder's one entry row (#2016). */
export interface ContestSquaresDrawWrite extends Omit<ContestSquaresDraw, 'drawnAt'> {
  drawnAt: Date;
}

/** The claimed boxes, digits and frozen winners of squares contests (#711). */
export interface ContestSquaresRepository {
  /**
   * The contest's claimed boxes, by row then column: the grid as the board shows it.
   * Don't use for: one box (`findSquareAt`), or how many boxes are claimed (`countSquares`).
   */
  findSquares(contestId: string): Promise<ContestEntrySquare[]>;
  /**
   * How many of the contest's boxes are claimed (#3989): for the automatic draw, which asks whether
   * the grid is full. The database counts them.
   * Don't use for: a caller that also reads the boxes (`findSquares`).
   */
  countSquares(contestId: string): Promise<number>;
  /**
   * The claimed box at one place on the grid, null when nobody holds it: the box a clear names (#3989).
   * Don't use for: the whole grid (`findSquares`).
   */
  findSquareAt(contestId: string, rowIndex: number, columnIndex: number): Promise<ContestEntrySquare | null>;
  /** Claims an empty box for the entry, under the contest row lock. */
  claim(claim: ContestEntrySquareClaim): Promise<ContestEntrySquareClaimResult>;
  /**
   * Clears a claimed box, under the contest row lock. Only the holder read before is cleared: a box
   * cleared and claimed again by another entry in between answers empty.
   */
  clear(box: ContestEntrySquareKey): Promise<ContestEntrySquareClearResult>;
  /**
   * The contest's drawn digits, null before the draw: for the squares board, the digits a
   * draw that landed first left, and settlement. Don't use for: the claimed boxes (`findSquares`), or whether the
   * contest is drawn (`drawnAt` on `ContestRepository.findWithDrawById`).
   */
  findDraw(contestId: string): Promise<ContestSquaresDraw | null>;
  /**
   * Records the digits and submits, for its event, every entry holding a box, in one transaction
   * under the contest row lock, and answers the boxes as drawn, read under that lock, so the caller
   * need not read them again. 'alreadyDrawn' when the contest has its digits: nothing is written.
   */
  recordDraw(draw: ContestSquaresDrawWrite): Promise<ContestEntrySquare[] | 'alreadyDrawn'>;
  /**
   * The squares contests the automatic draw looks at (#1760): open or live, with no digits, whose
   * Game's stored lock has passed by `now` (#3078), or whose every box is claimed, while the draw
   * is still open: the game not over or cancelled and its first period not scored (#1773). The
   * draw itself checks all of it again when it runs.
   * Due: a squares board whose Game's lock has passed: the auto-draw draws it.
   */
  findDueForAutoDraw(now: Date): Promise<string[]>;
  /** The contest's frozen winners, by period. */
  findWinners(contestId: string): Promise<ContestSquaresWinner[]>;
  /** Replaces the contest's frozen winners: settlement's one write. */
  replaceWinners(contestId: string, winners: readonly ContestSquaresWinner[]): Promise<void>;
}
