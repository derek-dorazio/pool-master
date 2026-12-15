import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useLeagueRosterQuery, useParticipantQuery } from './use-sport-catalog';
import {
  useSeasonSlotBracketSeatsQuery,
  useSeasonSlotGamesQuery,
  useSportEventPlayerFieldQuery,
  useSportEventSlotTiebreakersQuery,
} from './use-sport-event';
import { useSyncFindingQuery, useSyncFindingSlotChoicesQuery } from './use-sync-findings';

const mocks = vi.hoisted(() => ({
  getParticipant: vi.fn(),
  getProviderSyncFinding: vi.fn(),
  getSeasonSlotBracketSeats: vi.fn(),
  getSeasonSlotGames: vi.fn(),
  listEventPlayerField: vi.fn(),
  listEventSlotTiebreakers: vi.fn(),
  listProviderSyncFindingSlotChoices: vi.fn(),
  listSportLeagueParticipants: vi.fn(),
}));
bindApiMocks(mocks);

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('the root admin reads that wait for an id', () => {
  it('read nothing while the sport league, participant, event, Season slot or finding is not known', async () => {
    renderHook(() => useLeagueRosterQuery(''), { wrapper });
    renderHook(() => useParticipantQuery(''), { wrapper });
    renderHook(() => useSportEventPlayerFieldQuery(''), { wrapper });
    renderHook(() => useSportEventSlotTiebreakersQuery(''), { wrapper });
    renderHook(() => useSeasonSlotGamesQuery(''), { wrapper });
    renderHook(() => useSeasonSlotBracketSeatsQuery(''), { wrapper });
    renderHook(() => useSyncFindingQuery(''), { wrapper });
    renderHook(() => useSyncFindingSlotChoicesQuery('', true), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 0));

    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
  });

  it('read each once it is known, answering the list or row the API sends', async () => {
    mocks.listSportLeagueParticipants.mockResolvedValue({ data: { participants: [{ id: 'golfer-1' }] } });
    mocks.getParticipant.mockResolvedValue({ data: { participant: { id: 'golfer-1' } } });
    mocks.listEventPlayerField.mockResolvedValue({ data: { players: [{ id: 'player-1' }] } });
    mocks.listEventSlotTiebreakers.mockResolvedValue({ data: { slots: [{ seasonSlotId: 'slot-1' }] } });
    mocks.getSeasonSlotGames.mockResolvedValue({ data: { slot: { seasonSlotId: 'slot-1' } } });
    mocks.getSeasonSlotBracketSeats.mockResolvedValue({ data: { slot: { seasonSlotId: 'slot-1' } } });
    mocks.getProviderSyncFinding.mockResolvedValue({ data: { finding: { id: 'finding-1' } } });
    mocks.listProviderSyncFindingSlotChoices.mockResolvedValue({ data: { slots: [{ id: 'slot-definition-1' }] } });

    const { result: roster } = renderHook(() => useLeagueRosterQuery('pga'), { wrapper });
    const { result: participant } = renderHook(() => useParticipantQuery('golfer-1'), { wrapper });
    const { result: players } = renderHook(() => useSportEventPlayerFieldQuery('event-1', 'slot-1'), { wrapper });
    const { result: tiebreakers } = renderHook(() => useSportEventSlotTiebreakersQuery('event-1'), { wrapper });
    const { result: games } = renderHook(() => useSeasonSlotGamesQuery('slot-1'), { wrapper });
    const { result: seats } = renderHook(() => useSeasonSlotBracketSeatsQuery('slot-1'), { wrapper });
    const { result: finding } = renderHook(() => useSyncFindingQuery('finding-1'), { wrapper });
    const { result: choices } = renderHook(() => useSyncFindingSlotChoicesQuery('finding-1', true), { wrapper });

    await waitFor(() => expect(choices.current.data).toEqual([{ id: 'slot-definition-1' }]));
    await waitFor(() => expect(roster.current.data).toEqual([{ id: 'golfer-1' }]));
    await waitFor(() => expect(participant.current.data).toEqual({ id: 'golfer-1' }));
    await waitFor(() => expect(players.current.data).toEqual([{ id: 'player-1' }]));
    await waitFor(() => expect(tiebreakers.current.data).toEqual([{ seasonSlotId: 'slot-1' }]));
    await waitFor(() => expect(games.current.data).toEqual({ seasonSlotId: 'slot-1' }));
    await waitFor(() => expect(seats.current.data).toEqual({ seasonSlotId: 'slot-1' }));
    await waitFor(() => expect(finding.current.data).toEqual({ id: 'finding-1' }));
    expect(mocks.listEventPlayerField).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'event-1' }, query: { seasonSlotId: 'slot-1' } }));
  });
});
