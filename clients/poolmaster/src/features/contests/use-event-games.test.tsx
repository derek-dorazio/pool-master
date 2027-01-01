/**
 * The shared event reads (#1748): one event's field and its teams, each read once per event and
 * refused with the API's error when the read fails.
 */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { eventFieldQueryOptions, eventFieldTeamsQueryOptions } from './use-event-games';

const { listEventFieldTeamsMock, listEventParticipantsMock } = vi.hoisted(() => ({
  listEventFieldTeamsMock: vi.fn(),
  listEventParticipantsMock: vi.fn(),
}));

bindApiMocks({
  listEventFieldTeams: listEventFieldTeamsMock,
  listEventParticipants: listEventParticipantsMock,
});

beforeEach(() => {
  listEventFieldTeamsMock.mockReset();
  listEventParticipantsMock.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('the shared event reads', () => {
  it('answers an event\'s field and its field\'s teams as the API sends them', async () => {
    listEventParticipantsMock.mockResolvedValue({ data: { participants: [{ id: 'entrant-1' }] } });
    listEventFieldTeamsMock.mockResolvedValue({ data: { teams: [{ id: 'team-1' }] } });

    const { result: fieldResult } = renderHook(() => useQuery(eventFieldQueryOptions('event-1')), { wrapper });
    const { result: teamsResult } = renderHook(() => useQuery(eventFieldTeamsQueryOptions('event-1')), { wrapper });

    await waitFor(() => expect(fieldResult.current.data).toEqual([{ id: 'entrant-1' }]));
    await waitFor(() => expect(teamsResult.current.data).toEqual([{ id: 'team-1' }]));
  });

  it('shows a field or teams read that fails as failed, never as an empty field', async () => {
    listEventParticipantsMock.mockResolvedValue({ error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } });
    listEventFieldTeamsMock.mockResolvedValue({ error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } });

    const { result: fieldResult } = renderHook(() => useQuery(eventFieldQueryOptions('event-1')), { wrapper });
    const { result: teamsResult } = renderHook(() => useQuery(eventFieldTeamsQueryOptions('event-1')), { wrapper });

    await waitFor(() => expect(fieldResult.current.isError).toBe(true));
    await waitFor(() => expect(teamsResult.current.isError).toBe(true));
  });

  it('reads nothing until an event is chosen', async () => {
    renderHook(() => useQuery(eventFieldQueryOptions('')), { wrapper });
    renderHook(() => useQuery(eventFieldTeamsQueryOptions('')), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listEventParticipantsMock).not.toHaveBeenCalled();
    expect(listEventFieldTeamsMock).not.toHaveBeenCalled();
  });
});
