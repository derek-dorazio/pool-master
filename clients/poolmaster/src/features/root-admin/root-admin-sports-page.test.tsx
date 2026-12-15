import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SportLeagueOverviewDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminSportsPage } from './root-admin-sports-page';
import { sportsCountLine } from './sport-league-overview-text';
import { platformPricingProfilesFixture, providerMappingFixture, providerSummaryFixture, sportLeagueFixture, STANDARD_PLATFORM_PRICING_PROFILE_ID, SPORTS_FIXTURE } from './sport-test-fixtures';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';

// /manage/sports, the root admin's landing page (#1848): every sport league in one grid.

const {
  getProviderSyncRunMock,
  getSportLeagueMock,
  listPlatformPricingProfilesMock,
  listPlatformScoringProfilesMock,
  listPlatformRatingProfilesMock,
  listProvidersMock,
  listSportLeagueOverviewsMock,
  listSyncableProviderLeaguesMock,
  listPlatformTierProfilesMock,
  mockLogger,
  queueProviderRemapMock,
  updateSportLeagueMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return {
    getProviderSyncRunMock: vi.fn(),
    getSportLeagueMock: vi.fn(),
    listPlatformPricingProfilesMock: vi.fn(),
    listPlatformScoringProfilesMock: vi.fn(),
    listPlatformRatingProfilesMock: vi.fn(),
    listProvidersMock: vi.fn(),
    listSportLeagueOverviewsMock: vi.fn(),
    listSyncableProviderLeaguesMock: vi.fn(),
    listPlatformTierProfilesMock: vi.fn(),
    mockLogger: logger,
    queueProviderRemapMock: vi.fn(),
    updateSportLeagueMock: vi.fn(),
  };
});

bindApiMocks({
  getProviderSyncRun: getProviderSyncRunMock,
  getSportLeague: getSportLeagueMock,
  listPlatformPricingProfiles: listPlatformPricingProfilesMock,
  listPlatformScoringProfiles: listPlatformScoringProfilesMock,
  listPlatformRatingProfiles: listPlatformRatingProfilesMock,
  listProviders: listProvidersMock,
  listSportLeagueOverviews: listSportLeagueOverviewsMock,
  listSyncableProviderLeagues: listSyncableProviderLeaguesMock,
  listPlatformTierProfiles: listPlatformTierProfilesMock,
  queueProviderRemap: queueProviderRemapMock,
  updateSportLeague: updateSportLeagueMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const PLATFORM_TIER_PROFILE_ID = '00000000-0000-4000-8000-0000000000a1';
const OTHER_PLATFORM_TIER_PROFILE_ID = '00000000-0000-4000-8000-0000000000a2';
const BOX_SCORE_ID = '00000000-0000-4000-8000-0000000000c4';
const STANDARD_RATING_ID = '00000000-0000-4000-8000-0000000000d1';

function overview(overrides: Partial<SportLeagueOverviewDto> = {}): SportLeagueOverviewDto {
  const sportRow = SPORTS_FIXTURE.find((row) => row.sport === (overrides.sport ?? 'BASEBALL'));
  return {
    id: 'mlb',
    sport: 'BASEBALL',
    sportUrlSegment: sportRow?.urlSegment ?? 'baseball',
    sportDisplayOrder: sportRow?.displayOrder ?? 2,
    name: 'MLB',
    providerId: 'balldontlie',
    providerName: 'BALLDONTLIE',
    isActive: true,
    syncHealth: 'OK',
    issues: [],
    season: { start: '2027-03-25T17:00:00.000Z', end: '2027-11-01T23:00:00.000Z' },
    nextEventStartsAt: '2027-03-25T17:00:00.000Z',
    issueCount: 0,
    eventCount: 3,
    ...overrides,
  };
}

/** Baseball's MLB, basketball's NBA with issues and the NCAA, and golf's PWHL-like league that is off. */
function overviews(): SportLeagueOverviewDto[] {
  return [
    overview(),
    overview({
      id: 'nba',
      sport: 'BASKETBALL',
      name: 'NBA',
      syncHealth: 'ERROR',
      nextEventStartsAt: null,
      eventCount: 2,
      issues: [
        {
          type: 'SYNC',
          count: 2,
          items: [
            { label: '429 rate limit', occurredAt: '2026-11-18T20:40:00.000Z', target: { type: 'SYNC_RUN', id: 'run-scores' }, syncKind: 'SCORES' },
            { label: 'timeout', occurredAt: '2026-11-18T18:02:00.000Z', target: { type: 'SYNC_RUN', id: 'run-field' }, syncKind: 'FIELD' },
          ],
        },
        {
          type: 'RELEASE',
          count: 1,
          items: [{
            name: 'NBA Cup 2027',
            weekName: null,
            occurredAt: '2026-11-18T19:00:00.000Z',
            target: { type: 'SPORT_EVENT', id: 'evt-cup' },
            failedChecks: ['TIERS_ASSIGNED', 'PRICES_ASSIGNED'],
          }],
        },
      ],
    }),
    overview({ id: 'ncaa', sport: 'BASKETBALL', name: "NCAA Men's Basketball", eventCount: 2 }),
    overview({ id: 'pwhl', sport: 'HOCKEY', name: 'PWHL', providerId: null, providerName: null, isActive: false, syncHealth: 'OFF', season: null, nextEventStartsAt: null, eventCount: 0 }),
  ];
}

const MLB_PROVIDER_LEAGUE = { providerLeagueId: '00000000-0000-4000-8000-0000000000c2', providerLeagueName: 'MLB', providerName: 'BALLDONTLIE', remapTarget: true };

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderPage() {
  listProvidersMock.mockResolvedValue({ data: { providers: [providerSummaryFixture()] } });
  // The API's list for a baseball league: BALLDONTLIE's MLB, the one provider league of its sport (#2064).
  listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [MLB_PROVIDER_LEAGUE] } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/sports']}>
        <Routes>
          <Route element={<RootAdminSportsPage />} path="/manage/sports" />
          <Route element={<LocationProbe />} path="/manage/sports/:sport/*" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function rowNames(): string[] {
  const table = screen.getByTestId('root-admin-sports-table');
  return within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[1].textContent);
}

describe('RootAdminSportsPage', () => {
  beforeEach(() => {
    listPlatformScoringProfilesMock.mockResolvedValue({ data: { platformScoringProfiles: [] } });
    listPlatformRatingProfilesMock.mockResolvedValue({ data: { platformRatingProfiles: [] } });
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('lists the sport leagues in the order read and names each sport on its first row only', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();
    await screen.findByTestId('root-admin-sports-row-mlb');

    expect(rowNames()).toEqual(['MLB', 'NBA', "NCAA Men's Basketball"]);
    const sportCells = within(screen.getByTestId('root-admin-sports-table')).getAllByRole('row').slice(1)
      .map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(sportCells).toEqual(['Baseball', 'Basketball', '']);
  });

  it('heads the page Sports with its two tabs, Sport leagues marked and Profiles beside it', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Sports' })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-tab-leagues')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('root-admin-sports-tab-profiles')).toHaveAttribute('href', '/manage/sports/profiles');
    expect(screen.getByTestId('root-admin-sports-tab-profiles')).not.toHaveAttribute('aria-current');
  });

  it('shows the count line of sports and sport leagues on, and each league\'s provider', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();

    expect(await screen.findByTestId('root-admin-sports-counts')).toHaveTextContent('3 sports · 3 of 4 sport leagues');
    expect(within(await screen.findByTestId('root-admin-sports-row-mlb')).getByText('BALLDONTLIE')).toBeInTheDocument();
  });

  it('starts filtered to On, hiding an Off sport league until Off is ticked, and says so above the grid', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();
    await screen.findByTestId('root-admin-sports-row-mlb');

    expect(screen.queryByTestId('root-admin-sports-row-pwhl')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-filter-summary')).toHaveTextContent('Status');

    await userEvent.click(screen.getByTestId('root-admin-sports-filter-summary-clear-all'));
    expect(await screen.findByTestId('root-admin-sports-row-pwhl')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-sports-row-pwhl')).getByText('No provider')).toBeInTheDocument();
  });

  it('shows a chip per issue type with its count, and nothing for a league with none', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();
    await screen.findByTestId('root-admin-sports-row-nba');

    expect(screen.getByTestId('root-admin-sports-issue-nba-SYNC')).toHaveTextContent('Sync 2');
    expect(screen.getByTestId('root-admin-sports-issue-nba-RELEASE')).toHaveTextContent('Release 1');
    expect(screen.queryByTestId('root-admin-sports-issue-mlb-SYNC')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-sports-row-nba')).getByText('ERROR')).toBeInTheDocument();
  });

  it('shows each league\'s Issues number as the API counts it, never adding up its chips, and sorts by that number', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [
      overview({ id: 'mlb', name: 'MLB', issueCount: 4, issues: [{ type: 'RELEASE', count: 9, items: [] }] }),
      overview({ id: 'nhl', sport: 'HOCKEY', name: 'NHL', issueCount: 0, issues: [] }),
      overview({ id: 'nba', sport: 'BASKETBALL', name: 'NBA', issueCount: 1, issues: [{ type: 'SYNC', count: 4, items: [] }] }),
    ] } });
    renderPage();
    await screen.findByTestId('root-admin-sports-row-mlb');

    expect(screen.getByTestId('sport-league-issue-count-mlb')).toHaveTextContent(/^4$/);
    expect(screen.getByTestId('sport-league-issue-count-nba')).toHaveTextContent(/^1$/);
    expect(screen.getByTestId('sport-league-issue-count-nhl')).toHaveTextContent(/^0$/);
    await userEvent.click(screen.getByTestId('data-grid-sort-issues'));
    expect(rowNames()).toEqual(['NHL', 'NBA', 'MLB']);
    await userEvent.click(screen.getByTestId('data-grid-sort-issues'));
    expect(rowNames()).toEqual(['MLB', 'NBA', 'NHL']);
  });

  it('lists a held release behind its chip with the failed checks, linking to its event', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-issue-nba-RELEASE-popover'));

    const item = await screen.findByTestId('root-admin-sports-issue-event-evt-cup');
    expect(item).toHaveTextContent('NBA Cup 2027');
    expect(item).toHaveTextContent('Every participant in a tier, Prices made failed');
    expect(item).toHaveAttribute('href', '/manage/sports/basketball/events/evt-cup');
  });

  it('shows only the Sync and Release chips the read gives, with no Overdue chip, since an overdue Game is a finding', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();

    expect(await screen.findByTestId('root-admin-sports-issue-nba-SYNC')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-issue-nba-RELEASE')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-sports-issue-nba-OVERDUE')).not.toBeInTheDocument();
    expect(screen.queryByText(/Overdue/)).not.toBeInTheDocument();
  });

  it('counts a league\'s open sync findings by severity behind its Findings chip, each linking to Findings filtered to them', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({
      data: { sportLeagues: [overview({ id: 'mlb', name: 'MLB', issues: [{ type: 'FINDINGS', count: 3, items: [{ severity: 'ERROR', count: 1 }, { severity: 'WARNING', count: 2 }] }] })] },
    });
    renderPage();

    expect(await screen.findByTestId('root-admin-sports-issue-mlb-FINDINGS')).toHaveTextContent('Findings 3');
    await userEvent.click(screen.getByTestId('root-admin-sports-issue-mlb-FINDINGS-popover'));

    const errors = await screen.findByTestId('root-admin-sports-issue-findings-ERROR');
    expect(errors).toHaveTextContent('Error');
    expect(errors).toHaveTextContent('1 open');
    expect(errors).toHaveAttribute('href', buildLeagueOpenFindingsPath('mlb', 'ERROR'));
    expect(screen.getByTestId('root-admin-sports-issue-findings-WARNING')).toHaveTextContent('2 open');
  });

  it('opens a failed sync\'s run from behind its chip, staying on the page, and closes it again', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getProviderSyncRunMock.mockResolvedValue({
      data: {
        id: 'run-field', providerId: 'balldontlie', sport: 'BASKETBALL', eventId: null, status: 'FAILED',
        startedAt: null, completedAt: null, createdAt: '2026-11-18T18:02:00.000Z', outcomeCode: null, errorMessage: 'provider unreachable', stats: {}, changedCount: null, errorCount: 1, details: null,
      },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-issue-nba-SYNC-popover'));
    expect(await screen.findByText('Field sync failed')).toBeInTheDocument();
    expect(screen.getByText('Live scores and results sync failed')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('root-admin-sports-issue-run-run-field'));

    expect(await screen.findByTestId('root-admin-sync-payload-modal')).toBeInTheDocument();
    expect(getProviderSyncRunMock).toHaveBeenCalledWith(expect.objectContaining({ path: { syncRunId: 'run-field' } }));
    expect(screen.queryByTestId('location')).not.toBeInTheDocument();

    await userEvent.click(within(screen.getByTestId('root-admin-sync-payload-modal')).getAllByRole('button', { name: /close/i })[0]);
    await waitFor(() => expect(screen.queryByTestId('root-admin-sync-payload-modal')).not.toBeInTheDocument());
  });

  it('opens a sport league\'s page from its row', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    renderPage();

    await userEvent.click(within(await screen.findByTestId('root-admin-sports-row-mlb')).getByText('BALLDONTLIE'));

    expect(await screen.findByTestId('location')).toHaveTextContent('/manage/sports/baseball/leagues/mlb');
  });

  it('opens a sport league\'s settings from its ⚙ without leaving the grid, showing them before Edit with its tier profile by the name seeded for its code, and closes back to the grid', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [{ id: PLATFORM_TIER_PROFILE_ID, code: 'SEEDS_2_4_REST', name: 'Baseball seeds' }, { id: OTHER_PLATFORM_TIER_PROFILE_ID, name: '6 tiers of 5' }] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));

    expect(await screen.findByText('MLB settings')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sport-league-settings-status')).toHaveTextContent('On');
    expect(await screen.findByTestId('root-admin-sport-league-settings-provider')).toHaveTextContent('BALLDONTLIE · PGA TOUR');
    expect(screen.getByTestId('root-admin-sport-league-settings-auto-release')).toHaveTextContent('7 days before start');
    expect(await screen.findByTestId('root-admin-sport-league-settings-tier-profile')).toHaveTextContent('Playoff seeds: 1-2, 3-4, 5+');
    expect(screen.queryByTestId('root-admin-sport-league-settings-status-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('location')).not.toBeInTheDocument();

    await userEvent.click(screen.getAllByRole('button', { name: /close/i })[0]);
    await waitFor(() => expect(screen.queryByText('MLB settings')).not.toBeInTheDocument());
  });

  it('saves only the settings changed on Edit, then shows them again', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    const mlb = sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: mlb } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [{ id: PLATFORM_TIER_PROFILE_ID, name: '4 tiers of 3' }, { id: OTHER_PLATFORM_TIER_PROFILE_ID, name: '6 tiers of 5' }] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: { ...mlb, platformTierProfileId: OTHER_PLATFORM_TIER_PROFILE_ID, autoReleaseDaysBeforeStart: null } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    await screen.findByRole('option', { name: '6 tiers of 5' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-tier-profile-input'), '6 tiers of 5');
    await userEvent.clear(screen.getByTestId('root-admin-sport-league-settings-auto-release-input'));
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    await waitFor(() => expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { sportLeagueId: 'mlb' },
      body: { autoReleaseDaysBeforeStart: null, platformTierProfileId: OTHER_PLATFORM_TIER_PROFILE_ID },
    })));
    expect(await screen.findByTestId('root-admin-sport-league-settings-edit')).toBeInTheDocument();
  });

  it('shows the league\'s scoring profile by its seeded name, and None clears it, sending null and nothing else', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    const mlb = sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', platformScoringProfileId: BOX_SCORE_ID });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: mlb } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    listPlatformScoringProfilesMock.mockResolvedValue({
      data: { platformScoringProfiles: [{ id: BOX_SCORE_ID, code: 'BOX_SCORE', description: 'Bases, runs, RBIs, walks and steals.', weights: [{ stat: 'RUNS', points: 1, perUnits: 1 }], sportLeagueCount: 1 }] },
    });
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: { ...mlb, platformScoringProfileId: null } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    expect(await screen.findByText('Box Score')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-edit'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-scoring-profile-input'), 'None');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    await waitFor(() => expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { sportLeagueId: 'mlb' },
      body: { platformScoringProfileId: null },
    })));
  });

  it('shows the league\'s rating profile as none, and picking one sends its id and nothing else', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    const mlb = sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB' });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: mlb } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    listPlatformRatingProfilesMock.mockResolvedValue({
      data: { platformRatingProfiles: [{ id: STANDARD_RATING_ID, code: 'STANDARD', description: 'The latest four games.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100, sportLeagueCount: 0 }] },
    });
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: { ...mlb, platformRatingProfileId: STANDARD_RATING_ID } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    expect(await screen.findByTestId('root-admin-sport-league-settings-rating-profile')).toHaveTextContent('None');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-edit'));
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-rating-profile-input'), 'Standard');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    await waitFor(() => expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { sportLeagueId: 'mlb' },
      body: { platformRatingProfileId: STANDARD_RATING_ID },
    })));
  });

  it('keeps Save off on a second Edit right after a save, so nothing unchanged is sent', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    const mlb = sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: mlb } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [{ id: PLATFORM_TIER_PROFILE_ID, name: '4 tiers of 3' }, { id: OTHER_PLATFORM_TIER_PROFILE_ID, name: '6 tiers of 5' }] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: { ...mlb, platformTierProfileId: OTHER_PLATFORM_TIER_PROFILE_ID } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    await screen.findByRole('option', { name: '6 tiers of 5' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-tier-profile-input'), '6 tiers of 5');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));

    expect(screen.getByTestId('root-admin-sport-league-settings-save')).toBeDisabled();
    expect(updateSportLeagueMock).toHaveBeenCalledTimes(1);
  });

  it('keeps Save off for an auto release outside the range the API sends, and Cancel goes back to the settings unsaved', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', platformPricingProfileId: STANDARD_PLATFORM_PRICING_PROFILE_ID, autoReleaseDaysRange: { min: 2, max: 20 } }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: [] } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    const days = screen.getByTestId('root-admin-sport-league-settings-auto-release-input');
    await userEvent.clear(days);
    await userEvent.type(days, '25');

    expect(await screen.findByText('Enter 2 to 20 days, or leave it empty for no automatic release')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sport-league-settings-save')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByTestId('root-admin-sport-league-settings-auto-release')).toHaveTextContent('7 days before start');
    expect(updateSportLeagueMock).not.toHaveBeenCalled();
  });

  it('keeps the form open with the server\'s reason when the settings are refused', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB' }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: [] } });
    updateSportLeagueMock.mockResolvedValue({
      error: { error: { code: 'PROVIDER_NOT_FOUND', message: 'BALLDONTLIE\'s mlb is switched off or not running.' } },
      response: { status: 422 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    await screen.findByRole('option', { name: 'BALLDONTLIE · MLB' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-provider-input'), 'BALLDONTLIE · MLB');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    expect(await screen.findByText('Provider not found.')).toBeInTheDocument();
    expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ body: { syncProviderLeagueId: '00000000-0000-4000-8000-0000000000c2' } }));
    expect(screen.getByTestId('root-admin-sport-league-settings-provider-input')).toBeInTheDocument();
  });

  it('shows a refusal of profiles that start with different sources under the pricing profile, not above the form', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    const mlb = sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: mlb } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [{ id: PLATFORM_TIER_PROFILE_ID, name: '4 tiers of 3' }, { id: OTHER_PLATFORM_TIER_PROFILE_ID, name: '6 tiers of 5' }] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    updateSportLeagueMock.mockResolvedValue({
      error: { error: { code: 'PROFILE_FIRST_SOURCES_DIFFER', message: 'Tier profile 6 tiers of 5 starts with SEED and pricing profile Standard starts with ODDS.' } },
      response: { status: 422 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    await screen.findByRole('option', { name: '6 tiers of 5' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-tier-profile-input'), '6 tiers of 5');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    expect(await screen.findByText('The tier profile and the pricing profile must start with the same order source.')).toBeInTheDocument();
    expect(screen.getAllByText('The tier profile and the pricing profile must start with the same order source.')).toHaveLength(1);
    expect(screen.getByTestId('root-admin-sport-league-settings-pricing-profile-input')).toBeInTheDocument();
  });

  it.each([
    [1, '1 open error in Findings'],
    [2, '2 open errors in Findings'],
  ])('shows a refused provider switch under Provider with the league\'s %i open error(s) and a link to them in Findings, rather than above the form', async (errorCount, title) => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [overview({ issues: [{ type: 'FINDINGS', count: errorCount + 1, items: [{ severity: 'ERROR', count: errorCount }, { severity: 'WARNING', count: 1 }] }] })] } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    updateSportLeagueMock.mockResolvedValue({
      error: { error: { code: 'PROVIDER_SWITCH_NOT_READY', message: 'MLB has 2 open ERROR finding(s); resolve or waive them before switching its provider.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    await screen.findByRole('option', { name: 'BALLDONTLIE · MLB' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-provider-input'), 'BALLDONTLIE · MLB');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    const notice = await screen.findByTestId('root-admin-sport-league-settings-switch-refused');
    expect(notice).toHaveTextContent(title);
    expect(notice).toHaveTextContent('Run re-mapping onto the new provider league and let it finish, then resolve or waive the league\'s open errors in Findings, before switching its provider.');
    expect(within(notice).getByTestId('root-admin-sport-league-settings-open-findings')).toHaveAttribute('href', buildLeagueOpenFindingsPath('mlb', 'ERROR'));
    expect(screen.getAllByText('Run re-mapping onto the new provider league and let it finish, then resolve or waive the league\'s open errors in Findings, before switching its provider.')).toHaveLength(1);
  });

  it('names the missing re-map as the reason a provider switch is refused when the league has no open error', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [overview({ issues: [] })] } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    updateSportLeagueMock.mockResolvedValue({
      error: { error: { code: 'PROVIDER_SWITCH_NOT_READY', message: 'MLB has no finished re-mapping onto provider league x; run re-mapping and let it finish before switching its provider.' } },
      response: { status: 409 },
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));
    await screen.findByRole('option', { name: 'BALLDONTLIE · MLB' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-sport-league-settings-provider-input'), 'BALLDONTLIE · MLB');
    await userEvent.click(screen.getByTestId('root-admin-sport-league-settings-save'));

    expect(await screen.findByTestId('root-admin-sport-league-settings-switch-refused')).toHaveTextContent('Run re-mapping onto the new provider league first');
  });

  it('queues a synced league\'s re-mapping onto the other provider league of its sport picked in its Actions, before a switch', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    queueProviderRemapMock.mockResolvedValue({ data: { job: { id: 'job-1' } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    const action = await screen.findByTestId('root-admin-sport-league-settings-action-remap');
    expect(within(action).getByRole('option', { name: 'BALLDONTLIE · MLB' })).toBeInTheDocument();
    expect(within(action).queryByRole('option', { name: 'BALLDONTLIE · PGA TOUR' })).not.toBeInTheDocument();
    await userEvent.selectOptions(within(action).getByTestId('root-admin-sport-league-settings-remap-target'), 'BALLDONTLIE · MLB');
    await userEvent.click(within(action).getByTestId('root-admin-sport-league-settings-remap-run'));

    await waitFor(() => expect(queueProviderRemapMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { sportLeagueId: 'mlb' },
      body: { syncProviderLeagueId: '00000000-0000-4000-8000-0000000000c2' },
    })));
    expect(await within(action).findByTestId('root-admin-sport-league-settings-remap-result')).toHaveTextContent('Re-mapping queued. What it cannot match shows in Findings.');
  });

  it('starts Run re-mapping with no provider league picked, so Run stays off until the admin picks one', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    const action = await screen.findByTestId('root-admin-sport-league-settings-action-remap');

    expect(within(action).getByTestId('root-admin-sport-league-settings-remap-target')).toHaveValue('');
    expect(within(action).getByTestId('root-admin-sport-league-settings-remap-run')).toBeDisabled();
    expect(queueProviderRemapMock).not.toHaveBeenCalled();
  });

  it('says beside Run why the API refused a re-mapping, inside the dialog', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    queueProviderRemapMock.mockResolvedValue({ error: { error: { code: 'PROVIDER_LEAGUE_NOT_FOUND', message: 'MLB is not mapped to that provider league.' } }, status: 404 });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    const action = await screen.findByTestId('root-admin-sport-league-settings-action-remap');
    await userEvent.selectOptions(within(action).getByTestId('root-admin-sport-league-settings-remap-target'), 'BALLDONTLIE · MLB');
    await userEvent.click(within(action).getByTestId('root-admin-sport-league-settings-remap-run'));

    expect(await within(action).findByRole('alert')).toBeInTheDocument();
    expect(within(action).getByTestId('root-admin-sport-league-settings-remap-result')).not.toHaveTextContent('Re-mapping queued');
  });

  it('offers no re-mapping when the API marks none of the sport\'s provider leagues as a re-map target, as for a league mapped to its own feed only', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: providerMappingFixture() }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    renderPage();
    listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [
      { ...MLB_PROVIDER_LEAGUE, remapTarget: false },
      { providerLeagueId: '00000000-0000-4000-8000-0000000000d1', providerLeagueName: 'College Baseball', providerName: 'BALLDONTLIE', remapTarget: false },
    ] } });

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    expect(await screen.findByText('MLB settings')).toBeInTheDocument();
    await waitFor(() => expect(listSyncableProviderLeaguesMock).toHaveBeenCalled());
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    expect(screen.queryByTestId('root-admin-sport-league-settings-action-remap')).not.toBeInTheDocument();
  });

  it('offers as providers exactly the provider leagues the API lists for the league, with no sport filter of its own', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB' }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    renderPage();
    listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [{ providerLeagueId: '00000000-0000-4000-8000-0000000000d1', providerLeagueName: 'Pro Baseball', providerName: 'Other Feed', remapTarget: false }] } });

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    await userEvent.click(await screen.findByTestId('root-admin-sport-league-settings-edit'));

    const input = screen.getByTestId('root-admin-sport-league-settings-provider-input');
    await within(input).findByRole('option', { name: 'Other Feed · Pro Baseball' });
    expect(within(input).getAllByRole('option').map((option) => option.textContent)).toEqual(['No provider', 'Other Feed · Pro Baseball']);
    expect(listSyncableProviderLeaguesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'mlb' } }));
  });

  it('offers no re-mapping for a league no provider syncs, which has nothing to re-map', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', selectedProviderMapping: null }) } });
    listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [] } });
    listPlatformPricingProfilesMock.mockResolvedValue({ data: { platformPricingProfiles: platformPricingProfilesFixture() } });
    renderPage();
    // The API marks no re-map target for an unsynced league.
    listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [{ ...MLB_PROVIDER_LEAGUE, remapTarget: false }] } });

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
    expect(await screen.findByText('MLB settings')).toBeInTheDocument();
    await waitFor(() => expect(listSyncableProviderLeaguesMock).toHaveBeenCalled());
    // Let the list's answer render before checking the action stayed away.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    expect(screen.queryByTestId('root-admin-sport-league-settings-action-remap')).not.toBeInTheDocument();
  });

  it('says so in the settings dialog when the sport league cannot be read', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews() } });
    getSportLeagueMock.mockResolvedValue({ error: { error: { code: 'SPORT_LEAGUE_NOT_FOUND', message: 'No such sport league.' } }, response: { status: 404 } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));

    expect(await screen.findByText('Sport league not found.')).toBeInTheDocument();
  });

  it('shows the empty line when there are no sport leagues', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [] } });
    renderPage();

    expect(await screen.findByText('No sport leagues yet.')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-counts')).toHaveTextContent('0 sports · 0 of 0 sport leagues');
  });

  it('says so when the sport leagues cannot be read', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Overview offline' } }, response: { status: 500 } });
    renderPage();

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
  });
});

describe('sportsCountLine', () => {
  it('counts distinct sports and the sport leagues on out of all of them', () => {
    expect(sportsCountLine(overviews())).toBe('3 sports · 3 of 4 sport leagues');
    expect(sportsCountLine([overview()])).toBe('1 sport · 1 of 1 sport league');
  });
});
