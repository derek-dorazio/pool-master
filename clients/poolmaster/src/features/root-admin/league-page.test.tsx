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
  SyncProviderChangeDto,
} from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { RULES_LIMITS, SCORING_BOUNDS } from '@/test/rules-bounds';
import { LeagueActivityTab } from './league-activity-tab';
import { LeagueContestTemplatesTab } from './league-contest-templates-tab';
import { LeagueEventsTab } from './league-events-tab';
import { LeaguePageLayout } from './league-page-layout';
import { LeagueParticipantsTab } from './league-participants-tab';
import { LeagueStructureTab } from './league-structure-tab';
import { syncProvidersFixture, sportLeagueFixture, sportsQueryClient } from './sport-test-fixtures';
import { z } from 'zod';

// The root admin's League page (#1866): the header, the tab set, and each tab's grid and dialog.

const {
  getNextSportLeagueSeasonProposalMock,
  getSampleProviderDocumentMock,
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
  listSyncableProviderLeaguesMock,
  mockLogger,
  previewSyncProviderChangeMock,
  queueProviderRemapMock,
  selectSyncProvidersMock,
  updateProviderLeagueMock,
  writeSportLeagueProviderIdentityMappingsMock,
  syncLeagueEventsMock,
  updateContestConfigTemplateMock,
  updateParticipantMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return {
    getNextSportLeagueSeasonProposalMock: vi.fn(),
    getSampleProviderDocumentMock: vi.fn(),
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
    listSyncableProviderLeaguesMock: vi.fn(),
    mockLogger: logger,
    previewSyncProviderChangeMock: vi.fn(),
    queueProviderRemapMock: vi.fn(),
    selectSyncProvidersMock: vi.fn(),
    updateProviderLeagueMock: vi.fn(),
    writeSportLeagueProviderIdentityMappingsMock: vi.fn(),
    syncLeagueEventsMock: vi.fn(),
    updateContestConfigTemplateMock: vi.fn(),
    updateParticipantMock: vi.fn(),
  };
});

bindApiMocks({
  getNextSportLeagueSeasonProposal: getNextSportLeagueSeasonProposalMock,
  getSampleProviderDocument: getSampleProviderDocumentMock,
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
  listSyncableProviderLeagues: listSyncableProviderLeaguesMock,
  previewSyncProviderChange: previewSyncProviderChangeMock,
  queueProviderRemap: queueProviderRemapMock,
  selectSyncProviders: selectSyncProvidersMock,
  syncLeagueEvents: syncLeagueEventsMock,
  updateContestConfigTemplate: updateContestConfigTemplateMock,
  updateParticipant: updateParticipantMock,
  updateProviderLeague: updateProviderLeagueMock,
  writeSportLeagueProviderIdentityMappings: writeSportLeagueProviderIdentityMappingsMock,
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
  return { kind, health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: kind === 'EVENTS' ? 'SYNC_NOW' : null, expectedGapMinutes: null, documentDownloads: [], lastRun: null };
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
    lastError: null,
    trigger: 'SCHEDULE',
    startedBy: null,
    startedAt: at,
    durationSeconds: 8,
    changedCount: 3,
    errorType: null,
    result: null,
    syncRunIds: [],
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
const LOADED: SportLeagueSyncListResponse = {
  provider: { providerId: 'provider-2', providerLeagueId: 'provider-league-2', name: 'Poolmaster', loadExpectations: [{ syncKind: 'EVENTS', expectedGapMinutes: 30 }, { syncKind: 'ROSTER', expectedGapMinutes: 1440 }], offersIdentityMappings: true },
  syncs: [
    { ...sync('EVENTS'), mode: 'ON_LOAD', providerName: 'Poolmaster', action: 'LOAD_DOCUMENT', expectedGapMinutes: 30, documentDownloads: ['LAST_LOADED'] },
    { ...sync('FIELD'), mode: 'ON_LOAD', providerName: 'Poolmaster', action: 'LOAD_DOCUMENT' },
    { ...sync('SCORES'), mode: 'ON_LOAD', providerName: 'Poolmaster', action: 'LOAD_DOCUMENT' },
  ],
};

/** Another provider league the league may sync from, one a re-map may target. */
const OTHER_FEED = { providerLeagueId: '00000000-0000-4000-8000-0000000000d1', providerLeagueName: 'NBA', providerName: 'Other Feed', remapTarget: true };

/** The API's preview of a provider change, ready unless a test says otherwise. */
function changePreview(overrides: Partial<SyncProviderChangeDto> = {}): SyncProviderChangeDto {
  return {
    state: 'READY', syncKinds: ['SCORES'], switching: ['SCORES'], covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'],
    blockers: [], openErrorFindings: 0, strandedRankedContests: [], strandedClutchCards: [], strandedClutchCardTotal: 0, remapOffered: false, overrides: [], ...overrides,
  };
}

function renderLeaguePage(path: string, seasons: SportLeagueSeasonDto[] = SEASONS, syncs: SportLeagueSyncListResponse = SYNCED, overviews: SportLeagueOverviewDto[] = OVERVIEWS) {
  listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: [NBA, SUMMER] } });
  listSportLeagueOverviewsMock.mockResolvedValue({ data: { sportLeagues: overviews } });
  listProvidersMock.mockResolvedValue({ data: { providers: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE' }] } });
  listSportLeagueSyncsMock.mockResolvedValue({ data: syncs });
  listSyncableProviderLeaguesMock.mockResolvedValue({ data: { providerLeagues: [OTHER_FEED] } });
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
            <Route element={<LeagueStructureTab />} path="structure" />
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

  it('heads a synced league with its name, On beside a sync chip that names itself, its provider, opens on Events, with no Tools tab', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba');

    // The first render loads the page's modules, which is slow on a loaded runner.
    expect(await screen.findByRole('heading', { level: 1, name: 'NBA' }, { timeout: 5_000 })).toBeInTheDocument();
    const status = await screen.findByTestId('root-admin-league-status');
    expect(within(status).getByText('On')).toBeInTheDocument();
    expect(within(status).getByText('Syncs')).toBeInTheDocument();
    expect(within(status).getByText('OK')).toBeInTheDocument();
    const facts = await screen.findByTestId('root-admin-league-facts');
    expect(within(facts).getByText('BALLDONTLIE')).toBeInTheDocument();
    // The league's bare address opens its Events tab, and the league's views are drawn once it has.
    await waitFor(() => expect(screen.getByTestId('root-admin-league-tab-events')).toHaveAttribute('aria-current', 'page'));
    expect(tabLabels()).toEqual(['Events', 'Participants', 'Activity', 'Contest templates', 'Structure']);
  });

  it('opens the league\'s settings from the header\'s gear, and a failed sync\'s run from its issue chip, each in a dialog over the page', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    const failing = overview({
      syncHealth: 'ERROR',
      issueCount: 1,
      issues: [{ type: 'SYNC', count: 1, items: [{ label: 'timeout', occurredAt: '2026-11-18T18:02:00.000Z', target: { type: 'SYNC_RUN', id: 'run-field' }, syncKind: 'FIELD' }] }],
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba', SEASONS, SYNCED, [failing]);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('root-admin-league-settings', {}, { timeout: 5_000 }));
    expect(await screen.findByTestId('root-admin-sport-league-settings')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-sport-league-settings')).not.toBeInTheDocument());

    await user.click(await screen.findByTestId('root-admin-sports-issue-nba-SYNC-popover'));
    await user.click(screen.getByTestId('root-admin-sports-issue-run-run-field'));
    expect(await screen.findByTestId('root-admin-sync-run-by-id')).toBeInTheDocument();
  });

  it('warns above every tab while a Season has slots that need dates, and leads to the Structure tab', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', [{ ...SEASONS[0], slotsNeedingDates: 1 }, SEASONS[1]]);

    expect(await screen.findByTestId('root-admin-league-slot-dates-notice')).toHaveTextContent('2026-27 (1)');
    await userEvent.click(screen.getByTestId('root-admin-league-slot-dates-open'));
    await waitFor(() => expect(screen.getByTestId('root-admin-league-tab-structure')).toHaveAttribute('aria-current', 'page'));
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
    expect(tabLabels()).toEqual(['Events', 'Participants', 'Activity', 'Contest templates', 'Structure']);
    expect(screen.queryByTestId('root-admin-league-sync-now')).not.toBeInTheDocument();
  });

  it('shows the three syncs by name and queues the event list on Sync now', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    syncLeagueEventsMock.mockResolvedValue({ data: { job: { id: 'job-1' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    expect(await screen.findByTestId('root-admin-league-sync-EVENTS')).toHaveTextContent('Event list');
    expect(screen.getByTestId('root-admin-league-sync-FIELD')).toHaveTextContent('Field');
    expect(screen.getByTestId('root-admin-league-sync-SCORES')).toHaveTextContent('Live scores and results');
    expect(screen.getByTestId('root-admin-league-sync-EVENTS')).toHaveTextContent('Never run');

    await userEvent.click(screen.getByTestId('root-admin-league-sync-now'));
    await waitFor(() => expect(syncLeagueEventsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } })));
  });

  it('offers Load a document on every row of a league whose provider takes documents, leading to the load screen for that sync', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, LOADED);

    const row = await screen.findByTestId('root-admin-league-sync-EVENTS');
    expect(row).toHaveTextContent('Poolmaster');
    expect(row).toHaveTextContent('Runs when a document is loaded');
    expect(row).toHaveTextContent('Expected every 30 min while an event is in play');
    expect(screen.queryByTestId('root-admin-league-sync-now')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-load-document-EVENTS')).toHaveAttribute(
      'href',
      '/manage/providers/load-document?sportLeagueId=nba&kind=EVENTS',
    );
  });

  it('offers no download of the last loaded document on a row the API says it cannot be fetched from: the load link names no sync and the dialog shows only the load', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, LOADED);

    expect(await screen.findByTestId('root-admin-league-load-document-FIELD')).toHaveAttribute('href', '/manage/providers/load-document');
    await userEvent.click(screen.getByTestId('root-admin-league-sync-open-FIELD'));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('root-admin-league-sync-dialog-documents-load')).toHaveAttribute('href', '/manage/providers/load-document');
    expect(within(dialog).queryByTestId('root-admin-league-sync-dialog-documents-download')).not.toBeInTheDocument();
  });

  it('offers a sample document on a row the API says has nothing loaded yet: the dialog saves the sample asked by league and kind, and offers no last loaded document', async () => {
    const SAMPLE = { kind: 'EVENTS', version: 1 };
    getSampleProviderDocumentMock.mockResolvedValue({ data: SAMPLE });
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    const nothingLoaded: SportLeagueSyncListResponse = {
      ...LOADED,
      syncs: LOADED.syncs.map((row) => (row.kind === 'EVENTS' ? { ...row, documentDownloads: ['SAMPLE'] } : row)),
    };
    const saved: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: vi.fn((blob: Blob) => {
        saved.push(blob);
        return 'blob:sample';
      }),
      revokeObjectURL: vi.fn(),
    }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, nothingLoaded);

    expect(await screen.findByTestId('root-admin-league-load-document-EVENTS')).toHaveAttribute('href', '/manage/providers/load-document');
    await userEvent.click(screen.getByTestId('root-admin-league-sync-open-EVENTS'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByTestId('root-admin-league-sync-dialog-documents-download')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByTestId('root-admin-league-sync-dialog-documents-sample'));

    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(getSampleProviderDocumentMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sportLeagueId: 'nba', kind: 'EVENTS' } }));
    expect(await Promise.all(saved.map(async (blob) => JSON.parse(await blob.text()) as unknown))).toEqual([SAMPLE]);
    click.mockRestore();
  });

  it('opens a row of a provider that takes documents: saving its expected gap sends the provider league\'s whole set with that kind changed', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    updateProviderLeagueMock.mockResolvedValue({ data: { league: {} } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, LOADED);

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-EVENTS'));
    const dialog = await screen.findByTestId('root-admin-league-sync-dialog');
    expect(dialog).toHaveTextContent('Poolmaster');
    const input = within(dialog).getByTestId('root-admin-league-sync-dialog-gap-input');
    expect(input).toHaveValue('30');
    expect(within(dialog).getByTestId('root-admin-league-sync-dialog-gap-save')).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, '45');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-sync-dialog-gap-save'));

    await waitFor(() => expect(updateProviderLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { providerId: 'provider-2', providerLeagueId: 'provider-league-2' },
      body: { loadExpectations: [{ syncKind: 'ROSTER', expectedGapMinutes: 1440 }, { syncKind: 'EVENTS', expectedGapMinutes: 45 }] },
    })));
    expect(within(dialog).getByTestId('root-admin-league-sync-dialog-documents-load')).toHaveAttribute('href', '/manage/providers/load-document?sportLeagueId=nba&kind=EVENTS');
  });

  it('removes a kind\'s expected gap from the set when its field is emptied, and holds Save on a value that is not a whole number', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    updateProviderLeagueMock.mockResolvedValue({ data: { league: {} } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, LOADED);

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-EVENTS'));
    const input = await screen.findByTestId('root-admin-league-sync-dialog-gap-input');
    await userEvent.clear(input);
    await userEvent.type(input, 'soon');
    expect(screen.getByTestId('root-admin-league-sync-dialog-gap-save')).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.click(screen.getByTestId('root-admin-league-sync-dialog-gap-save'));

    await waitFor(() => expect(updateProviderLeagueMock).toHaveBeenCalledWith(expect.objectContaining({
      body: { loadExpectations: [{ syncKind: 'ROSTER', expectedGapMinutes: 1440 }] },
    })));
  });

  it('adds the missing identity mappings from the row dialog where the API offers them, and says how many of each were added', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    writeSportLeagueProviderIdentityMappingsMock.mockResolvedValue({ data: { added: { slots: 3, positions: 0, conferences: 2, divisions: 0, seedGroups: 0, events: 4, participants: 30, games: 0, seasons: 1 } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events', SEASONS, LOADED);

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-FIELD'));
    await userEvent.click(await screen.findByTestId('root-admin-league-sync-dialog-mappings-write'));

    await waitFor(() => expect(writeSportLeagueProviderIdentityMappingsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } })));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Added 3 slot, 0 position, 2 conference, 0 division, 0 seed group, 1 Season, 4 event, 30 participant and 0 game mappings');
  });

  it('opens a row of a called provider with its facts and the way to the league\'s Activity only: no expected gap, no documents and no mappings', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-EVENTS'));
    const dialog = await screen.findByTestId('root-admin-league-sync-dialog');
    expect(dialog).toHaveTextContent('BALLDONTLIE');
    expect(dialog).toHaveTextContent('Never run');
    expect(within(dialog).getByTestId('root-admin-league-sync-dialog-activity')).toHaveAttribute('href', '/manage/sports/basketball/leagues/nba/activity');
    expect(within(dialog).queryByTestId('root-admin-league-sync-dialog-gap')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-league-sync-dialog-documents')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-league-sync-dialog-mappings')).not.toBeInTheDocument();
  });

  it('names a Season\'s and a Season slot\'s standing entries by their Season, and the slot by its name or its kind and week, in a provider change\'s preview', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    const sportLeagueSeason = { id: '00000000-0000-4000-8000-0000000000f1', name: '2027' };
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview({
      overrides: [
        { adminOverrideId: '00000000-0000-4000-8000-0000000000f2', fact: 'SEASON_SCHEDULE_STATE', where: { subject: 'SEASON', sportLeagueSeason }, outcome: 'FILL_GIVES_WAY_TO_FULL_FEED_VALUE', newProviderValue: 'NOT_READ' },
        { adminOverrideId: '00000000-0000-4000-8000-0000000000f3', fact: 'SEASON_SLOT_START', where: { subject: 'SEASON_SLOT', sportLeagueSeason, seasonSlot: { id: '00000000-0000-4000-8000-0000000000f4', name: 'The Masters', slotKind: 'TOURNAMENT', weekNumber: null } }, outcome: 'FILL_GIVES_WAY_TO_FULL_FEED_VALUE', newProviderValue: 'NOT_READ' },
        { adminOverrideId: '00000000-0000-4000-8000-0000000000f5', fact: 'SEASON_SLOT_START', where: { subject: 'SEASON_SLOT', sportLeagueSeason, seasonSlot: { id: '00000000-0000-4000-8000-0000000000f6', name: null, slotKind: 'WEEK', weekNumber: 3 } }, outcome: 'FILL_GIVES_WAY_TO_FULL_FEED_VALUE', newProviderValue: 'NOT_READ' },
      ],
    }) });
    selectSyncProvidersMock.mockResolvedValue({ data: { covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    const section = await screen.findByTestId('root-admin-league-sync-dialog-provider');
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    await userEvent.selectOptions(within(section).getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');

    const overrides = await within(section).findByTestId('root-admin-league-sync-dialog-provider-overrides');
    expect(overrides).toHaveTextContent('2027, The Masters');
    expect(overrides).toHaveTextContent('2027, Week 3');
    expect(within(overrides).getAllByRole('row').some((row) => within(row).queryByText('2027') !== null)).toBe(true);
  });

  it('changes the provider of one sync from its row: the API\'s ready preview lists the standing entries it reaches and what the first sync does to each, and Use this provider sends that one kind', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview({
      overrides: [
        { adminOverrideId: '00000000-0000-4000-8000-0000000000e1', fact: 'GAME_PERIOD_SCORES', where: { subject: 'GAME_SIDE', sportEvent: { id: '00000000-0000-4000-8000-0000000000e2', name: 'Opening Night', weekName: null }, gameId: '00000000-0000-4000-8000-0000000000e3', sideNumber: 1 }, outcome: 'CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE', newProviderValue: 'NOT_READ' },
        { adminOverrideId: '00000000-0000-4000-8000-0000000000e4', fact: 'GAME_KICKOFF', where: { subject: 'GAME', sportEvent: { id: '00000000-0000-4000-8000-0000000000e5', name: 'Christmas Day', weekName: null }, gameId: '00000000-0000-4000-8000-0000000000e6' }, outcome: 'FILL_GIVES_WAY_TO_FULL_FEED_VALUE', newProviderValue: 'DIFFERS' },
      ],
    }) });
    selectSyncProvidersMock.mockResolvedValue({ data: { covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    const section = await screen.findByTestId('root-admin-league-sync-dialog-provider');
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    expect(within(section).getByTestId('root-admin-league-sync-dialog-provider-save')).toBeDisabled();
    await userEvent.selectOptions(within(section).getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');

    const overrides = await within(section).findByTestId('root-admin-league-sync-dialog-provider-overrides');
    expect(overrides).toHaveTextContent('Kept; a differing value from the new provider is held out for you');
    expect(overrides).toHaveTextContent('Opening Night');
    expect(overrides).toHaveTextContent('side 1');
    expect(within(overrides).getAllByRole('row').find((row) => within(row).queryByText('Christmas Day') !== null)).toHaveTextContent('Different from yours');
    expect(within(overrides).getAllByRole('row').find((row) => within(row).queryByText('Opening Night') !== null)).toHaveTextContent('Not read yet');
    expect(within(overrides).getAllByRole('row').find((row) => within(row).queryByText('Christmas Day') !== null)).not.toHaveTextContent('side');
    // The request carries syncKinds=SCORES once; the MSW harness reads a lone repeated parameter back as a string.
    expect(previewSyncProviderChangeMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' }, query: { providerLeagueId: OTHER_FEED.providerLeagueId, syncKinds: 'SCORES' } }));
    await userEvent.click(within(section).getByTestId('root-admin-league-sync-dialog-provider-save'));
    await waitFor(() => expect(selectSyncProvidersMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' }, body: { syncKinds: ['SCORES'], providerLeagueId: OTHER_FEED.providerLeagueId } })));
  });

  it('shows the refusal of a provider change in the dialog in the words for the API\'s code', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview() });
    selectSyncProvidersMock.mockResolvedValue({ error: { error: { code: 'PROVIDER_SWITCH_NOT_READY', kind: 'CONFLICT', message: 'The re-map onto NBA has not finished.' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');
    await userEvent.click(await screen.findByTestId('root-admin-league-sync-dialog-provider-save'));

    expect(await screen.findByTestId('root-admin-league-sync-dialog-provider-error')).toHaveTextContent('Run re-mapping onto the new provider league and let it finish');
  });

  it('lists under a refused provider change the running Clutch Cards its details name, and how many more there are', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview() });
    selectSyncProvidersMock.mockResolvedValue({ error: { error: {
      code: 'PROVIDER_SWITCH_NOT_READY',
      kind: 'CONFLICT', message: 'NBA cannot change the provider of SCORES yet: CLUTCH_CARD_RUNNING.',
      details: {
        state: 'BLOCKED', blockers: ['CLUTCH_CARD_RUNNING'],
        strandedClutchCards: [{ contestId: '00000000-0000-4000-8000-0000000000f3', name: 'Finals Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a3', sportLeagueName: 'NBA' }],
        strandedClutchCardTotal: 3,
      },
    } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');
    await userEvent.click(await screen.findByTestId('root-admin-league-sync-dialog-provider-save'));

    const listed = await screen.findByTestId('root-admin-league-sync-dialog-provider-error-clutch-cards');
    expect(listed).toHaveTextContent('Finals Clutch Card');
    expect(listed).toHaveTextContent('and 2 more');
  });

  it('holds a blocked provider change with each blocker the API names, and runs the re-mapping of that one sync onto the provider league from the dialog when the API offers it', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview({ state: 'BLOCKED', remapOffered: true, blockers: ['REMAP_NOT_FINISHED', 'RANKED_POLL_TOO_SHORT'], strandedRankedContests: [{ contestId: '00000000-0000-4000-8000-0000000000f1', name: 'Top 25 Saturdays', rankedTopN: 25 }] }) });
    queueProviderRemapMock.mockResolvedValue({ data: { job: { id: 'job-remap' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');

    const blocked = await screen.findByTestId('root-admin-league-sync-dialog-provider-blocked');
    expect(blocked).toHaveTextContent('Top 25 Saturdays (top 25)');
    expect(screen.getByTestId('root-admin-league-sync-dialog-provider-save')).toBeDisabled();
    await userEvent.click(within(blocked).getByTestId('root-admin-league-sync-dialog-provider-remap'));
    await waitFor(() => expect(queueProviderRemapMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' }, body: { syncProviderLeagueId: OTHER_FEED.providerLeagueId, syncKinds: ['SCORES'] } })));
    expect(await screen.findByTestId('root-admin-league-sync-dialog-provider-remap-result')).toHaveTextContent('Re-mapping queued');
  });

  it('holds a provider change that would strand a running Clutch Card, listing it by name under its blocker, and how many more there are', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview({ state: 'BLOCKED', blockers: ['CLUTCH_CARD_RUNNING'], strandedClutchCards: [{ contestId: '00000000-0000-4000-8000-0000000000f2', name: 'Masters Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a2', sportLeagueName: 'PGA Tour' }], strandedClutchCardTotal: 4 }) });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');

    const blocked = await screen.findByTestId('root-admin-league-sync-dialog-provider-blocked');
    expect(blocked).toHaveTextContent('A Clutch Card not yet final needs player stats the new provider does not send');
    expect(blocked).toHaveTextContent('Masters Clutch Card');
    expect(blocked).toHaveTextContent('and 3 more');
    expect(screen.getByTestId('root-admin-league-sync-dialog-provider-save')).toBeDisabled();
  });

  it('says a provider change is still checking while its re-map runs, and keeps it from being taken', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview({ state: 'CHECKING' }) });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    await userEvent.click(await screen.findByTestId('root-admin-league-sync-open-SCORES'));
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    await userEvent.selectOptions(screen.getByTestId('root-admin-league-sync-dialog-provider-input'), 'Other Feed · NBA');

    expect(await screen.findByTestId('root-admin-league-sync-dialog-provider-checking')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-sync-dialog-provider-save')).toBeDisabled();
  });

  it('chooses a provider for every sync it offers on a league no provider syncs, from the Syncs card, sending no kinds', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({ data: { events: [] } });
    previewSyncProviderChangeMock.mockResolvedValue({ data: changePreview({ syncKinds: ['EVENTS', 'FIELD', 'SCORES'], switching: [] }) });
    selectSyncProvidersMock.mockResolvedValue({ data: { covered: ['EVENTS', 'FIELD', 'SCORES'], uncovered: ['ROSTER', 'BOX_SCORES'] } });
    renderLeaguePage('/manage/sports/basketball/leagues/summer/events', SEASONS, NOT_SYNCED);

    await userEvent.click(await screen.findByTestId('root-admin-league-syncs-choose-provider'));
    const section = await screen.findByTestId('root-admin-league-syncs-provider');
    await screen.findByRole('option', { name: 'Other Feed · NBA' });
    expect(within(section).queryByRole('option', { name: 'Off' })).not.toBeInTheDocument();
    await userEvent.selectOptions(within(section).getByTestId('root-admin-league-syncs-provider-input'), 'Other Feed · NBA');
    expect(await within(section).findByTestId('root-admin-league-syncs-provider-ready')).toHaveTextContent('Not synced: Rosters, Box scores');
    await userEvent.click(within(section).getByTestId('root-admin-league-syncs-provider-save'));

    await waitFor(() => expect(selectSyncProvidersMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'summer' }, body: { providerLeagueId: OTHER_FEED.providerLeagueId } })));
    expect(previewSyncProviderChangeMock).toHaveBeenCalledWith(expect.objectContaining({ query: { providerLeagueId: OTHER_FEED.providerLeagueId } }));
  });

  it('opens the Events grid on the current season, with every column and no way to make an event by hand, and a row leads to its event page', async () => {
    listSportLeagueEventOverviewsMock.mockResolvedValue({
      data: { events: [event({ id: 'evt-old', name: 'NBA Cup 2026', sportLeagueSeasonId: 's2026', status: 'COMPLETED', releaseMode: 'MANUAL', releaseAtKind: 'ACTUAL' }), event({})] },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/events');

    const row = await screen.findByTestId('root-admin-league-event-evt-1');
    expect(screen.queryByTestId('root-admin-league-event-evt-old')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-events-filter-summary')).toHaveTextContent('Season');
    expect(screen.getByTestId('root-admin-league-events-table-row-count')).toHaveTextContent(/^1 of 2 events$/);
    // A test event comes from its loaded documents (#3290), so the grid offers no New test event.
    expect(screen.queryByTestId('root-admin-league-events-new-test-event')).not.toBeInTheDocument();
    expect(columnHeaders('root-admin-league-events-table')).toEqual(
      expect.arrayContaining(['Event', 'Season', 'Starts', 'Status', 'Release', 'Release date', 'Field', 'Issues', 'Last synced']),
    );
    expect(within(row).getByText('Auto')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('root-admin-league-events-filter-summary-clear-all'));
    expect(await screen.findByTestId('root-admin-league-event-evt-old')).toBeInTheDocument();
  });

  it('gives a team league\'s Participants grid Short name, never Country, and opens a participant in view mode, then Edit and Save', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({})] } });
    updateParticipantMock.mockResolvedValue({ data: { participant: { id: 'p-bos' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const row = await screen.findByTestId('root-admin-league-participant-p-bos');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(
      expect.arrayContaining(['Participant', 'Short name', 'Feed id', 'Last in feed', 'Added by', 'Added']),
    );
    expect(columnHeaders('root-admin-league-participants-table')).not.toContain('Country');

    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-participant');
    expect(within(dialog).getByTestId('root-admin-league-participant-short-name')).toHaveTextContent('BOS');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-edit'));
    expect(within(dialog).queryByTestId('root-admin-league-participant-name-input')).not.toBeInTheDocument();
    const shortName = within(dialog).getByTestId('root-admin-league-participant-shortName-input');
    await userEvent.clear(shortName);
    await userEvent.type(shortName, 'Celtics');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-save'));

    await waitFor(() => expect(updateParticipantMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'p-bos' },
      body: { shortName: 'Celtics' },
    })));
  });

  it('gives a league\'s Participants grid an Abbreviation column when a team has one', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({
      data: { participants: [participant({ abbreviation: 'BOS' })] },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    await screen.findByTestId('root-admin-league-participant-p-bos');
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

    const row = await screen.findByTestId('root-admin-league-participant-p-mahomes');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(expect.arrayContaining(['Team', 'Position']));
    expect(within(row).getByText('Kansas City Chiefs')).toBeInTheDocument();
    expect(within(row).getByText('QB')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-participant-p-free')).queryByText('Kansas City Chiefs')).not.toBeInTheDocument();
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

    const row = await screen.findByTestId('root-admin-league-participant-p-mahomes');
    expect(columnHeaders('root-admin-league-participants-table')).toEqual(expect.arrayContaining(['Rating', 'Rated as of']));
    expect(within(row).getByText('18.5')).toBeInTheDocument();
    expect(within(row).getByText('Week 5')).toBeInTheDocument();
    unmount();

    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [mahomes(null)] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');
    await screen.findByTestId('root-admin-league-participant-p-mahomes');
    expect(columnHeaders('root-admin-league-participants-table')).not.toEqual(expect.arrayContaining(['Rating']));
  });

  it('shows a team\'s abbreviation and rank in its details, and a player no feed has listed as never in the feed with no short name', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({
      data: {
        participants: [
          participant({ abbreviation: 'BOS', ranking: 3 }),
          participant({ id: 'p-tatum', name: 'Jayson Tatum', participantType: 'INDIVIDUAL', shortName: null, lastInFeedAt: null, feedId: null }),
        ],
      },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const team = await screen.findByTestId('root-admin-league-participant-p-bos');
    await userEvent.click(within(team).getByRole('button', { name: 'Open details' }));
    const teamDialog = await screen.findByTestId('root-admin-league-participant');
    expect(within(teamDialog).getByText('Abbreviation')).toBeInTheDocument();
    expect(within(teamDialog).getByTestId('root-admin-league-participant-rank')).toHaveTextContent('3');
    await userEvent.click(within(teamDialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-participant')).not.toBeInTheDocument());

    const player = screen.getByTestId('root-admin-league-participant-p-tatum');
    await userEvent.click(within(player).getByRole('button', { name: 'Open details' }));
    const playerDialog = await screen.findByTestId('root-admin-league-participant');
    expect(within(playerDialog).queryByText('Abbreviation')).not.toBeInTheDocument();
    expect(within(playerDialog).getByTestId('root-admin-league-participant-short-name')).toHaveTextContent('—');
    expect(within(playerDialog).getByTestId('root-admin-league-participant-rank')).toHaveTextContent('Unranked');
    expect(within(playerDialog).getByText('Never')).toBeInTheDocument();
  });

  it('keeps the participant dialog in Edit, saying the save failed, when a rank change is refused', async () => {
    listSportLeagueParticipantOverviewsMock.mockResolvedValue({ data: { participants: [participant({})] } });
    updateParticipantMock.mockResolvedValue({ error: { error: { code: 'VALIDATION_ERROR', kind: 'INVALID_REQUEST', message: 'Rank refused.' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/participants');

    const row = await screen.findByTestId('root-admin-league-participant-p-bos');
    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-participant');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-edit'));
    const rank = within(dialog).getByTestId('root-admin-league-participant-ranking-input');
    expect(rank).toHaveAttribute('inputmode', 'numeric');
    await userEvent.type(rank, '4');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-participant-save'));

    expect(await within(dialog).findByText('Save failed')).toBeInTheDocument();
    expect(updateParticipantMock).toHaveBeenCalledWith(expect.objectContaining({ body: { ranking: 4 } }));
  });

  it('opens a contest template in view mode, and Edit then Cancel returns to view without saving', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template()] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/contest-templates');

    const row = await screen.findByTestId('root-admin-league-contest-template-nba-bracket');
    expect(listContestConfigTemplatesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sportLeagueId: 'nba' } }));
    expect(within(row).getByText('Bracket')).toBeInTheDocument();
    expect(within(row).getByText('On')).toBeInTheDocument();

    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-contest-template');
    expect(within(dialog).getByTestId('root-admin-league-contest-template-status')).toHaveTextContent('On');

    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-edit'));
    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-league-contest-template-status-input'), 'off');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(within(dialog).getByTestId('root-admin-league-contest-template-status')).toHaveTextContent('On');
    expect(updateContestConfigTemplateMock).not.toHaveBeenCalled();
  });

  it('lists the league\'s phases with their competitions and its slots in the API\'s order, each named by its proper name or the word for its kind and showing its competition, opens a slot to read with whether it is a neutral site and no Edit, and closes it on Escape', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    const phasesTable = await screen.findByTestId('root-admin-league-structure-phases-table');
    expect(getSportLeagueStructureMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    expect(within(phasesTable).getByTestId('root-admin-league-structure-phase-PRESEASON')).toHaveTextContent('No');
    expect(within(phasesTable).getByTestId('root-admin-league-structure-phase-POSTSEASON')).toHaveTextContent('PLAYOFFS');
    const slots = within(screen.getByTestId('root-admin-league-structure-slots-table')).getAllByTestId(/^root-admin-league-structure-slot-/);
    expect(slots.map((row) => row.getAttribute('data-testid'))).toEqual(['WEEK_1', 'SEMIFINAL', 'FINAL'].map((key) => `root-admin-league-structure-slot-${key}`));
    ['Week 1', 'Semifinal', 'NBA Finals'].forEach((label, index) => expect(slots[index]).toHaveTextContent(label));
    expect(within(screen.getByTestId('root-admin-league-structure-slot-FINAL')).getByText('Best of · 7 games')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-slot-FINAL')).getByText('PLAYOFFS')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-league-structure-slot-WEEK_1')).getByText('BALLDONTLIE nba · Calendar week')).toBeInTheDocument();

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-slot-FINAL')).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-slot');
    expect(within(dialog).getByTestId('root-admin-league-structure-slot-mappings')).toHaveTextContent('BALLDONTLIE nba · Season place Postseason · 5');
    expect(dialog).toHaveTextContent(/Neutral site\s*No/);
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-slot')).not.toBeInTheDocument());
  });

  it('shows a neutral-site slot as one, a slot no provider matches as matched by none, and a squares slot as one, each in its slot\'s view', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    await userEvent.click(within(await screen.findByTestId('root-admin-league-structure-slot-SEMIFINAL')).getByRole('button', { name: 'Open details' }));
    const semifinal = await screen.findByTestId('root-admin-league-structure-slot');
    expect(semifinal).toHaveTextContent(/Neutral site\s*Yes/);
    expect(within(semifinal).getByTestId('root-admin-league-structure-slot-mappings')).toHaveTextContent('No provider');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-slot')).not.toBeInTheDocument());

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-slot-WEEK_1')).getByRole('button', { name: 'Open details' }));
    expect(await screen.findByTestId('root-admin-league-structure-slot')).toHaveTextContent(/Squares\s*Yes/);
  });

  it('lists the league\'s Seasons latest first under its time zone, opens one to read with its provider ids and no Edit, and lists the current Season\'s slots', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    const seasonsTable = await screen.findByTestId('root-admin-league-structure-seasons-table');
    expect(listSportLeagueSeasonsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    expect(screen.getByTestId('root-admin-league-structure-seasons-facts')).toHaveTextContent('America/New_York');
    expect(within(seasonsTable).getAllByTestId(/^root-admin-league-structure-season-\d+$/).map((row) => row.getAttribute('data-testid')))
      .toEqual(['root-admin-league-structure-season-2027', 'root-admin-league-structure-season-2026']);
    expect(within(screen.getByTestId('root-admin-league-structure-season-slots-table')).getByTestId('root-admin-league-structure-season-slot-slot-week-1')).toHaveTextContent('Week 1');

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-season-2027')).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-season');
    expect(dialog).toHaveTextContent('BALLDONTLIE nba · 2026');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('offers Add next Season on the Structure tab of a league with a selected provider, with the proposed values filled in', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    getNextSportLeagueSeasonProposalMock.mockResolvedValue({ data: { previousName: '2027-28', previousProviderSeasonId: '2027', championshipYear: 2029, startsAt: null, endsAt: null } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    expect(await screen.findByTestId('root-admin-next-season-create')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('root-admin-next-season-create-year')).toHaveValue('2029'));
    expect(getNextSportLeagueSeasonProposalMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
  });

  it('hides Add next Season on the Structure tab of a league with no selected provider', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    renderLeaguePage('/manage/sports/basketball/leagues/summer/structure');

    expect(await screen.findByTestId('root-admin-league-structure-seasons-table')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-next-season-create')).not.toBeInTheDocument();
    expect(getNextSportLeagueSeasonProposalMock).not.toHaveBeenCalled();
  });

  it('shows each slot\'s match format, whether its games can end tied and its periods, in the grid and its dialog', async () => {
    const phases: SportLeaguePhaseDefinitionDto[] = [{
      id: '00000000-0000-4000-8000-00000000c010', phase: 'REGULAR', isSynced: true, competitions: [{
        id: '00000000-0000-4000-8000-00000000a110', code: 'REGULAR', orderIndex: 1, conferenceId: null, eventGrouping: 'EVENT_PER_SLOT', fieldSource: 'FEED', slots: [
          { ...STRUCTURE_SLOT, id: '00000000-0000-4000-8000-00000000d010', key: 'WEEK_1', slotKind: 'WEEK', weekNumber: 1, canEndTied: true, periodUnit: 'HALF', periodCount: 2 },
          { ...STRUCTURE_SLOT, id: '00000000-0000-4000-8000-00000000d011', key: 'MONACO', slotKind: 'TOURNAMENT', name: 'Monaco Grand Prix', matchFormat: 'FIELD', periodUnit: null, periodCount: null },
        ],
      }],
    }];
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    expect(await screen.findByTestId('root-admin-league-structure-slot-WEEK_1')).toHaveTextContent(/Head to head.*Yes.*Halves · 2/);
    const race = screen.getByTestId('root-admin-league-structure-slot-MONACO');
    expect(race).toHaveTextContent(/Field.*No.*No periods/);

    await userEvent.click(within(race).getByRole('button', { name: 'Open details' }));
    expect(await screen.findByTestId('root-admin-league-structure-slot-facts')).toHaveTextContent(/Format.*Field.*Can tie.*No.*Periods.*No periods/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-slot')).not.toBeInTheDocument());

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-slot-WEEK_1')).getByRole('button', { name: 'Open details' }));
    expect(await screen.findByTestId('root-admin-league-structure-slot-facts')).toHaveTextContent(/Format.*Head to head.*Can tie.*Yes.*Periods.*Halves · 2/);
  });

  it('opens a phase to read with its slot count, closes it on Escape, and says so when a slot has no provider', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    const regular = await screen.findByTestId('root-admin-league-structure-phase-REGULAR');
    await userEvent.click(within(regular).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-phase');
    expect(within(dialog).getByTestId('root-admin-league-structure-phase-facts')).toHaveTextContent(/Regular season.*Yes.*1/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-phase')).not.toBeInTheDocument());

    await userEvent.click(within(screen.getByTestId('root-admin-league-structure-slot-SEMIFINAL')).getByRole('button', { name: 'Open details' }));
    expect(await screen.findByTestId('root-admin-league-structure-slot-mappings')).toHaveTextContent('No provider');
  });

  it('lists the league\'s positions in the API\'s order with whether each is picked into fields and its provider codes, and opens one to read with no Edit', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: POSITIONS } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    const table = await screen.findByTestId('root-admin-league-structure-positions-table');
    expect(listSportLeaguePositionsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    const rows = within(table).getAllByTestId(/^root-admin-league-structure-position-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['QB', 'K'].map((code) => `root-admin-league-structure-position-${code}`));
    expect(rows[0]).toHaveTextContent(/QB.*Yes.*BALLDONTLIE nfl · QB/);
    expect(rows[1]).toHaveTextContent(/K.*No/);

    await userEvent.click(within(rows[1]).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-position');
    expect(within(dialog).getByTestId('root-admin-league-structure-position-codes')).toHaveTextContent('No provider');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-league-structure-position-facts')).toHaveTextContent(/K.*No/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-position')).not.toBeInTheDocument());

    await userEvent.click(within(rows[0]).getByRole('button', { name: 'Open details' }));
    expect(await screen.findByTestId('root-admin-league-structure-position-facts')).toHaveTextContent(/QB.*Yes.*BALLDONTLIE nfl · QB/);
  });

  it('says the positions could not load while the league\'s phases and slots still show', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: STRUCTURE } });
    listSportLeaguePositionsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    expect(await screen.findByTestId('root-admin-league-structure-positions-state-error')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-league-structure-phases-table')).toBeInTheDocument();
  });

  it('lists the league\'s conferences in the API\'s order with their divisions and provider codes, and opens one to read with its description and each division\'s codes, with no Edit', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: [] } });
    listSportLeagueConferencesMock.mockResolvedValue({ data: { conferences: CONFERENCES } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    const table = await screen.findByTestId('root-admin-league-structure-conferences-table');
    expect(listSportLeagueConferencesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportLeagueId: 'nba' } }));
    const rows = within(table).getAllByTestId(/^root-admin-league-structure-conference-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['AFC', 'NFC'].map((code) => `root-admin-league-structure-conference-${code}`));
    expect(rows[0]).toHaveTextContent(/American Football Conference.*AFC.*AFC East, AFC North.*BALLDONTLIE nfl · AFC/);

    await userEvent.click(within(rows[0]).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-structure-conference');
    expect(within(dialog).getByText('One of the NFL\'s two conferences.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-league-structure-division-EAST')).toHaveTextContent('AFC East (EAST) · BALLDONTLIE nfl · EAST');
    expect(within(dialog).getByTestId('root-admin-league-structure-division-NORTH')).toHaveTextContent('AFC North (NORTH) · No provider');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-structure-conference')).not.toBeInTheDocument());

    await userEvent.click(within(rows[1]).getByRole('button', { name: 'Open details' }));
    const nfc = await screen.findByTestId('root-admin-league-structure-conference');
    expect(within(nfc).getByTestId('root-admin-league-structure-conference-codes')).toHaveTextContent('No provider');
    expect(within(nfc).getByTestId('root-admin-league-structure-conference-divisions')).toHaveTextContent('No divisions');
  });

  it('says the conferences could not load while the league\'s positions still show, and says so for a league with none', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ data: { phases: [] } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: POSITIONS } });
    listSportLeagueConferencesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    const { unmount } = renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    expect(await screen.findByTestId('root-admin-league-structure-conferences-state-error')).toBeInTheDocument();
    expect(await screen.findByTestId('root-admin-league-structure-position-QB')).toBeInTheDocument();
    unmount();

    listSportLeagueConferencesMock.mockResolvedValue({ data: { conferences: [] } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');
    expect(await screen.findByText('No conferences for this league.')).toBeInTheDocument();
  });

  it('says the phases and slots could not load while the league\'s positions still show', async () => {
    getSportLeagueStructureMock.mockResolvedValue({ error: { error: { code: 'INTERNAL', kind: 'INVALID_REQUEST', message: 'down' } } });
    listSportLeaguePositionsMock.mockResolvedValue({ data: { positions: POSITIONS } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/structure');

    expect(await screen.findByTestId('root-admin-league-structure-state-error')).toBeInTheDocument();
    expect(await screen.findByTestId('root-admin-league-structure-position-QB')).toBeInTheDocument();
  });

  it('shows the league default switched off as Default and Off, keeps the dialog open with the refusal when its save is refused, and closes on Escape', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template({ isDefault: true, active: false })] } });
    updateContestConfigTemplateMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND', kind: 'NOT_FOUND', message: 'Contest template not found.' } },
      response: { status: 404 },
    });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/contest-templates');

    const row = await screen.findByTestId('root-admin-league-contest-template-nba-bracket');
    expect(within(row).getByText('Default')).toBeInTheDocument();
    expect(within(row).getByText('Off')).toBeInTheDocument();

    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-contest-template');
    expect(within(dialog).getByTestId('root-admin-league-contest-template-default')).toHaveTextContent('Yes');
    expect(within(dialog).getByTestId('root-admin-league-contest-template-status')).toHaveTextContent('Off');

    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-edit'));
    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-league-contest-template-status-input'), 'on');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-save'));

    await waitFor(() => expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'leaguePage.contestTemplate.failed' }),
      'Contest template update was refused',
    ));
    expect(updateContestConfigTemplateMock).toHaveBeenCalledWith(expect.objectContaining({ body: { active: true } }));
    expect(screen.getByTestId('root-admin-league-contest-template')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-league-contest-template')).not.toBeInTheDocument());
  });

  it('saves a contest template\'s Default alone', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template()] } });
    updateContestConfigTemplateMock.mockResolvedValue({ data: { template: template({ isDefault: true }) } });
    renderLeaguePage('/manage/sports/basketball/leagues/nba/contest-templates');

    const row = await screen.findByTestId('root-admin-league-contest-template-nba-bracket');
    await userEvent.click(within(row).getByRole('button', { name: 'Open details' }));
    const dialog = await screen.findByTestId('root-admin-league-contest-template');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-edit'));
    await userEvent.selectOptions(within(dialog).getByTestId('root-admin-league-contest-template-default-input'), 'yes');
    await userEvent.click(within(dialog).getByTestId('root-admin-league-contest-template-save'));

    await waitFor(() => expect(updateContestConfigTemplateMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { templateId: template().id },
      body: { isDefault: true },
    })));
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
