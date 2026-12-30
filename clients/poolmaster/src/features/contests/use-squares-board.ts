import { useQuery } from '@tanstack/react-query';
import { ContestStatus } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import {
  claimSquaresBoxMutation,
  clearSquaresBoxMutation,
  drawSquaresNumbersMutation,
  getSquaresBoardOptions,
  getSquaresBoardQueryKey,
  type ContestDetailDto,
  type SquaresBoardResponse,
} from '@/lib/api';
import { apiSaveOnPress, apiWrite, useWrite, type FillRead } from '@/lib/api-writes';
import { CONTEST_POLL_INTERVAL_MS, shouldPollContestEntries } from './contest-status';
import { contestEntryWriteReads } from './use-contest-entries';
import { useContestStatusOfBoard } from './use-contest-query';

/** The squares board read, polled while boxes are being claimed and while the game is played. */
export function useSquaresBoardQuery(contest: Pick<ContestDetailDto, 'id' | 'status'>) {
  const board = useQuery({
    ...getSquaresBoardOptions({ path: { contestId: contest.id } }),
    retry: false,
    refetchInterval: contest.status === ContestStatus.OPEN || shouldPollContestEntries(contest.status)
      ? CONTEST_POLL_INTERVAL_MS
      : false,
  });
  useContestStatusOfBoard(contest.id, board);
  return board;
}

/**
 * What a box claimed or cleared does, the same for both. The answer is the whole board, which
 * replaces the read; the entry list does not change with a box. A refusal means the grid on
 * screen is not the server's, so it is read again. There is no Submit on a squares board and no
 * box changes more than itself, so neither shows a toast: the board says Saved.
 */
const boxChangeEffects = {
  caches: (answer: SquaresBoardResponse, request: { path: { contestId: string } }, fill: FillRead) => [
    fill(getSquaresBoardOptions({ path: { contestId: request.path.contestId } }), answer),
  ],
  invalidates: () => [],
  rereadsWhenRefused: (request: { path: { contestId: string } }) => [getSquaresBoardQueryKey({ path: { contestId: request.path.contestId } })],
  toastWhen: () => null,
};

/** A box claimed for an entry: a press on an empty box. */
const claimBoxWrite = apiSaveOnPress(claimSquaresBoxMutation, { ...boxChangeEffects, log: { feature: 'squares-board', action: 'squares.claim' } });

/** A box cleared: a press on a claimed box. */
const clearBoxWrite = apiSaveOnPress(clearSquaresBoxMutation, { ...boxChangeEffects, log: { feature: 'squares-board', action: 'squares.clear' } });

/** The draw of the numbers, which also submits every entry holding a box. Its answer is the whole board. */
const drawNumbersWrite = apiWrite(drawSquaresNumbersMutation, {
  log: { feature: 'squares-board', action: 'squares.draw' },
  caches: (answer, request, fill) => [fill(getSquaresBoardOptions({ path: request.path }), answer)],
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  saved: () => ({ title: displayString('page.contests.squaresNumbersDrawn') }),
});

/** The squares board's writes: a box claimed or cleared on a press, and the commissioner's draw. */
export function useSquaresBoardWrites(contestId: string) {
  const claim = useWrite(claimBoxWrite);
  const clear = useWrite(clearBoxWrite);
  const draw = useWrite(drawNumbersWrite);
  /** Starts a box change clean: the last change's refusal, a claim's or a clear's, no longer shows. */
  const startBoxChange = () => {
    claim.reset();
    clear.reset();
  };
  return {
    box: {
      /** Claims the box for the entry. A refusal shows by the grid, from `error`. */
      claim: (rowIndex: number, columnIndex: number, contestEntryId: string) => {
        startBoxChange();
        void claim.run({ path: { contestId, rowIndex, columnIndex }, body: { contestEntryId } });
      },
      /** Clears the box. A refusal shows by the grid, from `error`. */
      clear: (rowIndex: number, columnIndex: number) => {
        startBoxChange();
        void clear.run({ path: { contestId, rowIndex, columnIndex } });
      },
      error: claim.error ?? clear.error,
      isPending: claim.isPending || clear.isPending,
      savedInPlace: [claim.savedInPlace, clear.savedInPlace] as const,
    },
    draw: {
      error: draw.error,
      isPending: draw.isPending,
      reset: draw.reset,
      /** Draws the numbers; answers whether the draw landed. */
      run: async () => (await draw.run({ path: { contestId } })).saved,
    },
  };
}
