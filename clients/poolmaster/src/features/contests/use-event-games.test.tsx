/**
 * The shared event reads (#1748): one event's games and its field, each read once per event and
 * refused with the API's error when the read fails.
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { eventFieldQueryOptions, eventFieldTeamsQueryOptions, eventGamesQueryOptions } from './use-event-games';

const { getEventBracketMock, listEventFieldTeamsMock, listEventParticipantsMock } = vi.hoisted(() => ({
  getEventBracketMock: vi.fn(),
  listEventFieldTeamsMock: vi.fn(),
  listEventParticipantsMock: vi.fn(),
}));

bindApiMocks({
  getEventBracket: getEventBracketMock,
  listEventFieldTeams: listEventFieldTeamsMock,
  listEventParticipants: listEventParticipantsMock,
});

beforeEach(() => {
  getEventBracketMock.mockReset();
  listEventFieldTeamsMock.mockReset();
  listEventParticipantsMock.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('the shared event reads', () => {
  it('answers an event\'s games, its field and its field\'s teams as the API sends them', async () => {
    getEventBracketMock.mockResolvedValue({ data: { matches: [{ id: 'match-1' }] } });
    listEventParticipantsMock.mockResolvedValue({ data: { participants: [{ id: 'entrant-1' }] } });
    listEventFieldTeamsMock.mockResolvedValue({ data: { teams: [{ id: 'team-1' }] } });

    const { result: gamesResult } = renderHook(() => useQuery(eventGamesQueryOptions('event-1')), { wrapper });
    const { result: fieldResult } = renderHook(() => useQuery(eventFieldQueryOptions('event-1')), { wrapper });
    const { result: teamsResult } = renderHook(() => useQuery(eventFieldTeamsQueryOptions('event-1')), { wrapper });

    await waitFor(() => expect(gamesResult.current.data).toEqual([{ id: 'match-1' }]));
    await waitFor(() => expect(fieldResult.current.data).toEqual([{ id: 'entrant-1' }]));
    await waitFor(() => expect(teamsResult.current.data).toEqual([{ id: 'team-1' }]));
  });

  it('shows a games, field or teams read that fails as failed, never as an empty event', async () => {
    getEventBracketMock.mockResolvedValue({ error: { code: 'INTERNAL', message: 'down' } });
    listEventParticipantsMock.mockResolvedValue({ error: { code: 'INTERNAL', message: 'down' } });
    listEventFieldTeamsMock.mockResolvedValue({ error: { code: 'INTERNAL', message: 'down' } });

    const { result: gamesResult } = renderHook(() => useQuery(eventGamesQueryOptions('event-1')), { wrapper });
    const { result: fieldResult } = renderHook(() => useQuery(eventFieldQueryOptions('event-1')), { wrapper });
    const { result: teamsResult } = renderHook(() => useQuery(eventFieldTeamsQueryOptions('event-1')), { wrapper });

    await waitFor(() => expect(gamesResult.current.isError).toBe(true));
    await waitFor(() => expect(fieldResult.current.isError).toBe(true));
    await waitFor(() => expect(teamsResult.current.isError).toBe(true));
  });

  it('reads nothing until an event is chosen', async () => {
    renderHook(() => useQuery(eventGamesQueryOptions('')), { wrapper });
    renderHook(() => useQuery(eventFieldQueryOptions('')), { wrapper });
    renderHook(() => useQuery(eventFieldTeamsQueryOptions('')), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getEventBracketMock).not.toHaveBeenCalled();
    expect(listEventParticipantsMock).not.toHaveBeenCalled();
    expect(listEventFieldTeamsMock).not.toHaveBeenCalled();
  });
});
