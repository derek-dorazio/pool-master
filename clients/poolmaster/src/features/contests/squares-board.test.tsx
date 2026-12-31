import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SquaresBoardResponse } from '@/lib/api';
import { writesThatWait } from '@/lib/api-writes';
import { gallerySaveOnPress } from '@/test/gallery-sends';
import { SquaresBoard } from './squares-board';
import { DRAWN_DIGITS, squaresBoardFixture } from './test/squares-fixtures';
import type { ClaimBoxRequest, ClearBoxRequest } from './use-squares-board';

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
        claim={claims ? { write: claim, request: (rowIndex, columnIndex) => ({ path: { contestId: 'contest-1', rowIndex, columnIndex }, body: { contestEntryId: 'entry-1' } }) } : undefined}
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
});
