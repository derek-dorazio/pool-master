import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockApi } from '@/test/msw-api';
import { primeMyAccount, renderMyAccount } from '@/test/my-account-harness';

describe('My account › Payments', () => {
  it('lists the payments the member made in their leagues, each naming its league and linking to it', async () => {
    primeMyAccount();
    mockApi.listUserPayments.mockResolvedValue({
      data: {
        payments: [{
          id: '0f6e3c1a-2222-4b4b-9c9c-000000000001',
          paidAt: '2026-10-24T15:00:00.000Z',
          amountCents: 0,
          description: 'Masters Pool: up to 50 entries',
          league: { id: 'league-1', name: 'Big Dawgs', leagueCode: 'BIGDAWGS' },
        }],
      },
    });

    renderMyAccount('/my-account/payments');

    const line = await screen.findByTestId('my-payment-0f6e3c1a-2222-4b4b-9c9c-000000000001');
    expect(line).toHaveTextContent('Big Dawgs');
    expect(line).toHaveTextContent('$0');
    expect(screen.getByRole('link', { name: /^Masters Pool: up to 50 entries/ })).toHaveAttribute('href', '/league/BIGDAWGS');
  });

  it('says the member has no payments yet when they have made none', async () => {
    primeMyAccount();

    renderMyAccount('/my-account/payments');

    expect(await screen.findByTestId('my-payments-empty')).toHaveTextContent('No payments yet.');
  });
});
