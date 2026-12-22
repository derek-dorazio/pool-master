import { enumLabel } from '@poolmaster/contract/display-strings';
import { Sport, ContestType, SlotKind } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiMockResult, bindApiMocks } from '@/test/msw-api';
import { RULES_LIMITS, SCORING_BOUNDS, tieredChoices } from '@/test/rules-bounds';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';
import { FormatIllustration } from '@/features/contest-types/illustrations';
import { sportLeagueFixture } from '@/features/root-admin/sport-test-fixtures';
import { CreateContestPage } from './create-contest-page';
import { eventRoundsResponse, roundSlot, TOURNAMENT_ROUND_SLOTS } from '../test/round-slots';
import { homeAwayMatchFixture, type HomeAwayMatchFixture } from '../test/match-fixtures';
import type { SportEventRoundSlotDto } from '@/lib/api';
import { WEEK_SLOT_ID, offeringFixture, offeringsServedFrom, openingsUnderWay, sportSlotId, templateSlotFixture, withEventOpenings } from '../test/contest-admin-fixtures';
import { everySportContestTypes } from '@/test/sport-play';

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
const PrimedEventsSchema = z.object({ data: z.object({ events: z.array(z.looseObject({ id: z.string() })) }) });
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
  getEventBracketMock,
  getLeagueByCodeMock,
  getSportLeagueMock,
  listContestConfigTemplatesMock,
  listContestOfferingsMock,
  listEventParticipantsMock,
  listEventRoundsMock,
  listEventSquaresGamesMock,
  listEventsMock,
  listSportLeaguesMock,
  listSportLeaguesUsedMock,
  getLeagueFavoriteSportLeaguesMock,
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
    getEventBracketMock: vi.fn(),
    getLeagueByCodeMock: vi.fn(),
    getSportLeagueMock: vi.fn(),
    listContestConfigTemplatesMock: vi.fn(),
    listContestOfferingsMock: vi.fn(),
    listEventParticipantsMock: vi.fn(),
    listEventRoundsMock: vi.fn(),
    listEventSquaresGamesMock: vi.fn(),
    listEventsMock: vi.fn(),
    listSportLeaguesMock: vi.fn(),
    listSportLeaguesUsedMock: vi.fn(),
    getLeagueFavoriteSportLeaguesMock: vi.fn(),
    mockLogger: logger,
  };
});

bindApiMocks({
  createContest: createContestMock,
  getEventBracket: getEventBracketMock,
  getLeagueByCode: getLeagueByCodeMock,
  getLeagueFavoriteSportLeagues: getLeagueFavoriteSportLeaguesMock,
  getSportLeague: getSportLeagueMock,
  listContestConfigTemplates: listContestConfigTemplatesMock,
  listContestOfferings: listContestOfferingsMock,
  listEventParticipants: listEventParticipantsMock,
  listEventRounds: listEventRoundsMock,
  listEventSquaresGames: listEventSquaresGamesMock,
  listEvents: vi.fn(async (options: Record<string, unknown>) => withEventOpenings(apiMockResult(await listEventsMock(options)))),
  listSportLeagues: listSportLeaguesMock,
  listSportLeaguesUsed: listSportLeaguesUsedMock,
});

/** One active sport league in every sport, so the sport picker offers them all. */
const ACTIVE_LEAGUE_IN_EVERY_SPORT = [
  ...EVERY_SPORT.map((sport) => sportLeagueFixture({ id: `${sport}-league`, sport, name: `${sport} league` })),
  // The leagues the tests' own templates are in: a template's sport is its league's (#2010).
  sportLeagueFixture({ id: 'ncaa-men', sport: 'BASKETBALL', name: 'NCAA Men' }),
  sportLeagueFixture({ id: 'nba', sport: 'BASKETBALL', name: 'NBA' }),
  sportLeagueFixture({ id: 'nfl', sport: 'FOOTBALL', name: 'NFL' }),
  sportLeagueFixture({ id: 'pga-tour', sport: 'GOLF', name: 'PGA TOUR' }),
  sportLeagueFixture({ id: 'lpga-tour', sport: 'GOLF', name: 'LPGA Tour' }),
];

beforeEach(() => {
  // The league's offerings (#2020), as the API answers them for the events and templates served.
  listContestOfferingsMock.mockImplementation(() => offeringsServedFrom({
    listEvents: listEventsMock.getMockImplementation(),
    listTemplates: listContestConfigTemplatesMock.getMockImplementation(),
    sports: EVERY_SPORT,
  }));
  listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: ACTIVE_LEAGUE_IN_EVERY_SPORT, sports: everySportContestTypes() } });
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

function renderCreateContestPage(path = '/league/BIGDAWGS/admin/contests/new') {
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
          <Route element={<CreateContestPage />} path="/league/:leagueCode/admin/contests/new" />
          <Route element={<AdminContestDestination />} path="/league/:leagueCode/admin/contests/:contestId" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The golf reads, for a league on a plan with no limit unless `sportLeaguesPerYear` is given. */
function primeCommonMocks({ sportLeaguesPerYear = null }: { sportLeaguesPerYear?: number | null } = {}) {
  getLeagueFavoriteSportLeaguesMock.mockResolvedValue({ data: { favoriteSportLeagueIds: [], preferredSport: null } });
  getLeagueByCodeMock.mockResolvedValue({
    data: {
      league: {
        id: 'league-1',
        leagueCode: 'BIGDAWGS',
        name: 'Big Dawgs',
        description: 'A test league',
        isActive: true,
        iconKey: 'TROPHY',
        memberCount: 2,
        activeContestCount: 0,
        createdAt: '2026-04-15T00:00:00.000Z',
        planEntitlements: buildPlanEntitlements({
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
  getSportLeagueMock.mockResolvedValue({ data: { sportLeague: { id: 'ncaa-men', name: 'NCAA Men' } } });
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

/** The soonest event, the default preset and the suggested name are set once the reads land. */
async function waitForStartingChoices() {
  await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
  await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Tiered'));
}

describe('Commissioner tools › Contests › Create contest', () => {
  afterEach(() => {
    createContestMock.mockReset();
    getLeagueByCodeMock.mockReset();
    getSportLeagueMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventRoundsMock.mockReset();
    listEventsMock.mockReset();
    mockLogger.debug.mockReset();
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  it('starts with the soonest contest-ready event, the default preset, and a name suggested from them, previewed without repeating the event the name already says', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    // The soonest event and the default preset are chosen once the reads land.
    await waitFor(() => expect(screen.getByTestId('contest-event-event-1')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
    expect(screen.getByTestId('contest-event-event-2')).not.toBeChecked();
    expect(screen.queryByTestId('contest-event-event-3')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-event-event-1')).toHaveTextContent('144 golfers · 6 tiers');
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked();
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toHaveTextContent('Select one from each tier, 4 count');
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Tiered'));
    expect(screen.getByTestId('contest-members-will-see')).toHaveTextContent(
      'Masters Tournament TieredPick 1 golfer from each of 6 tiers. The best 4 scores count. 1 entry per member.',
    );
    expect(screen.getByTestId('create-contest-submit')).toHaveTextContent('Create contest');
  });

  it('says the events could not load, in red with Retry, and lists them once Retry succeeds', async () => {
    primeCommonMocks();
    const loadEvents = listEventsMock.getMockImplementation();
    listEventsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } }, status: 500 });

    renderCreateContestPage();

    const error = await screen.findByTestId('create-contest-events-error');
    expect(error).toHaveTextContent("We couldn't load golf events.");
    if (loadEvents) listEventsMock.mockImplementation(loadEvents);
    fireEvent.click(within(error).getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByTestId('contest-event-event-1')).toBeChecked());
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

  it('moves the suggested name and the tiers with the event chosen', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-event-event-2'));

    expect(screen.getByTestId('contest-event-event-2')).toBeChecked();
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('RBC Heritage Tiered'));
    expect(screen.getByText('5 tiers × 1 = 5 golfers per entry')).toBeInTheDocument();
  });

  it('names the contest as the API suggests for the chosen event and format, whatever preset, until the commissioner types their own', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-template-golf-tiered-pick-12'));
    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toBeChecked());
    expect(screen.getByTestId('contest-name')).toHaveValue('Masters Tournament Tiered');

    fireEvent.change(screen.getByTestId('contest-name'), { target: { value: 'Spring Major' } });
    fireEvent.click(screen.getByTestId('contest-event-event-2'));

    await waitFor(() => expect(screen.getByTestId('contest-event-event-2')).toBeChecked());
    expect(screen.getByTestId('contest-name')).toHaveValue('Spring Major');
  });

  it('starts on the template chosen on the contest types page, over the default, with its rules filled in', async () => {
    primeCommonMocks();
    renderCreateContestPage('/league/BIGDAWGS/admin/contests/new?template=33333333-3333-4333-8333-333333333333');

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toBeChecked());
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
    listContestOfferingsMock.mockResolvedValue({ data: {
      offerings: [offeringFixture(event, { id: '44444444-4444-4444-8444-444444444444', contestType: 'TIERED', sportLeagueId: 'GOLF-league' })],
      events: [{ sportEventId: event.id, nextSlotName: null }],
      sports: everySportContestTypes().map((entry) => entry.sport),
    } });

    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('contest-event-event-1')).toBeChecked());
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
      error: { error: { code: 'CONTEST_CONFIGURATION_INVALID', message: 'Contest name is already in use.' } },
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

  it('offers no sport whose every league is switched off, keeping a sport with one league still on', async () => {
    primeCommonMocks();
    listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: [
      ...ACTIVE_LEAGUE_IN_EVERY_SPORT.filter((league) => league.sport !== 'CYCLING' && league.sport !== 'AUTO_RACING'),
      sportLeagueFixture({ id: 'uci', sport: 'CYCLING', name: 'UCI WorldTour', isActive: false }),
      sportLeagueFixture({ id: 'nascar', sport: 'AUTO_RACING', name: 'NASCAR Cup Series', isActive: false }),
      sportLeagueFixture({ id: 'f1', sport: 'AUTO_RACING', name: 'Formula 1' }),
    ], sports: everySportContestTypes().map((entry) => (entry.sport === 'CYCLING' ? { ...entry, contestTypes: [], isOffered: false } : entry)) } });
    renderCreateContestPage();
    await waitForStartingChoices();

    await waitFor(() => expect(screen.queryByTestId('contest-sport-CYCLING')).not.toBeInTheDocument());
    expect(screen.getByTestId('contest-sport-AUTO_RACING')).toBeInTheDocument();
    expect(screen.getByTestId('contest-sport-GOLF')).toBeInTheDocument();
  });

  it('starts on the first sport on offer in the order the API lists the league\'s sports, not on a sport the web picks', async () => {
    primeCommonMocks();
    const sports = everySportContestTypes().map((entry) => entry.sport);
    listContestOfferingsMock.mockImplementation(() => offeringsServedFrom({
      listEvents: listEventsMock.getMockImplementation(),
      listTemplates: listContestConfigTemplatesMock.getMockImplementation(),
      sports: EVERY_SPORT,
      pickerSports: ['FOOTBALL', ...sports.filter((sport) => sport !== 'FOOTBALL')],
    }));
    renderCreateContestPage();

    const sportsAsked = () => listEventsMock.mock.calls.map(([options]) => z.object({ query: z.object({ sport: z.string() }) }).parse(options).query.sport);
    await waitFor(() => expect(sportsAsked()).toContain('FOOTBALL'));
    expect(sportsAsked()).not.toContain('GOLF');
  });

  it('lists the chosen sport\'s events in the order the API lists them for the league, so a favorite sport league\'s later event comes first and is chosen (issue 2722)', async () => {
    primeCommonMocks();
    listContestOfferingsMock.mockImplementation(async () => {
      const served = await offeringsServedFrom({ listEvents: listEventsMock.getMockImplementation(), listTemplates: listContestConfigTemplatesMock.getMockImplementation(), sports: EVERY_SPORT });
      // The API puts the favorite's event-2 (starts later) ahead of event-1.
      const isFavorites = (event: { sportEventId: string }) => event.sportEventId === 'event-2';
      return { data: { ...served.data, events: [...served.data.events.filter(isFavorites), ...served.data.events.filter((event) => !isFavorites(event))] } };
    });
    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('contest-event-event-2')).toBeChecked());
    const [first, second] = [screen.getByTestId('contest-event-event-2'), screen.getByTestId('contest-event-event-1')];
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('starts on the league\'s preferred sport, the sport of its first favorite as the API says, instead of the first sport on offer', async () => {
    primeCommonMocks();
    getLeagueFavoriteSportLeaguesMock.mockResolvedValue({ data: { favoriteSportLeagueIds: ['FOOTBALL-league'], preferredSport: 'FOOTBALL' } });
    listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: ACTIVE_LEAGUE_IN_EVERY_SPORT, sports: everySportContestTypes() } });
    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('contest-sport-FOOTBALL')).toBeChecked());
    expect(getLeagueFavoriteSportLeaguesMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('ignores a preferred sport that is not on offer and starts on the first sport on offer', async () => {
    primeCommonMocks();
    getLeagueFavoriteSportLeaguesMock.mockResolvedValue({ data: { favoriteSportLeagueIds: ['uci'], preferredSport: 'CYCLING' } });
    listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: ACTIVE_LEAGUE_IN_EVERY_SPORT, sports: everySportContestTypes().map((entry) => (entry.sport === 'CYCLING' ? { ...entry, contestTypes: [], isOffered: false } : entry)) } });
    renderCreateContestPage();

    const first = everySportContestTypes().find((entry) => entry.sport !== 'CYCLING')?.sport ?? '';
    await waitFor(() => expect(screen.getByTestId(`contest-sport-${first}`)).toBeChecked());
  });

  it('offers only the formats the chosen event\'s own league offers, never one only another league of the sport offers', async () => {
    const nbaTiered = { ...basketballPresets()[0], id: '80300000-0000-4000-8000-000000000009', sportLeagueId: 'nba', contestType: 'TIERED', contestFormat: 'ROSTER', templateKey: 'nba-tiered', name: 'NBA TIERED', configuration: { contestType: 'TIERED', maxEntriesPerSquad: 1, picksPerTier: 1, countedScores: 2, scoring: DOUBLING_SCORING } };
    primeBasketballMocks(
      [basketballEvent(), basketballEvent({ id: 'bb-nba', name: 'NBA Playoffs', sportLeagueId: 'nba', startDate: '2099-04-18T16:00:00.000Z' })],
      TOURNAMENT_ROUND_SLOTS,
      [...basketballPresets(), nbaTiered],
    );
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));

    await waitFor(() => expect(screen.getByTestId('contest-event-bb-1')).toBeChecked());
    expect(screen.getByTestId('contest-format-PICK_EM')).toHaveTextContent('Pick’em');
    expect(screen.getByTestId('contest-format-BRACKET')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-format-TIERED')).not.toBeInTheDocument();
    expect(screen.getByTestId('contest-event-bb-1-formats')).toHaveTextContent('Pick’em · Bracket');
    expect(screen.getByTestId('contest-event-bb-nba-formats')).toHaveTextContent('Tiered');

    fireEvent.click(screen.getByTestId('contest-event-bb-nba'));

    expect(await screen.findByTestId('contest-format-TIERED')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-format-PICK_EM')).not.toBeInTheDocument();
  });

  it('leads the "Members will see" preview with the chosen format\'s picture, and swaps it when the format changes', async () => {
    primeBasketballMocks([basketballEvent({ id: 'week-1', name: 'Week 1', rounds: 1 })]);
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-event-week-1')).toBeChecked());
    // The league's default setup, a pick'em, applies once its setups arrive.
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    const before = (await screen.findByTestId('contest-members-will-see-picture')).innerHTML;
    fireEvent.click(screen.getByTestId('contest-format-BRACKET'));

    await waitFor(() => expect(screen.getByTestId('contest-members-will-see-picture').innerHTML).toBe(formatPictureMarkup(ContestType.BRACKET)));
    expect(before).not.toBe(formatPictureMarkup(ContestType.BRACKET));
  });

  it('creates a confidence pick\'em on its first week with the mode chosen and the points for a correct pick typed within the API\'s bounds, sent with its setup\'s pick basis', async () => {
    primeBasketballMocks([basketballEvent({ id: 'week-1', name: 'Week 1', rounds: 1 })]);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-pick-em' } } });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-event-week-1')).toBeChecked());
    fireEvent.click(screen.getByTestId('contest-format-PICK_EM'));

    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    expect(await screen.findByTestId('contest-pick-em-mode-STRAIGHT_UP')).toBeChecked();
    fireEvent.click(screen.getByTestId('create-contest-event-help'));
    expect(screen.getByTestId('create-contest-event-help-callout')).toHaveTextContent('you add the rest of the season from its Events page');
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
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-event-week-1')).toBeChecked());
    fireEvent.click(screen.getByTestId('contest-format-PICK_EM'));
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    fireEvent.change(screen.getByTestId('contest-scoring-points-per-correct-pick'), { target: { value: '0' } });

    expect(await screen.findByTestId('contest-scoring-error')).toHaveTextContent('Points for a correct pick must be a whole number in range.');
    expect(createContestMock).not.toHaveBeenCalled();
  });

  it('offers Bracket on a basketball knockout event and creates a prediction contest with the bracket rules and the round points typed', async () => {
    primeBasketballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-bracket' } } });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-event-bb-1')).toBeChecked());
    // The league's default setup fills the form once its setups arrive.
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    expect(screen.getByTestId('contest-format-BRACKET')).toHaveTextContent('Bracket');
    fireEvent.click(screen.getByTestId('contest-format-BRACKET'));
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
      tierSets: [{ seasonSlotId: 'season-slot-bb-1', setKind: 'PLAYER', isTierSetSlot: true, tiersLocked: true, tierCount: 6, pricing: null, tierLayout: null, tieredRosterChoices: tiersOfEight(6) }],
    })], TOURNAMENT_ROUND_SLOTS, [clutchCardTemplate]);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-clutch' } } });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-clutch_card')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(5));
    await submitOnceReady();

    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));
    expect(submittedBody()).toMatchObject({
      contestType: 'CLUTCH_CARD',
      configuration: { contestType: 'CLUTCH_CARD', picksPerTier: 1, countedScores: 5 },
    });
  });

  it('lists no knockout under way when the league offers only a bracket or pick\'em on it, as those are picked before the first game', async () => {
    primeBasketballMocks([basketballEvent(MARCH_MADNESS_UNDER_WAY)]);
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));

    expect(await screen.findByTestId('create-contest-no-events')).toBeInTheDocument();
    expect(screen.queryByTestId('contest-event-bb-live')).not.toBeInTheDocument();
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
      renderCreateContestPage();
      await waitForStartingChoices();

      fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
      fireEvent.click(await screen.findByTestId('contest-format-BRACKET'));

      await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling')).toBeChecked());
      expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling-upset-bonus')).toBeInTheDocument();
      expect(screen.queryByTestId('contest-rules-error')).not.toBeInTheDocument();
    });

    describe('a bracket chosen on the contest types page', () => {
      const REQUESTED = BRACKET_TEMPLATES[1];
      const NBA_PLAYOFFS = basketballEvent({ id: 'bb-nba', name: 'NBA Playoffs', rounds: 4, sportLeagueId: 'nba', startDate: '2099-04-18T16:00:00.000Z' });

      function primeRequestedBracket(events: Array<Record<string, unknown>>, query = '') {
        primeBasketballMocks(events, TOURNAMENT_ROUND_SLOTS, BRACKET_TEMPLATES);
        const byQuery = listContestConfigTemplatesMock.getMockImplementation() as (options: TemplateQuery) => Promise<{ data: { templates: unknown[] } }>;
        // The NBA serves its own copies of the bracket setups: a template is one league's.
        const nbaCopies = BRACKET_TEMPLATES.map((template) => ({ ...template, id: template.id.replace('80200000', '80200001'), sportLeagueId: 'nba' }));
        listContestConfigTemplatesMock.mockImplementation(async (options: TemplateQuery) => (options.query?.sportLeagueId === 'nba'
          ? { data: { templates: nbaCopies } }
          : options.query?.slotDefinitionIds
          ? byQuery(options)
          : { data: { templates: [...(await byQuery({ query: { slotDefinitionIds: [sportSlotId('GOLF')] } })).data.templates, ...BRACKET_TEMPLATES] } }));
        renderCreateContestPage(`/league/BIGDAWGS/admin/contests/new?template=${REQUESTED.id}${query}`);
      }

      it('lets the commissioner move to another event rather than pulling them back to the template\'s', async () => {
        primeRequestedBracket([basketballEvent({ rounds: 6 }), NBA_PLAYOFFS]);
        await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket-doubling-upset-bonus')).toBeChecked());

        fireEvent.click(screen.getByTestId('contest-event-bb-nba'));

        expect(screen.getByTestId('contest-event-bb-nba')).toBeChecked();
        await waitFor(() => expect(templateQueries())
          .toContainEqual(expect.objectContaining({ sportLeagueId: 'nba' })));
        expect(screen.getByTestId('contest-event-bb-nba')).toBeChecked();
      });
    });
  });

  it('starts on the edition an event page asked for rather than the soonest event the template is offered on', async () => {
    primeCommonMocks();
    renderCreateContestPage('/league/BIGDAWGS/admin/contests/new?template=33333333-3333-4333-8333-333333333333&event=event-2');

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toBeChecked());
    expect(screen.getByTestId('contest-event-event-2')).toBeChecked();
    expect(screen.getByTestId('contest-event-event-1')).not.toBeChecked();
  });

  it('starts on the soonest event of the sport league the contest types page asked for, not an earlier one in another league', async () => {
    primeCommonMocks();
    // The common golf events, each now in a tour: the Masters on the PGA TOUR, the rest on the LPGA Tour.
    const { data } = PrimedEventsSchema.parse(await listEventsMock());
    listEventsMock.mockClear();
    const byLeague: Record<string, string> = { 'event-1': 'pga-tour', 'event-2': 'lpga-tour', 'event-3': 'lpga-tour' };
    listEventsMock.mockResolvedValue({ data: { events: data.events.map((event) => ({ ...event, sportLeagueId: byLeague[event.id] })) } });
    // Its templates are the LPGA Tour's own copies of golf's every-tournament ones.
    const templates = PrimedTemplatesSchema.parse(await listContestConfigTemplatesMock());
    listContestConfigTemplatesMock.mockClear();
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: templates.data.templates.map((template) => ({ ...template, sportLeagueId: 'lpga-tour' })) } });
    renderCreateContestPage('/league/BIGDAWGS/admin/contests/new?template=33333333-3333-4333-8333-333333333333&sportLeague=lpga-tour');

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).toBeChecked());
    expect(screen.getByTestId('contest-event-event-2')).toBeChecked();
    // The Masters is the PGA TOUR's, which offers none of the LPGA Tour's setups.
    expect(screen.queryByTestId('contest-event-event-1')).not.toBeInTheDocument();
  });

  it('starts on the usual default when the template asked for is not one of the active templates', async () => {
    primeCommonMocks();
    renderCreateContestPage('/league/BIGDAWGS/admin/contests/new?template=99999999-9999-4999-8999-999999999999');

    await waitForStartingChoices();
    expect(screen.getByTestId('contest-template-golf-tiered-pick-12')).not.toBeChecked();
  });

  it('says the event has started, so no contest can be made on it, when the server finds it started after the page listed it', async () => {
    primeBasketballMocks([basketballEvent({ rounds: 6 })]);
    createContestMock.mockResolvedValue({
      error: {
        error: {
          code: 'CONTEST_FIRST_GAME_STARTED',
          message: 'The event has already started, so a contest can no longer be made on it.',
        },
      },
      status: 422,
    });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    fireEvent.click(await screen.findByTestId('contest-format-BRACKET'));
    await waitFor(() => expect(screen.getByTestId('contest-event-bb-1')).toBeChecked());
    await submitOnceReady();
    // The request going out, then its refusal showing, each waited for apart, so a failure names
    // which of the two never came (#3533).
    await waitFor(() => expect(createContestMock).toHaveBeenCalledTimes(1));

    expect(await screen.findByText('This event has already started, so a contest can no longer be made on it.')).toBeInTheDocument();
  });

  it('sends the contest when Create is pressed the moment it turns enabled after a change of sport and format, rather than refusing for a setup the page already shows chosen', async () => {
    primeBasketballMocks([basketballEvent({ rounds: 6 })]);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-91' } } });
    renderCreateContestPage();
    await waitForStartingChoices();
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

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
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
      error: { error: { code: 'CONTEST_EVENT_NOT_A_BRACKET', message: 'Not a bracket.' } },
      status: 422,
    });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-BASKETBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-event-bb-1')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-pick_em')).toBeChecked());
    fireEvent.click(screen.getByTestId('contest-format-BRACKET'));
    await waitFor(() => expect(screen.getByTestId('contest-template-ncaa-men-bracket')).toBeChecked());
    await submitOnceReady();

    expect(await screen.findByText(/can’t be filled in as a bracket yet/)).toBeInTheDocument();
  });

  it('says no event is available and keeps Create contest disabled when no golf event is contest-ready', async () => {
    primeCommonMocks();
    listEventsMock.mockResolvedValue(singleEvent({
      participantCount: 0,
      readinessStatus: 'PENDING_FIELD',
      contestEligible: false,
    }));

    renderCreateContestPage();

    expect(await screen.findByTestId('create-contest-no-events')).toHaveTextContent(
      'No golf events are currently available for contest setup.',
    );
    expect(screen.getByTestId('create-contest-submit')).toBeDisabled();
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

  it('asks for the chosen event\'s sport league\'s presets and starts on that league\'s default, even listed after another preset', async () => {
    primeLeagueMocks(true);

    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('contest-template-lpga-tiered-pick-12')).toBeChecked());
    const queries = templateQueries();
    expect(queries).toContainEqual(expect.objectContaining({ sportLeagueId: LPGA_LEAGUE_ID, slotDefinitionIds: sportSlotId('GOLF') }));
    expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).not.toBeChecked();
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(8);
  });

  it('starts on the league\'s first preset when it has no default, and never on another league\'s copy of it', async () => {
    primeLeagueMocks(false);

    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('contest-template-golf-tiered-pick-6')).toBeChecked());
    expect(screen.getByTestId('contest-template-lpga-tiered-pick-12')).not.toBeChecked();
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(4);
    expect(screen.getAllByTestId('contest-template-golf-tiered-pick-6')).toHaveLength(1);
  });
});

describe('Commissioner tools › Contests › Create contest › Budget format (#93)', () => {
  const PRICING = { platformPricingProfileId: '00000000-0000-4000-8000-0000000000b2', salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 };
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
  async function primeBudgetMocks(pricing: typeof PRICING | null) {
    primeCommonMocks();
    listEventsMock.mockResolvedValue(singleEvent({ pricing }));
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
    expect(budget).toHaveTextContent('This event’s golfers have no prices yet.');
    fireEvent.click(budget);
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
  });

  it('switches to Budget with its default preset, shows the event\'s cap read-only, and creates budget rules', async () => {
    await primeBudgetMocks(PRICING);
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
    await primeBudgetMocks(PRICING);
    createContestMock.mockResolvedValue({
      error: { error: { code: 'CONTEST_BUDGET_UNFILLABLE', message: 'Budget rules cannot be filled.' } },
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
    // The offerings are worked out from the templates up front, as the API answers them at once.
    listContestOfferingsMock.mockResolvedValue(await offeringsServedFrom({
      listEvents: listEventsMock.getMockImplementation(),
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

    await waitFor(() => expect(screen.getByTestId('contest-event-event-1')).toBeChecked());
    fireEvent.click(screen.getByTestId('contest-format-RANDOM_DRAW'));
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

  it('offers one sport choice per supported sport and shows no place points for golf, which takes no scoring settings', async () => {
    primeRacingMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    expect(screen.getByTestId('contest-sport-GOLF')).toBeChecked();
    expect(screen.getByTestId('contest-sport-HORSE_RACING')).toHaveTextContent('Horse racing');
    expect(screen.queryByTestId('contest-scoring-place-points')).not.toBeInTheDocument();
  });

  it('lists the races on choosing horse racing, starts from its preset\'s place points, and sends them as the contest\'s scoring', async () => {
    primeRacingMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-race' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-sport-HORSE_RACING'));

    await waitFor(() => expect(screen.getByTestId('contest-event-race-1')).toBeChecked());
    expect(screen.getByTestId('contest-event-race-1')).toHaveTextContent('9 horses · 3 tiers');
    await waitFor(() => expect(screen.getByTestId('contest-template-horse-racing-tiered-pick-3')).toBeChecked());
    expect(screen.getByTestId('contest-scoring-place-points')).toHaveValue('5, 3, 1');
    expect(screen.getByTestId('contest-scoring-did-not-finish-points')).toHaveValue(0);
    fireEvent.click(screen.getByTestId('create-contest-event-help'));
    expect(screen.getByTestId('create-contest-event-help-callout')).toHaveTextContent('Entries close just before the post time.');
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
      error: { error: { code: 'FST_ERR_VALIDATION', message: 'A better finishing place cannot score fewer points than a worse one.', details: [{ path: ['configuration', 'scoring', 'settings', 'places'], message: 'A better finishing place cannot score fewer points than a worse one.' }] } },
    });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-sport-HORSE_RACING'));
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
  const PRICING = { platformPricingProfileId: '00000000-0000-4000-8000-0000000000b2', salaryCap: 50_000, unit: 100, topSharePercent: 24, floorSharePercent: 12, steepness: 4 };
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
  function primeFormula1Mocks(pricing: typeof PRICING | null) {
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
          pricing,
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

  it('starts a Formula 1 race on Budget with the series\' default budget preset and its F1 place points, not on Tiered', async () => {
    primeFormula1Mocks(PRICING);
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-f1' } } });

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-sport-AUTO_RACING'));

    await waitFor(() => expect(screen.getByTestId('contest-event-f1-race-1')).toBeChecked());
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

  it('starts a Formula 1 race that has no prices yet on Tiered with the series\' tiered preset, since Budget is unavailable', async () => {
    primeFormula1Mocks(null);

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-sport-AUTO_RACING'));

    await waitFor(() => expect(screen.getByTestId('contest-template-formula-1-tiered-points')).toBeChecked());
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
    expect(screen.getByTestId('contest-format-BUDGET_PICK')).toBeDisabled();
    expect(screen.getByTestId('contest-tiered-counted-scores')).toHaveValue(4);
  });

  it('switches to each series\' own default format when the commissioner moves between a NASCAR race and a Formula 1 race', async () => {
    const NASCAR_LEAGUE_ID = '62400000-0000-4000-8000-000000000001';
    primeFormula1Mocks(PRICING);
    const [f1Race] = (singleEvent({
      id: 'f1-race-1',
      sport: 'AUTO_RACING',
      sportLeagueId: FORMULA_1_LEAGUE_ID,
      name: 'Monaco Grand Prix',
      startDate: '2099-05-30T13:00:00.000Z',
      participantCount: 22,
      tierCount: 4,
      tieredRosterChoices: tiersOfEight(4),
      pricing: PRICING,
    }).data.events);
    const [nascarRace] = (singleEvent({
      id: 'nascar-race-1',
      sport: 'AUTO_RACING',
      sportLeagueId: NASCAR_LEAGUE_ID,
      name: 'Daytona 500',
      startDate: '2099-02-21T19:30:00.000Z',
      participantCount: 40,
      tierCount: 5,
      tieredRosterChoices: tiersOfEight(5),
      pricing: PRICING,
    }).data.events);
    const nascarTiered = {
      ...formula1Preset('62400000-0000-4000-8000-000000000011', 'nascar-cup-tiered-points', 1, true,
        { contestType: 'TIERED', picksPerTier: 1, countedScores: 5 }),
      sportLeagueId: NASCAR_LEAGUE_ID,
    };
    const golfEvents: ((options: unknown) => unknown) | undefined = listEventsMock.getMockImplementation();
    const f1Templates: ((options: unknown) => unknown) | undefined = listContestConfigTemplatesMock.getMockImplementation();
    listEventsMock.mockImplementation((options: { query?: { sport?: string } }) => (
      options.query?.sport === 'AUTO_RACING' ? { data: { events: [nascarRace, f1Race] } } : golfEvents?.(options)
    ));
    listContestConfigTemplatesMock.mockImplementation((options: TemplateQuery) => (
      options.query?.sportLeagueId === NASCAR_LEAGUE_ID ? { data: { templates: [nascarTiered] } } : f1Templates?.(options)
    ));

    renderCreateContestPage();

    await waitForStartingChoices();
    fireEvent.click(screen.getByTestId('contest-sport-AUTO_RACING'));
    await waitFor(() => expect(screen.getByTestId('contest-template-nascar-cup-tiered-points')).toBeChecked());
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();

    fireEvent.click(screen.getByTestId('contest-event-f1-race-1'));
    await waitFor(() => expect(screen.getByTestId('contest-template-formula-1-budget-points')).toBeChecked());
    expect(screen.getByTestId('contest-format-BUDGET_PICK')).toBeChecked();

    fireEvent.click(screen.getByTestId('contest-event-nascar-race-1'));
    await waitFor(() => expect(screen.getByTestId('contest-template-nascar-cup-tiered-points')).toBeChecked());
    expect(screen.getByTestId('contest-format-TIERED')).toBeChecked();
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

  function primeFootballMocks() {
    primeCommonMocks();
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: { id: 'nfl', name: 'NFL' } } });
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
    // The API's squares Game choices (#2050), the Super Bowl's first and the default; a played game is not one.
    const choice = (match: ReturnType<typeof game>) => ({ sportEventRoundMatchGameId: `${match.id}-g1`, gameNumber: 1, scheduledDate: match.scheduledDate, match });
    listEventSquaresGamesMock.mockResolvedValue({
      data: {
        games: [
          choice(game({ id: 'game-sb', roundNumber: 4, matchNumber: 1, isNeutralSite: true, scheduledDate: '2099-02-07T23:30:00.000Z', advancesTo: null })),
          choice(game({ id: 'game-afc', roundNumber: 3, matchNumber: 1, scheduledDate: '2099-01-25T20:00:00.000Z', home: 'field-chiefs', away: 'field-bills' })),
        ],
        defaultSportEventRoundMatchGameId: 'game-sb-g1',
      },
    });
    listEventParticipantsMock.mockResolvedValue({
      data: {
        participants: [
          { id: 'field-chiefs', participant: { name: 'Kansas City Chiefs' } },
          { id: 'field-bills', participant: { name: 'Buffalo Bills' } },
        ],
      },
    });
  }

  afterEach(() => {
    for (const mock of [
      createContestMock, getEventBracketMock, getLeagueByCodeMock, getSportLeagueMock,
      listContestConfigTemplatesMock, listEventParticipantsMock, listEventRoundsMock, listEventSquaresGamesMock, listEventsMock,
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
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-FOOTBALL'));
    fireEvent.click(await screen.findByTestId('contest-format-SQUARES'));

    expect(await screen.findByTestId('contest-squares-games-loading')).toBeInTheDocument();
    await waitFor(() => {
      expect(listEventSquaresGamesMock).toHaveBeenCalled();
      expect(listEventParticipantsMock).toHaveBeenCalled();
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
    listEventRoundsMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'rounds unavailable' } } });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-FOOTBALL'));
    fireEvent.click(await screen.findByTestId('contest-format-SQUARES'));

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

  it('lists the playoffs under way for squares, offers its games still to kick off with the Super Bowl first, takes one entry per member, and creates the contest on the chosen game', async () => {
    primeFootballMocks();
    createContestMock.mockResolvedValue({ data: { contest: { id: 'contest-squares' } } });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-FOOTBALL'));
    fireEvent.click(await screen.findByTestId('contest-format-SQUARES'));
    await waitFor(() => expect(screen.getByTestId('contest-event-nfl-playoffs')).toBeChecked());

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
    const served = await offeringsServedFrom({ listEvents: listEventsMock.getMockImplementation(), listTemplates: listContestConfigTemplatesMock.getMockImplementation(), sports: EVERY_SPORT });
    listContestOfferingsMock.mockResolvedValue({ data: {
      offerings: [
        ...served.data.offerings.filter((offering) => offering.sportEventId !== playoffs.id),
        { ...offeringFixture(playoffs, squares), startingSlotId: 'slot-conference', seasonSlotIds: ['slot-conference'], label: 'Conference Championship', suggestedName: 'Conference Championship Squares', teams: [{ participantId: 'team-buf', name: 'Buffalo Bills' }, { participantId: 'team-kc', name: 'Kansas City Chiefs' }] },
        { ...offeringFixture(playoffs, squares), startingSlotId: 'slot-super-bowl', seasonSlotIds: ['slot-super-bowl'], label: 'Super Bowl', suggestedName: 'Super Bowl Squares' },
      ],
      // The API lists events soonest first: the playoffs lead the football events.
      events: [{ sportEventId: playoffs.id, nextSlotName: 'Super Bowl' }, ...served.data.events.filter((event) => event.sportEventId !== playoffs.id)],
      sports: served.data.sports,
    } });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-FOOTBALL'));
    await waitFor(() => expect(screen.getByTestId('contest-event-nfl-playoffs')).toBeChecked());

    expect(screen.getByTestId('contest-event-nfl-playoffs')).toHaveTextContent('Under way · Super Bowl next');
    expect(screen.getByTestId('contest-event-nfl-playoffs-formats')).toHaveTextContent('Squares');
    await waitFor(() => expect(screen.getByTestId('contest-covers-slot-conference')).toBeChecked());
    expect(screen.getByTestId('contest-covers-slot-conference')).toHaveTextContent('Buffalo Bills, Kansas City Chiefs');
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
    const served = await offeringsServedFrom({ listEvents: listEventsMock.getMockImplementation(), listTemplates: listContestConfigTemplatesMock.getMockImplementation(), sports: EVERY_SPORT });
    listContestOfferingsMock.mockResolvedValue({ data: {
      offerings: [
        ...served.data.offerings.filter((offering) => offering.sportEventId !== playoffs.id),
        { ...offeringFixture(playoffs, squares), startingSlotId: 'slot-conference', seasonSlotIds: ['slot-conference'], label: 'Conference Championship', suggestedName: 'Conference Championship Squares' },
        { ...offeringFixture(playoffs, squares), startingSlotId: 'slot-super-bowl', seasonSlotIds: ['slot-super-bowl'], label: 'Super Bowl', suggestedName: 'Super Bowl Squares' },
      ],
      events: served.data.events,
      sports: served.data.sports,
    } });
    // The link's template is among the active templates, as every league's are.
    const templatesBySlot = listContestConfigTemplatesMock.getMockImplementation() as (options: TemplateQuery) => Promise<{ data: { templates: unknown[] } }>;
    listContestConfigTemplatesMock.mockImplementation(async (options: TemplateQuery) => {
      const listed = await templatesBySlot(options);
      return options.query?.slotDefinitionIds === undefined ? { data: { templates: [...listed.data.templates, NFL_SQUARES_TEMPLATE] } } : listed;
    });

    renderCreateContestPage(`/league/BIGDAWGS/admin/contests/new?template=${NFL_SQUARES_TEMPLATE.id}&event=${playoffs.id}&slot=slot-super-bowl`);

    await waitFor(() => expect(screen.getByTestId('contest-event-nfl-playoffs')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-covers-slot-super-bowl')).toBeChecked());
    await waitFor(() => expect(screen.getByTestId('contest-name')).toHaveValue('Super Bowl Squares'));
  });

  it('says the games could not load, in red with Retry, and offers them once Retry succeeds', async () => {
    primeFootballMocks();
    const choices: unknown = await listEventSquaresGamesMock();
    listEventSquaresGamesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', message: 'Down' } }, status: 500 });
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-FOOTBALL'));
    fireEvent.click(await screen.findByTestId('contest-format-SQUARES'));

    const error = await screen.findByTestId('contest-squares-games-error');
    expect(error).toHaveTextContent("We couldn't load this event's games.");
    listEventSquaresGamesMock.mockResolvedValue(choices);
    fireEvent.click(within(error).getByRole('button', { name: 'Retry' }));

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
    getSportLeagueMock.mockResolvedValue({ data: { sportLeague: { id: 'nfl', name: 'NFL' } } });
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
      createContestMock, getEventBracketMock, getLeagueByCodeMock, getSportLeagueMock,
      listContestConfigTemplatesMock, listEventParticipantsMock, listEventsMock,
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

  it('opens on another sport\'s template chosen on the contest types page: its sport, an event it is offered on, its format and its own card', async () => {
    primeNflWeekMocks();
    const nflAndGolf = listContestConfigTemplatesMock.getMockImplementation() as (options: TemplateQuery) => Promise<{ data: { templates: unknown[] } }>;
    listContestConfigTemplatesMock.mockImplementation(async (options: TemplateQuery) => (options.query?.slotDefinitionIds
      ? nflAndGolf(options)
      : { data: { templates: [...(await nflAndGolf({ query: { slotDefinitionIds: [sportSlotId('GOLF')] } })).data.templates, ...WEEK_TEMPLATES, ...KNOCKOUT_TEMPLATES] } }));
    renderCreateContestPage('/league/BIGDAWGS/admin/contests/new?template=80200000-0000-4000-8000-000000000002');

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-survivor')).toBeChecked());
    expect(screen.getByTestId('contest-sport-FOOTBALL')).toBeChecked();
    expect(screen.getByTestId('contest-event-nfl-week-1')).toBeChecked();
    expect(screen.getByTestId('contest-format-SURVIVOR')).toBeChecked();
  });

  it('opens on a requested pick\'em template over the week\'s tiered default and words the pick\'em\'s own scoring for members', async () => {
    primeNflWeekMocks();
    getLeagueFavoriteSportLeaguesMock.mockResolvedValue({ data: { favoriteSportLeagueIds: ['nfl'], preferredSport: 'FOOTBALL' } });
    const tieredWeekDefault = { ...KNOCKOUT_TEMPLATES[0], id: '80200000-0000-4000-8000-000000000004', slots: [templateSlotFixture(WEEK_SLOT_ID)], sportLeagueId: 'nfl', templateKey: 'nfl-week-tiered', sortOrder: 0 };
    const weekTemplates = [tieredWeekDefault, ...WEEK_TEMPLATES];
    const nflAndGolf = listContestConfigTemplatesMock.getMockImplementation() as (options: TemplateQuery) => Promise<{ data: { templates: unknown[] } }>;
    // The requested template's list answers only once the page stands on the week's tiered default.
    let answerRequestedTemplate = (): void => undefined;
    const requestedTemplateAnswered = new Promise<void>((resolve) => { answerRequestedTemplate = resolve; });
    listContestConfigTemplatesMock.mockImplementation(async (options: TemplateQuery) => {
      if (!options.query?.slotDefinitionIds) {
        await requestedTemplateAnswered;
        return { data: { templates: [...(await nflAndGolf({ query: { slotDefinitionIds: [sportSlotId('GOLF')] } })).data.templates, ...weekTemplates] } };
      }
      return queriesSlot(options, WEEK_SLOT_ID) ? { data: { templates: weekTemplates } } : nflAndGolf(options);
    });
    renderCreateContestPage('/league/BIGDAWGS/admin/contests/new?template=80200000-0000-4000-8000-000000000001');
    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-week-tiered')).toBeChecked());

    answerRequestedTemplate();

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-pick-em-straight-up')).toBeChecked());
    expect(screen.getByTestId('contest-format-PICK_EM')).toBeChecked();
    expect(screen.getByTestId('contest-members-will-see')).toBeInTheDocument();
  });

  it('asks for a week\'s templates on an NFL week, starts it on the NFL\'s Pick\'em default, and offers survivor\'s default on switching', async () => {
    primeNflWeekMocks();
    renderCreateContestPage();
    await waitForStartingChoices();

    fireEvent.click(screen.getByTestId('contest-sport-FOOTBALL'));

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-pick-em-straight-up')).toBeChecked());
    expect(screen.getByTestId('contest-format-PICK_EM')).toBeChecked();
    const queries = templateQueries();
    expect(queries).toContainEqual(expect.objectContaining({ sportLeagueId: 'nfl', slotDefinitionIds: WEEK_SLOT_ID }));
    expect(screen.queryByTestId('contest-template-nfl-tiered-doubling')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('contest-format-SURVIVOR'));

    await waitFor(() => expect(screen.getByTestId('contest-template-nfl-survivor')).toBeChecked());
  });
});

// #947 — a plan's sports leagues a year: once a year's contests use them all, events in other
// sports leagues that year are locked.
describe('Commissioner tools › Contests › Create contest › the plan\'s sports leagues a year', () => {
  const PGA = '94700000-0000-4000-8000-000000000001';
  const LPGA = '94700000-0000-4000-8000-000000000002';

  /** The Masters (PGA) first and the RBC Heritage (LPGA here) a week later, both in 2099. */
  function primeCapMocks(sportLeagueIds: string[], overCapSportLeagueIds: string[] = []) {
    primeCommonMocks({ sportLeaguesPerYear: 1 });
    listEventsMock.mockResolvedValue({
      data: {
        events: [
          { ...singleEvent().data.events[0], sportLeagueId: PGA, championshipYear: 2099 },
          { ...singleEvent({ id: 'event-2', name: 'RBC Heritage', startDate: '2099-04-16T12:00:00.000Z' }).data.events[0], sportLeagueId: LPGA, championshipYear: 2099 },
        ],
      },
    });
    listSportLeaguesUsedMock.mockResolvedValue({ data: { championshipYear: 2099, sportLeagueIds, overCapSportLeagueIds } });
    // Each tour has its own copies of golf's setups: a template is one league's.
    const golfTemplates = listContestConfigTemplatesMock.getMockImplementation() as (options: TemplateQuery) => Promise<{ data: { templates: Array<Record<string, unknown>> } }>;
    listContestConfigTemplatesMock.mockImplementation(async (options: TemplateQuery) => {
      const { data } = await golfTemplates(options);
      return { data: { templates: data.templates.map((template) => ({ ...template, sportLeagueId: options.query?.sportLeagueId })) } };
    });
  }

  afterEach(() => {
    getLeagueByCodeMock.mockReset();
    listContestConfigTemplatesMock.mockReset();
    listEventsMock.mockReset();
    listSportLeaguesUsedMock.mockReset();
  });

  it('locks the events of the sports leagues the API says are over the plan\'s cap for their year, and starts on the soonest event still open', async () => {
    primeCapMocks([LPGA], [PGA]);

    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('contest-event-event-1')).toBeDisabled());
    expect(screen.getByTestId('contest-event-event-1')).toHaveTextContent('Not in your plan');
    await waitFor(() => expect(screen.getByTestId('contest-event-event-2')).toBeChecked());
    expect(screen.getByTestId('contest-event-event-1')).not.toBeChecked();
    expect(screen.getByTestId('create-contest-sport-leagues-used')).toHaveTextContent('Sports leagues in 2099: 1 of 1.');
    expect(screen.getByTestId('create-contest-sport-leagues-locked')).toHaveTextContent('Your plan allows 1 sports league a year');
    expect(screen.getByTestId('create-contest-plan-link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
    expect(listSportLeaguesUsedMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' }, query: { championshipYear: 2099, sportLeagueIds: [PGA, LPGA].sort() } }));
  });

  it('locks nothing while the year still has room, and counts what it uses', async () => {
    primeCapMocks([]);

    renderCreateContestPage();

    await waitFor(() => expect(screen.getByTestId('create-contest-sport-leagues-used')).toHaveTextContent('Sports leagues in 2099: 0 of 1.'));
    expect(screen.getByTestId('contest-event-event-1')).toBeChecked();
    expect(screen.getByTestId('contest-event-event-2')).toBeEnabled();
    expect(screen.queryByTestId('create-contest-sport-leagues-locked')).not.toBeInTheDocument();
  });

  it('neither reads nor shows the count on a plan with no limit', async () => {
    primeCommonMocks();

    renderCreateContestPage();

    await waitForStartingChoices();
    expect(screen.queryByTestId('create-contest-sport-leagues-used')).not.toBeInTheDocument();
    expect(listSportLeaguesUsedMock).not.toHaveBeenCalled();
  });
});
