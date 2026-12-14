import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { refreshAfterWrite } from '@/lib/mutation-hooks';
import { contestExpansionReads, useContestExpansionQuery } from './use-contest-expansion-query';
import { paymentReads, useLeaguePaymentsQuery, useMyPaymentsQuery } from './use-payments-queries';

const { getContestExpansionMock, listLeaguePaymentsMock, listUserPaymentsMock } = vi.hoisted(() => ({
  getContestExpansionMock: vi.fn(),
  listLeaguePaymentsMock: vi.fn(),
  listUserPaymentsMock: vi.fn(),
}));
bindApiMocks({ getContestExpansion: getContestExpansionMock, listLeaguePayments: listLeaguePaymentsMock, listUserPayments: listUserPaymentsMock });

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}

describe('the billing reads', () => {
  it('reads a contest\'s expansions and a league\'s payments as the API sends them', async () => {
    getContestExpansionMock.mockResolvedValue({ data: { entryCap: 20 } });
    listLeaguePaymentsMock.mockResolvedValue({ data: { payments: [{ id: 'payment-1' }] } });

    const { result: expansion } = renderHook(() => useContestExpansionQuery('league-1', 'contest-1'), { wrapper });
    const { result: payments } = renderHook(() => useLeaguePaymentsQuery('league-1'), { wrapper });

    await waitFor(() => expect(expansion.current.data).toEqual({ entryCap: 20 }));
    await waitFor(() => expect(payments.current.data).toEqual([{ id: 'payment-1' }]));
  });

  it('reads nothing until the league is known', () => {
    const { result: expansion } = renderHook(() => useContestExpansionQuery(undefined, 'contest-1'), { wrapper });
    const { result: payments } = renderHook(() => useLeaguePaymentsQuery(undefined), { wrapper });

    expect([expansion.current.fetchStatus, payments.current.fetchStatus]).toEqual(['idle', 'idle']);
    expect(getContestExpansionMock).not.toHaveBeenCalled();
    expect(listLeaguePaymentsMock).not.toHaveBeenCalled();
  });

  it('an expansion reads the contest\'s expansions, the league\'s payments and the payer\'s own again, and no other league\'s payments', async () => {
    getContestExpansionMock.mockResolvedValue({ data: { entryCap: 20 } });
    listLeaguePaymentsMock.mockResolvedValue({ data: { payments: [] } });
    listUserPaymentsMock.mockResolvedValue({ data: { payments: [] } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const shared = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    renderHook(() => useContestExpansionQuery('league-1', 'contest-1'), { wrapper: shared });
    renderHook(() => useLeaguePaymentsQuery('league-1'), { wrapper: shared });
    renderHook(() => useLeaguePaymentsQuery('league-2'), { wrapper: shared });
    renderHook(() => useMyPaymentsQuery(), { wrapper: shared });
    await waitFor(() => expect(listUserPaymentsMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listLeaguePaymentsMock).toHaveBeenCalledTimes(2));

    await refreshAfterWrite(queryClient, [...contestExpansionReads('league-1', 'contest-1'), ...paymentReads('league-1')]);

    await waitFor(() => expect(getContestExpansionMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listUserPaymentsMock).toHaveBeenCalledTimes(2));
    expect(listLeaguePaymentsMock).toHaveBeenCalledTimes(3);
    expect(listLeaguePaymentsMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });
});
