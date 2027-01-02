import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IngestionSchedule, IngestionScheduleConfig, ProviderSummaryDto, SettingsGroup } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminProvidersPage } from './root-admin-providers-page';
import { providerSettingsFixture, providerSummaryFixture } from './sport-test-fixtures';

// /manage/providers: the providers grid with each provider's view-only dialog and its Check now,
// and the sync schedules grid with each sync's view-then-Edit dialog.

const mocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  getSettingsGroup: vi.fn(),
  getIngestionSchedule: vi.fn(),
  updateProviderSettings: vi.fn(),
  updateProviderLeague: vi.fn(),
  updateIngestionSchedule: vi.fn(),
}));

bindApiMocks(mocks);

function provider(overrides: Partial<ProviderSummaryDto> = {}): ProviderSummaryDto {
  return providerSummaryFixture(overrides);
}

const seasonal = (inSeason: Record<string, number>, offseason: Record<string, number>) => ({ IN_SEASON: inSeason, OFFSEASON: offseason });
const HOURLY = seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 });
const LIVE = seasonal({ intervalSeconds: 300 }, { intervalSeconds: 300 });
const DAILY = seasonal({ intervalMinutes: 1440 }, { intervalMinutes: 1440 });

const SCHEDULE: IngestionScheduleConfig = {
  EVENTS: { enabled: true, intervals: HOURLY },
  FIELD: { intervals: HOURLY },
  SCORES: { enabled: true, intervals: LIVE },
  ROSTER: { intervals: DAILY },
  BOX_SCORES: { enabled: true, intervals: LIVE },
  seasonLeadDays: 14,
  nextSeasonLeadDays: 60,
};

const minutes = (every: number) => ({ unit: 'MINUTES' as const, every, everySeconds: every * 60 });
const seconds = (every: number) => ({ unit: 'SECONDS' as const, every, everySeconds: every });
const HOURLY_READ = { IN_SEASON: minutes(360), OFFSEASON: minutes(1440) };
const LIVE_READ = { IN_SEASON: seconds(300), OFFSEASON: seconds(300) };
const DAILY_READ = { IN_SEASON: minutes(1440), OFFSEASON: minutes(1440) };

// The schedule as the API reads it (#2086): whether each sync runs and has a switch is the API's word.
const SCHEDULE_READ: IngestionSchedule = {
  EVENTS: { enabled: true, intervals: HOURLY_READ, runs: true, switchable: true },
  FIELD: { intervals: HOURLY_READ, runs: true, switchable: false },
  SCORES: { enabled: true, intervals: LIVE_READ, runs: true, switchable: true },
  ROSTER: { intervals: DAILY_READ, runs: true, switchable: false },
  BOX_SCORES: { enabled: true, intervals: LIVE_READ, runs: true, switchable: true },
  seasonLeadDays: 14,
  nextSeasonLeadDays: 60,
};
const EVENTS_OFF: IngestionSchedule = { ...SCHEDULE_READ, EVENTS: { enabled: false, intervals: HOURLY_READ, runs: false, switchable: true } };

function scheduleGroup(value: IngestionScheduleConfig = SCHEDULE, saved = true): SettingsGroup {
  return {
    key: 'INGESTION_SCHEDULE_CONFIG',
    title: 'Ingestion schedule',
    description: 'How often each sync runs.',
    source: saved ? 'stored' : 'defaults',
    updatedAt: saved ? '2026-11-12T15:00:00.000Z' : null,
    updatedBy: saved ? { id: '00000000-0000-4000-8000-000000000001', name: 'Derek' } : null,
    value,
    defaults: SCHEDULE,
  };
}

// The ranges the API holds each setting to; narrower than the API's own so a test proves the
// dialogs read them from the response rather than holding their own.
const settingRanges = {
  requestsPerMinute: { min: 2, max: 1000 },
  pollMinutes: { min: 1, max: 240 },
  leagueMinutes: { min: 5, max: 600 },
  statCorrectionHours: { min: 1, max: 720 },
  loadGapMinutes: { min: 1, max: 43200 },
};

function seed({ providers = [provider(), provider({ providerCode: 'TEST_DATA', providerName: 'Mock feed', status: 'DOWN', requestsPerMinute: null, webhooksEnabled: false, syncedSportLeagueCount: 0, rateLimitedJobsLast24h: 0, settings: { ...providerSettingsFixture({ webhooksEnabled: false }), id: 'provider-mock', name: 'Mock feed', connection: null, leagues: [] } })], group = scheduleGroup(), schedule = SCHEDULE_READ } = {}) {
  mocks.listProviders.mockResolvedValue({ data: { providers, healthyProviderCount: 1, settingRanges } });
  mocks.getSettingsGroup.mockResolvedValue({ data: group });
  mocks.getIngestionSchedule.mockResolvedValue({ data: schedule });
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/providers']}>
        <RootAdminProvidersPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RootAdminProvidersPage', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('says how many providers are up in the header', async () => {
    seed();
    renderPage();

    expect(await screen.findByTestId('root-admin-providers-counts')).toHaveTextContent(/^1 up$/);
  });

  it('links Load a document from the header, to its page under Providers, and no longer Findings, which is its own menu item', async () => {
    seed();
    renderPage();

    expect(await screen.findByTestId('root-admin-open-load-document-page')).toHaveAttribute('href', '/manage/providers/load-document');
    expect(screen.queryByTestId('root-admin-open-sync-findings-page')).not.toBeInTheDocument();
  });

  it('lists each provider with its status in a word, its request rate, sport leagues, error rate as a percent and rate-limited jobs of the last 24 hours, and no latency column', async () => {
    seed();
    renderPage();

    const balldontlie = within(await screen.findByTestId('root-admin-provider-BALLDONTLIE'));
    expect(balldontlie.getByText('BALLDONTLIE')).toBeInTheDocument();
    expect(balldontlie.getByText('Up')).toBeInTheDocument();
    expect(balldontlie.getByText('5')).toBeInTheDocument();
    expect(balldontlie.getByText('16')).toBeInTheDocument();
    expect(balldontlie.getByText('0.4%')).toBeInTheDocument();
    expect(balldontlie.getByText('7')).toBeInTheDocument();
    expect(screen.queryByText(/Latency/)).not.toBeInTheDocument();
    const mock = within(screen.getByTestId('root-admin-provider-TEST_DATA'));
    expect(mock.getByText('Down')).toBeInTheDocument();
    expect(mock.getByText('Not paced')).toBeInTheDocument();
  });

  it('sorts Status by its own order, Up then Partly failing then Down, not by the words A to Z', async () => {
    seed({ providers: [
      provider({ providerCode: 'TEST_DATA', providerName: 'Down feed', status: 'DOWN' }),
      provider({ providerCode: 'BALLDONTLIE', providerName: 'Up feed', status: 'HEALTHY' }),
      provider({ providerCode: 'POOLMASTER', providerName: 'Slow feed', status: 'DEGRADED' }),
    ] });
    renderPage();

    await screen.findByTestId('root-admin-provider-TEST_DATA');
    await userEvent.click(screen.getByTestId('data-grid-sort-status'));
    const shown = screen.getAllByTestId(/^root-admin-provider-(BALLDONTLIE|POOLMASTER|TEST_DATA)$/).map((row) => row.getAttribute('data-testid'));
    expect(shown).toEqual(['root-admin-provider-BALLDONTLIE', 'root-admin-provider-POOLMASTER', 'root-admin-provider-TEST_DATA']);
  });

  it('opens a provider with its health from its runs and its settings, Close and Check now, and Check now checks the providers again', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-provider-BALLDONTLIE'));
    const dialog = within(await screen.findByTestId('root-admin-provider-dialog'));
    expect(dialog.getByTestId('root-admin-provider-dialog-webhooks')).toHaveTextContent('On');
    expect(dialog.getByText('0.4%')).toBeInTheDocument();
    expect(dialog.getByText('Rate limited (24 h)')).toBeInTheDocument();
    expect(dialog.getByTestId('root-admin-provider-dialog-base-url')).toHaveTextContent('https://api.balldontlie.io');
    expect(dialog.getByTestId('root-admin-provider-dialog-poll')).toHaveTextContent('15 minutes');
    expect(dialog.queryByTestId('root-admin-provider-dialog-priority')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Change provider settings' })).toBeInTheDocument();
    await userEvent.click(dialog.getByTestId('root-admin-provider-dialog-help'));
    expect(await screen.findByText(/stay in Secrets Manager/)).toBeInTheDocument();
    expect(mocks.listProviders).toHaveBeenCalledTimes(1);

    await userEvent.click(dialog.getByTestId('root-admin-provider-dialog-check'));

    await waitFor(() => expect(mocks.listProviders).toHaveBeenCalledTimes(2));
    await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('root-admin-provider-dialog')).not.toBeInTheDocument();
  });

  it('saves only the provider settings changed on Edit, then shows the view again', async () => {
    seed();
    mocks.updateProviderSettings.mockResolvedValue({ data: { provider: providerSettingsFixture({ connection: { baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 600, webhookPollMinutes: 15, webhookRoundPollMinutes: 2 } }) } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-provider-BALLDONTLIE'));
    await userEvent.click(await screen.findByTestId('root-admin-provider-dialog-edit'));
    const rate = screen.getByTestId('root-admin-provider-dialog-rate-input');
    await userEvent.clear(rate);
    await userEvent.type(rate, '600');
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-save'));

    await waitFor(() => expect(mocks.updateProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
      path: { providerId: providerSettingsFixture().id },
      body: { connection: { requestsPerMinute: 600 } },
    })));
    expect(await screen.findByTestId('root-admin-provider-dialog-edit')).toBeInTheDocument();
  });

  it('keeps Save off for a rate outside the range the API holds it to', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-provider-BALLDONTLIE'));
    await userEvent.click(await screen.findByTestId('root-admin-provider-dialog-edit'));
    const rate = screen.getByTestId('root-admin-provider-dialog-rate-input');
    await userEvent.clear(rate);
    await userEvent.type(rate, '0');

    expect(await screen.findByText('Enter a whole number from 2 to 1000')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-provider-dialog-save')).toBeDisabled();
    expect(mocks.updateProviderSettings).not.toHaveBeenCalled();
  });

  it('shows a refused save, such as webhooks switched on without their secret, in the form, which stays open', async () => {
    seed({ providers: [provider({ webhooksEnabled: false, settings: providerSettingsFixture({ webhooksEnabled: false, webhookSecretSet: false }) })] });
    mocks.updateProviderSettings.mockResolvedValue({
      error: { error: { code: 'PROVIDER_WEBHOOK_SECRET_MISSING', kind: 'CONFLICT', message: 'BALLDONTLIE\'s webhook signing secret is not set in this environment.' } },
      response: { status: 422 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-provider-BALLDONTLIE'));
    expect(await screen.findByTestId('root-admin-provider-dialog-webhooks')).toHaveTextContent('Off');
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-edit'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-provider-dialog-webhooks-input'), 'on');
    await userEvent.click(screen.getByTestId('root-admin-provider-dialog-save'));

    expect(await screen.findByText('Save failed')).toBeInTheDocument();
    expect(mocks.updateProviderSettings).toHaveBeenCalledWith(expect.objectContaining({ body: { webhooksEnabled: true } }));
    expect(screen.getByTestId('root-admin-provider-dialog-webhooks-input')).toBeInTheDocument();
  });

  it('says when webhooks are switched on but their secret is not set, and shows a provider with no sync run in the hour as No runs', async () => {
    seed({ providers: [provider({ status: null, errorRate: null, webhooksEnabled: false, settings: providerSettingsFixture({ webhookSecretSet: false }) })] });
    renderPage();

    const row = within(await screen.findByTestId('root-admin-provider-BALLDONTLIE'));
    expect(row.getAllByText('No runs').length).toBe(2);
    await userEvent.click(screen.getByTestId('root-admin-provider-BALLDONTLIE'));
    expect(await screen.findByTestId('root-admin-provider-dialog-webhooks')).toHaveTextContent('Off: switched on, but its signing secret is not set');
  });

  it('lists each provider league with its sport, switch and lengths, and Edit saves only what changed', async () => {
    seed();
    mocks.updateProviderLeague.mockResolvedValue({ data: { league: providerSettingsFixture().leagues[1] } });
    renderPage();

    const mlb = within(await screen.findByTestId('root-admin-provider-league-mlb'));
    expect(mlb.getByText('MLB')).toBeInTheDocument();
    expect(mlb.getByText('180')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('root-admin-provider-league-mlb'));
    expect(await screen.findByTestId('root-admin-provider-league-dialog-typical')).toHaveTextContent('180 minutes');
    await userEvent.click(screen.getByTestId('root-admin-provider-league-dialog-edit'));
    const typical = screen.getByTestId('root-admin-provider-league-dialog-typical-input');
    await userEvent.clear(typical);
    await userEvent.type(typical, '200');
    await userEvent.click(screen.getByTestId('root-admin-provider-league-dialog-save'));

    await waitFor(() => expect(mocks.updateProviderLeague).toHaveBeenCalledWith(expect.objectContaining({
      path: { providerId: providerSettingsFixture().id, providerLeagueId: '00000000-0000-4000-8000-0000000000c2' },
      body: { typicalGameMinutes: 200 },
    })));
  });

  it('shows a switched-off provider league as Off and a switched-on one as On', async () => {
    const settings = providerSettingsFixture();
    seed({ providers: [provider({ settings: { ...settings, leagues: settings.leagues.map((league) => (league.code === 'mlb' ? { ...league, isEnabled: false } : league)) } })] });
    renderPage();

    expect(within(await screen.findByTestId('root-admin-provider-league-mlb')).getByText('Off')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-provider-league-nba')).getByText('On')).toBeInTheDocument();
  });

  it('keeps a league\'s Save off for a length outside the range the API sends', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-provider-league-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-provider-league-dialog-edit'));
    const typical = screen.getByTestId('root-admin-provider-league-dialog-typical-input');
    await userEvent.clear(typical);
    await userEvent.type(typical, '700');

    expect(await screen.findByText('Enter a whole number from 5 to 600')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-provider-league-dialog-save')).toBeDisabled();
  });

  it('checks only for a whole number while the API has sent no ranges', async () => {
    seed();
    mocks.listProviders.mockResolvedValue({ data: { providers: [provider()], healthyProviderCount: 1 } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-provider-league-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-provider-league-dialog-edit'));
    const typical = screen.getByTestId('root-admin-provider-league-dialog-typical-input');
    await userEvent.clear(typical);
    await userEvent.type(typical, '2.5');

    expect(await screen.findByText('Enter a whole number')).toBeInTheDocument();
  });

  it('shows a row per sync with how often it runs in season and off season and which events it covers, Field and Rosters always running and a switched-off sync as Off', async () => {
    seed({ schedule: EVENTS_OFF });
    renderPage();

    const rows = await screen.findAllByTestId(/^root-admin-sync-schedule-(EVENTS|FIELD|SCORES|ROSTER|BOX_SCORES)$/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'root-admin-sync-schedule-EVENTS',
      'root-admin-sync-schedule-FIELD',
      'root-admin-sync-schedule-SCORES',
      'root-admin-sync-schedule-ROSTER',
      'root-admin-sync-schedule-BOX_SCORES',
    ]);
    const boxScores = within(screen.getByTestId('root-admin-sync-schedule-BOX_SCORES'));
    expect(boxScores.getByText('Box scores')).toBeInTheDocument();
    expect(boxScores.getAllByText('5 min')).toHaveLength(2);
    expect(boxScores.getByText('Events with a game a player-pick contest covers, in play, or final until it settles and its stat correction window ends')).toBeInTheDocument();
    const rosters = within(screen.getByTestId('root-admin-sync-schedule-ROSTER'));
    expect(rosters.getByText('Rosters')).toBeInTheDocument();
    expect(rosters.getAllByText('24 h')).toHaveLength(2);
    const field = within(screen.getByTestId('root-admin-sync-schedule-FIELD'));
    expect(field.getByText('Field')).toBeInTheDocument();
    expect(field.getByText('6 h')).toBeInTheDocument();
    expect(field.getByText('24 h')).toBeInTheDocument();
    expect(field.getByText("The events of each league's next slot")).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-sync-schedule-SCORES')).getAllByText('5 min')).toHaveLength(2);
    expect(within(screen.getByTestId('root-admin-sync-schedule-SCORES')).getByText('Events in progress; webhooks arrive between runs')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-sync-schedule-EVENTS')).getAllByText('Off')).toHaveLength(2);
    expect(screen.getByRole('columnheader', { name: /In season/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Off season/ })).toBeInTheDocument();
    expect(screen.queryByText('Health check')).not.toBeInTheDocument();
  });

  it('says how many days before a Season starts its leagues go in season, and Season lead saves only the new lead', async () => {
    seed();
    mocks.updateIngestionSchedule.mockResolvedValue({ data: { ...SCHEDULE_READ, seasonLeadDays: 21 } });
    renderPage();

    expect(await screen.findByTestId('root-admin-season-lead')).toHaveTextContent('Leagues go in season 14 days before a Season starts.');
    await userEvent.click(screen.getByTestId('root-admin-season-lead-open'));
    expect(await screen.findByTestId('root-admin-season-lead-dialog-lead')).toHaveTextContent('14 days before a Season starts');
    await userEvent.click(screen.getByTestId('root-admin-season-lead-dialog-edit'));
    const days = screen.getByTestId('root-admin-season-lead-dialog-days');
    await userEvent.clear(days);
    await userEvent.type(days, '21');
    await userEvent.click(screen.getByTestId('root-admin-season-lead-dialog-save'));

    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenCalledWith(expect.objectContaining({ body: { seasonLeadDays: 21 } })));
  });

  it('says how long before a Season ends Findings asks for the next Season, and Next-Season lead saves only the new lead', async () => {
    seed();
    mocks.updateIngestionSchedule.mockResolvedValue({ data: { ...SCHEDULE_READ, nextSeasonLeadDays: 90 } });
    renderPage();

    expect(await screen.findByTestId('root-admin-next-season-lead')).toHaveTextContent("Findings asks for a league's next Season 60 days before its Season ends.");
    await userEvent.click(screen.getByTestId('root-admin-next-season-lead-open'));
    expect(await screen.findByTestId('root-admin-next-season-lead-dialog-lead')).toHaveTextContent('60 days before a Season ends');
    await userEvent.click(screen.getByTestId('root-admin-next-season-lead-dialog-edit'));
    const days = screen.getByTestId('root-admin-next-season-lead-dialog-days');
    await userEvent.clear(days);
    await userEvent.type(days, '90');
    await userEvent.click(screen.getByTestId('root-admin-next-season-lead-dialog-save'));

    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenCalledWith(expect.objectContaining({ body: { nextSeasonLeadDays: 90 } })));
  });

  it('keeps Season lead\'s Save off for a lead that is not a whole number of 0 or more', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-season-lead-open'));
    await userEvent.click(await screen.findByTestId('root-admin-season-lead-dialog-edit'));
    const days = screen.getByTestId('root-admin-season-lead-dialog-days');
    await userEvent.clear(days);
    await userEvent.type(days, '-1');
    await waitFor(() => expect(screen.getByTestId('root-admin-season-lead-dialog-save')).toBeDisabled());
    expect(mocks.updateIngestionSchedule).not.toHaveBeenCalled();
  });

  it('shows a Season lead the API refuses in the form, which stays open, and Cancel goes back to the view unsaved', async () => {
    seed();
    mocks.updateIngestionSchedule.mockResolvedValue({ error: { error: { code: 'VALIDATION_ERROR', kind: 'INVALID_REQUEST', message: 'Too many days' } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-season-lead-open'));
    await userEvent.click(await screen.findByTestId('root-admin-season-lead-dialog-edit'));
    const days = screen.getByTestId('root-admin-season-lead-dialog-days');
    await userEvent.clear(days);
    await userEvent.type(days, '61');
    await userEvent.click(screen.getByTestId('root-admin-season-lead-dialog-save'));

    expect(await screen.findByText('Save failed')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-season-lead-dialog-days')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByTestId('root-admin-season-lead-dialog-lead')).toHaveTextContent('14 days before a Season starts');
  });

  it('closes the Season lead on Escape', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-season-lead-open'));
    expect(await screen.findByTestId('root-admin-season-lead-dialog-lead')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-season-lead-dialog-lead')).not.toBeInTheDocument());
  });

  it('opens a sync in view with who last changed the schedule, then Edit saves only that sync\'s two intervals and comes back to the view', async () => {
    seed();
    mocks.updateIngestionSchedule.mockResolvedValue({ data: { ...SCHEDULE_READ, EVENTS: { enabled: true, intervals: { IN_SEASON: minutes(120), OFFSEASON: minutes(1440) }, runs: true, switchable: true } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-EVENTS'));
    expect(await screen.findByTestId('root-admin-sync-schedule-dialog-last-changed')).toHaveTextContent('by Derek');
    expect(screen.getByTestId('root-admin-sync-schedule-dialog-every-IN_SEASON')).toHaveTextContent('6 h');
    expect(screen.getByTestId('root-admin-sync-schedule-dialog-every-OFFSEASON')).toHaveTextContent('24 h');

    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-edit'));
    const interval = screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON');
    await userEvent.clear(interval);
    await userEvent.type(interval, '120');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-save'));

    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenCalledWith(expect.objectContaining({
      body: { EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 120 }, { intervalMinutes: 1440 }) } },
    })));
    expect(await screen.findByTestId('root-admin-sync-schedule-dialog-edit')).toBeInTheDocument();
  });

  it('switches a sync that is off back on, saving its switch with its intervals, while Field has no switch', async () => {
    seed({ schedule: EVENTS_OFF });
    mocks.updateIngestionSchedule.mockResolvedValue({ data: SCHEDULE_READ });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-EVENTS'));
    expect(await screen.findByTestId('root-admin-sync-schedule-dialog-every-IN_SEASON')).toHaveTextContent('Off');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-edit'));
    const enabled = screen.getByTestId('root-admin-sync-schedule-dialog-enabled');
    expect(enabled).not.toBeChecked();
    await userEvent.click(enabled);
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-save'));
    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenCalledWith(expect.objectContaining({
      body: { EVENTS: { enabled: true, intervals: HOURLY } },
    })));
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));

    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-FIELD'));
    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-dialog-edit'));
    expect(screen.queryByTestId('root-admin-sync-schedule-dialog-enabled')).not.toBeInTheDocument();
  });

  it('shows no switch for a sync the API says has none, whichever sync it is, and saves it without one', async () => {
    seed({ schedule: { ...SCHEDULE_READ, SCORES: { intervals: LIVE_READ, runs: true, switchable: false } } });
    mocks.updateIngestionSchedule.mockResolvedValue({ data: SCHEDULE_READ });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-SCORES'));
    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-dialog-edit'));
    expect(screen.queryByTestId('root-admin-sync-schedule-dialog-enabled')).not.toBeInTheDocument();
    await userEvent.clear(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'));
    await userEvent.type(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'), '60');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-save'));

    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenCalledWith(expect.objectContaining({
      body: { SCORES: { intervals: seasonal({ intervalSeconds: 60 }, { intervalSeconds: 300 }) } },
    })));
  });

  it('saves the live score intervals in seconds and Field\'s in minutes, each Season state its own', async () => {
    seed();
    mocks.updateIngestionSchedule.mockResolvedValue({ data: SCHEDULE_READ });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-SCORES'));
    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-dialog-edit'));
    expect(screen.getByText('In season, every seconds')).toBeInTheDocument();
    await userEvent.clear(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'));
    await userEvent.type(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'), '60');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-save'));
    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenLastCalledWith(expect.objectContaining({
      body: { SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 60 }, { intervalSeconds: 300 }) } },
    })));
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));

    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-FIELD'));
    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-dialog-edit'));
    expect(screen.getByText('Off season, every minutes')).toBeInTheDocument();
    await userEvent.clear(screen.getByTestId('root-admin-sync-schedule-dialog-interval-OFFSEASON'));
    await userEvent.type(screen.getByTestId('root-admin-sync-schedule-dialog-interval-OFFSEASON'), '720');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-save'));
    await waitFor(() => expect(mocks.updateIngestionSchedule).toHaveBeenLastCalledWith(expect.objectContaining({
      body: { FIELD: { intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 720 }) } },
    })));
  });

  it('refuses an interval in either Season state that is not a whole number of at least 1, keeping Save off', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-FIELD'));
    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-dialog-edit'));
    for (const state of ['IN_SEASON', 'OFFSEASON']) {
      const interval = screen.getByTestId(`root-admin-sync-schedule-dialog-interval-${state}`);
      for (const bad of ['0', '1.5', 'abc']) {
        await userEvent.clear(interval);
        await userEvent.type(interval, bad);
        expect(await screen.findByText('Enter a whole number, 1 or more')).toBeInTheDocument();
        expect(screen.getByTestId('root-admin-sync-schedule-dialog-save')).toBeDisabled();
      }
      await userEvent.clear(interval);
      await userEvent.type(interval, '30');
    }
    expect(mocks.updateIngestionSchedule).not.toHaveBeenCalled();
  });

  it('Cancel in the form goes back to the view unsaved, and a schedule on its defaults says it was never changed', async () => {
    seed({ group: scheduleGroup(SCHEDULE, false) });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-SCORES'));
    expect(await screen.findByTestId('root-admin-sync-schedule-dialog-last-changed')).toHaveTextContent('Never: on the defaults');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-edit'));
    await userEvent.clear(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'));
    await userEvent.type(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'), '9');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByTestId('root-admin-sync-schedule-dialog-every-IN_SEASON')).toHaveTextContent('5 min');
    expect(mocks.updateIngestionSchedule).not.toHaveBeenCalled();
  });

  it('names an admin who is no longer known as an unknown admin, and Escape closes the sync', async () => {
    seed({ group: { ...scheduleGroup(), updatedBy: null } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-EVENTS'));
    expect(await screen.findByTestId('root-admin-sync-schedule-dialog-last-changed')).toHaveTextContent('by an unknown admin');

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-sync-schedule-dialog-last-changed')).not.toBeInTheDocument());
  });

  it('shows a refused save in the form, which stays open', async () => {
    seed();
    mocks.updateIngestionSchedule.mockResolvedValue({ error: { error: { code: 'VALIDATION_ERROR', kind: 'INVALID_REQUEST', message: 'Interval too long' } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-EVENTS'));
    await userEvent.click(await screen.findByTestId('root-admin-sync-schedule-dialog-edit'));
    await userEvent.clear(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'));
    await userEvent.type(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON'), '10');
    await userEvent.click(screen.getByTestId('root-admin-sync-schedule-dialog-save'));

    expect(await screen.findByText('Save failed')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sync-schedule-dialog-interval-IN_SEASON')).toBeInTheDocument();
  });

  it('says so when the providers cannot be checked or the schedule cannot be read', async () => {
    mocks.listProviders.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    mocks.getSettingsGroup.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    mocks.getIngestionSchedule.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-providers-state-error')).toBeInTheDocument();
    expect(await screen.findByTestId('root-admin-sync-schedules-state-error')).toBeInTheDocument();
  });
});
