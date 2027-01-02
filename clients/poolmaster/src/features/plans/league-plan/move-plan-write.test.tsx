import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { LeaguePlan } from '@poolmaster/contract';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiSuccess } from '@/features/leagues/test/fixtures';
import { Button } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { movePlanWrite } from './move-plan-write';

const getLeaguePlanUsageMock = vi.fn();
bindApiMocks({ getLeaguePlanUsage: getLeaguePlanUsageMock });

describe('the question before a league moves to another plan', () => {
  beforeEach(() => getLeaguePlanUsageMock.mockReset());

  it('says the league is on the plan already and offers no move when the API no longer lists that move', async () => {
    getLeaguePlanUsageMock.mockResolvedValue(apiSuccess({ planChanges: [] }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter><QueryClientProvider client={client}>
        <Button action={{ write: movePlanWrite, request: { path: { id: 'league-1' }, body: { plan: LeaguePlan.PREMIUM } } }} data-testid="move">Move up</Button>
      </QueryClientProvider></MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('move'));

    expect(await screen.findByText('The league is on this plan already.')).toBeInTheDocument();
    expect(screen.getByTestId('move-confirm')).toBeDisabled();
  });
});
