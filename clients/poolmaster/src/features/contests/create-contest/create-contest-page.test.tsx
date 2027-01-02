import { enumLabel } from '@poolmaster/contract/display-strings';
import { LeagueOfferRefusal, Sport, ContestType, SlotKind, type RefusalOffer } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { bindApiMocks } from '@/test/msw-api';
import { RULES_LIMITS, SCORING_BOUNDS, tieredChoices } from '@/test/rules-bounds';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { FormatIllustration } from '@/features/contest-types/components';
import { CreateContestPage } from './create-contest-page';
import { eventRoundsResponse, roundSlot, TOURNAMENT_ROUND_SLOTS } from '../test/round-slots';
import { homeAwayMatchFixture, type HomeAwayMatchFixture } from '../test/match-fixtures';
import type { CreateContestSetUpResponse, SportEventRoundSlotDto } from '@/lib/api';
import { WEEK_SLOT_ID, eventServedFrom, openingsUnderWay, SET_UP_ANSWERED, setUpEventFixture, setUpPresetFixture,
  setUpServedFrom, setUpStartFixture, setUpTypeFixture, sportSlotId, templateSlotFixture } from '../test/contest-admin-fixtures';

/** Every sport the API offers, as the sport league list's `sports` answers them. */
const EVERY_SPORT = Object.values(Sport);

/** How the templates here score (#2018), as the API sends a template configuration's `scoring`. */
const GOLF_SCORING = { scoringDefinition: 'STROKES_TO_PAR_TOTAL', settings: { unplayedRoundToPar: 8 } } as const;
const DOUBLING_SCORING = { scoringDefinition: 'KNOCKOUT_ROUND_POINTS', settings: { pointsPerWin: 1, roundMultiplier: 2, upsetBonusPerSeed: 0 } } as const;
const CORRECT_PICK_SCORING = { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 1, pickBasis: 'STRAIGHT_UP' } } as const;
const SQUARES_SCORING = { scoringDefinition: 'SQUARES_PERIOD_WIN' } as const;
const COMPOSITE_SCORING = { scoringDefinition: 'COMPOSITE_TOTAL', settings: {} } as const;

/**
 * A template list read, as Create contest asks it (#2010): the event's league and slot
 * definitions, read back from the request's URL, so one slot definition comes as a string.
 */
/** What a primed list mock answers, read back to derive a variant from it. Loose: each row keeps its other fields. */
const PrimedTemplatesSchema = z.object({ data: z.object({ templates: z.array(z.looseObject({})) }) });

/** The query of each template list read, in order. */
function templateQueries() {
  return listContestConfigTemplatesMock.mock.calls.map(([options]) => z.object({ query: z.record(z.string(), z.unknown()).optional() }).parse(options).query);
}

type TemplateQuery = { query?: { sportLeagueId?: string; slotDefinitionIds?: string | readonly string[]; active?: string } };

/** Whether a template list read asks for templates covering this slot definition. */
function queriesSlot(options: TemplateQuery, slotDefinitionId: string): boolean {
  return [options.query?.slotDefinitionIds ?? []].flat().includes(slotDefinitionId);
}

/** The drawing How to Play shows for a format, to compare the preview's picture against. */
function formatPictureMarkup(contestType: ContestType) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<FormatIllustration contestType={contestType} />);
  return host.firstElementChild?.innerHTML;
}

const {
  createContestMock,
  getEventMock,
  getLeagueByCodeMock,
  getLeaguePlanUsageMock,
  listContestConfigTemplatesMock,
  listContestOfferingParticipantsMock,
  getCreateContestSetUpMock,
  listEventFieldTeamsMock,
  listEventRoundsMock,
  getChosenGameChoicesMock,
  listEventsMock,
  mockLogger,
} = vi.hoisted(() => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };

  logger.child.mockImplementation(() => logger);

  return {
    createContestMock: vi.fn(),
    getEventMock: vi.fn(),
    getLeagueByCodeMock: vi.fn(),
    getLeaguePlanUsageMock: vi.fn(),
    listContestConfigTemplatesMock: vi.fn(),
    listContestOfferingParticipantsMock: vi.fn(),
    getCreateContestSetUpMock: vi.fn(),
    listEventFieldTeamsMock: vi.fn(),
    listEventRoundsMock: vi.fn(),
    getChosenGameChoicesMock: vi.fn(),
    listEventsMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  createContest: createContestMock,
  getCreateContestSetUp: getCreateContestSetUpMock,
  getEvent: getEventMock,
  getLeagueByCode: getLeagueByCodeMock,
  getLeaguePlanUsage: getLeaguePlanUsageMock,
  listContestConfigTemplateChoices: listContestConfigTemplatesMock,
  listContestOfferingParticipants: listContestOfferingParticipantsMock,
  listEventFieldTeams: listEventFieldTeamsMock,
  listEventRounds: listEventRoundsMock,
  getChosenGameChoices: getChosenGameChoicesMock,
});

beforeEach(() => {
  // The event the page is on (#3960), as the event read answers it for the events served.
  getEventMock.mockImplementation((asked: unknown) => eventServedFrom({ asked, eventSource: listEventsMock.getMockImplementation(), sports: EVERY_SPORT }));
  // What the league can set up on it (#2020, #4569), as the API answers them for the events and templates served.
  getCreateContestSetUpMock.mockImplementation((asked: unknown) => setUpServedFrom({
    asked,
    eventSource: listEventsMock.getMockImplementation(),
    listTemplates: listContestConfigTemplatesMock.getMockImplementation(),
    sports: EVERY_SPORT,
  }));
});

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    isRootAdmin: false,
    user: {
      id: 'user-1',
      email: 'commissioner@example.com',
      username: 'commissioner@example.com',
      firstName: 'Casey',
      lastName: 'Commissioner',
      isActive: true,
      isRootAdmin: false,
      createdAt: '2026-04-15T00:00:00.000Z',
    },
    clearSession: vi.fn(),
  }),
}));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function AdminContestDestination() {
  const { contestId } = useParams<{ contestId: string }>();
  return <div data-testid="admin-contest-destination">{contestId}</div>;
}

/** Set up's address for an event (#3960), with what a link starts it on. */
function setUpPath(sportEventId: string, query = '') {
  return `/league/BIGDAWGS/admin/contests/new/${sportEventId}${query}`;
}

/** Set up on an event, the Masters unless told otherwise. */
function renderCreateContestPage(path = setUpPath('event-1')) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<CreateContestPage />} path="/league/:leagueCode/admin/contests/new/:sportEventId" />
          <Route element={<AdminContestDestination />} path="/league/:leagueCode/admin/contests/:contestId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The golf reads, for a league on Platinum with no limit unless told otherwise. */
function primeCommonMocks({ sportLeaguesPerYear = null, plan = 'PLATINUM' }: { sportLeaguesPerYear?: number | null; plan?: 'PRO' | 'PLATINUM' } = {}) {
  getLeagueByCodeMock.mockResolvedValue({
    data: {
      league: {
        id: 'league-1',
        leagueCode: 'BIGDAWGS',
        name: 'Big Dawgs',
        description: 'A test league',
        isActive: true,
        iconKey: 'TROPHY',
        createdAt: '2026-04-15T00:00:00.000Z',
        planEntitlements: buildPlanEntitlements({
          plan,
          caps: { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: sportLeaguesPerYear },
        }),
      },
      // #202 (A8) — the viewer's own membership, delivered once with the league context. It was
      // `memberType` and a `leagueRelationship` block on the league itself.
      membership: {
        id: 'league-membership-1',
        leagueId: 'league-1',
        userId: 'user-1',
        user: {
          id: 'user-1',
          email: 'commissioner@example.com',
          username: 'commissioner@example.com',
          firstName: 'Casey',
          lastName: 'Commissioner',
          isActive: true,
          isRootAdmin: false,
          createdAt: '2026-04-15T00:00:00.000Z',
        },
        role: 'COMMISSIONER',
        status: 'ACTIVE',
        joinedAt: '2026-04-15T00:00:00.000Z',
        createdAt: '2026-04-15T00:00:00.000Z',
        updatedAt: '2026-04-15T00:00:00.000Z',
      },
      squadMembership: null,
    },
  });
  listEventsMock.mockResolvedValue({
    data: {
      events: [
        {
          id: 'event-2',
          sport: 'GOLF',
          name: 'RBC Heritage',
          venue: 'Harbour Town',
          status: 'SCHEDULED',
          startDate: '2099-04-16T12:00:00.000Z',
          participantCount: 132,
          readinessStatus: 'CONTEST_ELIGIBLE',
          contestEligible: true,
          tierCount: 5,
          tieredRosterChoices: tiersOfEight(5),
        },
        {
          id: 'event-1',
          sport: 'GOLF',
          name: 'Masters Tournament',
          venue: 'Augusta National',
          status: 'SCHEDULED',
          startDate: '2099-04-09T12:00:00.000Z',
          participantCount: 144,
          readinessStatus: 'CONTEST_ELIGIBLE',
          contestEligible: true,
          tierCount: 6,
          tieredRosterChoices: tiersOfEight(6),
        },
        {
          id: 'event-3',
          sport: 'GOLF',
          name: 'Zurich Classic',
          status: 'SCHEDULED',
          startDate: '2099-04-23T12:00:00.000Z',
          participantCount: 0,
          readinessStatus: 'PENDING_FIELD',
          contestEligible: false,
          tierCount: 0,
          tieredRosterChoices: tiersOfEight(0),
        },
      ],
    },
  });
  listContestConfigTemplatesMock.mockResolvedValue({
    data: {
      templates: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          coverageMode: 'ONE_SLOT',
          slots: [templateSlotFixture(sportSlotId('GOLF'))],
          sportLeagueId: 'GOLF-league',
          contestFormat: 'ROSTER',
          contestType: 'TIERED',
          templateKey: 'golf-tiered-pick-6',
          name: 'Select one from each tier, 4 count',
          description: 'Default golf tiered template',
          sortOrder: 1,
          isDefault: true,
          active: true,
          rulesLimits: RULES_LIMITS,
          fixedEntryLimit: null,
          scoringBounds: SCORING_BOUNDS,
          configuration: { scoring: GOLF_SCORING,
            maxEntriesPerSquad: 1,
            contestType: 'TIERED',
            picksPerTier: 1,
            countedScores: 4,
          },
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          coverageMode: 'ONE_SLOT',
          slots: [templateSlotFixture(sportSlotId('GOLF'))],
          sportLeagueId: 'GOLF-league',
          contestFormat: 'ROSTER',
          contestType: 'TIERED',
          templateKey: 'golf-tiered-pick-12',
          name: 'Select two from each tier, 8 count',
          description: 'Pick two golfers from each seeded tier.',
          sortOrder: 2,
          isDefault: false,
          active: true,
          rulesLimits: RULES_LIMITS,
          fixedEntryLimit: null,
          scoringBounds: SCORING_BOUNDS,
          configuration: { scoring: GOLF_SCORING,
            maxEntriesPerSquad: 1,
            contestType: 'TIERED',
            picksPerTier: 2,
            countedScores: 8,
          },
        },
      ],
    },
  });
}

function singleEvent(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      events: [
        {
          id: 'event-1',
          sport: 'GOLF',
          name: 'Masters Tournament',
          weekName: null,
          status: 'SCHEDULED',
          startDate: '2099-04-09T12:00:00.000Z',
          participantCount: 144,
          readinessStatus: 'CONTEST_ELIGIBLE',
          contestEligible: true,
          tierCount: 6,
          tieredRosterChoices: tiersOfEight(typeof overrides['tierCount'] === 'number' ? overrides['tierCount'] : 6),
          ...overrides,
        },
      ],
    },
  };
}

/** The picks-per-tier choices the API sends for this many tiers of eight (#2107). */
function tiersOfEight(tierCount: number) {
  return tieredChoices(tierCount);
}

/** A contest-ready basketball tournament of three rounds, unless told otherwise. */
function basketballEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bb-1',
    sport: 'BASKETBALL',
    name: 'March Madness',
    venue: null,
    status: 'SCHEDULED',
    startDate: '2099-03-19T16:00:00.000Z',
    participantCount: 8,
    readinessStatus: 'CONTEST_ELIGIBLE',
    contestEligible: true,
    tierCount: 4,
    tieredRosterChoices: tiersOfEight(4),
    rounds: 3,
    sportLeagueId: 'ncaa-men',
    ...overrides,
  };
}

/** A six-round March Madness already under way: released with its field, only started. */
const MARCH_MADNESS_UNDER_WAY = {
  id: 'bb-live',
  name: 'March Madness Live',
  status: 'IN_PROGRESS',
  startDate: '2026-03-19T16:00:00.000Z',
  readinessStatus: 'EVENT_STARTED',
  contestEligible: false,
  contestOpenings: openingsUnderWay({ sport: 'BASKETBALL', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' }),
  rounds: 6,
} as const;

const BASKETBALL_PICK_EM_TEMPLATE_ID = '80300000-0000-4000-8000-000000000001';
const BASKETBALL_BRACKET_TEMPLATE_ID = '80300000-0000-4000-8000-000000000002';
const BASKETBALL_CLUTCH_CARD_TEMPLATE_ID = '80300000-0000-4000-8000-000000000003';

/** Basketball's own setups, one a format, since every contest starts from one (#2014). */
function basketballPresets(): Array<Record<string, unknown>> {
  const preset = (id: string, contestType: string, contestFormat: string, configuration: Record<string, unknown>) => ({
    id,
    coverageMode: 'ONE_SLOT',
    slots: [templateSlotFixture(sportSlotId('BASKETBALL'))],
    sportLeagueId: 'ncaa-men',
    contestFormat,
    contestType,
    templateKey: `ncaa-men-${contestType.toLowerCase()}`,
    name: `NCAA ${contestType}`,
    description: `NCAA ${contestType}.`,
    sortOrder: 1,
    isDefault: true,
    active: true,
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    configuration: { scoring: contestType === 'PICK_EM' ? CORRECT_PICK_SCORING : DOUBLING_SCORING, contestType, maxEntriesPerSquad: 1, ...configuration },
  });
  return [
    preset(BASKETBALL_PICK_EM_TEMPLATE_ID, 'PICK_EM', 'PREDICTION', { mode: 'STRAIGHT_UP' }),
    preset(BASKETBALL_BRACKET_TEMPLATE_ID, 'BRACKET', 'PREDICTION', {}),
  ];
}

/**
 * The golf reads, plus basketball's events (one contest-ready tournament of three rounds unless
 * told otherwise) with basketball's own presets unless given, and each event's rounds played in a
 * 64-team tournament's slots unless told otherwise, as the reads answer when Basketball is chosen.
 */
function primeBasketballMocks(
  events: Array<Record<string, unknown>> = [basketballEvent()],
  roundSlots: readonly SportEventRoundSlotDto[] = TOURNAMENT_ROUND_SLOTS,
  templates: Array<Record<string, unknown>> = basketballPresets(),
) {
  primeCommonMocks();
  listEventRoundsMock.mockImplementation((options: { path: { eventId: string } }) => Promise.resolve(eventRoundsResponse(options.path.eventId, roundSlots)));
  const golfEvents = listEventsMock.getMockImplementation() as ((options: unknown) => Promise<unknown>) | undefined;
  listEventsMock.mockImplementation((options: { query?: { sport?: string } }): Promise<unknown> => (options.query?.sport === 'BASKETBALL'
    ? Promise.resolve({ data: { events } })
    : golfEvents?.(options) ?? Promise.resolve({ data: { events: [] } })));
  const golfTemplates = listContestConfigTemplatesMock.getMockImplementation() as ((options: unknown) => Promise<unknown>) | undefined;
  listContestConfigTemplatesMock.mockImplementation((options: TemplateQuery): Promise<unknown> => (queriesSlot(options, sportSlotId('BASKETBALL'))
    ? Promise.resolve({ data: { templates } })
    : golfTemplates?.(options) ?? Promise.resolve({ data: { templates: [] } })));
}

function submittedBody() {
  return z.object({ body: z.record(z.string(), z.unknown()) }).parse(createContestMock.mock.calls[0]?.[0]).body;
}

/** Create contest stays disabled while the chosen event's presets load, so a click waits for them. */
async function submitOnceReady() {
  await waitFor(() => expect(screen.getByTestId('create-contest-submit')).toBeEnabled());
  fireEvent.click(screen.getByTestId('create-contest-submit'));
}

/** Chooses a format once what the event offers lands, so the sections after it show. */
async function chooseFormat(contestType: ContestType) {
  fireEvent.click(await screen.findByTestId(`contest-format-${contestType}`));
}

/** Tiered chosen on the Masters: its default preset and the suggested name are set once the reads land. */
async function waitForStartingChoices() {
  await chooseFormat(ContestType.TIERED);
  await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
  await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Tiered'));
}

describe('Commissioner tools › Contests › Create contest', () => {
  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventRoundsMock.mockReset();
    listEventsMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  it('opens on the event its address names with no format chosen, holding the rest of the setup, Preview and Create back until one is', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    expect(await screen.findByRole('heading', { name: 'Masters Tournament' })).toBeInTheDocument();
    expect(await screen.findByTestId('create-contest-choose-format')).toBeInTheDocument();
    expect(screen.getByTestId('contest-format-TIERED')).not.toBeChecked();
    expect(screen.queryByTestId('contest-template-golf-tiered-pick-6')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-name')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-members-will-see')).not.toBeInTheDocument();
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
    expect(getCreateContestSetUpMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { sportEventId: 'event-1' } }));
  });

  it('takes the default preset and a name suggested from the event once a format is chosen, previewed without repeating the event the name already says', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
    expect(screen.queryByTestId('create-contest-choose-format')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toHaveTextContent('Select one from each tier, 4 count');
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Tiered'));
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent(
      'Masters Tournament TieredPick 1 golfer from each of 6 tiers. The best 4 scores count. 1 entry per member.',
    );
    expect(screen.getByTestId('create-contest-submit')).toHaveTextContent('Create contest');
  });

  it('keeps Preview contest entry off with the reason the API gives for the chosen format, though the rest of the setup is ready', async () => {
    primeCommonMocks();
    const served = await setUpServedFrom({
      asked: { query: { sportEventId: 'event-1' } },
      eventSource: listEventsMock.getMockImplementation(),
      listTemplates: listContestConfigTemplatesMock.getMockImplementation(),
      sports: EVERY_SPORT,
    });
    getCreateContestSetUpMock.mockResolvedValue({ data: {
      ...served.data,
      contestTypes: served.data.contestTypes.map((type) => ({ ...type, previewRefusal: 'PICKS_NOT_TIERED' as const })),
    } });

    renderCreateContestPage();

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('create-contest-submit')).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Preview contest entry' })).toBeDisabled();
    fireEvent.click(screen.getByTestId('pick-preview-unavailable'));
    expect(await screen.findByTestId('pick-preview-unavailable-callout')).toHaveTextContent('You can preview the picks once every tier is filled.');
  });

  it('tells the commissioner which championship year a contest on the event counts toward', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await screen.findByRole('heading', { name: 'Masters Tournament' });
    expect(screen.getByText(/Counts toward the \d{4} championship$/)).toBeInTheDocument();
  });

  it('leads back to the Contests list and the event list from its breadcrumb', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await screen.findByRole('heading', { name: 'Masters Tournament' });
    const breadcrumb = screen.getByRole('navigation', { name: /breadcrumb/i });
    expect(within(breadcrumb).getByRole('link', { name: 'Contests' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests');
    expect(within(breadcrumb).getByRole('link', { name: 'Create contest' })).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/new');
  });

  it('says the event could not load, in red with Try again, and shows it once Try again succeeds', async () => {
    primeCommonMocks();
    const loadEvent = getEventMock.getMockImplementation();
    getEventMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderCreateContestPage();

    const error = await screen.findByTestId('create-contest-page-error');
    expect(error).toHaveTextContent("We couldn't load this event.");
    if (loadEvent) getEventMock.mockImplementation(loadEvent);
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: 'Masters Tournament' })).toBeInTheDocument();
  });

  it('reads what can be set up again when the API says to, and keeps what the commissioner has typed when that read fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      primeCommonMocks();
      getCreateContestSetUpMock.mockImplementation(async (asked: unknown) => {
        const { data } = await setUpServedFrom({
          asked,
          eventSource: listEventsMock.getMockImplementation(),
          listTemplates: listContestConfigTemplatesMock.getMockImplementation(),
          sports: EVERY_SPORT,
        });
        return { data: { ...data, answeredAt: '2026-04-01T12:00:00.000Z', checkAgainAt: '2026-04-01T13:00:00.000Z' } };
      });
      renderCreateContestPage();
      await waitForStartingChoices();
      fireEvent.change(screen.getByTestId('contest-name'), { target: { value: 'Office Masters' } });

      getCreateContestSetUpMock.mockClear();
      getCreateContestSetUpMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
      await act(() => vi.advanceTimersByTimeAsync(3_630_000));
      expect(getCreateContestSetUpMock.mock.calls.length).toBeGreaterThan(1);
      expect(screen.queryByTestId('create-contest-page-error')).not.toBeInTheDocument();
      expect(screen.getByTestId('contest-name')).toHaveValue('Office Masters');
    } finally {
      vi.useRealTimers();
    }
  });

  it('creates the contest from the chosen event, preset and rules, then lands on the new contest\'s page', async () => {
    primeCommonMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-90' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    await submitOnceReady();

    expect(await screen.findByTestId('admin-contest-destination')).toHaveTextContent('contest-90');
    expect(createContestMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
    expect(submittedBody()).toEqual({
      name: 'Masters Tournament Tiered',
      sportEventIds: ['event-1'],
      startingSlotId: 'season-slot-event-1',
      contestType: 'TIERED',
      templateId: '11111111-1111-4111-8111-111111111111',
      configuration: { contestType: 'TIERED', picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 },
    });
  });

  it('suggests the name and offers the tiers of the event its address names', async () => {
    primeCommonMocks();

    renderCreateContestPage(setUpPath('event-2'));

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('RBC Heritage Tiered'));
    expect(screen.getByText('5 tiers × 1 = 5 golfers per entry')).toBeInTheDocument();
    expect(getCreateContestSetUpMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sportEventId: 'event-2' } }));
  });

  it('names the contest as the API suggests for the event and format, whatever preset, until the commissioner types their own', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-template-golf-tiered-pick-12'));
    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toBeChecked());
    expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Tiered');

    fireEvent.change(screen.getByTestId('contest-name'), { target: { value: 'Spring Major' } });
    fireEvent.click(screen.getByTestId('contest-template-golf-tiered-pick-6'));

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
    expect(screen.getByTestId('contest-name')).toHaveValue('Spring Major');
  });

  it('starts on the template chosen on the contest types page, over the default, with its rules filled in', async () => {
    primeCommonMocks();
    renderCreateContestPage(setUpPath('event-1', '?template=33333333-3333-4333-8333-333333333333'));

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toBeChecked());
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).not.toBeChecked();
    expect(screen.getByTestId('contest-tiered-picks-per-tier')).toHaveValue(2);
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(8);
  });

  it('applies the pick-12 preset: two picks per tier on six tiers is twelve golfers, eight counting', async () => {
    primeCommonMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-12' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    const pick12 = screen.getByTestId('contest-template-golf-tiered-pick-12');
    expect(pick12).toHaveTextContent('Select two from each tier, 8 count');
    fireEvent.click(pick12);

    expect(screen.getByTestId('contest-tiered-picks-per-tier')).toHaveValue(2);
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(8);
    expect(screen.getByText('6 tiers × 2 = 12 golfers per entry')).toBeInTheDocument();

    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toEqual(expect.objectContaining({
      templateId: '33333333-3333-4333-8333-333333333333',
      configuration: { contestType: 'TIERED', picksPerTier: 2, countedScores: 8, maxEntriesPerSquad: 1 },
    }));
  });

  it('keeps the chosen setup when a rule is changed by hand, and creates from it with the edited rules', async () => {
    primeCommonMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-custom' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.change(screen.getByTestId('contest-tiered-counted-scores'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('contest-max-entries-unlimited'));

    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked();
    expect(screen.queryByTestId('contest-template-custom')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent('The best 5 scores count. No limit on entries per member.');
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toHaveProperty('templateId', '11111111-1111-4111-8111-111111111111');
    expect(submittedBody()).toEqual(expect.objectContaining({ configuration: { contestType: 'TIERED', picksPerTier: 1, countedScores: 5, maxEntriesPerSquad: null } }));
  });

  it('resets scores that count to all but two tiers\' worth when picks per tier changes', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    expect(screen.getByText('6 tiers × 1 = 6 golfers per entry')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('contest-tiered-picks-per-tier'), { target: { value: '2' } });

    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(8);
    expect(screen.getByText('6 tiers × 2 = 12 golfers per entry')).toBeInTheDocument();
  });

  it('keeps a selected preset\'s own scores that count over the event\'s tier-count default', async () => {
    primeCommonMocks();
    listEventsMock.mockResolvedValue(singleEvent());
    // The presets wait for the event (they are the event's sport league's), so the tier
    // count is known, and its default applied, before the preset arrives.
    let releaseTemplates: (value: unknown) => void = () => undefined;
    listContestConfigTemplatesMock.mockReturnValue(new Promise((resolve) => { releaseTemplates = resolve; }));
    const [event] = (singleEvent() as { data: { events: Array<{ id: string; name: string; weekName: null; startDate: string }> } }).data.events;
    getCreateContestSetUpMock.mockResolvedValue({ data: {
      ...SET_UP_ANSWERED,
      contestTypes: [setUpTypeFixture('TIERED', [setUpPresetFixture({ id: '44444444-4444-4444-8444-444444444444', contestType: 'TIERED', sportLeagueId: 'GOLF-league' }, [setUpStartFixture(event, 'TIERED')])])],
      event: setUpEventFixture(event.id, undefined, { name: event.name }),
    } });

    renderCreateContestPage();

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(listContestConfigTemplatesMock).toHaveBeenCalled());
    releaseTemplates({
      data: {
        templates: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            coverageMode: 'ONE_SLOT',
            slots: [templateSlotFixture(sportSlotId('GOLF'))],
            sportLeagueId: 'GOLF-league',
            contestFormat: 'ROSTER',
            contestType: 'TIERED',
            templateKey: 'golf-tiered-custom',
            name: 'Select two from each tier, 10 count',
            description: 'A root admin template that departs from the formula.',
            sortOrder: 1,
            isDefault: true,
            active: true,
            rulesLimits: RULES_LIMITS,
            fixedEntryLimit: null,
            scoringBounds: SCORING_BOUNDS,
            configuration: { scoring: GOLF_SCORING, maxEntriesPerSquad: 1, contestType: 'TIERED', picksPerTier: 2, countedScores: 10 },
          },
        ],
      },
    });

    await screen.findByText('6 tiers × 2 = 12 golfers per entry');
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(10);
  });

  it('keeps Create contest disabled and says why while the rules are incomplete or out of range', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    await waitFor(() => expect(screen.getByTestId('create-contest-submit')).toBeEnabled());

    fireEvent.change(screen.getByTestId('contest-tiered-picks-per-tier'), { target: { value: '' } });
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
    expect(screen.getByTestId('contest-rules-error')).toHaveTextContent('Picks per tier must be between 1 and 8.');
    // The event's smallest tier holds 8, so a ninth pick from each is refused before it is sent.
    fireEvent.change(screen.getByTestId('contest-tiered-picks-per-tier'), { target: { value: '9' } });
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
    expect(screen.getByTestId('contest-rules-error')).toHaveTextContent('Picks per tier must be between 1 and 8.');

    fireEvent.change(screen.getByTestId('contest-tiered-picks-per-tier'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('contest-tiered-counted-scores'), { target: { value: '7' } });
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
    expect(screen.getByTestId('contest-rules-error')).toHaveTextContent('Scores that count must be between 1 and the 6 golfers picked.');
    expect(screen.queryByTestId('contest-members-will-see')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('contest-tiered-counted-scores'), { target: { value: '6' } });
    expect(screen.getByTestId('create-contest-submit')).toBeEnabled();
    expect(createContestMock).not.toHaveBeenCalled();
  });

  it('refuses a contest with its name cleared, without sending anything', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.change(screen.getByTestId('contest-name'), { target: { value: '  ' } });
    await submitOnceReady();

    expect(await screen.findByText('Contest name is required.')).toBeInTheDocument();
    expect(createContestMock).not.toHaveBeenCalled();
  });

  it('shows the refusal\'s display string when contest creation is refused', async () => {
    primeCommonMocks();
    createContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_CONFIGURATION_INVALID', kind: 'VALIDATION', message: 'Contest name is already in use.' } },
    });

    renderCreateContestPage();

    // The name and preset land after the reads; a click before then is the form's own refusal.
    await waitForStartingChoices();
    await submitOnceReady();

    await screen.findByText('These contest settings are not valid.');
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'contest.create.failed' }),
      expect.any(String),
    );
  });

  it('offers only the formats the event\'s own league offers, never one only another league of the sport offers', async () => {
    const nbaTiered = { ...basketballPresets()[0], id: '80300000-0000-4000-8000-000000000009', sportLeagueId: 'nba', contestType: 'TIERED', contestFormat: 'ROSTER', templateKey: 'nba-tiered', name: 'NBA TIERED', configuration: { contestType: 'TIERED', maxEntriesPerSquad: 1, picksPerTier: 1, countedScores: 2, scoring: DOUBLING_SCORING } };
    primeBasketballMocks(
      [basketballEvent(), basketballEvent({ id: 'bb-nba', name: 'NBA Playoffs', sportLeagueId: 'nba', startDate: '2099-04-18T16:00:00.000Z' })],
      TOURNAMENT_ROUND_SLOTS,
      [...basketballPresets(), nbaTiered],
    );
    renderCreateContestPage(setUpPath('bb-1'));

    expect(await screen.findByTestId('contest-format-PICK_EM')).toHaveTextContent('Pick’em');
    expect(screen.getByTestId('contest-format-BRACKET')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-format-TIERED')).not.toBeInTheDocument();
  });

  it('leads the "Members will see" preview with the chosen format\'s picture, and swaps it when the format changes', async () => {
    primeBasketballMocks([basketballEvent({ id: 'week-1', name: 'Week 1', rounds: 1 })]);
    renderCreateContestPage(setUpPath('week-1'));

    await chooseFormat(ContestType.PICK_EM);
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    const before = (await screen.findByTestId('contest-members-will-see-picture')).innerHTML;
    fireEvent.click(screen.getByTestId('contest-format-BRACKET'));

    await waitFor(() => expect(screen.getByTestId('contest-members-will-see-picture').innerHTML).toBe(formatPictureMarkup(ContestType.BRACKET)));
    expect(before).not.toBe(formatPictureMarkup(ContestType.BRACKET));
  });

  it('creates a confidence pick\'em on its first week with the mode chosen and the points for a correct pick typed within the API\'s bounds, sent with its setup\'s pick basis', async () => {
    primeBasketballMocks([basketballEvent({ id: 'week-1', name: 'Week 1', rounds: 1 })]);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-pick-em' } } });
    renderCreateContestPage(setUpPath('week-1'));

    await chooseFormat(ContestType.PICK_EM);

    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    expect(await screen.findByTestId('contest-pick-em-mode-STRAIGHT_UP')).toBeChecked();
    // The setup's points start the form, within the bounds the API sends.
    const points = screen.getByTestId('contest-scoring-points-per-correct-pick');
    expect(points).toHaveValue(1);
    expect(points).toHaveAttribute('min', String(SCORING_BOUNDS.pointsPerWin.min));
    expect(points).toHaveAttribute('max', String(SCORING_BOUNDS.pointsPerWin.max));
    expect(screen.queryByTestId('contest-scoring-points-per-win')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('contest-pick-em-mode-CONFIDENCE'));
    fireEvent.change(points, { target: { value: '2' } });
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Week 1 Pick’em'));
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent('Pick the winner of every game, then rank each week’s picks by confidence. A correct pick scores 2 points times its confidence rank.');
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toEqual({
      name: 'Week 1 Pick’em',
      sportEventIds: ['week-1'],
      startingSlotId: 'season-slot-week-1',
      contestType: 'PICK_EM',
      templateId: BASKETBALL_PICK_EM_TEMPLATE_ID,
      configuration: {
        contestType: 'PICK_EM',
        mode: 'CONFIDENCE',
        rankedTopN: null,
        maxEntriesPerSquad: 1,
        scoring: { scoringDefinition: 'CORRECT_PICK', settings: { pointsPerWin: 2, pickBasis: 'STRAIGHT_UP' } },
      },
    });
  });

  it('refuses to create a pick\'em whose points for a correct pick fall outside the API\'s bounds, sending nothing', async () => {
    primeBasketballMocks([basketballEvent({ id: 'week-1', name: 'Week 1', rounds: 1 })]);
    renderCreateContestPage(setUpPath('week-1'));

    await chooseFormat(ContestType.PICK_EM);
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    fireEvent.change(screen.getByTestId('contest-scoring-points-per-correct-pick'), { target: { value: '0' } });

    expect(await screen.findByTestId('contest-scoring-error')).toHaveTextContent('Points for a correct pick must be a whole number in range.');
    expect(createContestMock).not.toHaveBeenCalled();
  });

  it('offers Bracket on a basketball knockout event and creates a prediction contest with the bracket rules and the round points typed', async () => {
    primeBasketballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-bracket' } } });
    renderCreateContestPage(setUpPath('bb-1'));

    expect(await screen.findByTestId('contest-format-BRACKET')).toHaveTextContent('Bracket');
    await chooseFormat(ContestType.BRACKET);
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket')).toBeChecked());

    expect(await screen.findByTestId('contest-bracket-rules')).toBeInTheDocument();
    expect(screen.getByText('Points for a correct pick')).toBeInTheDocument();
    // The template's settings start the form; the points typed over them are sent.
    expect(screen.getByTestId('contest-scoring-round-multiplier')).toHaveValue(2);
    fireEvent.change(screen.getByTestId('contest-scoring-points-per-win'), { target: { value: '10' } });
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('March Madness Bracket'));
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent(
      'Fill in the whole bracket before the first game: pick the winner of every game, all the way to the final. A win scores 10 points in the first round, doubled each round after. 1 entry per member.',
    );
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toEqual({
      name: 'March Madness Bracket',
      sportEventIds: ['bb-1'],
      startingSlotId: 'season-slot-bb-1',
      contestType: 'BRACKET',
      templateId: BASKETBALL_BRACKET_TEMPLATE_ID,
      configuration: {
        contestType: 'BRACKET',
        maxEntriesPerSquad: 1,
        scoring: {
          scoringDefinition: 'KNOCKOUT_ROUND_POINTS',
          settings: { pointsPerWin: 10, roundMultiplier: 2, upsetBonusPerSeed: 0 },
        },
      },
    });
  });

  it('creates a Clutch Card whose scores that count fit its starting slot\'s player set, even past what the event\'s team tiers hold', async () => {
    // The event's team tiers hold 4 picks at one per tier; the Clutch Card's player set holds 6.
    const clutchCardTemplate = {
      ...basketballPresets()[0],
      id: BASKETBALL_CLUTCH_CARD_TEMPLATE_ID,
      contestType: 'CLUTCH_CARD',
      contestFormat: 'ROSTER',
      templateKey: 'ncaa-men-clutch_card',
      name: 'NCAA CLUTCH_CARD',
      configuration: { scoring: COMPOSITE_SCORING, contestType: 'CLUTCH_CARD', maxEntriesPerSquad: 1, picksPerTier: 1, countedScores: 5 },
    };
    primeBasketballMocks([basketballEvent({
      contestOpenings: [{ contestType: 'CLUTCH_CARD', opening: 'OPEN', tierSetKind: 'PLAYER', reason: null }],
      tierSets: [{ seasonSlotId: 'season-slot-bb-1', setKind: 'PLAYER', isTierSetSlot: true, tiersLocked: true, tierCount: 6, salaryCap: null, tierLayout: null, tieredRosterChoices: tiersOfEight(6) }],
    })], TOURNAMENT_ROUND_SLOTS, [clutchCardTemplate]);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-clutch' } } });
    renderCreateContestPage(setUpPath('bb-1'));

    await chooseFormat(ContestType.CLUTCH_CARD);
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-clutch_card')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(5));
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({
      contestType: 'CLUTCH_CARD',
      configuration: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 5 },
    });
  });

  it('offers no format on a knockout under way when the league offers only a bracket or pick\'em on it, as those are picked before the first game', async () => {
    primeBasketballMocks([basketballEvent(MARCH_MADNESS_UNDER_WAY)]);
    renderCreateContestPage(setUpPath('bb-live'));

    expect(await screen.findByTestId('create-contest-no-formats')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-format-BRACKET')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-format-PICK_EM')).not.toBeInTheDocument();
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
  });

  describe('bracket setups', () => {
    const bracketTemplate = (templateKey: string, name: string, overrides: Record<string, unknown> = {}) => ({
      id: `80200000-0000-4000-8000-00000000011${String(templateKey.length)}`,
      coverageMode: 'ONE_SLOT',
      slots: [templateSlotFixture(sportSlotId('BASKETBALL'))],
      sportLeagueId: 'ncaa-men',
      contestFormat: 'PREDICTION',
      contestType: 'BRACKET',
      templateKey,
      name,
      description: `${name}.`,
      sortOrder: 7,
      isDefault: false,
      active: true,
      rulesLimits: RULES_LIMITS,
      fixedEntryLimit: null,
      scoringBounds: SCORING_BOUNDS,
      configuration: { scoring: DOUBLING_SCORING, contestType: 'BRACKET', maxEntriesPerSquad: 1 },
      ...overrides,
    });
    const BRACKET_TEMPLATES = [
      bracketTemplate('ncaa-men-bracket-doubling', 'Bracket: every game, doubling points', { isDefault: true }),
      bracketTemplate('ncaa-men-bracket-doubling-upset-bonus', 'Bracket: every game, doubling + upset bonus', { sortOrder: 8 }),
    ];

    it('offers a knockout that has not started its bracket setups, starting on the default', async () => {
      primeBasketballMocks([basketballEvent({ rounds: 6 })], TOURNAMENT_ROUND_SLOTS, BRACKET_TEMPLATES);
      renderCreateContestPage(setUpPath('bb-1'));

      await chooseFormat(ContestType.BRACKET);

      await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling')).toBeChecked());
      expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling-upset-bonus')).toBeInTheDocument();
      expect(screen.queryByTestId('contest-rules-error')).not.toBeInTheDocument();
    });

    it('opens on a bracket setup a link asks for, over the default', async () => {
      primeBasketballMocks([basketballEvent({ rounds: 6 })], TOURNAMENT_ROUND_SLOTS, BRACKET_TEMPLATES);
      renderCreateContestPage(setUpPath('bb-1', `?template=${BRACKET_TEMPLATES[1].id}`));

      await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling-upset-bonus')).toBeChecked());
      expect(screen.getByTestId('contest-format-BRACKET')).toBeChecked();
      expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling')).not.toBeChecked();
    });
  });

  it('opens on the format a link from the event list asks for, on its default preset', async () => {
    primeCommonMocks();
    renderCreateContestPage(setUpPath('event-2', '?format=TIERED'));

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
    expect(screen.getByRole('heading', { name: 'RBC Heritage' })).toBeInTheDocument();
  });

  it('leaves the format unchosen when a link asks for one the event cannot open now', async () => {
    primeCommonMocks();
    renderCreateContestPage(setUpPath('event-1', '?format=BRACKET'));

    expect(await screen.findByTestId('create-contest-choose-format')).toBeInTheDocument();
    expect(screen.getByTestId('contest-format-TIERED')).not.toBeChecked();
  });

  it('leaves the format to the commissioner, then starts on the usual default, when the template asked for is not one the event offers', async () => {
    primeCommonMocks();
    renderCreateContestPage(setUpPath('event-1', '?template=99999999-9999-4999-8999-999999999999'));

    expect(await screen.findByTestId('create-contest-choose-format')).toBeInTheDocument();
    await waitForStartingChoices();
    expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).not.toBeChecked();
  });

  it('says the event has started, so no contest can be made on it, when the server finds it started after the page listed it', async () => {
    primeBasketballMocks([basketballEvent({ rounds: 6 })]);
    createContestMock.mockResolvedValue({
      error: {
        error: {
          code: 'CONTEST_FIRST_GAME_STARTED',
          kind: 'CONFLICT', message: 'The event has already started, so a contest can no longer be made on it.',
        },
      },
      status: 422,
    });
    renderCreateContestPage(setUpPath('bb-1'));

    await chooseFormat(ContestType.BRACKET);
    await submitOnceReady();
    // The request going out, then its refusal showing, each waited for apart, so a failure names
    // which of the two never came (#3533).
    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));

    expect(await screen.findByText('This event has already started, so a contest can no longer be made on it.')).toBeInTheDocument();
  });

  it('sends the contest when Create is pressed the moment it turns enabled after the format is chosen, rather than refusing for a setup the page already shows chosen', async () => {
    primeBasketballMocks([basketballEvent({ rounds: 6 })]);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-91' } } });
    renderCreateContestPage(setUpPath('bb-1'));
    // Press Create in the first commit that enables it, before React's passive effects of that
    // commit run: the moment a commissioner's click, or a loaded test runner, can land in (#3533).
    // The observer watches from before the format click and is armed by it, so the press still
    // happens when the format click's own commit is the one that enables Create.
    let armed = false;
    let pressed = false;
    const pressOnceEnabled = new MutationObserver(() => {
      const submit = screen.queryByTestId('create-contest-submit');
      if (armed && !pressed && submit instanceof HTMLButtonElement && !submit.disabled) {
        pressed = true;
        fireEvent.click(submit);
      }
    });

    const bracket = await screen.findByTestId('contest-format-BRACKET');
    pressOnceEnabled.observe(document.body, { subtree: true, childList: true, attributes: true });
    fireEvent.click(bracket);
    armed = true;
    try {
      await waitFor(() => expect(pressed).toBe(true));
      await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    } finally {
      pressOnceEnabled.disconnect();
    }

    expect(submittedBody()).toMatchObject({ sportEventIds: ['bb-1'], contestType: 'BRACKET' });
    expect(screen.queryByText('Choose a setup to start from.')).not.toBeInTheDocument();
  });

  it('says a bracket needs games that fill in as one when the server refuses the event with CONTEST_EVENT_NOT_A_BRACKET', async () => {
    primeBasketballMocks();
    createContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_EVENT_NOT_A_BRACKET', kind: 'VALIDATION', message: 'Not a bracket.' } },
      status: 422,
    });
    renderCreateContestPage(setUpPath('bb-1'));

    await chooseFormat(ContestType.BRACKET);
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket')).toBeChecked());
    await submitOnceReady();

    expect(await screen.findByText(/can’t be filled in as a bracket yet/)).toBeInTheDocument();
  });

  it('says no contest can be set up yet and keeps Create contest disabled on an event whose field is not in', async () => {
    primeCommonMocks();
    listEventsMock.mockResolvedValue(singleEvent({
      participantCount: 0,
      readinessStatus: 'PENDING_FIELD',
      contestEligible: false,
      contestOpenings: [],
    }));

    renderCreateContestPage();

    expect(await screen.findByTestId('create-contest-no-formats')).toHaveTextContent('No contest can be set up on this event yet.');
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
    expect(screen.queryByTestId('create-contest-choose-format')).not.toBeInTheDocument();
    // Its header says when it starts: an event whose field is not in has not started.
    expect(screen.getByRole('heading', { name: 'Masters Tournament' })).toBeInTheDocument();
    expect(screen.queryByText(/Under way/)).not.toBeInTheDocument();
  });

  it('shows the formats an event not released yet waits for, with their reason, from the set up read alone when the event read answers not found', async () => {
    primeCommonMocks();
    getEventMock.mockResolvedValue({ error: { error: { code: 'SPORT_EVENT_NOT_FOUND', kind: 'NOT_FOUND', message: 'Event not found.' } }, status: 404 });
    const draft = { id: 'draft-1', name: 'The Open Championship', weekName: null, startDate: '2099-07-16T06:00:00.000Z' };
    getCreateContestSetUpMock.mockResolvedValue({ data: {
      ...SET_UP_ANSWERED,
      contestTypes: [setUpTypeFixture('TIERED', [], { setUpRefusal: 'EVENT_NOT_RELEASED' })],
      event: setUpEventFixture(draft.id, undefined, { name: draft.name, startDate: draft.startDate }),
    } });

    renderCreateContestPage(setUpPath(draft.id));

    const tiered = await screen.findByTestId('contest-format-TIERED');
    expect(tiered).toBeDisabled();
    expect(tiered).toHaveTextContent(`Not yet: ${enumLabel('ContestOpeningReason', 'EVENT_NOT_RELEASED')}`);
    expect(screen.getByRole('heading', { name: 'The Open Championship' })).toBeInTheDocument();
    expect(screen.queryByTestId('create-contest-page-error')).not.toBeInTheDocument();
    expect(getEventMock).not.toHaveBeenCalled();
  });

  it('shows a format the event cannot open yet, unchosen and disabled, with what it waits for', async () => {
    primeBasketballMocks([basketballEvent({ rounds: 6 })]);
    const served = getCreateContestSetUpMock.getMockImplementation() as (asked: unknown) => Promise<{ data: CreateContestSetUpResponse }>;
    // The bracket waits for its seeds (#3836): the API says not yet, and why.
    getCreateContestSetUpMock.mockImplementation(async (asked: unknown) => {
      const { data } = await served(asked);
      return { data: { ...data, contestTypes: data.contestTypes.map((type) => (type.contestType === 'BRACKET' ? { ...type, setUpRefusal: 'BRACKET_NOT_SET', presets: [] } : type)) } };
    });
    renderCreateContestPage(setUpPath('bb-1'));

    const bracket = await screen.findByTestId('contest-format-BRACKET');
    expect(bracket).toBeDisabled();
    expect(bracket).toHaveTextContent(`Not yet: ${enumLabel('ContestOpeningReason', 'BRACKET_NOT_SET')}`);
    fireEvent.click(bracket);
    expect(screen.getByTestId('create-contest-choose-format')).toBeInTheDocument();
  });

  it('links a format the league already runs on the event to its contest', async () => {
    primeCommonMocks();
    const served = getCreateContestSetUpMock.getMockImplementation() as (asked: unknown) => Promise<{ data: CreateContestSetUpResponse }>;
    getCreateContestSetUpMock.mockImplementation(async (asked: unknown) => {
      const { data } = await served(asked);
      return { data: { ...data, contestTypes: data.contestTypes.map((type) => ({ ...type, existingContestId: 'contest-running' })) } };
    });
    renderCreateContestPage();

    expect(await screen.findByTestId('contest-format-TIERED-running')).toHaveAttribute('href', '/league/BIGDAWGS/admin/contests/contest-running');
    // A link inside the card's button would be a control inside a control: it sits beside the card.
    expect(screen.getByTestId('contest-format-TIERED')).not.toContainElement(screen.getByTestId('contest-format-TIERED-running'));
  });
});

describe('Commissioner tools › Contests › Create contest › a sport league\'s own presets', () => {
  const LPGA_LEAGUE_ID = '62400000-0000-4000-8000-000000000001';
  const PGA_LEAGUE_ID = '62400000-0000-4000-8000-000000000003';
  // The PGA TOUR's copy of golf's tiered pick 6 (#1825): the list answers it only unnarrowed.
  const PGA_DEFAULT = {
    id: '11111111-1111-4111-8111-111111111111',
    coverageMode: 'ONE_SLOT',
    slots: [templateSlotFixture(sportSlotId('GOLF'))],
    sportLeagueId: PGA_LEAGUE_ID,
    contestFormat: 'ROSTER',
    contestType: 'TIERED',
    templateKey: 'golf-tiered-pick-6',
    name: 'Select one from each tier, 4 count',
    description: 'The PGA TOUR\'s golf default',
    sortOrder: 1,
    isDefault: true,
    active: true,
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    configuration: { scoring: GOLF_SCORING, maxEntriesPerSquad: 1, contestType: 'TIERED', picksPerTier: 1, countedScores: 4 },
  };
  // The LPGA Tour's own copy of the same setup, never its default here.
  const LPGA_PICK_6 = { ...PGA_DEFAULT, id: '62400000-0000-4000-8000-000000000004', sportLeagueId: LPGA_LEAGUE_ID, isDefault: false };
  const leaguePreset = (isDefault: boolean) => ({
    ...PGA_DEFAULT,
    id: '62400000-0000-4000-8000-000000000002',
    sportLeagueId: LPGA_LEAGUE_ID,
    templateKey: 'lpga-tiered-pick-12',
    name: 'Select two from each tier, 8 count',
    description: 'The LPGA-style tour\'s own preset',
    // Listed after the league's pick 6, so which one starts checked is the default rule, not the list order.
    sortOrder: 2,
    isDefault,
    configuration: { maxEntriesPerSquad: 1, contestType: 'TIERED', picksPerTier: 2, countedScores: 8, scoring: GOLF_SCORING },
  });

  /** One LPGA-style event; the list answers that league's preset only when asked for the league. */
  function primeLeagueMocks(leagueDefault: boolean) {
    primeCommonMocks();
    listEventsMock.mockResolvedValue(singleEvent({ sportLeagueId: LPGA_LEAGUE_ID }));
    listContestConfigTemplatesMock.mockImplementation((options: { query?: { sportLeagueId?: string } }) => ({
      data: {
        templates: options.query?.sportLeagueId === LPGA_LEAGUE_ID
          ? [LPGA_PICK_6, leaguePreset(leagueDefault)]
          : [PGA_DEFAULT, LPGA_PICK_6, leaguePreset(leagueDefault)],
      },
    }));
  }

  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
  });

  it('asks for the event\'s sport league\'s presets and starts on that league\'s default, even listed after another preset', async () => {
    primeLeagueMocks(true);

    renderCreateContestPage();

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-template-lpga-tiered-pick-12')).toBeChecked());
    const queries = templateQueries();
    expect(queries).toContainEqual(expect.objectContaining({ sportLeagueId: LPGA_LEAGUE_ID, slotDefinitionIds: sportSlotId('GOLF') }));
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).not.toBeChecked();
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(8);
  });

  it('starts on the league\'s first preset when it has no default, and never on another league\'s copy of it', async () => {
    primeLeagueMocks(false);

    renderCreateContestPage();

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
    expect(screen.getByTestId('contest-template-lpga-tiered-pick-12')).not.toBeChecked();
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(4);
    expect(screen.getAllByTestId('contest-template-golf-tiered-pick-6')).toHaveLength(1);
  });
});

describe('Commissioner tools › Contests › Create contest › Budget format (#93)', () => {
  const BUDGET_TEMPLATE = {
    id: '55555555-5555-4555-8555-555555555555',
    coverageMode: 'ONE_SLOT',
    slots: [templateSlotFixture(sportSlotId('GOLF'))],
    sportLeagueId: 'GOLF-league',
    contestFormat: 'ROSTER',
    contestType: 'BUDGET_PICK',
    templateKey: 'golf-budget-pick-6',
    name: 'Pick 6 under the cap, 4 count',
    description: 'Default golf budget template',
    sortOrder: 3,
    isDefault: true,
    active: true,
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    configuration: { scoring: GOLF_SCORING, maxEntriesPerSquad: 1, contestType: 'BUDGET_PICK', rosterSize: 6, countedScores: 4 },
  };

  /** The common mocks with the budget preset added and the one event priced, or not. */
  async function primeBudgetMocks(salaryCap: number | null) {
    primeCommonMocks();
    listEventsMock.mockResolvedValue(singleEvent({ salaryCap }));
    const { data } = PrimedTemplatesSchema.parse(await listContestConfigTemplatesMock.getMockImplementation()?.());
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [...data.templates, BUDGET_TEMPLATE] } });
  }

  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
  });

  it('keeps Budget unavailable and says why while the event\'s golfers have no prices', async () => {
    await primeBudgetMocks(null);

    renderCreateContestPage();

    await waitForStartingChoices();
    const budget = screen.getByTestId('contest-format-BUDGET_PICK');
    expect(budget).toBeDisabled();
    expect(budget).toHaveTextContent('Not yet: Waiting for the field to be priced');
    fireEvent.click(budget);
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
  });

  it('switches to Budget with its default preset, shows the event\'s cap read-only, and creates budget rules', async () => {
    await primeBudgetMocks(50_000);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-budget' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-format-BUDGET_PICK'));

    expect(screen.getByTestId('contest-format-BUDGET_PICK')).toBeChecked();
    expect(screen.getByTestId('contest-template-golf-budget-pick-6')).toBeChecked();
    expect(screen.queryByTestId('contest-template-golf-tiered-pick-6')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-budget-roster-size')).toHaveValue(6);
    expect(screen.getByTestId('contest-budget-counted-scores')).toHaveValue(4);
    expect(screen.getByTestId('contest-budget-salary-cap')).toHaveTextContent('$50,000 salary cap');
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Budget'));
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent(
      'Pick 6 golfers whose prices fit under the $50,000 salary cap. The best 4 scores count. 1 entry per member.',
    );

    fireEvent.change(screen.getByTestId('contest-budget-roster-size'), { target: { value: '5' } });
    expect(screen.getByTestId('contest-template-golf-budget-pick-6')).toBeChecked();
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toEqual({
      name: 'Masters Tournament Budget',
      sportEventIds: ['event-1'],
      startingSlotId: 'season-slot-event-1',
      contestType: 'BUDGET_PICK',
      templateId: BUDGET_TEMPLATE.id,
      configuration: { contestType: 'BUDGET_PICK', rosterSize: 5, countedScores: 4, maxEntriesPerSquad: 1 },
    });
  });

  it('says in plain words when even the cheapest picks for every place cost more than the cap', async () => {
    await primeBudgetMocks(50_000);
    createContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_BUDGET_UNFILLABLE', kind: 'CONFLICT', message: 'Budget rules cannot be filled.' } },
    });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-format-BUDGET_PICK'));
    await submitOnceReady();

    expect(await screen.findByText(
      'Even the cheapest picks for every place cost more than the salary cap, so nobody could enter. Pick fewer per entry.',
    )).toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › Create contest › Sweepstakes format', () => {
  const DRAW_TEMPLATES = [
    {
      id: '66666666-6666-4666-8666-666666666666',
      coverageMode: 'ONE_SLOT',
      slots: [templateSlotFixture(sportSlotId('GOLF'))],
      sportLeagueId: 'GOLF-league',
      contestFormat: 'ROSTER',
      contestType: 'RANDOM_DRAW',
      templateKey: 'golf-random-draw-1',
      name: 'Draw 1 golfer each',
      description: 'Golf sweepstake',
      sortOrder: 5,
      isDefault: false,
      active: true,
      rulesLimits: RULES_LIMITS,
      fixedEntryLimit: null,
      scoringBounds: SCORING_BOUNDS,
      configuration: { scoring: GOLF_SCORING, maxEntriesPerSquad: 1, contestType: 'RANDOM_DRAW', picksPerEntry: 1, countedScores: 1 },
    },
    {
      id: '77777777-7777-4777-8777-777777777777',
      coverageMode: 'ONE_SLOT',
      slots: [templateSlotFixture(sportSlotId('GOLF'))],
      sportLeagueId: 'GOLF-league',
      contestFormat: 'ROSTER',
      contestType: 'RANDOM_DRAW',
      templateKey: 'golf-random-draw-3-best-2',
      name: 'Draw 3 golfers each, 2 count',
      description: 'Golf sweepstake, best two of three',
      sortOrder: 6,
      isDefault: false,
      active: true,
      rulesLimits: RULES_LIMITS,
      fixedEntryLimit: null,
      scoringBounds: SCORING_BOUNDS,
      configuration: { scoring: GOLF_SCORING, maxEntriesPerSquad: 1, contestType: 'RANDOM_DRAW', picksPerEntry: 3, countedScores: 2 },
    },
  ];

  async function primeDrawMocks() {
    primeCommonMocks();
    const { data } = PrimedTemplatesSchema.parse(await listContestConfigTemplatesMock.getMockImplementation()?.());
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [...data.templates, ...DRAW_TEMPLATES] } });
  }

  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
  });

  it('keeps the format the commissioner chose when the event\'s presets arrive after the choice, holding the rules until they land and starting on that format\'s own preset', async () => {
    await primeDrawMocks();
    // The chosen event's presets are held back until after the commissioner has chosen a format.
    const templates: unknown = await listContestConfigTemplatesMock();
    // What can be set up is worked out from the templates up front, as the API answers them at once.
    getCreateContestSetUpMock.mockResolvedValue(await setUpServedFrom({
      asked: { query: { sportEventId: 'event-1' } },
      eventSource: listEventsMock.getMockImplementation(),
      listTemplates: listContestConfigTemplatesMock.getMockImplementation(),
      sports: EVERY_SPORT,
    }));
    const held: { release?: () => void } = {};
    listContestConfigTemplatesMock.mockImplementation((options?: { query?: { slotDefinitionIds?: string[] } }) => (
      (options?.query?.slotDefinitionIds ?? []).length === 0
        ? Promise.resolve(templates)
        : new Promise((resolve) => { held.release = () => resolve(templates); })
    ));

    renderCreateContestPage();

    await chooseFormat(ContestType.RANDOM_DRAW);
    expect(screen.getByTestId('contest-format-RANDOM_DRAW')).toBeChecked();

    // The page asks for the event's presets once the event is chosen; the rules wait for them.
    await waitFor(() => expect(held.release).toBeDefined());
    expect(screen.getByTestId('create-contest-rules-loading')).toBeInTheDocument();
    expect(screen.queryByLabelText('Golfers per entry')).not.toBeInTheDocument();
    await act(async () => { held.release?.(); await Promise.resolve(); });

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-random-draw-1')).toBeChecked());
    expect(screen.getByTestId('contest-format-RANDOM_DRAW')).toBeChecked();
    expect(screen.getByTestId('contest-format-TIERED')).not.toBeChecked();
    expect(screen.getByLabelText('Golfers per entry')).toHaveValue(1);
  });

  it('switches to Sweepstakes with its presets, and creates sweepstakes rules with golfers dealt per entry', async () => {
    await primeDrawMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-draw' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-format-RANDOM_DRAW'));

    expect(screen.getByTestId('contest-format-RANDOM_DRAW')).toHaveTextContent(enumLabel('ContestType', ContestType.RANDOM_DRAW));
    expect(screen.getByTestId('contest-template-golf-random-draw-1')).toBeChecked();
    expect(screen.getByTestId('contest-template-golf-random-draw-1')).toHaveTextContent('Draw 1 golfer each');
    expect(screen.getByTestId('contest-template-golf-random-draw-3-best-2')).toHaveTextContent('Draw 3 golfers each, 2 count');
    expect(screen.getByLabelText('Golfers per entry')).toHaveValue(1);

    fireEvent.click(screen.getByTestId('contest-template-golf-random-draw-3-best-2'));
    expect(screen.getByLabelText('Golfers per entry')).toHaveValue(3);
    expect(screen.getByLabelText('Scores that count')).toHaveValue(2);
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Sweepstakes'));
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent(
      'The draw deals each entry 3 golfers at random. The best 2 scores count. 1 entry per member.',
    );

    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toEqual({
      name: 'Masters Tournament Sweepstakes',
      sportEventIds: ['event-1'],
      startingSlotId: 'season-slot-event-1',
      contestType: 'RANDOM_DRAW',
      templateId: '77777777-7777-4777-8777-777777777777',
      configuration: { contestType: 'RANDOM_DRAW', picksPerEntry: 3, countedScores: 2, maxEntriesPerSquad: 1 },
    });
  });

  it('keeps Create contest disabled and says why when more scores count than the draw deals each entry', async () => {
    await primeDrawMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-format-RANDOM_DRAW'));
    fireEvent.change(screen.getByLabelText('Scores that count'), { target: { value: '2' } });

    expect(screen.getByTestId('contest-rules-error')).toHaveTextContent('Scores that count must be between 1 and the 1 golfer dealt.');
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
  });
});

describe('Commissioner tools › Contests › Create contest for a horse race', () => {
  const RACE_PRESET_ID = '77777777-0000-4000-8000-000000000001';

  /** Golf's catalog as before, and one released race with its Win / Place / Show preset. */
  function primeRacingMocks() {
    primeCommonMocks();
    const golfEvents: ((options: unknown) => unknown) | undefined = listEventsMock.getMockImplementation();
    const golfTemplates: ((options: unknown) => unknown) | undefined = listContestConfigTemplatesMock.getMockImplementation();
    listEventsMock.mockImplementation((options: { query?: { sport?: string } }) => (
      options.query?.sport === 'HORSE_RACING'
        ? singleEvent({ id: 'race-1', sport: 'HORSE_RACING', name: 'Kentucky Derby', participantCount: 9, tierCount: 3 })
        : golfEvents?.(options)
    ));
    listContestConfigTemplatesMock.mockImplementation((options: TemplateQuery) => (
      queriesSlot(options, sportSlotId('HORSE_RACING'))
        ? {
          data: {
            templates: [{
              id: RACE_PRESET_ID,
              coverageMode: 'ONE_SLOT',
              slots: [templateSlotFixture(sportSlotId('HORSE_RACING'))],
              sportLeagueId: 'HORSE_RACING-league',
              contestFormat: 'ROSTER',
              contestType: 'TIERED',
              templateKey: 'horse-racing-tiered-pick-3',
              name: 'One horse from each tier, all count',
              description: 'Win / Place / Show',
              sortOrder: 1,
              isDefault: true,
              active: true,
              rulesLimits: RULES_LIMITS,
              fixedEntryLimit: null,
              scoringBounds: SCORING_BOUNDS,
              configuration: { scoring: { scoringDefinition: 'FINISH_POSITION_POINTS', settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 } },
                maxEntriesPerSquad: 1,
                contestType: 'TIERED',
                picksPerTier: 1,
                countedScores: 3,
              },
            }],
          },
        }
        : golfTemplates?.(options)
    ));
  }

  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
  });

  it('shows no place points for golf, which takes no scoring settings', async () => {
    primeRacingMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    expect(screen.queryByTestId('contest-scoring-place-points')).not.toBeInTheDocument();
  });

  it('starts a race from its preset\'s place points, and sends them as the contest\'s scoring', async () => {
    primeRacingMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-race' } } });

    renderCreateContestPage(setUpPath('race-1'));

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-template-horse-racing-tiered-pick-3')).toBeChecked());
    expect(screen.getByTestId('contest-scoring-place-points')).toHaveValue('5, 3, 1');
    expect(screen.getByTestId('contest-scoring-did-not-finish-points')).toHaveValue(0);
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent(
      'Pick 1 horse from each of 3 tiers. Every score counts. Points by finishing place: 5, 3, 1. 1 entry per member.',
    );

    fireEvent.change(screen.getByTestId('contest-scoring-place-points'), { target: { value: '10, 6, 4, 2' } });
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toEqual({
      name: 'Kentucky Derby Tiered',
      sportEventIds: ['race-1'],
      startingSlotId: 'season-slot-race-1',
      contestType: 'TIERED',
      templateId: RACE_PRESET_ID,
      configuration: {
        contestType: 'TIERED',
        picksPerTier: 1,
        countedScores: 3,
        maxEntriesPerSquad: 1,
        scoring: {
          scoringDefinition: 'FINISH_POSITION_POINTS',
          settings: { places: [{ place: 1, points: 10 }, { place: 2, points: 6 }, { place: 3, points: 4 }, { place: 4, points: 2 }], didNotFinishPoints: 0 },
        },
      },
    });
  });

  it('sends place points that rise and shows the API\'s refusal on the scoring settings, while a list that is not numbers stays the form\'s own refusal', async () => {
    primeRacingMocks();
    createContestMock.mockResolvedValue({
      error: { error: { code: 'FST_ERR_VALIDATION', kind: 'INVALID_REQUEST', message: 'A better finishing place cannot score fewer points than a worse one.', details: [{ path: ['configuration', 'scoring', 'settings', 'places'], message: 'A better finishing place cannot score fewer points than a worse one.' }] } },
    });

    renderCreateContestPage(setUpPath('race-1'));

    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-scoring-place-points')).toHaveValue('5, 3, 1'));

    fireEvent.change(screen.getByTestId('contest-scoring-place-points'), { target: { value: '3, 5, 1' } });
    expect(screen.queryByTestId('contest-scoring-error')).not.toBeInTheDocument();
    await submitOnceReady();

    expect(await screen.findByTestId('contest-scoring-error')).toHaveTextContent(
      'A better finishing place cannot score fewer points than a worse one.',
    );
    // Said once, on the settings, not again at the top of the page.
    expect(screen.getAllByText('A better finishing place cannot score fewer points than a worse one.')).toHaveLength(1);

    fireEvent.change(screen.getByTestId('contest-scoring-place-points'), { target: { value: 'win, place' } });
    expect(screen.getByTestId('contest-scoring-error')).toHaveTextContent('Enter the points for each place as whole numbers');
  });
});

describe('Commissioner tools › Contests › Create contest for a Formula 1 race', () => {
  const FORMULA_1_LEAGUE_ID = '62500000-0000-4000-8000-000000000001';
  const FORMULA_1_SCORING = {
    scoringDefinition: 'FINISH_POSITION_POINTS',
    settings: { places: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1].map((points, index) => ({ place: index + 1, points })), didNotFinishPoints: 0 },
  } as const;
  const formula1Preset = (
    id: string,
    templateKey: string,
    sortOrder: number,
    isDefault: boolean,
    configuration: { contestType: string; [setting: string]: unknown },
  ) => ({
    id,
    coverageMode: 'ONE_SLOT',
    slots: [templateSlotFixture(sportSlotId('AUTO_RACING'))],
    sportLeagueId: FORMULA_1_LEAGUE_ID,
    contestFormat: 'ROSTER',
    contestType: configuration.contestType,
    templateKey,
    name: templateKey,
    description: 'Formula 1 points',
    sortOrder,
    isDefault,
    active: true,
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    configuration: { scoring: FORMULA_1_SCORING, maxEntriesPerSquad: 1, ...configuration },
  });
  // The series' presets as the migration seeds them: budget is the default and sorts first.
  const FORMULA_1_PRESETS = [
    formula1Preset('62500000-0000-4000-8000-000000000011', 'formula-1-budget-points', 1, true,
      { contestType: 'BUDGET_PICK', rosterSize: 5, countedScores: 5 }),
    formula1Preset('62500000-0000-4000-8000-000000000012', 'formula-1-tiered-points', 2, false,
      { contestType: 'TIERED', picksPerTier: 1, countedScores: 4 }),
    formula1Preset('62500000-0000-4000-8000-000000000013', 'formula-1-random-draw-points', 3, false,
      { contestType: 'RANDOM_DRAW', picksPerEntry: 1, countedScores: 1 }),
  ];

  /** Golf's catalog as before, and one released Formula 1 race, priced or not, set to 4 tiers. */
  function primeFormula1Mocks(salaryCap: number | null) {
    primeCommonMocks();
    const golfEvents: ((options: unknown) => unknown) | undefined = listEventsMock.getMockImplementation();
    const golfTemplates: ((options: unknown) => unknown) | undefined = listContestConfigTemplatesMock.getMockImplementation();
    listEventsMock.mockImplementation((options: { query?: { sport?: string } }) => (
      options.query?.sport === 'AUTO_RACING'
        ? singleEvent({
          id: 'f1-race-1',
          sport: 'AUTO_RACING',
          sportLeagueId: FORMULA_1_LEAGUE_ID,
          name: 'Monaco Grand Prix',
          participantCount: 22,
          tierCount: 4,
          tieredRosterChoices: tiersOfEight(4),
          salaryCap,
        })
        : golfEvents?.(options)
    ));
    listContestConfigTemplatesMock.mockImplementation((options: TemplateQuery) => (
      queriesSlot(options, sportSlotId('AUTO_RACING'))
        ? { data: { templates: options.query?.sportLeagueId === FORMULA_1_LEAGUE_ID ? FORMULA_1_PRESETS : [] } }
        : golfTemplates?.(options)
    ));
  }

  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
  });

  it('starts a Formula 1 race\'s Budget on the series\' default budget preset and its F1 place points', async () => {
    primeFormula1Mocks(50_000);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-f1' } } });

    renderCreateContestPage(setUpPath('f1-race-1'));

    await chooseFormat(ContestType.BUDGET_PICK);
    await waitFor(() => expect(screen.getByTestId('contest-template-formula-1-budget-points')).toBeChecked());
    expect(screen.getByTestId('contest-format-BUDGET_PICK')).toBeChecked();
    expect(screen.getByTestId('contest-format-TIERED')).not.toBeChecked();
    expect(screen.getByTestId('contest-budget-roster-size')).toHaveValue(5);
    expect(screen.getByTestId('contest-budget-counted-scores')).toHaveValue(5);
    expect(screen.getByTestId('contest-scoring-place-points')).toHaveValue('25, 18, 15, 12, 10, 8, 6, 4, 2, 1');

    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({
      sportEventIds: ['f1-race-1'],
      startingSlotId: 'season-slot-f1-race-1',
      contestType: 'BUDGET_PICK',
      templateId: '62500000-0000-4000-8000-000000000011',
    });
  });

  it('keeps Budget unavailable on a Formula 1 race with no prices yet, and starts Tiered on the series\' tiered preset', async () => {
    primeFormula1Mocks(null);

    renderCreateContestPage(setUpPath('f1-race-1'));

    expect(await screen.findByTestId('contest-format-BUDGET_PICK')).toBeDisabled();
    await chooseFormat(ContestType.TIERED);
    await waitFor(() => expect(screen.getByTestId('contest-template-formula-1-tiered-points')).toBeChecked());
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(4);
  });

});

describe('Commissioner tools › Contests › Create contest › Squares format', () => {
  /** The NFL playoffs under way: the Super Bowl to come, a conference game to come, a divisional game played. */
  const PLAYOFFS_UNDER_WAY = {
    id: 'nfl-playoffs',
    sport: 'FOOTBALL',
    name: 'NFL Playoffs',
    venue: null,
    status: 'IN_PROGRESS',
    startDate: '2099-01-10T18:00:00.000Z',
    participantCount: 14,
    readinessStatus: 'EVENT_STARTED',
    contestEligible: false,
    contestOpenings: openingsUnderWay({ sport: 'FOOTBALL', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD' }),
    tierCount: 0,
    tieredRosterChoices: tiersOfEight(0),
    rounds: 4,
    sportLeagueId: 'nfl',
  };
  const game = (overrides: HomeAwayMatchFixture) => homeAwayMatchFixture({
    sportEventId: 'nfl-playoffs',
    advancesTo: { matchId: 'game-sb', sideNumber: 2 },
    ...overrides,
  });

  /** The API's answer on the games, with the league's contest of the preset already on the named ones (#4655). */
  function primeGameChoices(usedGameIds: readonly string[] = []) {
    // The API's squares Game choices (#2050), the Super Bowl's first and the default; a played game is not one.
    const choice = (match: ReturnType<typeof game>) => ({ sportEventRoundMatchGameId: `${match.id}-g1`, gameNumber: 1, scheduledDate: match.scheduledDate, roundNumber: match.roundNumber, isNeutralSite: match.isNeutralSite,
      sides: match.sides.map(({ sideNumber, sportEventParticipantId }) => ({ sideNumber, sportEventParticipantId, homeAway: match.games[0]?.sides.find((side) => side.sideNumber === sideNumber)?.homeAway ?? 'NONE' })), existingContestId: usedGameIds.includes(`${match.id}-g1`) ? 'contest-there' : null,
      suggestedName: match.id === 'game-sb' ? 'Super Bowl Squares' : 'Buffalo Bills at Kansas City Chiefs Squares' });
    const games = [
      choice(game({ id: 'game-sb', roundNumber: 4, matchNumber: 1, isNeutralSite: true, scheduledDate: '2099-02-07T23:30:00.000Z', advancesTo: null })),
      choice(game({ id: 'game-afc', roundNumber: 3, matchNumber: 1, scheduledDate: '2099-01-25T20:00:00.000Z', home: 'field-chiefs', away: 'field-bills' })),
    ];
    const defaultGameId = games.find((candidate) => candidate.existingContestId === null)?.sportEventRoundMatchGameId ?? null;
    getChosenGameChoicesMock.mockResolvedValue({ data: {
      games,
      defaultSportEventRoundMatchGameId: defaultGameId,
      setUpRefusal: defaultGameId === null ? LeagueOfferRefusal.ALREADY_RUNNING : null,
    } });
  }

  function primeFootballMocks() {
    primeCommonMocks();
    // The playoff's rounds are named by their slots.
    listEventRoundsMock.mockResolvedValue(eventRoundsResponse('nfl-playoffs', [
      roundSlot(SlotKind.ROUND_OF_16, 'Wild Card'), roundSlot(SlotKind.QUARTERFINAL, 'Divisional'),
      roundSlot(SlotKind.SEMIFINAL, 'Conference Championship'), roundSlot(SlotKind.FINAL, 'Super Bowl'),
    ]));
    const golfEvents = listEventsMock.getMockImplementation() as ((options: unknown) => Promise<unknown>) | undefined;
    listEventsMock.mockImplementation((options: { query?: { sport?: string } }): Promise<unknown> => (options.query?.sport === 'FOOTBALL'
      ? Promise.resolve({ data: { events: [PLAYOFFS_UNDER_WAY] } })
      : golfEvents?.(options) ?? Promise.resolve({ data: { events: [] } })));
    const golfTemplates = listContestConfigTemplatesMock.getMockImplementation() as ((options: unknown) => Promise<unknown>) | undefined;
    listContestConfigTemplatesMock.mockImplementation((options: TemplateQuery): Promise<unknown> => (queriesSlot(options, sportSlotId('FOOTBALL'))
      ? Promise.resolve({ data: { templates: [NFL_SQUARES_TEMPLATE] } })
      : golfTemplates?.(options) ?? Promise.resolve({ data: { templates: [] } })));
    primeGameChoices();
    listEventFieldTeamsMock.mockResolvedValue({
      data: {
        teams: [
          { id: 'field-chiefs', participant: { name: 'Kansas City Chiefs' } },
          { id: 'field-bills', participant: { name: 'Buffalo Bills' } },
        ],
      },
    });
  }

  afterEach(() => {
    for (const mock of [
      createContestMock, getLeagueByCodeMock,
      listContestConfigTemplatesMock, listEventFieldTeamsMock, listEventRoundsMock, getChosenGameChoicesMock, listEventsMock,
    ]) {
      mock.mockReset();
    }
  });

  it('shows the squares games loading, never as "Round N", until the playoff\'s round names have loaded', async () => {
    primeFootballMocks();
    let releaseRounds: () => void = () => undefined;
    const rounds = eventRoundsResponse('nfl-playoffs', [
      roundSlot(SlotKind.ROUND_OF_16, 'Wild Card'), roundSlot(SlotKind.QUARTERFINAL, 'Divisional'),
      roundSlot(SlotKind.SEMIFINAL, 'Conference Championship'), roundSlot(SlotKind.FINAL, 'Super Bowl'),
    ]);
    listEventRoundsMock.mockImplementation(() => new Promise((resolve) => {
      releaseRounds = () => resolve(rounds);
    }));
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    await chooseFormat(ContestType.SQUARES);

    expect(await screen.findByTestId('contest-squares-games-loading')).toBeInTheDocument();
    await waitFor(() => {
      expect(getChosenGameChoicesMock).toHaveBeenCalled();
      expect(listEventFieldTeamsMock).toHaveBeenCalled();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId('contest-squares-games-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-squares-game')).not.toBeInTheDocument();

    releaseRounds();

    const picker = await screen.findByTestId('contest-squares-game');
    expect(within(picker).getAllByRole('option')[0]).toHaveTextContent('Super Bowl · To be decided vs To be decided');
  });

  it('names the squares games\' rounds "Round N" when the event\'s rounds cannot be read, rather than loading for ever', async () => {
    primeFootballMocks();
    listEventRoundsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'rounds unavailable' } } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    await chooseFormat(ContestType.SQUARES);

    const picker = await screen.findByTestId('contest-squares-game');
    expect(within(picker).getAllByRole('option')[0]).toHaveTextContent('Round 4 · To be decided vs To be decided');
  });

  const NFL_SQUARES_TEMPLATE = {
    id: '80400000-0000-4000-8000-000000000001',
    coverageMode: 'ONE_SLOT',
    slots: [templateSlotFixture(sportSlotId('FOOTBALL'))],
    sportLeagueId: 'nfl',
    contestFormat: 'SQUARES',
    contestType: 'SQUARES',
    templateKey: 'nfl-squares',
    name: 'Squares',
    description: 'Ten boxes an entry.',
    sortOrder: 1,
    isDefault: true,
    active: true,
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: 1,
    scoringBounds: SCORING_BOUNDS,
    configuration: { scoring: SQUARES_SCORING, contestType: 'SQUARES', maxSquaresPerEntry: 10, maxEntriesPerSquad: 1 },
  };

  it('offers squares on the playoffs under way with its games still to kick off with the Super Bowl first, takes one entry per member, and creates the contest on the chosen game', async () => {
    primeFootballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-squares' } } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    await chooseFormat(ContestType.SQUARES);

    const picker = await screen.findByTestId('contest-squares-game');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('Super Bowl · To be decided vs To be decided'),
      expect.stringContaining('Conference Championship · Buffalo Bills @ Kansas City Chiefs'),
    ]);
    await waitFor(() => expect(picker).toHaveValue('game-sb-g1'));
    expect(screen.getByTestId('contest-squares-boxes-per-entry')).toHaveValue(10);
    expect(screen.getByTestId('contest-fixed-entry-limit')).toHaveTextContent('One entry per member');
    expect(screen.queryByTestId('contest-max-entries')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contest-scoring-points-per-win')).not.toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'game-afc-g1' } });
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({
      sportEventIds: ['nfl-playoffs'],
      startingSlotId: 'season-slot-nfl-playoffs',
      contestType: 'SQUARES',
      sportEventRoundMatchGameId: 'game-afc-g1',
      templateId: NFL_SQUARES_TEMPLATE.id,
      configuration: { contestType: 'SQUARES', maxSquaresPerEntry: 10, maxEntriesPerSquad: 1 },
    });
  });

  it('says a playoff under way is under way and names its next slot, and lets a setup that can start at either open slot cover the one chosen', async () => {
    primeFootballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-squares' } } });
    const playoffs = { id: 'nfl-playoffs', name: 'NFL Playoffs', weekName: null, startDate: '2099-01-10T18:00:00.000Z' };
    const squares = { id: NFL_SQUARES_TEMPLATE.id, contestType: 'SQUARES', sportLeagueId: NFL_SQUARES_TEMPLATE.sportLeagueId } as const;
    // The playoffs' squares setup can start at either slot still open; every other event is served as usual.
    getCreateContestSetUpMock.mockResolvedValue({ data: {
      ...SET_UP_ANSWERED,
      contestTypes: [setUpTypeFixture('SQUARES', [setUpPresetFixture(squares, [
        setUpStartFixture(playoffs, 'SQUARES', { startingSlotId: 'slot-conference', seasonSlotIds: ['slot-conference'], label: 'Conference Championship', suggestedName: 'Conference Championship Squares', participantCount: 4 }),
        setUpStartFixture(playoffs, 'SQUARES', { startingSlotId: 'slot-super-bowl', seasonSlotIds: ['slot-super-bowl'], label: 'Super Bowl', suggestedName: 'Super Bowl Squares' }),
      ])])],
      event: setUpEventFixture(playoffs.id, undefined, { name: playoffs.name, sport: 'FOOTBALL', startDate: playoffs.startDate, hasStarted: true, nextSlotName: 'Super Bowl' }),
    } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    expect(await screen.findByText(/Under way · Super Bowl next/)).toBeInTheDocument();
    await chooseFormat(ContestType.SQUARES);
    await waitFor(() => expect(screen.getByTestId('contest-covers-slot-conference')).toHaveAttribute('aria-current', 'true'));
    // The count opens a peek of its own, so it sits beside the card, never inside its link.
    const count = screen.getByTestId('contest-covers-slot-conference-count');
    expect(count).toHaveTextContent('4 teams');
    expect(screen.getByTestId('contest-covers-slot-conference')).not.toContainElement(count);
    // The Super Bowl's teams are not known yet, so it says no number.
    expect(screen.queryByTestId('contest-covers-slot-super-bowl-count')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Conference Championship Squares'));

    fireEvent.click(screen.getByTestId('contest-covers-slot-super-bowl'));

    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Super Bowl Squares'));
    await submitOnceReady();
    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({ name: 'Super Bowl Squares', sportEventIds: ['nfl-playoffs'], startingSlotId: 'slot-super-bowl', templateId: NFL_SQUARES_TEMPLATE.id });
  });

  it('starts at the slot a commissioner email names, so a Super Bowl email opens on the Super Bowl rather than the playoffs\' first open slot', async () => {
    primeFootballMocks();
    const playoffs = { id: 'nfl-playoffs', name: 'NFL Playoffs', weekName: null, startDate: '2099-01-10T18:00:00.000Z' };
    const squares = { id: NFL_SQUARES_TEMPLATE.id, contestType: 'SQUARES', sportLeagueId: NFL_SQUARES_TEMPLATE.sportLeagueId } as const;
    getCreateContestSetUpMock.mockResolvedValue({ data: {
      ...SET_UP_ANSWERED,
      contestTypes: [setUpTypeFixture('SQUARES', [setUpPresetFixture(squares, [
        setUpStartFixture(playoffs, 'SQUARES', { startingSlotId: 'slot-conference', seasonSlotIds: ['slot-conference'], label: 'Conference Championship', suggestedName: 'Conference Championship Squares' }),
        setUpStartFixture(playoffs, 'SQUARES', { startingSlotId: 'slot-super-bowl', seasonSlotIds: ['slot-super-bowl'], label: 'Super Bowl', suggestedName: 'Super Bowl Squares' }),
      ])])],
      event: setUpEventFixture(playoffs.id, undefined, { name: playoffs.name, sport: 'FOOTBALL', startDate: playoffs.startDate, hasStarted: true, nextSlotName: 'Conference Championship' }),
    } });
    renderCreateContestPage(setUpPath(playoffs.id, `?template=${NFL_SQUARES_TEMPLATE.id}&slot=slot-super-bowl`));

    await waitFor(() => expect(screen.getByTestId('contest-format-SQUARES')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-covers-slot-super-bowl')).toHaveAttribute('aria-current', 'true'));
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Super Bowl Squares'));
  });

  it('opens on a game the league has no squares on, marks the one it has as already running and not choosable, and creates the contest on the free one', async () => {
    primeFootballMocks();
    primeGameChoices(['game-sb-g1']);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-squares' } } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    await chooseFormat(ContestType.SQUARES);

    const picker = await screen.findByTestId('contest-squares-game');
    await waitFor(() => expect(picker).toHaveValue('game-afc-g1'));
    const used = within(picker).getByRole('option', { name: /Super Bowl .* Already running$/ });
    const free = within(picker).getByRole('option', { name: /Conference Championship/ });
    expect(used).toBeDisabled();
    expect(free).toBeEnabled();
    expect(free).not.toHaveTextContent('Already running');
    // The one in use links to its contest.
    expect(screen.getByRole('link', { name: /Super Bowl .* Already running$/ })).toHaveAttribute('href', expect.stringContaining('contest-there'));
    expect(screen.queryByTestId('contest-squares-games-refused')).not.toBeInTheDocument();
    // The games are asked for the league, event and preset the contest would be made with.
    expect(getChosenGameChoicesMock).toHaveBeenLastCalledWith(expect.objectContaining({ query: { sportEventId: 'nfl-playoffs', templateId: NFL_SQUARES_TEMPLATE.id } }));
    await submitOnceReady();
    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({ sportEventRoundMatchGameId: 'game-afc-g1' });
  });

  it('reads the games again once a contest is created, so the game it took is marked for the next one', async () => {
    primeFootballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-squares' } } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));
    await chooseFormat(ContestType.SQUARES);
    await waitFor(() => expect(screen.getByTestId('contest-squares-game')).toHaveValue('game-sb-g1'));
    expect(getChosenGameChoicesMock).toHaveBeenCalledTimes(1);

    await submitOnceReady();

    expect(await screen.findByTestId('admin-contest-destination')).toBeInTheDocument();
    expect(getChosenGameChoicesMock).toHaveBeenCalledTimes(2);
  });

  it('suggests the name the API gives the chosen game and follows a change of game, until the commissioner types their own', async () => {
    primeFootballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-squares' } } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));
    await chooseFormat(ContestType.SQUARES);
    const name = await screen.findByTestId('contest-name');
    await waitFor(() => expect(name).toHaveValue('Super Bowl Squares'));

    fireEvent.change(screen.getByTestId('contest-squares-game'), { target: { value: 'game-afc-g1' } });
    await waitFor(() => expect(name).toHaveValue('Buffalo Bills at Kansas City Chiefs Squares'));

    fireEvent.change(name, { target: { value: 'Our Squares' } });
    fireEvent.change(screen.getByTestId('contest-squares-game'), { target: { value: 'game-sb-g1' } });
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({ name: 'Our Squares', sportEventRoundMatchGameId: 'game-sb-g1' });
  });

  it('moves off the game chosen for one preset when the league already has the next preset on it', async () => {
    primeFootballMocks();
    const fiveBoxes = { ...NFL_SQUARES_TEMPLATE, id: '80400000-0000-4000-8000-000000000002', templateKey: 'nfl-squares-five', name: 'Squares, five boxes', sortOrder: 2, isDefault: false, configuration: { ...NFL_SQUARES_TEMPLATE.configuration, maxSquaresPerEntry: 5 } };
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [NFL_SQUARES_TEMPLATE, fiveBoxes] } });
    renderCreateContestPage(setUpPath('nfl-playoffs'));
    await chooseFormat(ContestType.SQUARES);
    await waitFor(() => expect(screen.getByTestId('contest-squares-game')).toHaveValue('game-sb-g1'));

    // The answer for the next preset: the league has it on the Super Bowl.
    primeGameChoices(['game-sb-g1']);
    fireEvent.click(screen.getByTestId('contest-template-nfl-squares-five'));

    await waitFor(() => expect(screen.getByTestId('contest-squares-game')).toHaveValue('game-afc-g1'));
  });

  it('keeps Create off and says why once the league has squares on every game', async () => {
    primeFootballMocks();
    primeGameChoices(['game-sb-g1', 'game-afc-g1']);
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    await chooseFormat(ContestType.SQUARES);

    expect(await screen.findByTestId('contest-squares-games-refused')).toHaveTextContent('This league already has this contest.');
    expect(within(screen.getByTestId('contest-squares-game')).getAllByRole('option').every((option) => (option as HTMLOptionElement).disabled)).toBe(true);
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
  });

  it('says the games could not load, in red with Try again, and offers them once Try again succeeds', async () => {
    primeFootballMocks();
    const choices: unknown = await getChosenGameChoicesMock();
    getChosenGameChoicesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });
    renderCreateContestPage(setUpPath('nfl-playoffs'));

    await chooseFormat(ContestType.SQUARES);

    const error = await screen.findByTestId('contest-squares-games-error');
    expect(error).toHaveTextContent("We couldn't load this event's games.");
    getChosenGameChoicesMock.mockResolvedValue(choices);
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('contest-squares-game')).toBeInTheDocument();
  });
});

describe('Commissioner tools › Contests › Create contest › templates by name and kind of event', () => {
  const NFL_WEEK = {
    id: 'nfl-week-1',
    sport: 'FOOTBALL',
    slotDefinitionIds: [WEEK_SLOT_ID],
    name: 'NFL Week 1',
    venue: null,
    status: 'SCHEDULED',
    startDate: '2099-09-10T17:00:00.000Z',
    participantCount: 32,
    readinessStatus: 'CONTEST_ELIGIBLE',
    contestEligible: true,
    tierCount: 0,
    tieredRosterChoices: tiersOfEight(0),
    rounds: 1,
    sportLeagueId: 'nfl',
  };
  const nflTemplate = ({ configuration, ...overrides }: { configuration: Record<string, unknown>; [field: string]: unknown }) => ({
    coverageMode: 'ONE_SLOT',
    sportLeagueId: 'nfl',
    active: true,
    rulesLimits: RULES_LIMITS,
    fixedEntryLimit: null,
    scoringBounds: SCORING_BOUNDS,
    ...overrides,
    configuration: { scoring: CORRECT_PICK_SCORING, ...configuration },
  });
  const WEEK_TEMPLATES = [
    nflTemplate({
      id: '80200000-0000-4000-8000-000000000001',
      slots: [templateSlotFixture(WEEK_SLOT_ID)],
      contestFormat: 'PREDICTION',
      contestType: 'PICK_EM',
      templateKey: 'nfl-pick-em-straight-up',
      name: 'Pick’em: every game, straight up',
      description: 'Pick the winner of every game each week. Every right pick scores a point.',
      sortOrder: 1,
      isDefault: true,
      configuration: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', maxEntriesPerSquad: 1 },
    }),
    nflTemplate({
      id: '80200000-0000-4000-8000-000000000002',
      slots: [templateSlotFixture(WEEK_SLOT_ID)],
      contestFormat: 'PREDICTION',
      contestType: 'SURVIVOR',
      templateKey: 'nfl-survivor',
      name: 'Survivor: 1 team a week, each team once',
      description: 'Pick one team to win each week, never the same team twice. A loss puts the entry out.',
      sortOrder: 4,
      isDefault: true,
      configuration: { contestType: 'SURVIVOR', maxEntriesPerSquad: 1 },
    }),
  ];
  const KNOCKOUT_TEMPLATES = [
    nflTemplate({
      id: '80200000-0000-4000-8000-000000000003',
      slots: [templateSlotFixture(sportSlotId('FOOTBALL'))],
      sportLeagueId: 'FOOTBALL-league',
      contestFormat: 'ROSTER',
      contestType: 'TIERED',
      templateKey: 'nfl-tiered-doubling',
      name: 'Tiered: 1 team per tier, doubling points',
      description: 'Pick one team from each tier. A win scores 1 point on Wild Card weekend, doubling each round to 8 for the Super Bowl.',
      sortOrder: 1,
      isDefault: true,
      configuration: {
        contestType: 'TIERED',
        picksPerTier: 1,
        countedScores: 7,
        maxEntriesPerSquad: 1,
        scoring: DOUBLING_SCORING,
      },
    }),
  ];

  /** One NFL week to set a contest up on; the template list answers by the kind of event asked for. */
  function primeNflWeekMocks() {
    primeCommonMocks();
    const golfEvents = listEventsMock.getMockImplementation() as ((options: unknown) => Promise<unknown>) | undefined;
    listEventsMock.mockImplementation((options: { query?: { sport?: string } }): Promise<unknown> => (options.query?.sport === 'FOOTBALL'
      ? Promise.resolve({ data: { events: [NFL_WEEK] } })
      : golfEvents?.(options) ?? Promise.resolve({ data: { events: [] } })));
    const golfTemplates = listContestConfigTemplatesMock.getMockImplementation() as ((options: unknown) => Promise<unknown>) | undefined;
    listContestConfigTemplatesMock.mockImplementation((options: TemplateQuery): Promise<unknown> => {
      if (!queriesSlot(options, WEEK_SLOT_ID) && !queriesSlot(options, sportSlotId('FOOTBALL'))) {
        return golfTemplates?.(options) ?? Promise.resolve({ data: { templates: [] } });
      }
      return Promise.resolve({ data: { templates: queriesSlot(options, WEEK_SLOT_ID) ? WEEK_TEMPLATES : KNOCKOUT_TEMPLATES } });
    });
  }

  afterEach(() => {
    for (const mock of [
      createContestMock, getLeagueByCodeMock,
      listContestConfigTemplatesMock, listEventFieldTeamsMock, listEventsMock,
    ]) {
      mock.mockReset();
    }
  });

  it('shows each template as a choice by its name, with its description under it', async () => {
    primeCommonMocks();
    renderCreateContestPage();
    await waitForStartingChoices();

    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toHaveTextContent('Select one from each tier, 4 count');
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toHaveTextContent('Default golf tiered template');
    expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toHaveTextContent('Pick two golfers from each seeded tier.');
  });

  it('opens on a template a link asks for on its event: its format and its own card', async () => {
    primeNflWeekMocks();
    renderCreateContestPage(setUpPath('nfl-week-1', '?template=80200000-0000-4000-8000-000000000002'));

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-survivor')).toBeChecked());
    expect(screen.getByTestId('contest-format-SURVIVOR')).toBeChecked();
  });

  it('opens on a requested pick\'em template over the week\'s tiered default and words the pick\'em\'s own scoring for members', async () => {
    primeNflWeekMocks();
    const tieredWeekDefault = { ...KNOCKOUT_TEMPLATES[0], id: '80200000-0000-4000-8000-000000000004', slots: [templateSlotFixture(WEEK_SLOT_ID)], sportLeagueId: 'nfl', templateKey: 'nfl-week-tiered', sortOrder: 0 };
    const weekTemplates = [tieredWeekDefault, ...WEEK_TEMPLATES];
    const nflAndGolf = listContestConfigTemplatesMock.getMockImplementation() as (options: TemplateQuery) => Promise<{ data: { templates: unknown[] } }>;
    listContestConfigTemplatesMock.mockImplementation(async (options: TemplateQuery) => (queriesSlot(options, WEEK_SLOT_ID) ? { data: { templates: weekTemplates } } : nflAndGolf(options)));
    renderCreateContestPage(setUpPath('nfl-week-1', '?template=80200000-0000-4000-8000-000000000001'));

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-pick-em-straight-up')).toBeChecked());
    expect(screen.getByTestId('contest-format-PICK_EM')).toBeChecked();
    expect(screen.getByTestId('contest-format-TIERED')).not.toBeChecked();
    expect(screen.getByTestId('contest-members-will-see')).toBeInTheDocument();
  });

  it('asks for a week\'s templates on an NFL week, starts Pick\'em on the NFL\'s default, and offers survivor\'s default on switching', async () => {
    primeNflWeekMocks();
    renderCreateContestPage(setUpPath('nfl-week-1'));

    await chooseFormat(ContestType.PICK_EM);

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-pick-em-straight-up')).toBeChecked());
    expect(screen.getByTestId('contest-format-PICK_EM')).toBeChecked();
    const queries = templateQueries();
    expect(queries).toContainEqual(expect.objectContaining({ sportLeagueId: 'nfl', slotDefinitionIds: WEEK_SLOT_ID }));
    expect(screen.queryByTestId('contest-template-nfl-tiered-doubling')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('contest-format-SURVIVOR'));

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-survivor')).toBeChecked());
  });
});

// #947, #3960 — every league sees every event; a plan with no room for another sports league
// this year refuses create, and the page sells the next plan up.
describe('Commissioner tools › Contests › Create contest › the plan\'s sports leagues a year', () => {
  // The plan the API names to upgrade to; the plan changes list nothing, so the page has nothing to pick from.
  function primeRefusal(upgradeTo: string | null, offers: RefusalOffer | null = 'SEE_PLANS') {
    primeCommonMocks({ plan: 'PRO', sportLeaguesPerYear: 2 });
    createContestMock.mockResolvedValue({ error: { error: { code: 'PLAN_SPORTS_LEAGUE_LIMIT_REACHED', kind: 'PLAN_LIMIT', message: 'Plan limit reached.', details: { offers } } }, status: 403 });
    getLeaguePlanUsageMock.mockResolvedValue({ data: {
      years: [], openContests: [], fullestOpenContest: null,
      capUsage: { ENTRIES_PER_CONTEST: 0, SPORTS_LEAGUES_PER_YEAR: 2 },
      plansBelowUse: { ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: [] },
      planChanges: [],
      upgradeTo,
    } });
  }

  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    getLeaguePlanUsageMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
  });

  it('offers every format on an event whatever the plan, and reads no plan usage until a create is refused', async () => {
    primeCommonMocks({ plan: 'PRO', sportLeaguesPerYear: 1 });

    renderCreateContestPage();

    await waitForStartingChoices();
    expect(screen.getByTestId('contest-format-TIERED')).toBeEnabled();
    expect(screen.queryByTestId('create-contest-plan-refused')).not.toBeInTheDocument();
    expect(getLeaguePlanUsageMock).not.toHaveBeenCalled();
  });

  it('says the plan\'s sports leagues are used and offers the plan the API names to upgrade to when the API refuses create for the plan', async () => {
    primeRefusal('PREMIUM');

    renderCreateContestPage();

    await waitForStartingChoices();
    await submitOnceReady();

    const refused = await screen.findByTestId('create-contest-plan-refused');
    expect(refused).toHaveTextContent("I'm sorry, you've used your 2 sports leagues with your Pro tier, you can create this contest by upgrading to Premium.");
    expect(screen.getByTestId('create-contest-plan-link')).toHaveTextContent('Upgrade to Premium');
    expect(screen.getByTestId('create-contest-plan-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
    expect(screen.queryByText('Plan limit reached.')).not.toBeInTheDocument();
  });

  it('says the plan is full with no link when the refusal offers this viewer no next step', async () => {
    primeRefusal('PREMIUM', null);

    renderCreateContestPage();

    await waitForStartingChoices();
    await submitOnceReady();

    expect(await screen.findByTestId('create-contest-plan-refused')).toHaveTextContent('used your 2 sports leagues');
    expect(screen.queryByTestId('create-contest-plan-link')).not.toBeInTheDocument();
  });

  it('brings the plan refusal into view and focuses it once it can be read, since Create contest can be pressed far from it on a phone', async () => {
    primeRefusal('PREMIUM');
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined);

    try {
      renderCreateContestPage();
      await waitForStartingChoices();
      scroll.mockClear();
      await submitOnceReady();

      const refused = await screen.findByTestId('create-contest-plan-refused');
      expect(scroll).toHaveBeenCalledTimes(1);
      const broughtIntoView = scroll.mock.contexts[0];
      expect(broughtIntoView).toContainElement(refused);
      expect(broughtIntoView).toHaveFocus();
    } finally {
      scroll.mockRestore();
    }
  });

  it('stops at the cap, offering no upgrade but linking to the Plan page, when the API names no plan to upgrade to', async () => {
    primeRefusal(null);

    renderCreateContestPage();

    await waitForStartingChoices();
    await submitOnceReady();

    const refused = await screen.findByTestId('create-contest-plan-refused');
    expect(refused).toHaveTextContent("I'm sorry, you've used your 2 sports leagues with your Pro tier.");
    expect(screen.getByTestId('create-contest-plan-link')).toHaveTextContent('See your plan');
    expect(screen.getByTestId('create-contest-plan-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });

  it('says nothing of an upgrade until the plan usage read answers, never first saying there is none', async () => {
    primeRefusal('PREMIUM');
    let answer: (value: unknown) => void = () => undefined;
    getLeaguePlanUsageMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));

    renderCreateContestPage();

    await waitForStartingChoices();
    await submitOnceReady();
    await waitFor(() => expect(getLeaguePlanUsageMock).toHaveBeenCalled());
    expect(screen.queryByTestId('create-contest-plan-refused')).not.toBeInTheDocument();

    answer({ data: { years: [], openContests: [], fullestOpenContest: null, capUsage: { ENTRIES_PER_CONTEST: 0, SPORTS_LEAGUES_PER_YEAR: 2 }, plansBelowUse: { ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: [] }, planChanges: [], upgradeTo: 'PREMIUM' } });

    expect(await screen.findByTestId('create-contest-plan-refused')).toHaveTextContent('upgrading to Premium.');
  });

  it('says the plan is full and still links to the Plan page when the plan usage read fails', async () => {
    primeRefusal('PREMIUM');
    getLeaguePlanUsageMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    renderCreateContestPage();

    await waitForStartingChoices();
    await submitOnceReady();

    const refused = await screen.findByTestId('create-contest-plan-refused');
    expect(refused).toHaveTextContent("I'm sorry, your Pro tier has no room for another sports league this year.");
    expect(screen.getByTestId('create-contest-plan-link')).toHaveTextContent('See your plan');
    expect(screen.getByTestId('create-contest-plan-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });
});
