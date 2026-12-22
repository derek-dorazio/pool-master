import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderSettingRangesDto, ProviderSummaryDto } from '@/lib/api';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { bindApiMocks } from '@/test/msw-api';
import { ProviderDialog } from './provider-dialog';
import { providerSettingsFixture, providerSummaryFixture } from './sport-test-fixtures';

// A provider's dialog on its own: view first, then Edit its Provider row, sending only what changed.

const mocks = vi.hoisted(() => ({ updateProviderSettings: vi.fn() }));
bindApiMocks(mocks);

const RANGES: ProviderSettingRangesDto = {
  requestsPerMinute: { min: 1, max: 6000 },
  pollMinutes: { min: 1, max: 240 },
  leagueMinutes: { min: 1, max: 1440 },
  statCorrectionHours: { min: 1, max: 720 },
  loadGapMinutes: { min: 1, max: 43200 },
};

function renderDialog(provider: ProviderSummaryDto, overrides: { isChecking?: boolean; onCheckNow?: () => void; onClose?: () => void } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ProviderDialog
        checkedAt="2026-11-25T08:00:00.000Z"
        isChecking={overrides.isChecking ?? false}
        onCheckNow={overrides.onCheckNow ?? vi.fn()}
        onClose={overrides.onClose ?? vi.fn()}
        provider={provider}
        ranges={RANGES}
      />
    </QueryClientProvider>,
  );
}

describe('ProviderDialog', () => {
  afterEach(() => {
    mocks.updateProviderSettings.mockReset();
  });

  it('saves every changed setting of the Provider row, and only those, then returns to the view', async () => {
    const settings = providerSettingsFixture({ webhooksEnabled: false, hasPlayerStats: false, isEnabled: true });
    mocks.updateProviderSettings.mockResolvedValue({ data: { provider: settings } });
    renderDialog(providerSummaryFixture({ settings }));

    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-edit'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-provider-dialog-enabled-input'), 'off');
    await userEvent.clear(screen.getByTestId('root-admin-provider-dialog-base-url-input'));
    await userEvent.type(screen.getByTestId('root-admin-provider-dialog-base-url-input'), 'https://feed.example.com/v2');
    await userEvent.clear(screen.getByTestId('root-admin-provider-dialog-rate-input'));
    await userEvent.type(screen.getByTestId('root-admin-provider-dialog-rate-input'), '600');
    await userEvent.selectOptions(screen.getByTestId('root-admin-provider-dialog-webhooks-input'), 'on');
    await userEvent.clear(screen.getByTestId('root-admin-provider-dialog-poll-input'));
    await userEvent.type(screen.getByTestId('root-admin-provider-dialog-poll-input'), '30');
    await userEvent.clear(screen.getByTestId('root-admin-provider-dialog-round-poll-input'));
    await userEvent.type(screen.getByTestId('root-admin-provider-dialog-round-poll-input'), '5');
    await userEvent.selectOptions(screen.getByTestId('root-admin-provider-dialog-player-stats-input'), 'yes');
    await waitFor(() => expect(screen.getByTestId('root-admin-provider-dialog-save')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-save'));

    await waitFor(() => expect(mocks.updateProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
      path: { providerId: settings.id },
      body: {
        connection: {
          baseUrl: 'https://feed.example.com/v2',
          requestsPerMinute: 600,
          webhookPollMinutes: 30,
          webhookRoundPollMinutes: 5,
        },
        webhooksEnabled: true,
        hasPlayerStats: true,
        isEnabled: false,
      },
    })));
    expect(await screen.findByTestId('root-admin-provider-dialog-edit')).toBeInTheDocument();
  });

  it('puts the edited values back when the edit is cancelled, and saves nothing', async () => {
    renderDialog(providerSummaryFixture());

    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-edit'));
    await userEvent.clear(screen.getByTestId('root-admin-provider-dialog-rate-input'));
    await userEvent.type(screen.getByTestId('root-admin-provider-dialog-rate-input'), '42');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByTestId('root-admin-provider-dialog-rate')).toHaveTextContent('5');
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-edit'));
    expect(screen.getByTestId('root-admin-provider-dialog-rate-input')).toHaveValue('5');
    expect(mocks.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('shows a provider that is never called as Not called, and its Edit offers no base URL, rate, webhook or poll input', async () => {
    const settings = providerSettingsFixture({ code: 'POOLMASTER', name: 'PoolMaster', syncStart: 'ON_LOAD', connection: null, webhooksEnabled: false });
    mocks.updateProviderSettings.mockResolvedValue({ data: { provider: settings } });
    renderDialog(providerSummaryFixture({ settings, requestsPerMinute: null, webhooksEnabled: false }));

    expect(screen.getByTestId('root-admin-provider-dialog-base-url')).toHaveTextContent('Not called');
    expect(screen.getByTestId('root-admin-provider-dialog-sync-start')).toHaveTextContent(enumLabel('ProviderSyncStart', 'ON_LOAD'));
    expect(screen.queryByTestId('root-admin-provider-dialog-poll')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-edit'));
    expect(screen.queryByTestId('root-admin-provider-dialog-base-url-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-provider-dialog-rate-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-provider-dialog-webhooks-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-provider-dialog-poll-input')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByTestId('root-admin-provider-dialog-player-stats-input'), 'yes');
    await waitFor(() => expect(screen.getByTestId('root-admin-provider-dialog-save')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-save'));

    await waitFor(() => expect(mocks.updateProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
      path: { providerId: settings.id },
      body: { hasPlayerStats: true },
    })));
  });

  it('lists under a refused turn-off of player stats each running Clutch Card its details name, with its sport league', async () => {
    const settings = providerSettingsFixture({ webhooksEnabled: false, hasPlayerStats: true, isEnabled: true });
    mocks.updateProviderSettings.mockResolvedValue({ error: { error: {
      code: 'PROVIDER_CLUTCH_CARD_RUNNING',
      message: 'The provider\'s player stats cannot be turned off while these Clutch Cards need them: Masters Clutch Card (PGA Tour).',
      details: {
        strandedClutchCards: [{ contestId: '00000000-0000-4000-8000-0000000000c1', name: 'Masters Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a1', sportLeagueName: 'PGA Tour' }],
        strandedClutchCardTotal: 1,
      },
    } } });
    renderDialog(providerSummaryFixture({ settings }));

    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-edit'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-provider-dialog-player-stats-input'), 'no');
    await waitFor(() => expect(screen.getByTestId('root-admin-provider-dialog-save')).toBeEnabled());
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-save'));

    expect(await screen.findByTestId('root-admin-provider-dialog-clutch-cards')).toHaveTextContent('Masters Clutch Card (PGA Tour)');
  });

  it('shows Check now as checking, and not pressable, while the check runs', () => {
    renderDialog(providerSummaryFixture(), { isChecking: true });

    expect(screen.getByTestId('root-admin-provider-dialog-check')).toHaveTextContent('Checking...');
    expect(screen.getByTestId('root-admin-provider-dialog-check')).toBeDisabled();
  });
});
