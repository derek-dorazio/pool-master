import { ManageShellNavigation } from '@/test/manage-shell';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { displayString } from '@poolmaster/contract/display-strings';
import { sportLeagueListReads } from '@/features/contest-types/use-sport-leagues-query';
import { Toaster } from '@/features/shared/ui';
import { countProviderSyncFindingsQueryKey, getSportLeagueSettingsQueryKey, listPlatformTierProfilesQueryKey, listSportLeagueOverviewsQueryKey, type SportLeagueOverviewDto, type SportLeagueSettingsDto } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminSportsPage } from './root-admin-sports-page';
import { sportsCountLine } from './sport-league-overview-text';
import { pricingProfilesFixture, providerSummaryFixture, sportLeagueFixture, SPORTS_FIXTURE } from './sport-test-fixtures';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';

// /manage/sports, the root admin's landing page (#1848): every sport league in one grid.

const {
  getProviderSyncRunMock,
  getSportLeagueSettingsMock,
  listPricingProfilesMock,
  listPlatformScoringProfilesMock,
  listPlatformRatingProfilesMock,
  listProvidersMock,
  listSportLeagueOverviewsMock,
  listPlatformTierProfilesMock,
  mockLogger,
  updateSportLeagueMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return {
    getProviderSyncRunMock: vi.fn(),
    getSportLeagueSettingsMock: vi.fn(),
    listPricingProfilesMock: vi.fn(),
    listPlatformScoringProfilesMock: vi.fn(),
    listPlatformRatingProfilesMock: vi.fn(),
    listProvidersMock: vi.fn(),
    listSportLeagueOverviewsMock: vi.fn(),
    listPlatformTierProfilesMock: vi.fn(),
    mockLogger: logger,
    updateSportLeagueMock: vi.fn(),
  };
});

bindApiMocks({
  getProviderSyncRun: getProviderSyncRunMock,
  getSportLeagueSettings: getSportLeagueSettingsMock,
  listPricingProfiles: listPricingProfilesMock,
  listPlatformScoringProfiles: listPlatformScoringProfilesMock,
  listPlatformRatingProfiles: listPlatformRatingProfilesMock,
  listProviders: listProvidersMock,
  listSportLeagueOverviews: listSportLeagueOverviewsMock,
  listPlatformTierProfiles: listPlatformTierProfilesMock,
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
    providerCode: 'BALLDONTLIE',
    providerName: 'BALLDONTLIE',
    syncProviders: [{ kind: 'EVENTS', providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE' }],
    hasOneSyncProvider: true,
    isActive: true,
    syncHealth: 'OK',
    issues: [],
    season: { start: '2027-03-25T17:00:00.000Z', end: '2027-11-01T23:00:00.000Z' },
    nextEventStartsAt: '2027-03-25T17:00:00.000Z',
    nextEventStartsAtPrecision: 'DATE_TIME',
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
      nextEventStartsAtPrecision: null,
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
    overview({ id: 'pwhl', sport: 'HOCKEY', name: 'PWHL', providerCode: null, providerName: null, syncProviders: [], hasOneSyncProvider: false, isActive: false, syncHealth: 'OFF', season: null, nextEventStartsAt: null, nextEventStartsAtPrecision: null, eventCount: 0 }),
  ];
}


function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderPage(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  listProvidersMock.mockResolvedValue({ data: { providers: [providerSummaryFixture()] } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/manage/sports']}>
        <ManageShellNavigation />
        <Routes>
          <Route element={<RootAdminSportsPage />} path="/manage/sports" />
          <Route element={<LocationProbe />} path="/manage/sports/:sport/*" />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const SETTINGS = 'root-admin-sport-league-settings';
const MLB = sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB' });
const field = (key: string) => screen.findByTestId(`${SETTINGS}-${key}`);
const save = () => userEvent.click(screen.getByTestId(`${SETTINGS}-save`));

/** Opens MLB's settings from its ⚙, as the API answers them, or with the read broken for null. */
async function openSettings(settings: SportLeagueSettingsDto | null = MLB, queryClient?: QueryClient) {
  listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
  getSportLeagueSettingsMock.mockResolvedValue(settings === null
    ? { error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Broken.' } } }
    : { data: { sportLeague: settings } });
  listPlatformTierProfilesMock.mockResolvedValue({ data: { platformTierProfiles: [{ id: PLATFORM_TIER_PROFILE_ID, code: 'SEEDS_2_4_REST', name: 'Baseball seeds' }, { id: OTHER_PLATFORM_TIER_PROFILE_ID, name: '6 tiers of 5' }] } });
  listPricingProfilesMock.mockResolvedValue({ data: { pricingProfiles: pricingProfilesFixture() } });
  listPlatformScoringProfilesMock.mockResolvedValue({
    data: { platformScoringProfiles: [{ id: BOX_SCORE_ID, code: 'BOX_SCORE', description: 'Bases, runs, RBIs, walks and steals.', weights: [{ stat: 'RUNS', points: 1, perUnits: 1 }], sportLeagueCount: 1 }] },
  });
  listPlatformRatingProfilesMock.mockResolvedValue({
    data: { platformRatingProfiles: [{ id: STANDARD_RATING_ID, code: 'STANDARD', description: 'The latest four games.', gamesCounted: 4, lowestDropped: 1, baselineFillPercent: 100, sportLeagueCount: 0 }] },
  });
  renderPage(queryClient);
  await userEvent.click(await screen.findByTestId('root-admin-sports-settings-mlb'));
  return screen.findByTestId(`${SETTINGS}-dialog`);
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
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    renderPage();
    await screen.findByTestId('root-admin-sports-row-mlb');

    expect(rowNames()).toEqual(['MLB', 'NBA', "NCAA Men's Basketball"]);
    const sportCells = within(screen.getByTestId('root-admin-sports-table')).getAllByRole('row').slice(1)
      .map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(sportCells).toEqual(['Baseball', 'Basketball', '']);
  });

  it('heads the page Sports with its two tabs, Sport leagues marked and Profiles beside it', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Sports' })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-tab-leagues')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('root-admin-sports-tab-profiles')).toHaveAttribute('href', '/manage/sports/profiles');
    expect(screen.getByTestId('root-admin-sports-tab-profiles')).not.toHaveAttribute('aria-current');
  });

  it('shows the count line of sports and sport leagues on, and each league\'s provider', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    renderPage();

    expect(await screen.findByTestId('root-admin-sports-counts')).toHaveTextContent('3 sports · 3 sport leagues on');
    expect(within(await screen.findByTestId('root-admin-sports-row-mlb')).getByText('BALLDONTLIE')).toBeInTheDocument();
  });

  it('starts filtered to On, hiding an Off sport league until Off is ticked, and says so above the grid', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    renderPage();
    await screen.findByTestId('root-admin-sports-row-mlb');

    expect(screen.queryByTestId('root-admin-sports-row-pwhl')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-filter-summary')).toHaveTextContent('Status');

    await userEvent.click(screen.getByTestId('root-admin-sports-filter-summary-clear-all'));
    expect(await screen.findByTestId('root-admin-sports-row-pwhl')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-sports-row-pwhl')).getByText('No provider')).toBeInTheDocument();
  });

  it('shows a chip per issue type with its count, and nothing for a league with none', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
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
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-sports-issue-nba-RELEASE-popover'));

    const item = await screen.findByTestId('root-admin-sports-issue-event-evt-cup');
    expect(item).toHaveTextContent('NBA Cup 2027');
    expect(item).toHaveTextContent('Every participant in a tier, Prices made failed');
    expect(item).toHaveAttribute('href', '/manage/sports/basketball/events/evt-cup');
  });

  it('shows only the Sync and Release chips the read gives, with no Overdue chip, since an overdue Game is a finding', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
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
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    getProviderSyncRunMock.mockResolvedValue({
      data: {
        id: 'run-field', providerId: '6f1e9a52-0000-4000-8000-000000000001', sport: 'BASKETBALL', eventId: null, status: 'FAILED',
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
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews(), sportCount: 3, activeSportLeagueCount: 3 } });
    renderPage();

    await userEvent.click(within(await screen.findByTestId('root-admin-sports-row-mlb')).getByText('BALLDONTLIE'));

    expect(await screen.findByTestId('location')).toHaveTextContent('/manage/sports/baseball/leagues/mlb');
  });

  it('opens a sport league\'s settings from its ⚙ without leaving the grid, on its own values with Save off, and closes back to the grid', async () => {
    const dialog = await openSettings(sportLeagueFixture({ id: 'mlb', sport: 'BASEBALL', name: 'MLB', platformScoringProfileId: BOX_SCORE_ID }));

    expect(dialog).toHaveTextContent('MLB settings');
    expect(await field('isActive')).toBeChecked();
    expect(await field('autoReleaseDaysBeforeStart')).toHaveValue('7');
    expect(await field('platformTierProfileId')).toHaveDisplayValue('Playoff seeds: 1-2, 3-4, 5+');
    expect(await field('pricingProfile')).toHaveValue('STANDARD');
    expect(await field('platformScoringProfileId')).toHaveDisplayValue('Box Score');
    expect(await field('platformRatingProfileId')).toHaveDisplayValue('None');
    expect(screen.getByTestId(`${SETTINGS}-save`)).toBeDisabled();
    expect(screen.queryByTestId('location')).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId(`${SETTINGS}-dialog`)).not.toBeInTheDocument());
  });

  it('saves only the settings changed, a blank automatic release as null, says so, and reads the league lists, the tier profiles\' use and the findings again', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const readAgain = vi.spyOn(queryClient, 'invalidateQueries');
    await openSettings(MLB, queryClient);
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: MLB } });

    await userEvent.selectOptions(await field('platformTierProfileId'), '6 tiers of 5');
    await userEvent.clear(await field('autoReleaseDaysBeforeStart'));
    await save();

    await waitFor(() => expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { sportLeagueId: 'mlb' },
      body: { autoReleaseDaysBeforeStart: null, platformTierProfileId: OTHER_PLATFORM_TIER_PROFILE_ID },
    })));
    await waitFor(() => expect(screen.queryByTestId(`${SETTINGS}-dialog`)).not.toBeInTheDocument());
    expect(await screen.findByText('Saved MLB\'s settings')).toBeInTheDocument();
    expect(readAgain.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(expect.arrayContaining([
      ...sportLeagueListReads(),
      getSportLeagueSettingsQueryKey({ path: { sportLeagueId: 'mlb' } }),
      listSportLeagueOverviewsQueryKey(),
      listPlatformTierProfilesQueryKey(),
      countProviderSyncFindingsQueryKey(),
    ]));
  });

  it.each([
    ['clears the scoring profile with None', 'platformScoringProfileId', 'None', { platformScoringProfileId: null }],
    ['names a rating profile', 'platformRatingProfileId', 'Standard', { platformRatingProfileId: STANDARD_RATING_ID }],
    ['names another pricing profile', 'pricingProfile', 'STANDARD_BY_SEED', { pricingProfile: 'STANDARD_BY_SEED' }],
  ])('%s, sending that and nothing else', async (_does, key, option, body) => {
    await openSettings({ ...MLB, platformScoringProfileId: BOX_SCORE_ID });
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: MLB } });

    await userEvent.selectOptions(await field(key), option);
    await save();

    await waitFor(() => expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ body })));
  });

  it('opens with the league\'s own rating profile chosen, and leaves it alone when another setting is saved', async () => {
    await openSettings({ ...MLB, platformRatingProfileId: STANDARD_RATING_ID });
    updateSportLeagueMock.mockResolvedValue({ data: { sportLeague: MLB } });

    expect(await field('platformRatingProfileId')).toHaveDisplayValue('Standard');
    await userEvent.click(await field('isActive'));
    await save();

    await waitFor(() => expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ body: { isActive: false } })));
  });

  it('offers None for the scoring and rating profiles only, since every league has a tier and a pricing profile', async () => {
    await openSettings();

    const offersNone = async (key: string) => within(await field(key)).queryByRole('option', { name: 'None' }) !== null;
    expect(await offersNone('platformTierProfileId')).toBe(false);
    expect(await offersNone('pricingProfile')).toBe(false);
    expect(await offersNone('platformScoringProfileId')).toBe(true);
    expect(await offersNone('platformRatingProfileId')).toBe(true);
  });

  it('sends nothing for an automatic release outside the range the API sends, and says so under its field', async () => {
    await openSettings({ ...MLB, autoReleaseDaysRange: { min: 2, max: 20 } });

    const days = await field('autoReleaseDaysBeforeStart');
    await userEvent.clear(days);
    await userEvent.type(days, '25');
    await save();

    await waitFor(() => expect(days).toHaveAttribute('aria-invalid', 'true'));
    expect(days).toHaveAccessibleDescription(/20/);
    expect(updateSportLeagueMock).not.toHaveBeenCalled();
  });

  it.each([
    ['profiles that start with different sources', 'PROFILE_FIRST_SOURCES_DIFFER', { field: 'pricingProfile' }, 'pricingProfile', displayString('error.PROFILE_FIRST_SOURCES_DIFFER')],
    ['a tier profile that leaves a playoff tier short', 'PLATFORM_TIER_PROFILE_TIER_TOO_SMALL', { field: 'platformTierProfileId', tierNumber: 3, teamCount: 2, minTeamCount: 4 }, 'platformTierProfileId', 'Tier 3 would hold too few teams when the playoff field is full. Teams: 2. A playoff tier holds at least 4.'],
  ] as const)('says a refusal of %s under the field the API names, and not above the form', async (_what, code, details, key, words) => {
    await openSettings();
    updateSportLeagueMock.mockResolvedValue({ error: { error: { code, kind: 'CONFLICT', message: 'Refused.', details } } });

    await userEvent.selectOptions(await field('platformTierProfileId'), '6 tiers of 5');
    await save();

    await waitFor(async () => expect(await field(key)).toHaveAccessibleDescription(words));
    expect(screen.getByTestId(`${SETTINGS}-message`)).toBeEmptyDOMElement();
  });

  it.each([
    ['a league that would be on with no feed', 'SPORT_LEAGUE_NOT_SYNCED', undefined],
    ['a change a running Clutch Card stands in the way of', 'SPORT_LEAGUE_CLUTCH_CARD_RUNNING', { strandedClutchCards: [], strandedClutchCardTotal: 1 }],
  ] as const)('stays open and says why when the API refuses %s', async (_what, code, details) => {
    await openSettings({ ...MLB, isActive: false });
    updateSportLeagueMock.mockResolvedValue({ error: { error: { code, kind: 'CONFLICT', message: 'Refused.', ...(details !== undefined && { details }) } } });

    await userEvent.click(await field('isActive'));
    await save();

    await waitFor(() => expect(screen.getByTestId(`${SETTINGS}-message`)).toHaveTextContent(displayString(`error.${code}`)));
    expect(updateSportLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ body: { isActive: true } }));
    expect(await field('isActive')).toBeChecked();
  });

  it('opens and says so, with Try again, when the settings cannot be read', async () => {
    const dialog = await openSettings(null);

    expect(await within(dialog).findByText('We could not load these settings right now.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows the empty line when there are no sport leagues', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: [], sportCount: 0, activeSportLeagueCount: 0 } });
    renderPage();

    expect(await screen.findByText('No sport leagues yet.')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-sports-counts')).toHaveTextContent('0 sports · 0 sport leagues on');
  });

  it('says so when the sport leagues cannot be read', async () => {
    listSportLeagueOverviewsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Overview offline' } }, response: { status: 500 } });
    renderPage();

    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
  });
});

describe('sportsCountLine', () => {
  it('says the API\'s count of sports and of sport leagues on, one in the singular', () => {
    expect(sportsCountLine({ sportCount: 3, activeSportLeagueCount: 4 })).toBe('3 sports · 4 sport leagues on');
    expect(sportsCountLine({ sportCount: 1, activeSportLeagueCount: 1 })).toBe('1 sport · 1 sport league on');
  });
});
