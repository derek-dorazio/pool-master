import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { getEventScheduleQueryKey, getEventQueryKey, getGameResultQueryKey, listEventBracketTeamsQueryKey, listEventFieldTeamsQueryKey, listEventParticipantsQueryKey, listEventRoundsQueryKey, listEventSlotParticipantsQueryKey, listEventSlotTiersQueryKey, listSportLeagueOverviewsQueryKey, countProviderSyncFindingsQueryKey } from '@/lib/api';
import { useProvidersQuery } from './use-providers-query';
import { useUpdateSportLeague } from './use-update-sport-league';
import {
  eventWriteKeys,
  fieldWriteKeys,
  useSportEventQuery,
  useSportEventSlotFieldQuery,
  useSportEventSlotTiebreakersQuery,
  useSportEventSlotTiersQuery,
  valuationWriteKeys,
} from './use-sport-event';

const { listProvidersMock, updateSportLeagueMock, listEventSlotTiebreakersMock, getEventMock, listEventSlotParticipantsMock, listEventSlotTiersMock } = vi.hoisted(() => ({
  listProvidersMock: vi.fn(),
  updateSportLeagueMock: vi.fn(),
  listEventSlotTiebreakersMock: vi.fn(),
  getEventMock: vi.fn(),
  listEventSlotParticipantsMock: vi.fn(),
  listEventSlotTiersMock: vi.fn(),
}));

bindApiMocks({
  listProviders: listProvidersMock,
  updateSportLeague: updateSportLeagueMock,
  listEventSlotTiebreakers: listEventSlotTiebreakersMock,
  getEvent: getEventMock,
  listEventSlotParticipants: listEventSlotParticipantsMock,
  listEventSlotTiers: listEventSlotTiersMock,
});

function wrapperFor(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe('useProvidersQuery', () => {
  beforeEach(() => listProvidersMock.mockReset());

  it('reads the provider list', async () => {
    listProvidersMock.mockResolvedValue({ data: { providers: [{ providerCode: 'TEST_DATA' }] } });
    const { result } = renderHook(() => useProvidersQuery(), { wrapper: wrapperFor(newClient()) });

    await waitFor(() => expect(result.current.data).toEqual([{ providerCode: 'TEST_DATA' }]));
  });

  it('reads nothing while the page says it does not need the providers', () => {
    const { result } = renderHook(() => useProvidersQuery({ enabled: false }), { wrapper: wrapperFor(newClient()) });

    expect(result.current.fetchStatus).toBe('idle');
    expect(listProvidersMock).not.toHaveBeenCalled();
  });
});

describe('useSportEventSlotTiebreakersQuery', () => {
  beforeEach(() => listEventSlotTiebreakersMock.mockReset());

  it('reads the event\'s slots with their tiebreaker games', async () => {
    listEventSlotTiebreakersMock.mockResolvedValue({ data: { slots: [{ sportEventSlotId: 'slot-1' }] } });
    const { result } = renderHook(() => useSportEventSlotTiebreakersQuery('evt-1'), { wrapper: wrapperFor(newClient()) });

    await waitFor(() => expect(result.current.data).toEqual([{ sportEventSlotId: 'slot-1' }]));
  });

  it('fails with the API\'s error when the read answers without slots', async () => {
    listEventSlotTiebreakersMock.mockResolvedValue({ error: { error: { code: 'EVENT_NOT_FOUND', kind: 'NOT_FOUND', message: 'No such event.' } } });
    const { result } = renderHook(() => useSportEventSlotTiebreakersQuery('evt-1'), { wrapper: wrapperFor(newClient()) });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it('reads nothing until the page names an event', () => {
    const { result } = renderHook(() => useSportEventSlotTiebreakersQuery(''), { wrapper: wrapperFor(newClient()) });

    expect(result.current.fetchStatus).toBe('idle');
    expect(listEventSlotTiebreakersMock).not.toHaveBeenCalled();
  });
});

describe('useUpdateSportLeague', () => {
  beforeEach(() => updateSportLeagueMock.mockReset());

  it('sends the change the page builds from what it saves, then refreshes the sport\'s leagues', async () => {
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: { id: 'pga' } } });
    const queryClient = newClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const onSuccess = vi.fn();
    const { result } = renderHook(() => useUpdateSportLeague({
      failedAction: 'test.failed',
      onSuccess,
      refusedMessage: 'Refused',
      sportLeagueId: 'pga',
      toBody: (name: string) => ({ name }),
    }), { wrapper: wrapperFor(queryClient) });

    await act(() => result.current.mutateAsync('PGA TOUR'));

    expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'pga' }, body: { name: 'PGA TOUR' } }));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: listSportLeagueOverviewsQueryKey() });
    // Leaving a provider resolves findings, so the menu's count is read again.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: countProviderSyncFindingsQueryKey() });
  });
});

describe('a root admin\'s event writes reach the commissioner\'s and member\'s copies of the same reads', () => {
  const EVENT = 'event-1';
  const SLOT = 'slot-1';
  /** The reads Commissioner tools and the contest page keep of the event, its games, rounds and field, and its slot field and slot tiers. */
  const sharedReads = () => [
    getEventQueryKey({ path: { eventId: EVENT } }),
    getEventScheduleQueryKey({ path: { eventId: EVENT } }),
    getGameResultQueryKey({ path: { eventId: EVENT, gameId: 'game-1' } }),
    listEventRoundsQueryKey({ path: { eventId: EVENT } }),
    listEventParticipantsQueryKey({ path: { eventId: EVENT } }),
    listEventFieldTeamsQueryKey({ path: { eventId: EVENT } }),
    listEventSlotParticipantsQueryKey({ path: { eventId: EVENT, seasonSlotId: SLOT } }),
    listEventSlotTiersQueryKey({ path: { eventId: EVENT, seasonSlotId: SLOT } }),
  ];

  async function staleAfter(keys: ReadonlyArray<readonly unknown[]>) {
    const queryClient = newClient();
    for (const key of sharedReads()) queryClient.setQueryData(key, {});
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: 'none' })));
    return sharedReads().map((key) => queryClient.getQueryState(key)?.isInvalidated);
  }

  it('marks the shared event, field, slot field and slot tier reads stale after a field save, so readiness shows the new field without a reload', async () => {
    expect(await staleAfter(fieldWriteKeys(EVENT))).toEqual(sharedReads().map(() => true));
  });

  it('marks the teams labelling the root admin\'s matches stale after a field save, so a changed seed shows without a reload', async () => {
    const queryClient = newClient();
    const key = listEventBracketTeamsQueryKey({ path: { eventId: EVENT } });
    queryClient.setQueryData(key, { teams: [] });

    await Promise.all(fieldWriteKeys(EVENT).map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: 'none' })));

    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it.each([
    ['a field or slot status save', fieldWriteKeys],
    ['a tier or price auto-assign', valuationWriteKeys],
    ['an edit of the event', eventWriteKeys],
  ])('marks the Findings count stale after %s, which can raise or resolve a finding', async (_write, keysOf) => {
    const queryClient = newClient();
    queryClient.setQueryData(countProviderSyncFindingsQueryKey(), {});

    await Promise.all(keysOf(EVENT).map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: 'none' })));

    expect(queryClient.getQueryState(countProviderSyncFindingsQueryKey())?.isInvalidated).toBe(true);
  });

  it('marks them stale after a tier or price auto-assign', async () => {
    expect(await staleAfter(valuationWriteKeys(EVENT))).toEqual(sharedReads().map(() => true));
  });

  it('marks them stale after an edit of the event itself, such as its settings or rounds', async () => {
    expect(await staleAfter(eventWriteKeys(EVENT))).toEqual(sharedReads().map(() => true));
  });

  it('keeps the root admin\'s event, slot field and slot tier reads under the same keys as the commissioner\'s, so there is one copy of each', async () => {
    getEventMock.mockResolvedValue({ data: { event: { id: EVENT } } });
    listEventSlotParticipantsMock.mockResolvedValue({ data: { participants: [] } });
    listEventSlotTiersMock.mockResolvedValue({ data: { tiers: [] } });
    const queryClient = newClient();
    const wrapper = wrapperFor(queryClient);
    renderHook(() => useSportEventQuery(EVENT), { wrapper });
    renderHook(() => useSportEventSlotFieldQuery(EVENT, SLOT), { wrapper });
    renderHook(() => useSportEventSlotTiersQuery(EVENT, SLOT), { wrapper });

    await waitFor(() => expect(queryClient.getQueryData(getEventQueryKey({ path: { eventId: EVENT } }))).toEqual({ event: { id: EVENT } }));
    await waitFor(() => expect(queryClient.getQueryData(listEventSlotParticipantsQueryKey({ path: { eventId: EVENT, seasonSlotId: SLOT } }))).toEqual({ participants: [] }));
    await waitFor(() => expect(queryClient.getQueryData(listEventSlotTiersQueryKey({ path: { eventId: EVENT, seasonSlotId: SLOT } }))).toEqual({ tiers: [] }));
  });
});
