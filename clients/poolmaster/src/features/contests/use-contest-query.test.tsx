import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ContestStatus, type ApiErrorKind } from '@poolmaster/contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import type { ContestStatusDto } from '@/lib/api';
import { bracketContestFixture, bracketLeaderboardFixture } from './test/bracket-fixtures';
import { useBracketLeaderboardQuery } from './use-contest-leaderboard';
import { useLiveContestQuery } from './use-contest-query';

const getContestMock = vi.fn();
const getContestStatusMock = vi.fn();
const getBracketLeaderboardMock = vi.fn();

bindApiMocks({ getContest: getContestMock, getContestStatus: getContestStatusMock, getBracketLeaderboard: getBracketLeaderboardMock });

const DEPENDENT_KEY = ['poolmaster', 'test', 'board'] as const;
const CONTEST = bracketContestFixture({ id: 'contest-1', status: ContestStatus.OPEN, updatedAt: '2026-03-01T12:00:00.000Z' });

/** When the API answered: long past, as a device whose clock is years ahead reads it, so a wait counted from the device's clock would be over. */
const ANSWERED_AT = '2020-03-01T12:00:00.000Z';
/** A wait a test sits through. */
const SOON_MS = 60;
const DAYS_60_MS = 60 * 24 * 60 * 60 * 1000;
const pause = (ms: number) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));

/** The status check's answer for the contest as the page holds it, asking to be asked again `againInMs` later. */
function statusOf(contest: typeof CONTEST, againInMs: number | null, changes: Partial<ContestStatusDto> = {}) {
  return { data: { contestStatus: {
    contestId: contest.id,
    status: contest.status,
    locksAt: contest.locksAt ?? null,
    startsAt: contest.startsAt ?? null,
    drawnAt: contest.drawnAt ?? null,
    updatedAt: contest.updatedAt,
    answeredAt: ANSWERED_AT,
    checkAgainAt: againInMs === null ? null : new Date(Date.parse(ANSWERED_AT) + againInMs).toISOString(),
    ...changes,
  } } };
}

function wrapperOver(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function renderLiveContest() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const dependentKey = vi.fn(() => [DEPENDENT_KEY]);
  const view = renderHook(() => useLiveContestQuery('contest-1', dependentKey).contestQuery, { wrapper: wrapperOver(queryClient) });
  return { ...view, dependentKey, invalidateSpy };
}

describe('useLiveContestQuery', () => {
  beforeEach(() => {
    getContestMock.mockReset().mockResolvedValue({ data: { contest: CONTEST } });
    getContestStatusMock.mockReset().mockResolvedValue(statusOf(CONTEST, null));
    getBracketLeaderboardMock.mockReset();
  });

  it('checks the status again when the API says to, by the API\'s own clock, and never reads the contest on a timer', async () => {
    getContestStatusMock.mockResolvedValue(statusOf(CONTEST, SOON_MS));
    const { result } = renderLiveContest();

    await waitFor(() => expect(getContestStatusMock.mock.calls.length).toBeGreaterThanOrEqual(3));

    expect(result.current.data?.id).toBe('contest-1');
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the API wants no more checks', null],
    ['the next check is further off than a browser timer keeps', DAYS_60_MS],
  ])('checks once while %s', async (_when, againInMs) => {
    getContestStatusMock.mockResolvedValue(statusOf(CONTEST, againInMs));
    renderLiveContest();
    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalledTimes(1));

    await pause(SOON_MS * 4);

    expect(getContestStatusMock).toHaveBeenCalledTimes(1);
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its last change', { updatedAt: '2026-03-02T09:00:00.000Z' }],
    ['its lock', { locksAt: '2099-03-19T15:00:00.000Z' }],
    ['its first start', { startsAt: '2099-03-19T15:30:00.000Z' }],
    ['its draw', { drawnAt: '2026-03-02T09:00:00.000Z' }],
  ])('reads the contest again once when a check answers that %s moved', async (_what, changes) => {
    const { result } = renderLiveContest();
    await waitFor(() => expect(result.current.data).toBeDefined());
    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalledTimes(1));
    expect(getContestMock).toHaveBeenCalledTimes(1);

    const changed = { ...CONTEST, ...changes };
    getContestMock.mockResolvedValue({ data: { contest: changed } });
    getContestStatusMock.mockResolvedValue(statusOf(changed, SOON_MS));
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(result.current.data).toMatchObject(changes));
    // Later checks find the contest as the page now holds it.
    await waitFor(() => expect(getContestStatusMock.mock.calls.length).toBeGreaterThanOrEqual(4));
    expect(getContestMock).toHaveBeenCalledTimes(2);
  });

  it('checks the status again, and not the contest, when the tab is looked at again', async () => {
    const { result } = renderLiveContest();
    await waitFor(() => expect(result.current.data).toBeDefined());
    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalledTimes(1));

    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalledTimes(2));
    await pause(SOON_MS);
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });

  it('reads the page\'s dependent read again when a check says the contest went live, and not on the first read', async () => {
    const { dependentKey, invalidateSpy, result } = renderLiveContest();
    await waitFor(() => expect(result.current.data?.status).toBe(ContestStatus.OPEN));
    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalledTimes(1));
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: DEPENDENT_KEY });

    const live = { ...CONTEST, status: ContestStatus.ACTIVE };
    getContestMock.mockResolvedValue({ data: { contest: live } });
    getContestStatusMock.mockResolvedValue(statusOf(live, null));
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(result.current.data?.status).toBe(ContestStatus.ACTIVE));
    expect(dependentKey).toHaveBeenLastCalledWith(expect.objectContaining({ status: ContestStatus.ACTIVE }));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: DEPENDENT_KEY });
  });

  it('reads the page\'s dependent read again once when the check stops for a contest still in Set up, its lock past', async () => {
    const draft = { ...CONTEST, status: ContestStatus.DRAFT };
    getContestMock.mockResolvedValue({ data: { contest: draft } });
    getContestStatusMock.mockResolvedValueOnce(statusOf(draft, SOON_MS)).mockResolvedValue(statusOf(draft, null));
    const { invalidateSpy } = renderLiveContest();

    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: DEPENDENT_KEY }));
    await pause(SOON_MS * 2);

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(getContestMock).toHaveBeenCalledTimes(1);
  });

  it('reads the contest again once when a check said it went live before a slower contest read arrived still open', async () => {
    const live = { ...CONTEST, status: ContestStatus.ACTIVE };
    let arrive: (answer: { data: { contest: typeof CONTEST } }) => void = () => undefined;
    getContestMock.mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }))
      .mockResolvedValue({ data: { contest: live } });
    getContestStatusMock.mockResolvedValue(statusOf(live, null));
    const { result } = renderLiveContest();
    await waitFor(() => expect(getContestStatusMock).toHaveBeenCalledTimes(1));
    await pause(SOON_MS);

    act(() => arrive({ data: { contest: CONTEST } }));

    await waitFor(() => expect(result.current.data?.status).toBe(ContestStatus.ACTIVE));
    await pause(SOON_MS);
    expect(getContestMock).toHaveBeenCalledTimes(2);
  });

  it('reads the contest again once when its live board answers that it is final', async () => {
    const live = { ...CONTEST, status: ContestStatus.ACTIVE };
    const final = { ...CONTEST, status: ContestStatus.COMPLETED };
    getContestMock.mockResolvedValue({ data: { contest: live } });
    getContestStatusMock.mockResolvedValue(statusOf(live, null));
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture({ contestStatus: ContestStatus.ACTIVE }) });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => {
      const { contestQuery: contest } = useLiveContestQuery('contest-1', () => []);
      return { contest, board: useBracketLeaderboardQuery('contest-1', { enabled: contest.data !== undefined }) };
    }, { wrapper: wrapperOver(queryClient) });
    await waitFor(() => expect(result.current.board.data).toBeDefined());
    expect(getContestMock).toHaveBeenCalledTimes(1);

    getContestMock.mockResolvedValue({ data: { contest: final } });
    getBracketLeaderboardMock.mockResolvedValue({ data: bracketLeaderboardFixture({ contestStatus: ContestStatus.COMPLETED }) });
    await act(() => result.current.board.refetch());

    await waitFor(() => expect(result.current.contest.data?.status).toBe(ContestStatus.COMPLETED));
    await pause(SOON_MS);
    expect(getContestMock).toHaveBeenCalledTimes(2);
  });
});

describe('useBracketLeaderboardQuery', () => {
  const renderBoard = (againInMs: number | null) => {
    getContestMock.mockReset().mockResolvedValue({ data: { contest: CONTEST } });
    getBracketLeaderboardMock.mockReset().mockResolvedValue({ data: bracketLeaderboardFixture({
      answeredAt: ANSWERED_AT, checkAgainAt: againInMs === null ? null : new Date(Date.parse(ANSWERED_AT) + againInMs).toISOString(),
    }) });
    return renderHook(() => useBracketLeaderboardQuery('contest-1'), { wrapper: wrapperOver(new QueryClient({ defaultOptions: { queries: { retry: false } } })) });
  };

  it('reads the board again when its own answer says to, by the API\'s clock', async () => {
    renderBoard(SOON_MS);

    await waitFor(() => expect(getBracketLeaderboardMock.mock.calls.length).toBeGreaterThanOrEqual(3));
  });

  it('reads a final board once, on no timer', async () => {
    const { result } = renderBoard(null);
    await waitFor(() => expect(result.current.data).toBeDefined());

    await pause(SOON_MS * 4);

    expect(getBracketLeaderboardMock).toHaveBeenCalledTimes(1);
  });

  /** What the page shows once a read has settled, with no wait between tries. */
  const renderFailingBoard = () => renderHook(() => useBracketLeaderboardQuery('contest-1'), {
    wrapper: wrapperOver(new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })),
  });
  const failure = (code: string, kind: ApiErrorKind) => ({ error: { error: { code, kind, message: 'No.' } } });

  it('asks again when its first read fails, so a live board does not stay in error', async () => {
    getBracketLeaderboardMock.mockReset().mockResolvedValueOnce(failure('INTERNAL_ERROR', 'INTERNAL')).mockResolvedValue({ data: bracketLeaderboardFixture() });
    const { result } = renderFailingBoard();

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(getBracketLeaderboardMock).toHaveBeenCalledTimes(2);
  });

  it('asks once for a board the API refuses, as the next answer would be the same', async () => {
    getBracketLeaderboardMock.mockReset().mockResolvedValue(failure('CONTEST_LEADERBOARD_PICKS_HIDDEN', 'CONFLICT'));
    const { result } = renderFailingBoard();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(getBracketLeaderboardMock).toHaveBeenCalledTimes(1);
  });
});
