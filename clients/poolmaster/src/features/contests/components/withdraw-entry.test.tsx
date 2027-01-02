import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PageHeader } from '@/features/shared/ui';
import { withdrawEntryAction } from './withdraw-entry';

const contest = { id: 'contest-1', canWithdraw: true };
const entries = [{ id: 'entry-1', name: 'Ray Vance 1' }, { id: 'entry-2', name: 'Ray Vance 2' }];

describe('withdrawEntryAction', () => {
  it('names each entry in its label where one header offers several, so the two are told apart', () => {
    const actions = entries.flatMap((entry) => withdrawEntryAction(contest, entry, { naming: true }) ?? []);
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <PageHeader actions={actions} title="Squares" />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: 'Withdraw Ray Vance 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Withdraw Ray Vance 2' })).toBeInTheDocument();
  });

  it('is not offered once the API says it is too late', () => {
    expect(withdrawEntryAction({ ...contest, canWithdraw: false }, entries[0], { naming: true })).toBeNull();
  });
});
