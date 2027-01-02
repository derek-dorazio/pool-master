import { ManageShellNavigation } from '@/test/manage-shell';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ActivityJobDto,
  ContestConfigTemplateDto,
  SportLeagueEventOverviewDto,
  SportLeagueOverviewDto,
  SportLeagueParticipantOverviewDto,
  SportLeaguePhaseDefinitionDto,
  SportLeagueSeasonDto,
  SportLeagueConferenceDto,
  SportLeaguePositionDto,
  SportLeagueSyncDto,
  SportLeagueSyncListResponse,
} from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { RULES_LIMITS, SCORING_BOUNDS } from '@/test/rules-bounds';
import { LeagueActivityTab } from './league-activity-tab';
import { LeagueContestTemplatesTab } from './league-contest-templates-tab';
import { LeagueEventsTab } from './league-events-tab';
import { LeaguePageLayout } from './league-page-layout';
import { LeagueParticipantsTab } from './league-participants-tab';
import { LeagueDefinitionsTab } from './league-definitions-tab';
import { LeagueSeasonTab } from './league-season-tab';
import { syncProvidersFixture, sportLeagueFixture, sportsQueryClient } from './sport-test-fixtures';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';
import { z } from 'zod';

// The root admin's League page (#1866): the header, the tab set, and each tab's grid and dialog.

const {
  getNextSportLeagueSeasonProposalMock,
  getSportLeagueStructureMock,
  listActivityMock,
  listContestConfigTemplatesMock,
  listProvidersMock,
  listSportLeagueEventOverviewsMock,
  listSportLeagueOverviewsMock,
  listSportLeagueParticipantOverviewsMock,
  listSportLeagueSeasonsMock,
  listSportLeaguePositionsMock,
  listSportLeagueConferencesMock,
  listSportLeaguesMock,
  listSportLeagueSyncsMock,
  mockLogger,
  syncLeagueEventsMock,
  updateContestConfigTemplateMock,
  updateParticipantMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return {
    getNextSportLeagueSeasonProposalMock: vi.fn(),
    getSportLeagueStructureMock: vi.fn(),
    listActivityMock: vi.fn(),
    listContestConfigTemplatesMock: vi.fn(),
    listProvidersMock: vi.fn(),
    listSportLeagueEventOverviewsMock: vi.fn(),
    listSportLeagueOverviewsMock: vi.fn(),
    listSportLeagueParticipantOverviewsMock: vi.fn(),
    listSportLeagueSeasonsMock: vi.fn(),
    listSportLeaguePositionsMock: vi.fn(),
    listSportLeagueConferencesMock: vi.fn(),
    listSportLeaguesMock: vi.fn(),
    listSportLeagueSyncsMock: vi.fn(),
    mockLogger: logger,
    syncLeagueEventsMock: vi.fn(),
    updateContestConfigTemplateMock: vi.fn(),
    updateParticipantMock: vi.fn(),
  };
});

bindApiMocks({
  getNextSportLeagueSeasonProposal: getNextSportLeagueSeasonProposalMock,
  getSportLeagueStructure: getSportLeagueStructureMock,
  listActivity: listActivityMock,
  listContestConfigTemplates: listContestConfigTemplatesMock,
  listProviders: listProvidersMock,
  listSportLeagueEventOverviews: listSportLeagueEventOverviewsMock,
  listSportLeagueOverviews: listSportLeagueOverviewsMock,
  listSportLeagueParticipantOverviews: listSportLeagueParticipantOverviewsMock,
  listSportLeagueSeasons: listSportLeagueSeasonsMock,
  listSportLeaguePositions: listSportLeaguePositionsMock,
  listSportLeagueConferences: listSportLeagueConferencesMock,
  listSportLeagues: listSportLeaguesMock,
  listSportLeagueSyncs: listSportLeagueSyncsMock,
  syncLeagueEvents: syncLeagueEventsMock,
  updateContestConfigTemplate: updateContestConfigTemplateMock,
  updateParticipant: updateParticipantMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const NBA = sportLeagueFixture({ id: 'nba', sport: 'BASKETBALL', name: 'NBA', syncProviders: syncProvidersFixture(), currentSeasonId: 's2027', timeZone: 'America/New_York' });
const SUMMER = sportLeagueFixture({ id: 'summer', sport: 'BASKETBALL', name: 'Summer League' });

function overview(overrides: Partial<SportLeagueOverviewDto>): SportLeagueOverviewDto {
  return {
    id: 'nba',
    sport: 'BASKETBALL',
    sportUrlSegment: 'basketball',
    sportDisplayOrder: 1,
    name: 'NBA',
    providerCode: 'BALLDONTLIE',
    providerName: 'BALLDONTLIE',
    syncProviders: [{ kind: 'EVENTS', providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE' }],
    hasOneSyncProvider: true,
    isActive: true,
    syncHealth: 'OK',
    issues: [],
    season: null,
    nextEventStartsAt: null,
    nextEventStartsAtPrecision: null,
    issueCount: 0,
    eventCount: 2,
    ...overrides,
  };
}

const OVERVIEWS = [
  overview({}),
  overview({ id: 'summer', name: 'Summer League', providerCode: null, providerName: null, syncProviders: [], hasOneSyncProvider: false, syncHealth: 'OFF' }),
];

function season(id: string, year: number, overrides: Partial<SportLeagueSeasonDto> = {}): SportLeagueSeasonDto {
  return {
    id, name: `${year - 1}-${String(year).slice(2)}`, championshipYear: year,
    startsAt: `${year - 1}-10-01T00:00:00.000Z`, endsAt: `${year}-06-30T00:00:00.000Z`,
    isCurrent: false, providerMappings: [], phases: [], slotsNeedingDates: 0, scheduleState: null, ...overrides,
  };
}

const SEASONS = [
  season('s2027', 2027, {
    isCurrent: true,
    providerMappings: [{ id: 'm1', providerId: '6f1e9a52-0000-4000-8000-000000000001', providerName: 'BALLDONTLIE', providerLeagueId: 'pl-nba', providerLeagueCode: 'nba', providerSeasonId: '2026' }],
    phases: [{
      id: 'p-reg', phase: 'REGULAR', isSynced: true, status: 'IN_PROGRESS', isOver: false, competitions: [{
        id: 'sc-reg', sportLeagueCompetitionId: 'c-reg', code: 'REGULAR', orderIndex: 1, status: 'IN_PROGRESS', championParticipantId: null, championName: null, slotsNeedingDates: 0,
        slots: [{
          id: 'slot-week-1', slotDefinitionId: 'def-week-1', key: 'WEEK_1', slotKind: 'WEEK', weekNumber: 1, name: null,
          startsAt: '2026-10-20T00:00:00.000Z', endsAt: '2026-10-26T00:00:00.000Z', status: 'SCHEDULED', statusSetAt: null, allowedStatusMoves: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED'],
          seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED', isTestData: false, label: null, window: null, sportEventId: null, placedByWindow: false, placedByConfirmedGames: false, windowRefusal: null, needsDates: false, bracketSeatCount: 0, event: null, openFindingCount: 0,
        }],
      }],
    }],
  }),
  season('s2026', 2026),
];

function sync(kind: SportLeagueSyncDto['kind']): SportLeagueSyncDto {
  return { kind, health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: kind === 'EVENTS' ? 'SYNC_NOW' : null, expectedGapMinutes: null, documentDownload: null, lastRun: null };
}

function event(overrides: Partial<SportLeagueEventOverviewDto>): SportLeagueEventOverviewDto {
  return {
    id: 'evt-1',
    name: 'NBA Cup 2027',
    weekName: null,
    sportLeagueSeasonId: 's2027',
    startDate: '2027-12-01T00:00:00.000Z',
    endDate: null,
    status: 'DRAFT',
    releaseMode: 'AUTO',
    releaseAt: '2027-11-24T00:00:00.000Z',
    releaseAtKind: 'PLANNED',
    lastReleaseCheck: null,
    fieldSize: null,
    issues: [],
    lastSyncedAt: null,
    ...overrides,
  };
}

function participant(overrides: Partial<SportLeagueParticipantOverviewDto>): SportLeagueParticipantOverviewDto {
  return {
    id: 'p-bos',
    name: 'Boston Celtics',
    participantType: 'TEAM',
    shortName: 'BOS',
    nationality: null,
    abbreviation: null,
    ranking: null,
    feedId: '2',
    lastInFeedAt: '2027-01-01T00:00:00.000Z',
    addedBy: 'FEED',
    correctionTakesNote: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    roster: null,
    ...overrides,
  };
}

function template(overrides: Partial<ContestConfigTemplateDto> = {}): ContestConfigTemplateDto {
  return {
    id: '00000000-0000-4000-8000-00000000c001',
    sportLeagueId: 'nba',
    tiebreaker: null,
    coverageMode: 'ALL_LISTED',
    slots: [],
    contestFormat: 'PREDICTION',
    contestType: 'BRACKET',
    templateKey: 'nba-bracket',
    name: 'Playoff bracket',
    description: 'Pick every series.',
    sortOrder: 1,
    isDefault: false,
    active: true,
    configuration: {} as ContestConfigTemplateDto['configuration'],
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    byeCountsAsWin: false,
    ...overrides,
  };
}

function job(overrides: Partial<ActivityJobDto>): ActivityJobDto {
  const at = new Date(Date.now() - 60_000).toISOString();
  return {
    id: '00000000-0000-4000-8000-00000000a001',
    type: 'SYNC_LEAGUE_EVENTS',
    kind: 'SYNC',
    status: 'SUCCEEDED',
    sportLeagueId: 'nba',
    sportEventId: null,
    sportLeague: { id: 'nba', name: 'NBA' },
    sportEvent: null,
    attempts: 1,
    runAt: at,
    createdAt: at,
    completedAt: at,
    itemCount: null,
    itemErrorCount: 0,
    lastError: null,
    trigger: 'SCHEDULE',
    startedBy: null,
    startedAt: at,
    durationSeconds: 8,
    changedCount: 3,
    errorType: null,
    result: null,
    syncRunIds: [],
    waitingUntil: null,
    canRetry: false,
    canClose: false,
    closedAt: null,
    ...overrides,
  };
}

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

const STRUCTURE_MAPPING = {
  providerId: '00000000-0000-4000-8000-00000000b001', providerName: 'BALLDONTLIE', providerLeagueCode: 'nba', providerLeagueName: 'NBA',
} as const;
const STRUCTURE_SLOT: Omit<SportLeaguePhaseDefinitionDto['competitions'][number]['slots'][number], 'id' | 'key' | 'slotKind'> = {
  weekNumber: null, name: null, awardsTrophy: false, squaresEligible: false, isNeutralSite: false, seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED',
  matchFormat: 'HEAD_TO_HEAD', canEndTied: false, periodUnit: 'QUARTER', periodCount: 4, providerMappings: [],
};
const STRUCTURE: SportLeaguePhaseDefinitionDto[] = [
  { id: '00000000-0000-4000-8000-00000000c001', phase: 'PRESEASON', isSynced: false, competitions: [{ id: '00000000-0000-4000-8000-00000000a101', code: 'PRESEASON', orderIndex: 1, conferenceId: null, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', slots: [] }] },
  {
    id: '00000000-0000-4000-8000-00000000c002', phase: 'REGULAR', isSynced: true, competitions: [{
      id: '00000000-0000-4000-8000-00000000a102', code: 'REGULAR', orderIndex: 1, conferenceId: null, eventGrouping: 'EVENT_PER_SLOT', fieldSource: 'FEED', slots: [{
        ...STRUCTURE_SLOT, id: '00000000-0000-4000-8000-00000000d001', key: 'WEEK_1', slotKind: 'WEEK', weekNumber: 1, squaresEligible: true,
        providerMappings: [{ ...STRUCTURE_MAPPING, id: '00000000-0000-4000-8000-00000000e001', matchType: 'CALENDAR_WEEK', providerValue: null, providerSeasonPlace: null }],
      }],
    }],
  },
  {
    id: '00000000-0000-4000-8000-00000000c003', phase: 'POSTSEASON', isSynced: true, competitions: [{
      id: '00000000-0000-4000-8000-00000000a103', code: 'PLAYOFFS', orderIndex: 1, conferenceId: null, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', slots: [
        { ...STRUCTURE_SLOT, id: '00000000-0000-4000-8000-00000000d002', key: 'SEMIFINAL', slotKind: 'SEMIFINAL', seriesFormat: 'BEST_OF', seriesGames: 7, isNeutralSite: true },
        {
          ...STRUCTURE_SLOT, id: '00000000-0000-4000-8000-00000000d003', key: 'FINAL', slotKind: 'FINAL', name: 'NBA Finals', awardsTrophy: true, seriesFormat: 'BEST_OF', seriesGames: 7,
          providerMappings: [{ ...STRUCTURE_MAPPING, id: '00000000-0000-4000-8000-00000000e002', matchType: 'SEASON_PLACE', providerValue: null, providerSeasonPlace: { seasonType: 'POSTSEASON', place: 5 } }],
        },
      ],
    }],
  },
];
const POSITION_CODE = { provider: 'BALLDONTLIE', providerLeagueCode: 'nfl', providerLeagueName: 'NFL' } as const;
const POSITIONS: SportLeaguePositionDto[] = [
  { id: '00000000-0000-4000-8000-00000000f001', code: 'QB', displayOrder: 1, isFieldEligible: true, providerCodes: [{ ...POSITION_CODE, providerCode: 'QB' }] },
  { id: '00000000-0000-4000-8000-00000000f002', code: 'K', displayOrder: 2, isFieldEligible: false, providerCodes: [] },
];

const CONFERENCES: SportLeagueConferenceDto[] = [
  {
    id: '00000000-0000-4000-8000-00000000c001', code: 'AFC', name: 'American Football Conference', description: 'One of the NFL\'s two conferences.', displayOrder: 1,
    providerCodes: [{ ...POSITION_CODE, providerCode: 'AFC' }],
    divisions: [
      { id: '00000000-0000-4000-8000-00000000c011', code: 'EAST', name: 'AFC East', description: 'A division of the AFC.', displayOrder: 1, providerCodes: [{ ...POSITION_CODE, providerCode: 'EAST' }] },
      { id: '00000000-0000-4000-8000-00000000c012', code: 'NORTH', name: 'AFC North', description: 'A division of the AFC.', displayOrder: 2, providerCodes: [] },
    ],
  },
  { id: '00000000-0000-4000-8000-00000000c002', code: 'NFC', name: 'National Football Conference', description: 'One of the NFL\'s two conferences.', displayOrder: 2, providerCodes: [], divisions: [] },
];

const SYNCED: SportLeagueSyncListResponse = {
  provider: { providerId: 'provider-1', providerLeagueId: 'provider-league-1', name: 'BALLDONTLIE', loadExpectations: [], offersIdentityMappings: false },
  syncs: [sync('EVENTS'), sync('FIELD'), sync('SCORES')],
};
const OFF_ROW = { health: 'OFF', offReason: 'NO_PROVIDER', providerName: null, action: null } as const;
const NOT_SYNCED: SportLeagueSyncListResponse = {
  provider: null,
  syncs: [{ ...sync('EVENTS'), ...OFF_ROW }, { ...sync('FIELD'), ...OFF_ROW }, { ...sync('SCORES'), ...OFF_ROW }],
};
function renderLeaguePage(path: string, seasons: SportLeagueSeasonDto[] = SEASONS, syncs: SportLeagueSyncListResponse = SYNCED, overviews: SportLeagueOverviewDto[] = OVERVIEWS, sportLeagues = [NBA, SUMMER]) {
  listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues } });
  listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews } });
  listProvidersMock.mockResolvedValue({ data: { providers: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE' }] } });
  listSportLeagueSyncsMock.mockResolvedValue({ data: syncs });
  listSportLeagueSeasonsMock.mockResolvedValue({ data: { seasons } });
  const queryClient = sportsQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <ManageShellNavigation />
        <Routes>
          <Route element={<LeaguePageLayout />} path="/manage/sports/:sport/leagues/:leagueId">
            <Route element={<Navigate replace to="events" />} index />
            <Route element={<LeagueEventsTab />} path="events" />
            <Route element={<LeagueParticipantsTab />} path="participants" />
            <Route element={<LeagueActivityTab />} path="activity" />
            <Route element={<LeagueContestTemplatesTab />} path="contest-templates" />
            <Route element={<LeagueSeasonTab />} path="season" />
            <Route element={<LeagueDefinitionsTab />} path="definitions" />
          </Route>
          <Route element={<LocationProbe />} path="/manage/sports/:sport/events/:eventId" />
        </Routes>
      </MemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
}

function tabLabels(): string[] {
  // The page's views are the links of the bar's second row after its way back.
  return within(screen.getByTestId('navigation-bar-second')).getAllByRole('link')
    .filter((link) => link.dataset['testid'] !== 'navigation-way-back')
    .map((link) => link.textContent);
}

function columnHeaders(tableTestId: string): string[] {
  return within(screen.getByTestId(tableTestId)).getAllByRole('columnheader').map((header) => header.textContent.trim()).filter(Boolean);
}

describe('League page', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('heads a synced league with its name, whether it is on, its sync health and provider, and opens on Events, with no Tools tab', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba');

    // The first render loads the page's modules, which is slow on a loaded runner.
    expect(await screen.findByRole('heading', { level: 1, name: 'NBA' }, { timeout: 5_000 })).toBeInTheDocument();
    // The league has no noun of its own, so it goes by its sport's.
    expect(screen.getByRole('button', { name: 'About this league' })).toBeInTheDocument();
    const header = screen.getByTestId('root-admin-league-page-header');
    for (const fact of ['On', 'Syncs OK', 'BALLDONTLIE']) expect(header).toHaveTextContent(fact);
    expect(header).not.toHaveTextContent('issue');
    expect(screen.queryByTestId('root-admin-league-issues')).not.toBeInTheDocument();
    // The league's bare address opens its Events tab, and the league's views are drawn once it has.
    await waitFor(() => expect(screen.getByTestId('root-admin-league-tab-events')).toHaveAttribute('aria-current', 'page'));
    expect(tabLabels()).toEqual(['Events', 'Participants', 'Season', 'Definitions', 'Contest templates', 'Activity']);
  });

  it('opens the league\'s settings from its header, and leads each issue to where it is put right', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    const failing = overview({
      syncHealth: 'ERROR',
      issueCount: 3,
      issues: [
        { type: 'FINDINGS', count: 1, items: [{ severity: 'ERROR', count: 1 }] },
        { type: 'SYNC', count: 1, items: [{ label: 'timeout', occurredAt: '2026-11-18T18:02:00.000Z', target: { type: 'SYNC_RUN', id: 'run-field' }, syncKind: 'FIELD' }] },
        { type: 'RELEASE', count: 1, items: [{ name: 'NBA Cup 2027', weekName: null, occurredAt: '2026-11-18T18:02:00.000Z', target: { type: 'SPORT_EVENT', id: 'evt-1' }, failedChecks: ['FIELD_LOADED'] }] },
      ],
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba', SEASONS, SYNCED, [failing]);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('root-admin-league-settings', {}, { timeout: 5_000 }));
    expect(await screen.findByTestId('root-admin-sport-league-settings-dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-sport-league-settings-dialog')).not.toBeInTheDocument());

    expect(screen.getByTestId('root-admin-league-page-header')).toHaveTextContent('3 issues');
    const findings = screen.getByTestId('root-admin-league-issues-findings-ERROR');
    expect(findings).toHaveTextContent('1 open');
    expect(findings).toHaveAttribute('href', buildLeagueOpenFindingsPath('nba', 'ERROR'));
    const release = screen.getByTestId('root-admin-league-issues-release-evt-1');
    expect(release).toHaveTextContent('NBA Cup 2027: release held');
    expect(release).toHaveTextContent('Field loaded');
    expect(release).toHaveAttribute('href', '/manage/sports/basketball/events/evt-1');
    await user.click(screen.getByTestId('root-admin-league-issues-run-run-field'));
    expect(await screen.findByTestId('root-admin-sync-run-by-id')).toBeInTheDocument();
  });

  it('says the sport has no such league, with a way back to Sports, for an address naming none', async () => {
    renderLeaguePage('/manage/sports/basketball/leagues/gone/events');

    const dead = await screen.findByTestId('root-admin-league-page-not-found', {}, { timeout: 5_000 });
    expect(within(dead).getByRole('link')).toHaveAttribute('href', '/manage/sports');
  });

  it('warns above every tab while a Season has slots that need dates, and leads to the Season tab', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', [{ ...SEASONS[0], slotsNeedingDates: 1 }, SEASONS[1]]);

    expect(await screen.findByTestId('root-admin-league-slot-dates-notice')).toHaveTextContent('2026-27 (1)');
    await userEvent.click(screen.getByTestId('root-admin-league-slot-dates-open'));
    await waitFor(() => expect(screen.getByTestId('root-admin-league-tab-season')).toHaveAttribute('aria-current', 'page'));
  });

  it('shows no slot dates warning on a league whose Seasons have every date they need', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await screen.findByTestId('root-admin-league-sync-EVENTS');
    expect(screen.queryByTestId('root-admin-league-slot-dates-notice')).not.toBeInTheDocument();
  });

  it('shows the same tabs on a league no provider syncs, with no Tools tab, and offers no action on a row the API sends none for', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/summer/events', SEASONS, NOT_SYNCED);

    await screen.findByTestId('root-admin-league-sync-EVENTS');
    expect(tabLabels()).toEqual(['Events', 'Participants', 'Season', 'Definitions', 'Contest templates', 'Activity']);
    expect(screen.queryByTestId('root-admin-league-sync-now-EVENTS')).not.toBeInTheDocument();
  });

  it('opens the Events grid on the current season, with every column and no way to make an event by hand, and a row leads to its event page', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({
      data: { events: [event({ id: 'evt-old', name: 'NBA Cup 2026', sportLeagueSeasonId: 's2026', status: 'COMPLETED', releaseMode: 'MANUAL', releaseAtKind: 'ACTUAL' }), event({})] },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    const row = await screen.findByTestId('root-admin-league-events-row-evt-1');
    expect(screen.queryByTestId('root-admin-league-events-row-evt-old')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-events-filter-summary')).toHaveTextContent('Season');
    expect(screen.getByTestId('root-admin-league-events-table-row-count')).toHaveTextContent(/^1 of 2 events$/);
    // A test event comes from its loaded documents (#3290), so the grid offers no New test event.
    expect(screen.queryByTestId('root-admin-league-events-new-test-event')).not.toBeInTheDocument();
    // The release date the API answers, not the event's start.
    expect(row).toHaveTextContent('Nov 2');
    expect(columnHeaders('root-admin-league-events-table')).toEqual(
      expect.arrayContaining(['Event', 'Season', 'Starts', 'Status', 'Release', 'Release date', 'Field', 'Issues', 'Last synced']),
    );
    expect(within(row).getByText('Auto')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('root-admin-league-events-filter-summary-clear-all'));
    expect(await screen.findByTestId('root-admin-league-events-row-evt-old')).toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId('root-admin-league-events-row-evt-1')).getByText('NBA Cup 2027'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/manage/sports/basketball/events/evt-1'));
  });

  it('opens the Events list on every season when the league has no current one, and names an event\'s issues', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({
      data: { events: [event({ id: 'evt-old', sportLeagueSeasonId: 's2026' }), event({ issues: [{ type: 'FINDINGS', count: 1, items: [] }] })] },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, SYNCED, OVERVIEWS, [{ ...NBA, currentSeasonId: null }, SUMMER]);

    expect(await screen.findByTestId('root-admin-league-events-row-evt-1')).toHaveTextContent('Findings');
    expect(screen.getByTestId('root-admin-league-events-row-evt-old')).toBeInTheDocument();
  });

  it('gives a team league\'s Participants list Short name, never Country, and saves a changed short name alone from the row\'s form', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({})] } });
    updateParticipantMock.mockResolvedValue({ data: { participant: { id: 'p-bos' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const row = await screen.findByTestId('root-admin-league-participants-row-p-bos');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(
      expect.arrayContaining(['Participant', 'Short name', 'Feed id', 'Last in feed', 'Added by', 'Added']),
    );
    expect(columnHeaders('root-admin-league-participants-table')).not.toContain('Country');

    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-participant-dialog');
    const shortName = within(dialog).getByTestId('root-admin-league-participant-shortName');
    await userEvent.clear(shortName);
    await userEvent.type(shortName, 'Celtics');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-save'));

    await waitFor(() => expect(updateParticipantMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'p-bos' },
      body: { shortName: 'Celtics' },
    })));
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-participant-dialog')).not.toBeInTheDocument());
    // Opening the row read nothing more; the save read the list again.
    await waitFor(() => expect(listSportLeagueParticipantOverviewsMock).toHaveBeenCalledTimes(2));
  });

  it('opens a participant from the list it already holds, and a save of a new rank alone leaves the country unsent', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({ nationality: 'USA', ranking: 3 })] } });
    updateParticipantMock.mockResolvedValue({ data: { participant: { id: 'p-bos' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    await userEvent.click(within(await screen.findByTestId('root-admin-league-participants-row-p-bos')).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-participant-dialog');
    expect(listSportLeagueParticipantOverviewsMock).toHaveBeenCalledTimes(1);
    const rank = within(dialog).getByTestId('root-admin-league-participant-ranking');
    await userEvent.clear(rank);
    await userEvent.type(rank, '4');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-save'));

    await waitFor(() => expect(updateParticipantMock).toHaveBeenCalledWith(expect.objectContaining({ body: { ranking: 4 } })));
  });

  it('sends a changed name and country with the note, and an emptied short name and rank as cleared', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({ nationality: 'USA', ranking: 3 })] } });
    updateParticipantMock.mockResolvedValue({ data: { participant: { id: 'p-bos' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants?participants-row=p-bos');

    const dialog = await screen.findByTestId('root-admin-league-participant-dialog');
    const field = (key: string) => within(dialog).getByTestId(`root-admin-league-participant-${key}`);
    await userEvent.clear(field('name'));
    await userEvent.type(field('name'), 'Boston');
    await userEvent.clear(field('shortName'));
    await userEvent.clear(field('nationality'));
    await userEvent.type(field('nationality'), 'CAN');
    await userEvent.clear(field('ranking'));
    await userEvent.type(field('note'), 'Renamed.');
    await userEvent.click(field('save'));

    await waitFor(() => expect(updateParticipantMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { name: 'Boston', shortName: '', nationality: 'CAN', ranking: null, note: 'Renamed.' },
    })));
  });

  it('draws no note field for a participant whose correction takes none, such as one added by hand', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({ addedBy: 'ADMIN', correctionTakesNote: false, feedId: null })] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants?participants-row=p-bos');

    const dialog = await screen.findByTestId('root-admin-league-participant-dialog');

    expect(within(dialog).getByTestId('root-admin-league-participant-name')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-league-participant-note')).not.toBeInTheDocument();
  });

  it('gives a league\'s Participants grid an Abbreviation column when a team has one', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({
      data: { participants: [participant({ abbreviation: 'BOS' })] },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    await screen.findByTestId('root-admin-league-participants-row-p-bos');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(expect.arrayContaining(['Abbreviation']));
  });

  it('shows a rostered player\'s team and position in the Participants grid, and leaves them blank for a player not on the roster', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({
      data: {
        participants: [participant({
          id: 'p-mahomes',
          name: 'Patrick Mahomes',
          participantType: 'INDIVIDUAL',
          shortName: null,
          roster: { teamId: 'p-kc', teamName: 'Kansas City Chiefs', positionCode: 'QB', lastSeenAt: '2027-01-01T00:00:00.000Z', rating: null, ratingAsOf: null },
        }), participant({ id: 'p-free', name: 'Free Agent', participantType: 'INDIVIDUAL', shortName: null })],
      },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const row = await screen.findByTestId('root-admin-league-participants-row-p-mahomes');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(expect.arrayContaining(['Team', 'Position']));
    expect(within(row).getByText('Kansas City Chiefs')).toBeInTheDocument();
    expect(within(row).getByText('QB')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-participants-row-p-free')).queryByText('Kansas City Chiefs')).not.toBeInTheDocument();
  });

  it('shows a rated player\'s rating to one decimal and the week it is as of, and leaves out both columns when no player is rated', async () => {
    const mahomes = (rating: number | null) => participant({
      id: 'p-mahomes',
      name: 'Patrick Mahomes',
      participantType: 'INDIVIDUAL',
      shortName: null,
      roster: {
        teamId: 'p-kc', teamName: 'Kansas City Chiefs', positionCode: 'QB', lastSeenAt: '2027-01-01T00:00:00.000Z', rating,
        ratingAsOf: rating === null ? null : { seasonSlotId: 'slot-5', name: null, slotKind: 'WEEK', weekNumber: 5 },
      },
    });
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [mahomes(18.46)] } });
    const { unmount } = renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const row = await screen.findByTestId('root-admin-league-participants-row-p-mahomes');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(expect.arrayContaining(['Rating', 'Rated as of']));
    expect(within(row).getByText('18.5')).toBeInTheDocument();
    expect(within(row).getByText('Week 5')).toBeInTheDocument();
    unmount();

    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [mahomes(null)] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');
    await screen.findByTestId('root-admin-league-participants-row-p-mahomes');
    expect(columnHeaders('root-admin-league-participants-table')).not.toEqual(expect.arrayContaining(['Rating']));
  });

  it('leaves the rating and its week blank for a player with no rating, on a grid where another player has both', async () => {
    const rated = participant({
      id: 'p-mahomes', name: 'Patrick Mahomes', participantType: 'INDIVIDUAL', shortName: null,
      roster: { teamId: 'p-kc', teamName: 'Kansas City Chiefs', positionCode: 'QB', lastSeenAt: '2027-01-01T00:00:00.000Z', rating: 18.46, ratingAsOf: { seasonSlotId: 'slot-5', name: null, slotKind: 'WEEK', weekNumber: 5 } },
    });
    const unrated = participant({ id: 'p-free', name: 'Free Agent', participantType: 'INDIVIDUAL', shortName: null });
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [rated, unrated] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const blank = await screen.findByTestId('root-admin-league-participants-row-p-free');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(expect.arrayContaining(['Rating', 'Rated as of']));
    expect(within(blank).queryByText('18.5')).not.toBeInTheDocument();
    expect(within(blank).queryByText('Week 5')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-participants-row-p-mahomes')).getByText('18.5')).toBeInTheDocument();
  });

  it('keeps the participant form open, saying why, when a rank change is refused', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({})] } });
    updateParticipantMock.mockResolvedValue({ error: { error: { code: 'VALIDATION_ERROR', kind: 'INVALID_REQUEST', message: 'Rank refused.' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants?participants-row=p-bos');

    const dialog = await screen.findByTestId('root-admin-league-participant-dialog');
    await userEvent.type(within(dialog).getByTestId('root-admin-league-participant-ranking'), '4');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-save'));

    expect(await within(dialog).findByTestId('root-admin-league-participant-message')).toBeInTheDocument();
    expect(updateParticipantMock).toHaveBeenCalledWith(expect.objectContaining({ body: { ranking: 4 } }));
  });

  it('lists each contest template with its contest type, status and what it covers', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template()] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/contest-templates');

    const row = await screen.findByTestId(`root-admin-league-contest-templates-row-${template().id}`);
    expect(listContestConfigTemplatesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sportLeagueId: 'nba' } }));
    expect(row).toHaveTextContent(/Playoff bracket.*Bracket.*No.*On.*Pick every series\..*nba-bracket/);
  });

  it('lists the league\'s phases, and its slots in the API\'s order, each named by its proper name or the word for its kind, with its competition, series and provider match, and no row to open', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    const phaseRow = (id: string) => screen.getByTestId(`root-admin-league-structure-phases-row-00000000-0000-4000-8000-00000000${id}`);
    const slotRow = (id: string) => screen.getByTestId(`root-admin-league-structure-slots-row-00000000-0000-4000-8000-00000000${id}`);
    await screen.findByTestId('root-admin-league-structure-slots-table');
    await waitFor(() => expect(phaseRow('c001')).toHaveTextContent('No'));
    expect(getSportLeagueStructureMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    expect(phaseRow('c003')).toHaveTextContent('PLAYOFFS');
    const slots = within(screen.getByTestId('root-admin-league-structure-slots-table')).getAllByTestId(/^root-admin-league-structure-slots-row-/);
    ['Week 1', 'Semifinal', 'NBA Finals'].forEach((label, index) => expect(slots[index]).toHaveTextContent(label));
    expect(slotRow('d003')).toHaveTextContent('Best of · 7 games');
    expect(slotRow('d001')).toHaveTextContent('BALLDONTLIE nba · Calendar week');
    expect(phaseRow('c003')).toHaveTextContent(/PLAYOFFS\s*2/);
    expect(within(screen.getByTestId('root-admin-league-structure-phases-table')).queryByRole('button', { name: 'Open details' })).not.toBeInTheDocument();
  });

  it('opens a slot definition to read in full, from the structure it already holds, with whether it can tie, its periods, squares and neutral site', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    const row = await screen.findByTestId('root-admin-league-structure-slots-row-00000000-0000-4000-8000-00000000d001');
    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-slot');

    expect(getSportLeagueStructureMock).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveTextContent(/Can tie\s*No/);
    expect(dialog).toHaveTextContent(/Periods\s*Quarters · 4/);
    expect(dialog).toHaveTextContent(/Squares\s*Yes/);
    expect(dialog).toHaveTextContent(/Neutral site\s*No/);
    expect(dialog).toHaveTextContent('BALLDONTLIE nba · Calendar week');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-slot')).not.toBeInTheDocument());
  });

  it('opens a slot with no provider match without a list of matches, and opens nothing for an address naming no slot or conference', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    listSportLeagueConferencesMock.mockResolvedValue({ data: { conferences: CONFERENCES } });
    const { unmount } = renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions?slots-row=00000000-0000-4000-8000-00000000d002');

    const dialog = await screen.findByTestId('root-admin-league-structure-slot');
    expect(dialog).toHaveTextContent(/Neutral site\s*Yes/);
    expect(dialog).toHaveTextContent(/Trophy\s*No/);
    expect(within(dialog).queryByTestId('root-admin-league-structure-slot-mappings')).not.toBeInTheDocument();
    unmount();

    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions?slots-row=gone&conferences-row=gone');
    await screen.findByTestId('root-admin-league-structure-slots-table');
    await screen.findByTestId(`root-admin-league-structure-conferences-row-${CONFERENCES[0].id}`);
    expect(screen.queryByTestId('root-admin-league-structure-slot')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-structure-conference')).not.toBeInTheDocument();
  });

  it('opens a conference with no divisions and no provider code, saying no provider names it and listing no divisions', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    listSportLeagueConferencesMock.mockResolvedValue({ data: { conferences: CONFERENCES } });
    renderLeaguePage(`/manage/sports/basketball/leagues/nba/definitions?conferences-row=${CONFERENCES[1].id}`);

    const dialog = await screen.findByTestId('root-admin-league-structure-conference');
    expect(dialog).toHaveTextContent('No provider');
    expect(within(dialog).queryByTestId('root-admin-league-structure-conference-divisions')).not.toBeInTheDocument();
  });

  it('lists the league\'s positions in the API\'s order with whether each is picked into fields and its provider codes', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: POSITIONS } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    const table = await screen.findByTestId('root-admin-league-structure-positions-table');
    await waitFor(() => expect(within(table).getAllByTestId(/^root-admin-league-structure-positions-row-/)).toHaveLength(2));
    const rows = within(table).getAllByTestId(/^root-admin-league-structure-positions-row-/);
    expect(rows[0]).toHaveTextContent(/QB.*Yes.*BALLDONTLIE nfl · QB/);
    expect(rows[1]).toHaveTextContent(/K.*No/);
  });

  it('says the positions could not load while the league\'s phases and slots still show', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    expect(await screen.findByTestId('root-admin-league-structure-positions-error')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-structure-phases-table')).toBeInTheDocument();
  });

  it('lists the league\'s conferences with their divisions, and opens one to read with its description and each division\'s codes', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    listSportLeagueConferencesMock.mockResolvedValue({ data: { conferences: CONFERENCES } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    const row = await screen.findByTestId(`root-admin-league-structure-conferences-row-${CONFERENCES[0].id}`);
    expect(listSportLeagueConferencesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    expect(row).toHaveTextContent(/American Football Conference.*AFC.*AFC East, AFC North.*BALLDONTLIE nfl · AFC/);

    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-conference');
    expect(dialog).toHaveTextContent('One of the NFL\'s two conferences.');
    expect(dialog).toHaveTextContent('BALLDONTLIE nfl · AFC');
    expect(listSportLeagueConferencesMock).toHaveBeenCalledTimes(1);
    const divisions = within(dialog).getByTestId('root-admin-league-structure-conference-divisions');
    expect(divisions).toHaveTextContent('AFC East (EAST) · BALLDONTLIE nfl · EAST');
    expect(divisions).toHaveTextContent('AFC North (NORTH) · No provider');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-conference')).not.toBeInTheDocument());
  });

  it('lists the league\'s Seasons latest first, opens one to read with its provider ids and no Edit, and lists the current Season\'s slots', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/season');

    const seasonsTable = await screen.findByTestId('root-admin-league-structure-seasons-table');
    expect(listSportLeagueSeasonsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    await waitFor(() => expect(within(seasonsTable).getAllByTestId(/^root-admin-league-structure-seasons-row-/).map((row) => row.getAttribute('data-testid')))
      .toEqual(SEASONS.map(({ id }) => `root-admin-league-structure-seasons-row-${id}`)));
    expect(within(screen.getByTestId('root-admin-league-season-slots-table')).getByTestId('root-admin-league-season-slot-slot-week-1')).toHaveTextContent('Week 1');

    await userEvent.click(within(screen.getByTestId(`root-admin-league-structure-seasons-row-${SEASONS[0].id}`)).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-season');
    expect(dialog).toHaveTextContent('BALLDONTLIE nba · 2026');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('offers Add next Season on the Season tab of a league with a selected provider, with the proposed values filled in', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    getNextSportLeagueSeasonProposalMock.mockResolvedValue({ data: { previousName: '2027-28', previousProviderSeasonId: '2027', championshipYear: 2029, startsAt: null, endsAt: null } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/season');

    const add = await screen.findByTestId('root-admin-league-structure-seasons-create');
    expect(getNextSportLeagueSeasonProposalMock).not.toHaveBeenCalled();
    await userEvent.click(add);
    expect(await screen.findByTestId('root-admin-next-season-championshipYear')).toHaveValue('2029');
    expect(getNextSportLeagueSeasonProposalMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
  });

  it('hides Add next Season on the Season tab of a league with no selected provider', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    renderLeaguePage('/manage/sports/basketball/leagues/summer/season');

    expect(await screen.findByTestId('root-admin-league-structure-seasons-table')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-league-structure-seasons-create')).not.toBeInTheDocument();
    expect(getNextSportLeagueSeasonProposalMock).not.toHaveBeenCalled();
  });

  it('says the conferences could not load while the league\'s positions still show, and says so for a league with none', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: POSITIONS } });
    listSportLeagueConferencesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    const { unmount } = renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    expect(await screen.findByTestId('root-admin-league-structure-conferences-error')).toBeInTheDocument();
    expect(await screen.findByTestId('root-admin-league-structure-positions-row-00000000-0000-4000-8000-00000000f001')).toBeInTheDocument();
    unmount();

    listSportLeagueConferencesMock.mockResolvedValue({ data: { conferences: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');
    expect(await screen.findByText('No conferences for this league.')).toBeInTheDocument();
  });

  it('says the phases and slots could not load while the league\'s positions still show', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: POSITIONS } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/definitions');

    expect(await screen.findByTestId('root-admin-league-structure-phases-error')).toBeInTheDocument();
    expect(await screen.findByTestId('root-admin-league-structure-positions-row-00000000-0000-4000-8000-00000000f001')).toBeInTheDocument();
  });

  it('switches a contest template off, sending Status alone', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template()] } });
    updateContestConfigTemplateMock.mockResolvedValue({ data: { template: template({ active: false }) } });
    renderLeaguePage(`/manage/sports/basketball/leagues/nba/contest-templates?templates-row=${template().id}`);

    const dialog = await screen.findByTestId('root-admin-league-contest-template-dialog');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-active'));
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-save'));

    await waitFor(() => expect(updateContestConfigTemplateMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { templateId: template().id },
      body: { active: false },
    })));
    await waitFor(() => expect(listContestConfigTemplatesMock).toHaveBeenCalledTimes(2));
  });

  it('shows a template that is off with its tick off, from the list it already holds', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template({ active: false })] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/contest-templates');

    await userEvent.click(within(await screen.findByTestId(`root-admin-league-contest-templates-row-${template().id}`)).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-contest-template-dialog');

    expect(within(dialog).getByTestId('root-admin-league-contest-template-active')).not.toBeChecked();
    expect(listContestConfigTemplatesMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the template form open with the refusal when making it the default is refused', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template()] } });
    updateContestConfigTemplateMock.mockResolvedValue({ error: { error: { code: 'VALIDATION_ERROR', kind: 'INVALID_REQUEST', message: 'No.' } } });
    renderLeaguePage(`/manage/sports/basketball/leagues/nba/contest-templates?templates-row=${template().id}`);

    const dialog = await screen.findByTestId('root-admin-league-contest-template-dialog');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-isDefault'));
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-save'));

    expect(await within(dialog).findByTestId('root-admin-league-contest-template-message')).toBeInTheDocument();
    expect(updateContestConfigTemplateMock).toHaveBeenCalledWith(expect.objectContaining({ body: { isDefault: true } }));
  });

  it('shows the league\'s jobs on the Activity tab, without the Sport league column', async () => {
    listActivityMock.mockResolvedValue({
      data: {
        view: 'ATTENTION',
        jobs: [
          job({}),
          job({ id: '00000000-0000-4000-8000-00000000a002', status: 'FAILED', errorType: 'RATE_LIMITED', lastError: '429', completedAt: null }),
          job({ id: '00000000-0000-4000-8000-00000000a003', status: 'FAILED', errorType: 'RATE_LIMITED', lastError: '429', completedAt: null }),
        ],
      },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/activity');

    expect(await screen.findByTestId('activity-job-00000000-0000-4000-8000-00000000a001', {}, { timeout: 5_000 })).toBeInTheDocument();
    const options = z.object({ query: z.record(z.string(), z.string()) }).parse(listActivityMock.mock.calls[0]?.[0]);
    expect(options.query['sportLeagueId']).toBe('nba');
    expect(columnHeaders('activity-grid-table')).not.toContain('Sport league');
    // The tab carries no count: the grid under it shows the failures.
    expect(screen.getByTestId('root-admin-league-tab-activity')).toHaveTextContent(/^Activity$/);
  });
});
