import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ContestEntryStatus, ContestStatus } from '@poolmaster/contract';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { bracketContestFixture, gamePicksFixture } from './test/bracket-fixtures';
import { gamePicksQueryOptions, saveGamePicksWrite, useGamePicks } from './use-game-picks';
import { useWrite } from '@/lib/api-writes';
import { getShownToasts } from '@/lib/toast-store';
import { listContestEntriesQueryKey, getBracketLeaderboardQueryKey, getGamePicksQueryKey } from '@/lib/api';

const getGamePicksMock = vi.fn();
const saveGamePicksMock = vi.fn();
const submitGamePicksMock = vi.fn();

bindApiMocks({ getGamePicks: getGamePicksMock, saveGamePicks: saveGamePicksMock, submitGamePicks: submitGamePicksMock });

const ENTRY_ID = 'entry-1';
// The event's entry slot (#2016): what the picks are read, saved and submitted on.
const ENTRY_SLOT_ID = 'contest-slot-event-1';

function renderGamePicks() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidated: unknown[] = [];
  const invalidate = queryClient.invalidateQueries.bind(queryClient);
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters) => {
    invalidated.push(filters?.queryKey);
    return invalidate(filters);
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></MemoryRouter>
  );
  const contest = bracketContestFixture({ status: ContestStatus.OPEN });
  const path = { contestId: contest.id, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID };
  // A pick is saved by its pick choice, never by the hook: `pick` is that save's write, run here as a choice runs it.
  const view = renderHook(() => {
    const pick = useWrite(saveGamePicksWrite);
    // The read the page's frame runs, whose name the card starts from.
    const gamePicksQuery = useQuery(gamePicksQueryOptions(contest, ENTRY_ID, ENTRY_SLOT_ID));
    return {
      ...useGamePicks({ contest, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID, savedName: gamePicksQuery.data?.entryName ?? '' }),
      gamePicksQuery,
      pick,
      savePick: (body: Parameters<typeof pick.run>[0]['body']) => void pick.run({ path, body }, { sport: contest.sport, screen: 'pickEm' }),
    };
  }, { wrapper });
  const picksKey = getGamePicksQueryKey({ path: { contestId: contest.id, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID } });
  return { ...view, contest, invalidated, picksKey, queryClient };
}

describe('useGamePicks', () => {
  beforeEach(() => {
    getGamePicksMock.mockReset();
    saveGamePicksMock.mockReset();
    submitGamePicksMock.mockReset();
    getGamePicksMock.mockResolvedValue({ data: gamePicksFixture() });
  });

  it('reads the entry\'s picks for the one event', async () => {
    const { contest, result } = renderGamePicks();

    await waitFor(() => expect(result.current.gamePicksQuery.data).toEqual(gamePicksFixture()));
    expect(getGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({ path: { contestId: contest.id, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID } }));
  });

  it('reads the picks again when the API says to, and no more once it names no time', async () => {
    vi.useFakeTimers();
    try {
      getGamePicksMock
        .mockResolvedValueOnce({ data: { ...gamePicksFixture(), answeredAt: '2020-03-01T12:00:00.000Z', checkAgainAt: '2020-03-01T12:01:30.000Z' } })
        .mockResolvedValue({ data: { ...gamePicksFixture(), checkAgainAt: null } });
      renderGamePicks();
      await act(() => vi.advanceTimersByTimeAsync(89_000));
      expect(getGamePicksMock).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(getGamePicksMock).toHaveBeenCalledTimes(2);

      await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
      expect(getGamePicksMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces the picks with a pick save\'s answer, says Saved in place and shows no toast', async () => {
    const saved = { ...gamePicksFixture({ pickedCount: 1 }), returnedToDraft: false };
    saveGamePicksMock.mockResolvedValue({ data: saved });
    const { contest, picksKey, queryClient, result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());
    expect(result.current.pick.savedInPlace.isShown).toBe(false);

    act(() => result.current.savePick({ picks: [{ sportEventRoundMatchId: 'game-1', sportEventParticipantId: 'team-1' }] }));

    await waitFor(() => expect(result.current.pick.savedInPlace.isShown).toBe(true));
    expect(saveGamePicksMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { contestId: contest.id, entryId: ENTRY_ID, contestSeasonSlotId: ENTRY_SLOT_ID },
      body: { picks: [{ sportEventRoundMatchId: 'game-1', sportEventParticipantId: 'team-1' }] },
    }));
    expect(queryClient.getQueryData(picksKey)).toEqual(saved);
    expect(getShownToasts()).toHaveLength(0);
  });

  it('keeps a tiebreaker being typed when a pick is saved, and drops it for the saved one only when the card\'s save lands', async () => {
    saveGamePicksMock.mockResolvedValue({ data: { ...gamePicksFixture({ tiebreakerValue: 151 }), returnedToDraft: false } });
    const { result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    act(() => result.current.tiebreaker.setDraft('151'));
    act(() => result.current.savePick({ picks: [{ sportEventRoundMatchId: 'game-1', sportEventParticipantId: 'team-1' }] }));
    await waitFor(() => expect(result.current.pick.savedInPlace.isShown).toBe(true));
    expect(result.current.tiebreaker.draft).toBe('151');

    await act(async () => { await result.current.card.save({ tiebreakerValue: 151 }); });

    expect(saveGamePicksMock).toHaveBeenLastCalledWith(expect.objectContaining({ body: { picks: [], tiebreakerValue: 151 } }));
    expect(result.current.tiebreaker.draft).toBeNull();
  });

  it('tells the member in a toast when the API says a pick save sent the submitted entry back to draft', async () => {
    saveGamePicksMock.mockResolvedValue({ data: { ...gamePicksFixture({ status: ContestEntryStatus.DRAFT }), returnedToDraft: true } });
    const { result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    act(() => result.current.savePick({ picks: [{ sportEventRoundMatchId: 'game-1', sportEventParticipantId: 'team-1' }] }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(['Your entry is a draft again']));
  });

  it('shows no back-to-draft toast for a save of a draft entry, though its status is draft before and after', async () => {
    saveGamePicksMock.mockResolvedValue({ data: { ...gamePicksFixture({ status: ContestEntryStatus.DRAFT }), returnedToDraft: false } });
    const { result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    act(() => result.current.savePick({ picks: [{ sportEventRoundMatchId: 'game-1', sportEventParticipantId: 'team-1' }] }));

    await waitFor(() => expect(result.current.pick.savedInPlace.isShown).toBe(true));
    expect(getShownToasts()).toHaveLength(0);
  });

  it('says Tiebreaker saved in a toast when the tiebreaker is saved on an entry that stays submitted, where no Submit follows', async () => {
    saveGamePicksMock.mockResolvedValue({ data: { ...gamePicksFixture({ status: ContestEntryStatus.SUBMITTED, tiebreakerValue: 151 }), returnedToDraft: false } });
    const { result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    await act(async () => { await result.current.card.save({ tiebreakerValue: 151 }); });

    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Tiebreaker saved']);
  });

  it('reads the picks again after a refused pick save, keeps the refusal with the pick and does not say Saved', async () => {
    saveGamePicksMock.mockResolvedValue({ error: { error: { code: 'PREDICTION_GAME_STARTED', kind: 'CONFLICT', message: 'Started.' } }, status: 409 });
    const { invalidated, picksKey, result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    act(() => result.current.savePick({ picks: [{ sportEventRoundMatchId: 'game-1', sportEventParticipantId: 'team-1' }] }));

    await waitFor(() => expect(result.current.pick.error).not.toBeNull());
    expect(invalidated).toContainEqual(picksKey);
    expect(result.current.pick.savedInPlace.isShown).toBe(false);
    // The card's save is a write of its own, so the card shows no refusal of a pick.
    expect(result.current.card.saveError).toBeNull();
  });

  it('keeps the submitted picks, says Picks submitted and refreshes the entry list and the leaderboards', async () => {
    const submitted = gamePicksFixture({ status: ContestEntryStatus.SUBMITTED });
    submitGamePicksMock.mockResolvedValue({ data: submitted });
    const { contest, invalidated, picksKey, queryClient, result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    await act(async () => { await result.current.card.submit({}); });

    expect(queryClient.getQueryData(picksKey)).toEqual(submitted);
    expect(invalidated).toContainEqual(listContestEntriesQueryKey({ path: { contestId: contest.id } }));
    expect(invalidated).toContainEqual(getBracketLeaderboardQueryKey({ path: { contestId: contest.id } }));
    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Picks submitted']);
  });

  it('keeps a refused submit\'s refusal and the typed tiebreaker for the card, with no toast', async () => {
    submitGamePicksMock.mockResolvedValue({ error: { error: { code: 'PREDICTION_WEEK_INCOMPLETE', kind: 'CONFLICT', message: 'Pick every game.' } }, status: 409 });
    const { result } = renderGamePicks();
    await waitFor(() => expect(result.current.gamePicksQuery.data).toBeDefined());

    act(() => result.current.tiebreaker.setDraft('151'));
    await act(async () => { await result.current.card.submit({}); });

    expect(result.current.tiebreaker.draft).toBe('151');
    await waitFor(() => expect(result.current.card.submitError).not.toBeNull());
    expect(getShownToasts()).toHaveLength(0);
  });
});
