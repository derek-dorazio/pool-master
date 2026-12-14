import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { useContestExpansionQuery } from './use-contest-expansion-query';
import { useLeaguePaymentsQuery } from './use-payments-queries';

const { getContestExpansionMock, listLeaguePaymentsMock } = vi.hoisted(() => ({
  getContestExpansionMock: vi.fn(),
  listLeaguePaymentsMock: vi.fn(),
}));
bindApiMocks({ getContestExpansion: getContestExpansionMock, listLeaguePayments: listLeaguePaymentsMock });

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
});
