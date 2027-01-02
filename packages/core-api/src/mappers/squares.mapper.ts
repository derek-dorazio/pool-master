/**
 * Squares mapper (#711) — a squares contest's grid → its DTO, dates as ISO strings.
 */

import { SQUARES_GRID_SIZE } from '@poolmaster/shared/domain';
import type { SquaresBoardResponse } from '@poolmaster/shared/dto/squares.dto';
import type { SquaresBoard } from '../modules/selections/squares-service';
import { toCheckTimes } from './contest-board.mapper';
import { mapMatchGameToDto } from './sport-event-matches.mapper';

export function toSquaresBoardResponse(board: SquaresBoard): SquaresBoardResponse {
  return {
    contestId: board.contest.id,
    contestStatus: board.contest.status,
    maxSquaresPerEntry: board.maxSquaresPerEntry,
    gridSize: SQUARES_GRID_SIZE,
    periods: { unit: board.periods.unit, count: board.periods.count },
    scoringMoments: board.scoringMoments,
    game: mapMatchGameToDto(board.game, board.match),
    scoreLines: board.scoreLines,
    liveBox: board.liveBox,
    rowTeamName: board.rowTeamName,
    columnTeamName: board.columnTeamName,
    claimsOpen: board.claimsOpen,
    drawOpen: board.drawOpen,
    boxes: board.boxes,
    digits: board.digits && {
      rowDigits: [...board.digits.rowDigits],
      columnDigits: [...board.digits.columnDigits],
      drawnAt: board.digits.drawnAt.toISOString(),
    },
    winners: board.winners,
    entries: board.entries,
    claimOpensOnEntryId: board.claimOpensOnEntryId,
    ...toCheckTimes(board.times),
  };
}
