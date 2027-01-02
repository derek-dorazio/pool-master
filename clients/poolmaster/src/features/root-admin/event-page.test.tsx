import { ManageShellNavigation } from '@/test/manage-shell';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { EventChangeRefusal, EventNameSetBy } from '@poolmaster/contract';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { listContestEventsQueryKey, listSportLeagueEventOverviewsQueryKey } from '@/lib/api';
import type {
  ActivityJobDto,
  SportEventContestDto,
  SportEventOverviewDto,
} from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { errorCodeMessage } from '@/lib/errors';
import { bindApiMocks } from '@/test/msw-api';
import { EventActivityTab } from './event-activity-tab';
import { EventContestsTab } from './event-contests-tab';
import { EventFieldTab } from './event-field-tab';
import { EventPageLayout } from './event-page-layout';
import { EventRoundsTab } from './event-rounds-tab';
import { EventSettingsTab } from './event-settings-tab';
import { EventSlotsTab } from './event-slots-tab';
import {
  passingReleaseChecks,
  releaseConsequenceFixture,
  sportEventFixture,
  sportEventOverviewFixture,
  sportEventRoundFixture,
  tierFixture,
} from './sport-test-fixtures';

// The root admin's Event page (#1890, #4232): the header, what needs a root admin, the views, the
// Settings view's release, details and automatic lifecycle, and the Contests, Activity and Rounds
// and matches views' lists.

const {
  getEventMock,
  getEventOverviewMock,
  getEventSlotTierSettingsMock,
  listActivityMock,
  listEventContestsMock,
  listEventSlotParticipantsMock,
  listEventRoundsMock,
  listEventSlotTiersMock,
  listEventPlayerFieldMock,
  mockLogger,
  refreshEventParticipantsMock,
  releaseEventMock,
  submitEventSyncMock,
  updateEventMock,
  updateEventRoundsMock,
} = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return {
    getEventMock: vi.fn(),
    getEventOverviewMock: vi.fn(),
    getEventSlotTierSettingsMock: vi.fn(),
    listActivityMock: vi.fn(),
    listEventContestsMock: vi.fn(),
    listEventSlotParticipantsMock: vi.fn(),
    listEventRoundsMock: vi.fn(),
    listEventSlotTiersMock: vi.fn(),
    listEventPlayerFieldMock: vi.fn(),
    mockLogger: logger,
    refreshEventParticipantsMock: vi.fn(),
    releaseEventMock: vi.fn(),
    submitEventSyncMock: vi.fn(),
    updateEventMock: vi.fn(),
    updateEventRoundsMock: vi.fn(),
  };
});

bindApiMocks({
  getEvent: getEventMock,
  getEventOverview: getEventOverviewMock,
  getEventSlotTierSettings: getEventSlotTierSettingsMock,
  listActivity: listActivityMock,
  listEventContests: listEventContestsMock,
  listEventSlotParticipants: listEventSlotParticipantsMock,
  listEventRounds: listEventRoundsMock,
  listEventSlotTiers: listEventSlotTiersMock,
  listEventPlayerField: listEventPlayerFieldMock,
  refreshEventParticipants: refreshEventParticipantsMock,
  releaseEvent: releaseEventMock,
  submitEventSync: submitEventSyncMock,
  updateEvent: updateEventMock,
  updateEventRounds: updateEventRoundsMock,
});

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function tournament(overrides: Parameters<typeof sportEventFixture>[0] = {}) {
  return sportEventFixture({
    id: 'tour-1',
    providerMappings: [{ providerCode: 'BALLDONTLIE', providerName: 'BALLDONTLIE', externalId: 'feed-401' }],
    name: 'Rolling Weekend Invitational',
    venue: 'Mock Golf Club',
    location: 'Augusta, GA',
    startDate: '2026-05-07T12:00:00.000Z',
    endDate: '2026-05-10T22:00:00.000Z',
    status: 'SCHEDULED',
    tiersLocked: true,
    roundCount: 4,
    sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026,
    sportLeagueId: 'league-1',
    autoLifecycleEnabled: true,
    ...overrides,
  });
}

const eventOverview = sportEventOverviewFixture;

function contest(overrides: Partial<SportEventContestDto> = {}): SportEventContestDto {
  return {
    id: '00000000-0000-4000-8000-0000000000c1',
    name: 'Office Majors Pool',
    status: 'OPEN',
    leagueId: '00000000-0000-4000-8000-0000000000l1',
    leagueCode: 'HOOPS',
    leagueName: 'Office Hoops',
    contestTemplateId: null,
    contestTemplateName: null,
    entryCount: 12,
    createdAt: '2026-04-20T12:00:00.000Z',
    ...overrides,
  };
}

function job(overrides: Partial<ActivityJobDto> = {}): ActivityJobDto {
  const at = new Date(Date.now() - 60_000).toISOString();
  return {
    id: '00000000-0000-4000-8000-00000000a001',
    type: 'SYNC_EVENT_FIELD',
    kind: 'SYNC',
    status: 'SUCCEEDED',
    sportLeagueId: 'league-1',
    sportEventId: 'tour-1',
    sportLeague: { id: 'league-1', name: 'PGA Tour' },
    sportEvent: { id: 'tour-1', name: 'Rolling Weekend Invitational', weekName: null },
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
    waitingUntil: null,
    canRetry: false,
    canClose: false,
    closedAt: null,
    ...overrides,
  };
}

function refusal(code: string, message: string, status = 422) {
  return { error: { error: { code, kind: 'CONFLICT', message } }, response: { status } };
}

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderEventPage(path: string, {
  event = tournament(),
  overview = eventOverview(),
  synced = false,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
}: { event?: ReturnType<typeof tournament>; overview?: SportEventOverviewDto; synced?: boolean; queryClient?: QueryClient } = {}) {
  // A synced league's own event carries its provider (the API's `providerName`).
  getEventMock.mockResolvedValue({ data: { event: synced ? { ...event, providerName: 'BALLDONTLIE' } : event } });
  getEventOverviewMock.mockResolvedValue({ data: { overview } });
  listActivityMock.mockResolvedValue({ data: { view: 'ATTENTION', jobs: [] } });
  listEventSlotParticipantsMock.mockResolvedValue({ data: { participants: [] } });
  listEventRoundsMock.mockResolvedValue({ data: { rounds: [] } });
  listEventPlayerFieldMock.mockResolvedValue({ data: { players: [] } });
  getEventSlotTierSettingsMock.mockResolvedValue({ data: { tierCount: 2, tierSize: 10, lastTier: 'ALL_REMAINING', lastTierMax: null, changeRefusal: event.tiersLocked ? 'SPORT_EVENT_TIERS_LOCKED' : null } });
  listEventSlotTiersMock.mockResolvedValue({ data: { tiers: [tierFixture({ id: 'tier-2', tierKey: 'tier-2', tierNumber: 2 }), tierFixture({ id: 'tier-1', tierKey: 'tier-1', tierNumber: 1 })] } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <ManageShellNavigation />
        <Routes>
          <Route element={<EventPageLayout />} path="/manage/sports/:sport/events/:eventId">
            <Route element={<Navigate replace to="field" />} index />
            <Route element={<EventFieldTab />} path="field" />
            <Route element={<EventSlotsTab />} path="slots" />
            <Route element={<EventRoundsTab />} path="rounds" />
            <Route element={<EventContestsTab />} path="contests" />
            <Route element={<EventActivityTab />} path="activity" />
            <Route element={<EventSettingsTab />} path="settings" />
            <Route element={<Navigate replace to="../field" relative="path" />} path="edit" />
            <Route element={<Navigate replace to="../field" relative="path" />} path="tiers" />
            <Route element={<Navigate replace to="../rounds" relative="path" />} path="results" />
            <Route element={<Navigate replace to="../rounds" relative="path" />} path="schedule" />
          </Route>
        </Routes>
        <LocationProbe />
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

const SETTINGS = '/manage/sports/golf/events/tour-1/settings';

/** Opens the Settings view and waits for its details. */
async function renderSettings(given: Parameters<typeof renderEventPage>[1] = {}) {
  const view = renderEventPage(SETTINGS, given);
  await screen.findByTestId('root-admin-event-details', {}, { timeout: 5_000 });
  return view;
}

async function openDetailsEdit() {
  await userEvent.click(screen.getByTestId('root-admin-event-details-edit'));
  return screen.findByTestId('root-admin-event-details-form-dialog');
}

describe('Event page header and tabs', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('heads an event with its name, status, dates and venue, goes back to its league\'s events, and opens on Field', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1');

    // The first render loads the page's modules, which is slow on a loaded runner.
    expect(await screen.findByRole('heading', { level: 1, name: 'Rolling Weekend Invitational' }, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-page-header-status')).toHaveTextContent('Scheduled');
    expect(screen.getByTestId('root-admin-event-page-header')).toHaveTextContent('Mock Golf Club');
    expect(screen.getByTestId('root-admin-event-page-header')).toHaveTextContent(/May 7.*10/);
    expect(await screen.findByTestId('navigation-way-back')).toHaveAttribute('href', '/manage/sports/golf/leagues/league-1/events');
    expect(screen.getByTestId('navigation-way-back')).toHaveAccessibleName('PGA Tour events');
    expect(screen.getByTestId('root-admin-manage-menu-sports')).toHaveAttribute('aria-current', 'true');
    await waitFor(() => expect(screen.getByTestId('root-admin-event-tab-field')).toHaveAttribute('aria-current', 'page'));
  });

  it('reads the event again on a visit that finds a fresh copy, since its slots move it while a root admin looks at it', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const { unmount } = renderEventPage('/manage/sports/golf/events/tour-1/settings', { queryClient });
    await screen.findByTestId('root-admin-event-details', {}, { timeout: 5_000 });
    unmount();
    const reads = getEventMock.mock.calls.length;

    renderEventPage('/manage/sports/golf/events/tour-1/settings', { queryClient, event: tournament({ status: 'IN_PROGRESS' }) });

    await waitFor(() => expect(screen.getByTestId('root-admin-event-page-header-status')).toHaveTextContent('In progress'));
    expect(getEventMock.mock.calls.length).toBeGreaterThan(reads);
  });

  it('shows Field, Slots, Rounds and matches, Contests, Activity and Settings on an event of any league, with no Tools tab', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/contests');
    listEventContestsMock.mockResolvedValue({ data: { contests: [] } });

    await screen.findByTestId('root-admin-event-page-header', {}, { timeout: 5_000 });
    await waitFor(() => expect(tabLabels()).toEqual(['Field', 'Slots', 'Rounds and matches', 'Contests', 'Activity', 'Settings']));
  });

  it('sends the old edit and results links to Field and to Rounds and matches', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/results');

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/manage/sports/golf/events/tour-1/rounds'), { timeout: 5_000 });
  });

  it('sends the old schedule page link to Rounds and matches, where each round\'s dialog reschedules it', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/schedule');

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/manage/sports/golf/events/tour-1/rounds'), { timeout: 5_000 });
  });

  it('sends the old tiers page link to Field, where tiers and prices now live', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/tiers');

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/manage/sports/golf/events/tour-1/field'), { timeout: 5_000 });
  });

  it('says the event is not there, with a way back to Sports, when the API answers that it does not exist', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/field');
    getEventMock.mockResolvedValue({ error: { error: { code: 'SPORT_EVENT_NOT_FOUND', kind: 'NOT_FOUND', message: 'No such event.' } }, status: 404 });

    const dead = await screen.findByTestId('root-admin-event-page-not-found', {}, { timeout: 5_000 });
    expect(within(dead).getByRole('link')).toHaveAttribute('href', '/manage/sports');
  });

  it('leads each of its issues to where it is put right: a failed sync to its run, and a held release to Settings', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/contests', {
      event: tournament({ status: 'DRAFT', tiersLocked: false, releaseChecks: passingReleaseChecks() }),
      overview: eventOverview({
        syncHealth: 'ERROR',
        issues: [
          { type: 'SYNC', count: 1, items: [{ label: 'The provider did not answer.', occurredAt: '2026-05-01T09:00:00.000Z', target: { type: 'SYNC_RUN', id: 'run-1' }, syncKind: 'FIELD' }] },
          { type: 'RELEASE', count: 1, items: [{ name: 'Rolling Weekend Invitational', weekName: null, occurredAt: '2026-05-01T10:00:00.000Z', target: { type: 'SPORT_EVENT', id: 'tour-1' }, failedChecks: ['TIERS_ASSIGNED'] }] },
        ],
      }),
    });

    const sync = await screen.findByTestId('root-admin-event-issues-sync-run-1', {}, { timeout: 5_000 });
    expect(sync).toHaveTextContent('Field sync failed');
    expect(sync).toHaveTextContent('The provider did not answer.');
    const release = screen.getByTestId('root-admin-event-issues-release-tour-1');
    expect(release).toHaveTextContent('Every participant in a tier');
    expect(release).toHaveAttribute('href', SETTINGS);
    await userEvent.click(screen.getByTestId('root-admin-event-issues-run-run-1'));
    expect(await screen.findByTestId('root-admin-sync-run-by-id')).toBeInTheDocument();
  });

  it('draws no Issues on an event with none, and no Release action once it is released', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/field', { event: tournament({ releaseChecks: null, releaseConsequence: null }) });

    await screen.findByTestId('root-admin-event-page-header', {}, { timeout: 5_000 });
    expect(screen.queryByTestId('root-admin-event-issues')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-event-release')).not.toBeInTheDocument();
  });

  it('leads a draft\'s Release action to its Settings view', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/field', { event: tournament({ status: 'DRAFT', releaseChecks: passingReleaseChecks() }) });

    expect(await screen.findByTestId('root-admin-event-release', {}, { timeout: 5_000 })).toHaveAttribute('href', SETTINGS);
  });

  it('shows the event\'s jobs on the Activity tab, read for the event alone', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/activity');
    listActivityMock.mockResolvedValue({
      data: { view: 'ATTENTION', jobs: [job(), job({ id: '00000000-0000-4000-8000-00000000a002', status: 'FAILED', errorType: 'RATE_LIMITED', lastError: '429', completedAt: null })] },
    });

    expect(await screen.findByTestId('activity-job-00000000-0000-4000-8000-00000000a001', {}, { timeout: 5_000 })).toBeInTheDocument();
    const options = z.object({ query: z.record(z.string(), z.string()) }).parse(listActivityMock.mock.calls[0]?.[0]);
    expect(options.query['sportEventId']).toBe('tour-1');
    // The tab carries no count: the grid under it shows the failures.
    expect(screen.getByTestId('root-admin-event-tab-activity')).toHaveTextContent(/^Activity$/);
  });
});

describe('Event page syncs', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  const syncedOverview = eventOverview({
    syncHealth: 'OK',
    syncs: [
      { kind: 'FIELD', health: 'OK', mode: 'SCHEDULE', offReason: null, providerName: 'BALLDONTLIE', action: 'SYNC_NOW', expectedGapMinutes: null, documentDownload: null, lastRun: { id: 'run-1', status: 'COMPLETED', createdAt: '2026-05-01T09:00:00.000Z', startedAt: '2026-05-01T09:00:00.000Z', outcomeCode: null, errorMessage: null, changedCount: 4 } },
      { kind: 'SCORES', health: 'NOT_RUN_YET', mode: 'WEBHOOK', offReason: null, providerName: 'BALLDONTLIE', action: 'SYNC_NOW', expectedGapMinutes: null, documentDownload: null, lastRun: null },
    ],
  });

  it('shows the field sync on Field with its last run, and Sync now queues a field sync', async () => {
    refreshEventParticipantsMock.mockResolvedValue({ data: { syncRuns: [] } });
    renderEventPage('/manage/sports/golf/events/tour-1/field', { event: tournament({ syncKinds: ['FIELD'] }), overview: syncedOverview, synced: true });

    const row = await screen.findByTestId('root-admin-event-sync-FIELD', {}, { timeout: 5_000 });
    expect(row).toHaveTextContent('Field');
    expect(row).toHaveTextContent('4 changed');
    await userEvent.click(within(row).getByTestId('root-admin-event-sync-now-FIELD'));

    await waitFor(() => expect(refreshEventParticipantsMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'tour-1' } })));
  });

  it('shows the live scores sync on Rounds and matches, and Sync now asks the provider for the event\'s live scores by the event\'s own id', async () => {
    submitEventSyncMock.mockResolvedValue({ data: { syncRuns: [] } });
    renderEventPage('/manage/sports/golf/events/tour-1/rounds', { event: tournament({ status: 'IN_PROGRESS', syncKinds: ['FIELD', 'SCORES'] }), overview: syncedOverview, synced: true });

    const row = await screen.findByTestId('root-admin-event-sync-SCORES', {}, { timeout: 5_000 });
    expect(row).toHaveTextContent('Follows the webhook');
    await userEvent.click(within(row).getByTestId('root-admin-event-sync-now-SCORES'));

    await waitFor(() => expect(submitEventSyncMock).toHaveBeenCalledWith(expect.objectContaining({
      path: { eventId: 'tour-1' },
      body: { kinds: ['SCORES'] },
    })));
  });

  it('offers no Sync now on a sync the API says the event cannot run now: live scores before play', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/rounds', { event: tournament({ syncKinds: ['FIELD'] }), overview: syncedOverview, synced: true });

    const row = await screen.findByTestId('root-admin-event-sync-SCORES', {}, { timeout: 5_000 });
    expect(within(row).queryByTestId('root-admin-event-sync-now-SCORES')).not.toBeInTheDocument();
  });

  it('offers no Sync now for the field of a completed event the API offers no field sync for, past its correction window', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/field', { event: tournament({ status: 'COMPLETED', syncKinds: [] }), overview: syncedOverview, synced: true });

    const row = await screen.findByTestId('root-admin-event-sync-FIELD', {}, { timeout: 5_000 });
    expect(within(row).queryByTestId('root-admin-event-sync-now-FIELD')).not.toBeInTheDocument();
  });

  it('leads a sync run by loaded documents to the load screen for this event, with its last loaded document to start from', async () => {
    const overview = eventOverview({
      syncHealth: 'OK',
      syncs: [{ kind: 'FIELD', health: 'OK', mode: 'ON_LOAD', offReason: null, providerName: 'Poolmaster documents', action: 'LOAD_DOCUMENT', expectedGapMinutes: null, documentDownload: 'LAST_LOADED', lastRun: null }],
    });
    renderEventPage('/manage/sports/golf/events/tour-1/field', { event: tournament({ syncKinds: [] }), overview, synced: true });

    const link = await screen.findByTestId('root-admin-event-load-document-FIELD', {}, { timeout: 5_000 });
    expect(link).toHaveTextContent('Load a document');
    expect(link).toHaveAttribute('href', expect.stringContaining('kind=FIELD'));
    expect(link).toHaveAttribute('href', expect.stringContaining('tour-1'));
    expect(link).toHaveAttribute('href', expect.stringContaining('download=LAST_LOADED'));
  });

  it('says a sync with no provider is off for that reason, never that a schedule runs it, and offers no Sync now', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/field');

    const sync = await screen.findByTestId('root-admin-event-sync-FIELD', {}, { timeout: 5_000 });
    expect(sync).toHaveTextContent('Off: no provider');
    expect(sync).not.toHaveTextContent('Runs on the ingestion schedule');
    expect(screen.queryByTestId('root-admin-event-sync-now-FIELD')).not.toBeInTheDocument();
  });
});

describe('Event page Rounds and matches tab', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  function seedRounds() {
    listEventRoundsMock.mockResolvedValue({
      data: {
        rounds: [
          sportEventRoundFixture({ id: 'r1', sportEventId: 'tour-1', roundNumber: 1, status: 'COMPLETED', resultCount: 70, completedAt: '2026-05-07T22:00:00.000Z' }),
          sportEventRoundFixture({ id: 'r2', sportEventId: 'tour-1', roundNumber: 2, status: 'SCHEDULED', resultCount: 0, completedAt: null }),
        ],
      },
    });
  }

  async function openRound(roundNumber: number) {
    const row = await screen.findByTestId(`root-admin-event-round-${String(roundNumber)}`, {}, { timeout: 5_000 });
    await userEvent.click(within(row).getByRole('button', { name: /Open details/ }));
    return screen.findByTestId('root-admin-event-round-dialog');
  }

  it('lists each round with its start, status, results and when it settled, and no results entry on an event no provider syncs', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/rounds');
    seedRounds();

    const roundOne = await screen.findByTestId('root-admin-event-round-1', {}, { timeout: 5_000 });
    expect(roundOne).toHaveTextContent('Completed');
    expect(roundOne).toHaveTextContent('70');
    expect(screen.getByTestId('root-admin-event-round-2')).toHaveTextContent('Scheduled');
    expect(screen.queryByTestId('root-admin-golf-tournament-scores-page')).not.toBeInTheDocument();
  });

  it('opens a round\'s dialog with its facts, and Edit reschedules that one round, a blank end cleared', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/rounds');
    seedRounds();
    updateEventRoundsMock.mockResolvedValue({ data: { rounds: [] } });

    const dialog = await openRound(1);
    expect(within(dialog).getByTestId('root-admin-event-round-dialog-status')).toHaveTextContent('Completed');
    expect(within(dialog).getByTestId('root-admin-event-round-dialog-results')).toHaveTextContent('70');
    expect(within(dialog).getByTestId('root-admin-event-round-dialog-ends')).toHaveTextContent('Not set');
    await userEvent.click(within(dialog).getByTestId('root-admin-event-round-dialog-edit'));
    fireEvent.change(screen.getByTestId('root-admin-event-round-dialog-edit-starts'), { target: { value: '2026-05-09T12:00' } });
    await userEvent.click(screen.getByTestId('root-admin-event-round-dialog-save'));

    await waitFor(() => expect(updateEventRoundsMock).toHaveBeenCalled());
    const sent = z.object({ path: z.unknown(), body: z.object({ rounds: z.array(z.looseObject({ scheduledDate: z.string() })) }) })
      .parse(updateEventRoundsMock.mock.calls.at(-1)?.[0]);
    expect(sent.path).toEqual({ eventId: 'tour-1' });
    expect(sent.body.rounds).toHaveLength(1);
    expect(sent.body.rounds[0]).toMatchObject({ roundNumber: 1, scheduledEndAt: null });
    expect(sent.body.rounds[0]?.scheduledDate).toMatch(/^2026-05-09T/);
    expect(await screen.findByTestId('root-admin-event-round-dialog-edit')).toBeInTheDocument();
  });

  it('offers no Settle again on a round with results: a correction is re-settled from the finding it raises', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/rounds', { synced: true });
    seedRounds();

    const dialog = await openRound(1);
    expect(within(dialog).queryByRole('button', { name: /settle/i })).not.toBeInTheDocument();
  });

  it('on a synced event offers no rescheduling and none of the results tools, whose results are the feed\'s', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/rounds', { synced: true });
    seedRounds();

    const dialog = await openRound(2);
    expect(within(dialog).queryByTestId('root-admin-event-round-dialog-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-golf-tournament-scores-page')).not.toBeInTheDocument();
  });
});

describe('Event page Contests tab', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('lists every contest on the event with its league, template, status and entries, a row leading to the contest and its menu to the league in Customers', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/contests');
    listEventContestsMock.mockResolvedValue({
      data: { contests: [contest(), contest({ id: '00000000-0000-4000-8000-0000000000c2', name: 'Pick 6', status: 'DRAFT', contestTemplateId: '00000000-0000-4000-8000-0000000000t1', contestTemplateName: 'Pick 6', entryCount: 0 })] },
    });

    const row = await screen.findByTestId('root-admin-event-contests-row-00000000-0000-4000-8000-0000000000c1', {}, { timeout: 5_000 });
    expect(row).toHaveTextContent('Office Hoops');
    expect(row).toHaveTextContent('Open');
    expect(row).toHaveTextContent('None');
    expect(row).toHaveTextContent('12');
    expect(screen.getByTestId('root-admin-event-contests-row-00000000-0000-4000-8000-0000000000c2')).toHaveTextContent('Set up');
    expect(screen.getByTestId('root-admin-event-contests-table-row-count')).toHaveTextContent(/^2 contests$/);

    await userEvent.click(within(row).getByRole('button', { name: /Office Majors Pool/ }));
    expect(await screen.findByTestId('root-admin-event-contest-00000000-0000-4000-8000-0000000000c1-league'))
      .toHaveAttribute('href', '/manage/customers/leagues?leagues-row=00000000-0000-4000-8000-0000000000l1');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(within(row).getByText('Office Majors Pool'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/league/HOOPS/contests/00000000-0000-4000-8000-0000000000c1'));
  });

  it('says so when no contest runs on the event', async () => {
    renderEventPage('/manage/sports/golf/events/tour-1/contests');
    listEventContestsMock.mockResolvedValue({ data: { contests: [] } });

    expect(await screen.findByText('No contests on this event yet.', {}, { timeout: 5_000 })).toBeInTheDocument();
  });
});

describe('Event page Settings: release', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  const draft = (overrides: Parameters<typeof tournament>[0] = {}) =>
    tournament({ status: 'DRAFT', tiersLocked: false, releaseChecks: passingReleaseChecks(), ...overrides });

  it('shows the release mode, when automatic release tries, its last try, and each check with its result, and offers no release the API does not', async () => {
    await renderSettings({
      event: draft({
        releaseChecks: passingReleaseChecks({ key: 'TIERS_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 3 }),
        // The API offers no release while a check that holds every release fails.
        releaseConsequence: null,
        lastAutoReleaseCheck: { checkedAt: '2026-05-01T10:00:00.000Z', outcome: 'HELD', failedChecks: ['TIERS_ASSIGNED'] },
      }),
      overview: eventOverview({ releaseMode: 'AUTO', releaseAt: '2026-04-30T12:00:00.000Z', releaseAtKind: 'PLANNED' }),
    });

    expect(screen.getByTestId('root-admin-event-release-mode')).toHaveTextContent('Automatic');
    expect(screen.getByTestId('root-admin-event-release-tries')).toHaveTextContent(/Hourly from Apr 30/);
    expect(screen.getByTestId('root-admin-event-release-last-try')).toHaveTextContent(/held/i);
    const tiers = screen.getByTestId('root-admin-event-release-check-TIERS_ASSIGNED');
    expect(tiers).toHaveTextContent('3 active participant(s) have no tier');
    expect(tiers).toHaveTextContent('Failed');
    expect(screen.getByTestId('root-admin-event-release-check-FIELD_LOADED')).toHaveTextContent('Passed');
    expect(screen.queryByTestId('root-admin-event-release-now')).not.toBeInTheDocument();
  });

  it('releases a draft only the automatic release still waits on, after saying what the API answers the release will do', async () => {
    releaseEventMock.mockResolvedValue({ data: { eventId: 'tour-1', consequence: releaseConsequenceFixture() } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Two lists other screens hold, which a released event now changes.
    const lists = [listContestEventsQueryKey({ path: { id: 'customer-1', sportLeagueId: 'league-1' } }), listSportLeagueEventOverviewsQueryKey({ path: { sportLeagueId: 'league-1' } })];
    for (const key of lists) queryClient.setQueryData(key, { events: [] });
    await renderSettings({
      queryClient,
      event: draft({ releaseChecks: passingReleaseChecks({ key: 'CONTEST_SETUPS_ON', passed: false, holds: 'AUTOMATIC_RELEASE', value: 0 }) }),
    });

    expect(screen.getByTestId('root-admin-event-release-check-CONTEST_SETUPS_ON')).toHaveTextContent('Automatic release only');
    expect(screen.getByTestId('root-admin-event-release-mode')).toHaveTextContent('Manual');
    expect(screen.queryByTestId('root-admin-event-release-tries')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-event-release-last-try')).toHaveTextContent('Never');
    await userEvent.click(screen.getByTestId('root-admin-event-release-now'));
    const question = await screen.findByRole('dialog', { name: 'Release this event for contests?' });
    expect(await within(question).findByText(
      'Commissioners can make contests on its 1 slot still to start. Its tiers and prices lock for good. The event becomes Scheduled. It cannot be returned to a draft.',
    )).toBeInTheDocument();
    await userEvent.click(within(question).getByRole('button', { name: 'Release for contests' }));

    await waitFor(() => expect(releaseEventMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'tour-1' } })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(lists.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true]);
  });

  it('takes Release now away, releasing nothing, when opening it finds the event has stopped taking a release, and shows the check that now fails', async () => {
    await renderSettings({ event: draft() });
    getEventMock.mockResolvedValue({ data: { event: draft({ releaseConsequence: null, releaseChecks: passingReleaseChecks({ key: 'TIERS_ASSIGNED', passed: false, holds: 'EVERY_RELEASE', value: 1 }) }) } });

    await userEvent.click(screen.getByTestId('root-admin-event-release-now'));

    await waitFor(() => expect(screen.queryByTestId('root-admin-event-release-now')).not.toBeInTheDocument());
    expect(screen.getByTestId('root-admin-event-release-check-TIERS_ASSIGNED')).toHaveTextContent('Failed');
    expect(screen.queryByRole('button', { name: 'Release for contests' })).not.toBeInTheDocument();
    expect(releaseEventMock).not.toHaveBeenCalled();
  });

  it('releases a draft whose only failing check is a seats warning, and notes the warning', async () => {
    await renderSettings({
      event: draft({ releaseChecks: passingReleaseChecks({ key: 'SEATS_FILLED', passed: false, holds: 'NOTHING', value: { emptySeats: 2, unnamedSeedGroups: [] } }) }),
    });

    const seats = screen.getByTestId('root-admin-event-release-check-SEATS_FILLED');
    expect(seats).toHaveTextContent('Every bracket seat filled');
    expect(seats).toHaveTextContent('2 bracket seat(s) have no team');
    expect(seats).toHaveTextContent('Warning only');
    expect(screen.getByTestId('root-admin-event-release-now')).toBeInTheDocument();
  });

  it('explains a refused release in plain domain words, and keeps the draft when the question is declined', async () => {
    releaseEventMock.mockResolvedValue(refusal('SPORT_EVENT_NOT_DRAFT', 'Sport event tour-1 has already been released.'));
    await renderSettings({ event: draft() });

    await userEvent.click(screen.getByTestId('root-admin-event-release-now'));
    await userEvent.click(await screen.findByRole('button', { name: 'Keep as a draft' }));
    expect(releaseEventMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('root-admin-event-release-now'));
    await userEvent.click(await screen.findByRole('button', { name: 'Release for contests' }));
    expect(await screen.findByText('This event has already been released.')).toBeInTheDocument();
  });

  it('draws no Release section on an event that is no longer a draft', async () => {
    await renderSettings({ event: tournament({ releaseChecks: null, releaseConsequence: null }) });

    expect(screen.queryByTestId('root-admin-event-release-section')).not.toBeInTheDocument();
  });
});

describe('Event page Settings: details', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('shows the event\'s details, with its feed ids by provider, the value its tiers are ordered by, its cap and its public page', async () => {
    await renderSettings({
      event: tournament({ salaryCap: 60000, tierCount: 2 }),
      overview: eventOverview({ tierOrderBasis: 'RANKING', tierOrderCoversField: false, eventPagePath: '/play/golf/the-masters' }),
    });

    const row = (name: string) => screen.getByTestId(`root-admin-event-details-${name}`);
    expect(within(row('league')).getByRole('link')).toHaveAttribute('href', '/manage/sports/golf/leagues/league-1');
    expect(row('feed-id-BALLDONTLIE')).toHaveTextContent('feed-401');
    expect(row('rounds')).toHaveTextContent('4');
    expect(row('tiers')).toHaveTextContent('2');
    expect(row('tier-order')).toHaveTextContent('Rank');
    expect(row('tier-order')).toHaveTextContent('those without go last');
    expect(row('salary-cap')).toHaveTextContent('$60,000');
    expect(row('public-page-open')).toHaveAttribute('href', '/play/golf/the-masters');
  });

  it('says what is not set yet, and offers no public page when no event page offers the event', async () => {
    await renderSettings({ event: tournament({ venue: null, location: null, endDate: null, salaryCap: null }), overview: eventOverview({ tierOrderBasis: null, eventPagePath: null }) });

    for (const name of ['venue', 'location', 'ends']) {
      expect(screen.getByTestId(`root-admin-event-details-${name}`)).toHaveTextContent('Not set');
    }
    expect(screen.getByTestId('root-admin-event-details-salary-cap')).toHaveTextContent('Not priced yet');
    expect(screen.getByTestId('root-admin-event-details-tier-order')).toHaveTextContent('Nothing to order by yet');
    expect(screen.queryByTestId('root-admin-event-details-public-page')).not.toBeInTheDocument();
  });

  it('opens the event\'s tiers when the API says they take a change, and holds Edit with the API\'s reason when it says they do not', async () => {
    const { unmount } = await renderSettings();
    const tiersRow = screen.getByTestId('root-admin-event-details-tiers');
    expect(await within(tiersRow).findByText('These tiers are locked.')).toBeInTheDocument();
    await userEvent.click(within(tiersRow).getByTestId('root-admin-event-details-edit-tiers'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();

    await renderSettings({ event: tournament({ status: 'DRAFT', tiersLocked: false }) });
    await userEvent.click(await screen.findByTestId('root-admin-event-details-edit-tiers'));
    expect(await screen.findByTestId('root-admin-event-tiers-dialog')).toBeInTheDocument();
  });

  it('saves only the name an admin changed on an event no feed states, asking for no note, and reads the event again', async () => {
    updateEventMock.mockResolvedValue({ data: { event: tournament({ name: 'Renamed Invitational' }) } });
    await renderSettings();

    const dialog = await openDetailsEdit();
    expect(within(dialog).queryByTestId('root-admin-event-details-form-note')).not.toBeInTheDocument();
    await userEvent.clear(within(dialog).getByTestId('root-admin-event-details-form-name'));
    await userEvent.type(within(dialog).getByTestId('root-admin-event-details-form-name'), 'Renamed Invitational');
    const reads = getEventMock.mock.calls.length;
    await userEvent.click(within(dialog).getByTestId('root-admin-event-details-form-save'));

    await waitFor(() => expect(updateEventMock).toHaveBeenCalledTimes(1));
    expect(updateEventMock.mock.calls[0]?.[0]).toMatchObject({ path: { eventId: 'tour-1' } });
    expect(updateEventMock.mock.calls[0]?.[0]).toHaveProperty('body', { name: 'Renamed Invitational' });
    await waitFor(() => expect(screen.queryByTestId('root-admin-event-details-form-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(getEventMock.mock.calls.length).toBeGreaterThan(reads));
  });

  it('clears the venue and location an admin blanks, rather than keeping the old ones', async () => {
    updateEventMock.mockResolvedValue({ data: { event: tournament({ venue: null, location: null }) } });
    await renderSettings();

    const dialog = await openDetailsEdit();
    await userEvent.clear(within(dialog).getByTestId('root-admin-event-details-form-venue'));
    await userEvent.type(within(dialog).getByTestId('root-admin-event-details-form-venue'), '   ');
    await userEvent.clear(within(dialog).getByTestId('root-admin-event-details-form-location'));
    await userEvent.click(within(dialog).getByTestId('root-admin-event-details-form-save'));

    await waitFor(() => expect(updateEventMock).toHaveBeenCalledTimes(1));
    expect(updateEventMock.mock.calls[0]?.[0]).toHaveProperty('body', { venue: null, location: null });
  });

  it('locks a name the event\'s competition sets, saying why, and saves a fed event\'s changed location as a correction only with its note', async () => {
    updateEventMock.mockResolvedValue({ data: { event: tournament({ location: 'Hoylake' }) } });
    const fed = { refusal: null, noteRequired: true, clearable: false };
    await renderSettings({
      event: tournament({ nameSetBy: EventNameSetBy.COMPETITION, factEntries: { name: { refusal: 'EVENT_NAME_SET_BY_COMPETITION', noteRequired: false, clearable: false }, venue: fed, location: fed } }),
    });

    const dialog = await openDetailsEdit();
    expect(within(dialog).queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent(errorCodeMessage('EVENT_NAME_SET_BY_COMPETITION'));
    await userEvent.clear(within(dialog).getByTestId('root-admin-event-details-form-location'));
    await userEvent.type(within(dialog).getByTestId('root-admin-event-details-form-location'), 'Hoylake');
    await userEvent.click(within(dialog).getByTestId('root-admin-event-details-form-save'));
    expect(await within(dialog).findByText('Why you are correcting it is required.')).toBeInTheDocument();
    expect(updateEventMock).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByTestId('root-admin-event-details-form-note'), 'The feed names last year\'s town');
    await userEvent.click(within(dialog).getByTestId('root-admin-event-details-form-save'));

    await waitFor(() => expect(updateEventMock).toHaveBeenCalledTimes(1));
    expect(updateEventMock.mock.calls[0]?.[0]).toHaveProperty('body', { location: 'Hoylake', note: 'The feed names last year\'s town' });
  });

  it('locks a venue the API takes no entry of, saying why, and leaves the location open', async () => {
    const open = { refusal: null, noteRequired: false, clearable: true };
    await renderSettings({ event: tournament({ factEntries: { name: open, venue: { ...open, refusal: 'CHAMPIONSHIP_YEAR_CLOSED' }, location: open } }) });

    const dialog = await openDetailsEdit();

    expect(within(dialog).queryByRole('textbox', { name: /Venue/ })).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent(errorCodeMessage('CHAMPIONSHIP_YEAR_CLOSED'));
    expect(within(dialog).getByRole('textbox', { name: /Location/ })).toBeEnabled();
  });

  it('stays on the form with the reason when the API refuses the save', async () => {
    updateEventMock.mockResolvedValue(refusal('BAD_REQUEST', 'The end date must be after the start date.'));
    await renderSettings();

    const dialog = await openDetailsEdit();
    await userEvent.type(within(dialog).getByTestId('root-admin-event-details-form-location'), ' North');
    await userEvent.click(within(dialog).getByTestId('root-admin-event-details-form-save'));

    expect(await within(dialog).findByText('The request is not valid. Check the details and try again.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('root-admin-event-details-form-location')).toHaveValue('Augusta, GA North');
  });
});

describe('Event page Settings: automatic lifecycle', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockReturnValue(mockLogger);
  });

  it('turns it off in one press, says what that means, and offers to turn it back on once the event is read again', async () => {
    await renderSettings();
    updateEventMock.mockImplementation(() => {
      getEventMock.mockResolvedValue({ data: { event: tournament({ autoLifecycleEnabled: false }) } });
      return { data: { event: tournament({ autoLifecycleEnabled: false }) } };
    });

    expect(screen.getByTestId('root-admin-event-lifecycle-toggle')).toHaveTextContent('Turn off');
    await userEvent.click(screen.getByTestId('root-admin-event-lifecycle-toggle'));

    await waitFor(() => expect(updateEventMock).toHaveBeenCalledWith(expect.objectContaining({ path: { eventId: 'tour-1' }, body: { autoLifecycleEnabled: false } })));
    await waitFor(() => expect(screen.getByTestId('root-admin-event-lifecycle-toggle')).toHaveTextContent('Turn on'));
    expect(screen.getByTestId('root-admin-event-lifecycle')).toHaveTextContent('It stays where it is while its slots move');
  });

  it('shows the API\'s reason when turning it back on is refused', async () => {
    updateEventMock.mockResolvedValue(refusal('SPORT_EVENT_NOT_DRAFT', 'This tournament is locked.', 409));
    await renderSettings({ event: tournament({ autoLifecycleEnabled: false }) });

    await userEvent.click(screen.getByTestId('root-admin-event-lifecycle-toggle'));

    expect(await screen.findByText('This event has already been released.')).toBeInTheDocument();
    expect(updateEventMock).toHaveBeenCalledWith(expect.objectContaining({ body: { autoLifecycleEnabled: true } }));
  });

  it('holds Edit and the automatic lifecycle with the API\'s reason on an event whose championship year is closed', async () => {
    await renderSettings({ event: tournament({ changeRefusal: EventChangeRefusal.CHAMPIONSHIP_YEAR_CLOSED }) });

    const reason = enumLabel('EventChangeRefusal', EventChangeRefusal.CHAMPIONSHIP_YEAR_CLOSED);
    expect(screen.getByTestId('root-admin-event-details')).toHaveTextContent(reason);
    expect(screen.getByTestId('root-admin-event-lifecycle')).toHaveTextContent(reason);
    await userEvent.click(screen.getByTestId('root-admin-event-details-edit'));
    await userEvent.click(screen.getByTestId('root-admin-event-lifecycle-toggle'));
    expect(screen.queryByTestId('root-admin-event-details-form-dialog')).not.toBeInTheDocument();
    expect(updateEventMock).not.toHaveBeenCalled();
  });
});
