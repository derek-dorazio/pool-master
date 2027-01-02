import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/errors';
import { refusedByTheApi } from '@/test/refused-by-the-api';
import { useLeaderboardFallback } from './use-leaderboard-fallback';

describe('useLeaderboardFallback', () => {
  const refetch = vi.fn();
  const settled = { data: undefined, error: null, isError: false, isLoading: false, refetch };

  function fallbackFor(query: typeof settled | { data: unknown; error: Error | null; isError: boolean; isLoading: boolean; refetch: typeof refetch }) {
    const { result } = renderHook(() => useLeaderboardFallback(query, { action: 'board.load.failed', contestId: 'contest-1' }));
    if (result.current) {
      render(result.current);
    }
    return result.current;
  }

  it('shows the loading state while the board loads', () => {
    fallbackFor({ ...settled, isLoading: true });

    expect(screen.getByText('Loading contest leaderboard...')).toBeInTheDocument();
  });

  it('names a refusal by its code and explains it, with no Try again, since reading again cannot lift it', () => {
    fallbackFor({ ...settled, error: new ApiError({ error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', kind: 'CONFLICT', message: 'Picks are hidden.' } }), isError: true });

    const error = screen.getByTestId('contest-leaderboard-error-CONTEST_LEADERBOARD_PICKS_HIDDEN');
    expect(error).toHaveTextContent("We couldn't load this leaderboard. Scores appear once picks are revealed.");
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers no Try again for a refusal this build has no words for, since reading again cannot lift it either', () => {
    fallbackFor({ ...settled, error: refusedByTheApi('NO_ACCESS'), isError: true });

    expect(screen.getByTestId('contest-leaderboard-error-A_CODE_FROM_A_NEWER_API')).toHaveTextContent("We couldn't load this leaderboard.");
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers Try again for a coded failure that is not a refusal, such as a server error', () => {
    fallbackFor({ ...settled, error: new ApiError({ error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down.' } }), isError: true });

    expect(screen.getByTestId('contest-leaderboard-error-INTERNAL_ERROR')).toHaveTextContent("We couldn't load this leaderboard.");
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows the plain error state for a failure without a code, whose Try again reads the board again', () => {
    fallbackFor({ ...settled, error: new Error('boom'), isError: true });

    expect(screen.getByTestId('contest-leaderboard-error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('keeps the board on screen when a later read of it fails', () => {
    expect(fallbackFor({ ...settled, data: { entries: [] }, error: new Error('boom'), isError: true })).toBeNull();
  });

  it('takes the board away when a later read is refused, so picks hidden again are not left on screen', () => {
    fallbackFor({ ...settled, data: { entries: [] }, error: new ApiError({ error: { code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN', kind: 'CONFLICT', message: 'Picks are hidden.' } }, 409), isError: true });

    expect(screen.getByTestId('contest-leaderboard-error-CONTEST_LEADERBOARD_PICKS_HIDDEN')).toBeInTheDocument();
  });

  it('steps aside once the board is there', () => {
    expect(fallbackFor({ ...settled, data: { entries: [] } })).toBeNull();
  });
});
