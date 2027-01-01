import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SquaresBoardResponse } from '@/lib/api';
import { writesThatWait } from '@/lib/api-writes';
import { errorCodeMessage } from '@/lib/errors';
import { gallerySaveOnPress } from '@/test/gallery-sends';
import { DRAWN_DIGITS, squaresBoardFixture } from '../test/squares-fixtures';
import type { ClaimBoxRequest, ClearBoxRequest } from '../use-squares-board';
import { SquaresBoard } from './index';

/** The board of the viewer's entry-1 (box 1-1) and another's entry-2 (box 2-2), with a claim and a clear that record what they send. */
function renderBoard({ claims = true, clears = 'own', ...props }: Partial<ComponentProps<typeof SquaresBoard>> & { claims?: boolean; clears?: 'own' | 'any' | null } = {}) {
  const claimed = vi.fn((_request: ClaimBoxRequest) => Promise.resolve(squaresBoardFixture()));
  const cleared = vi.fn((_request: ClearBoxRequest) => Promise.resolve(squaresBoardFixture()));
  const claim = gallerySaveOnPress<SquaresBoardResponse, ClaimBoxRequest>(claimed, { action: 'test.claim', refused: 'Refused.' });
  const clear = gallerySaveOnPress<SquaresBoardResponse, ClearBoxRequest>(cleared, { action: 'test.clear', refused: 'Refused.' });
  writesThatWait(claim, clear);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SquaresBoard
        board={squaresBoardFixture()}
        claim={claims ? { entryId: 'entry-1', write: claim, request: (rowIndex, columnIndex) => ({ path: { contestId: 'contest-1', rowIndex, columnIndex }, body: { contestEntryId: 'entry-1' } }) } : undefined}
        clear={clears === null ? undefined : { boxes: clears, write: clear, request: (rowIndex, columnIndex) => ({ path: { contestId: 'contest-1', rowIndex, columnIndex } }) }}
        myEntryIds={['entry-1']}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { claimed, cleared };
}

describe('SquaresBoard', () => {
  it('claims an empty box by its own place, and says in its name that a tap claims it', async () => {
    const { claimed, cleared } = renderBoard();

    fireEvent.click(screen.getByRole('button', { name: /^Row 3, column 5.*claim/i }));

    await waitFor(() => expect(claimed.mock.calls.map(([request]) => request)).toEqual([
      { path: { contestId: 'contest-1', rowIndex: 2, columnIndex: 4 }, body: { contestEntryId: 'entry-1' } },
    ]));
    expect(cleared).not.toHaveBeenCalled();
  });

  it('gives back the viewer\'s own box on a tap, while another entry\'s box opens its holder and changes nothing', async () => {
    const { claimed, cleared } = renderBoard();

    fireEvent.click(screen.getByTestId('squares-box-1-1-peek'));
    expect(await screen.findByTestId('squares-box-1-1-peek-callout')).toHaveTextContent('Derek’s Great Golf Guys');
    expect(cleared).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^Row 1, column 1: Morgan’s Madness.*clear/i }));
    await waitFor(() => expect(cleared.mock.calls.map(([request]) => request)).toEqual([{ path: { contestId: 'contest-1', rowIndex: 0, columnIndex: 0 } }]));
    expect(claimed).not.toHaveBeenCalled();
  });

  it('gives back anyone\'s box on a tap for a commissioner, whose board clears any box', async () => {
    const { cleared } = renderBoard({ clears: 'any' });

    fireEvent.click(screen.getByRole('button', { name: /^Row 2, column 2: Derek’s Great Golf Guys.*clear/i }));

    await waitFor(() => expect(cleared).toHaveBeenCalledTimes(1));
  });

  it('offers no claim on an empty box when no claim is given, while the viewer\'s own box can still be given back', () => {
    renderBoard({ claims: false });

    expect(screen.getByRole('img', { name: 'Row 3, column 5: empty' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /claim/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Row 1, column 1: Morgan’s Madness.*clear/i })).toBeInTheDocument();
  });

  it('is only read when neither press is given: the viewer\'s own box opens its holder and drawn numbers', async () => {
    renderBoard({ claims: false, clears: null, board: squaresBoardFixture({ digits: DRAWN_DIGITS }) });

    fireEvent.click(screen.getByTestId('squares-box-0-0-peek'));

    expect(await screen.findByTestId('squares-box-0-0-peek-callout')).toHaveTextContent('Morgan’s MadnessNumbersChiefs 0 · Eagles 3');
  });

  it('offers no box to claim once the API refuses the entry claimed for, and says why, while its own box can still be given back', () => {
    const entries = squaresBoardFixture().entries.map((entry) => ({ ...entry, claimRefusal: 'SQUARES_BOX_LIMIT_REACHED' as const }));
    renderBoard({ board: squaresBoardFixture({ entries }) });

    expect(screen.getByTestId('squares-claim-refusal')).toHaveTextContent(errorCodeMessage('SQUARES_BOX_LIMIT_REACHED'));
    expect(screen.queryByRole('button', { name: /claim/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Row 1, column 1: Morgan’s Madness.*clear/i })).toBeInTheDocument();
  });

  it('once claiming is closed is only read, with no line per entry and no reason, even when given both presses', () => {
    renderBoard({ board: squaresBoardFixture({ claimsOpen: false }) });

    expect(screen.queryByRole('button', { name: /claim|clear/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('squares-entry-lines')).not.toBeInTheDocument();
    expect(screen.queryByTestId('squares-claim-refusal')).not.toBeInTheDocument();
    expect(screen.getByTestId('squares-grid-taken')).toHaveTextContent('2 of 100 boxes taken');
  });

  it('counts the boxes of an entry as the API counts them, for the viewer\'s own and for the one claimed for, and no other', () => {
    const [second, first] = squaresBoardFixture().entries;
    const entries = [{ ...second, boxCount: 4 }, { ...first, boxCount: 0 }, { ...first, contestEntryId: 'entry-3', entryName: 'Third' }];
    renderBoard({ board: squaresBoardFixture({ entries, maxSquaresPerEntry: 10 }), claims: true, myEntryIds: ['entry-2'] });

    expect(screen.getByTestId('squares-entry-lines')).toHaveTextContent(/^Derek’s Great Golf GuysYours4 of 10 boxesMorgan’s Madness0 of 10 boxes$/);
  });

  it('says box, not boxes, where an entry may hold one', () => {
    renderBoard({ board: squaresBoardFixture({ maxSquaresPerEntry: 1 }) });

    expect(screen.getByTestId('squares-entry-line-entry-1-count')).toHaveTextContent(/^1 of 1 box$/);
  });

  it('draws the grid at the size the API sends, with a box at every place', () => {
    renderBoard({ board: squaresBoardFixture({ gridSize: 5 }) });

    expect(screen.getByTestId('squares-box-4-4')).toBeInTheDocument();
    expect(screen.queryByTestId('squares-box-5-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('squares-box-0-5')).not.toBeInTheDocument();
    expect(screen.getByTestId('squares-grid-taken')).toHaveTextContent('2 of 25 boxes taken');
  });

  it('tags a winning box with every moment it won, the final one by the API\'s word for it and not by its period\'s place', () => {
    const won = { columnScore: 0, rowScore: 0, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' };
    renderBoard({
      board: squaresBoardFixture({
        claimsOpen: false,
        digits: DRAWN_DIGITS,
        winners: [
          { ...won, periodNumber: 1, isFinal: false, rowIndex: 0, columnIndex: 0 },
          { ...won, periodNumber: 2, isFinal: true, rowIndex: 0, columnIndex: 0 },
          { ...won, periodNumber: 4, isFinal: false, rowIndex: 1, columnIndex: 1 },
        ],
      }),
    });

    expect(screen.getByTestId('squares-box-0-0')).toHaveTextContent('MMQ1/F');
    expect(screen.getByTestId('squares-box-0-0-peek')).toHaveAccessibleName(/won Q1, Final/);
    expect(screen.getByTestId('squares-box-1-1')).toHaveTextContent('DGQ4');
  });

  it('names a side by its place until its team is known', () => {
    renderBoard({ board: squaresBoardFixture({ rowTeamName: null, columnTeamName: null }) });

    expect(screen.getByTestId('squares-home-team')).toHaveTextContent('Home team');
    expect(screen.getByTestId('squares-away-team')).toHaveTextContent('Away team');
  });
});
