import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseOption } from '@/test/choose-option';
import { ContestType, LeagueRole, LeagueStatus } from '@poolmaster/contract';
import { buildLeague, buildLeagueMembership, listLeaguesData } from '@/features/leagues/test/fixtures';
import { sportLeagueFixture } from '@/features/root-admin/sport-test-fixtures';
import type { SportLeagueDto } from '@/lib/api';
import { bindApiMocks, type ApiMockResult } from '@/test/msw-api';
import { championshipWeekendFixture } from '@/features/event-pages/test/event-page-fixtures';
import { buildHowToPlayFormatPath } from '@/features/event-pages/event-page-paths';
import { HowToPlayPage } from './how-to-play-page';

/** A test's template answer, the source the served catalog is grouped from. */
type TemplatesAnswer = Pick<ApiMockResult, 'error' | 'response'> & { data?: { templates: ReturnType<typeof template>[] } };
/** A test's sport league answer, the leagues the served catalog lists. */
type SportLeaguesAnswer = { data: { sportLeagues: SportLeagueDto[] } };

const { authState, listContestConfigTemplatesMock, listEventPagesMock, listNextEventPagesMock, listLeaguesMock, listSportLeaguesMock, mockLogger } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return {
    authState: { isAuthenticated: false, isLoading: false, isRootAdmin: false, user: null },
    listContestConfigTemplatesMock: vi.fn<() => Promise<TemplatesAnswer>>(),
    listEventPagesMock: vi.fn(),
    listNextEventPagesMock: vi.fn(),
    listLeaguesMock: vi.fn(),
    listSportLeaguesMock: vi.fn<() => Promise<SportLeaguesAnswer | undefined>>(),
    mockLogger: logger,
  };
});

/**
 * How to Play's answer as the API groups it (#3977), from the test's templates and sport leagues:
 * each active league's formats in its templates' order, each shown by its first template; each
 * sport's formats once, shown by its first league's; and each contest type once, with the sports and
 * leagues that offer it. A failed template answer fails it.
 */
async function servedCatalog(): Promise<ApiMockResult | undefined> {
  const templatesAnswer = await listContestConfigTemplatesMock();
  if (templatesAnswer.error) return templatesAnswer;
  const templates = templatesAnswer.data?.templates ?? [];
  const leagues = (await listSportLeaguesMock())?.data.sportLeagues ?? [];
  const sports = [...new Set(leagues.filter((league) => league.isActive).map((league) => league.sport))].flatMap((sport) => {
    const sportLeagues = leagues.filter((league) => league.isActive && league.sport === sport).flatMap((league) => {
      const own = templates.filter((each) => each.sportLeagueId === league.id);
      const types = [...new Set(own.map((each) => each.contestType))];
      const tiles = types.map((contestType) => {
        const [featured] = own.filter((each) => each.contestType === contestType).map(({ id, templateKey, name, description, sportLeagueId }) => ({ id, templateKey, name, description, sportLeagueId }));
        return { contestType, featured };
      });
      return tiles.length ? [{ sportLeagueId: league.id, name: league.name, urlSegment: league.urlSegment, tiles }] : [];
    });
    const first = leagues.find((league) => league.sport === sport);
    const tiles = sportLeagues.flatMap((league) => league.tiles)
      .filter((tile, index, all) => all.findIndex((other) => other.contestType === tile.contestType) === index);
    return sportLeagues.length && first ? [{ sport, name: first.sportName, urlSegment: first.sportUrlSegment, contestTypeCount: tiles.length, tiles, leagues: sportLeagues }] : [];
  });
  const waysToPlay = [...new Set(sports.flatMap((sport) => sport.tiles.map((tile) => tile.contestType)))].map((contestType) => {
    const offering = sports.filter((sport) => sport.tiles.some((tile) => tile.contestType === contestType));
    return {
      contestType,
      featured: offering[0].tiles.find((tile) => tile.contestType === contestType)?.featured,
      sports: offering.map(({ sport, name, urlSegment, leagues: own }) => ({
        sport, name, urlSegment, leagueNames: own.filter((league) => league.tiles.some((tile) => tile.contestType === contestType)).map((league) => league.name),
      })),
    };
  });
  return { data: { waysToPlay, sports } };
}

bindApiMocks({ getHowToPlayCatalog: vi.fn(servedCatalog), listEventPages: listEventPagesMock, listNextEventPages: listNextEventPagesMock, listLeagues: listLeaguesMock });

vi.mock('@/features/auth/auth-context', () => ({ useAuth: () => authState }));

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

function template(templateKey: string, overrides: Record<string, unknown>) {
  return {
    id: `id-${templateKey}`,
    sport: 'GOLF',
    sportLeagueId: 'pga',
    eventType: null,
    contestFormat: 'ROSTER',
    contestType: 'TIERED',
    templateKey,
    name: `${templateKey} name`,
    description: `${templateKey} description.`,
    sortOrder: 1,
    isDefault: true,
    active: true,
    configuration: { contestType: 'TIERED', picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: 1 },
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <p data-state={JSON.stringify(location.state)} data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

function renderPage(entry = '/how-to-play') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <HowToPlayPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** One setup copied to each of these sport leagues (#1825): the same key, a template id each. */
function copiesFor(sportLeagueIds: string[], templateKey: string, overrides: Record<string, unknown>) {
  return sportLeagueIds.map((sportLeagueId) => template(templateKey, { id: `id-${templateKey}-${sportLeagueId}`, sportLeagueId, ...overrides }));
}

/** As the API lists them (#3140): by sport league in the platform's order, each league's defaults first. */
const GOLF_AND_FOOTBALL = [
  template('nfl-tiered', { sport: 'FOOTBALL', sportLeagueId: 'nfl' }),
  template('nfl-squares', { sport: 'FOOTBALL', sportLeagueId: 'nfl', contestType: 'SQUARES', contestFormat: 'SQUARES', configuration: { contestType: 'SQUARES', maxSquaresPerEntry: 10, maxEntriesPerSquad: 1 } }),
  template('cfp-tiered', { sport: 'FOOTBALL', sportLeagueId: 'cfp' }),
  ...copiesFor(['pga', 'lpga'], 'golf-tiered-pick-6', {}),
  ...copiesFor(['pga', 'lpga'], 'golf-tiered-pick-12', { isDefault: false, sortOrder: 2 }),
];

/** As the API lists them (#3140): by sport, then each league's place among its sport's. */
const SPORT_LEAGUES = [
  sportLeagueFixture({ id: 'nfl', sport: 'FOOTBALL', name: 'NFL', displayOrder: 10 }),
  sportLeagueFixture({ id: 'cfp', sport: 'FOOTBALL', name: 'NCAA Men\'s Football', displayOrder: 20, urlSegment: 'ncaamf' }),
  sportLeagueFixture({ id: 'pga', sport: 'GOLF', name: 'PGA TOUR', displayOrder: 10 }),
  sportLeagueFixture({ id: 'lpga', sport: 'GOLF', name: 'LPGA Tour', displayOrder: 20 }),
];

beforeEach(() => {
  listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: SPORT_LEAGUES } });
  listEventPagesMock.mockResolvedValue({ data: { eventPages: [] } });
  listNextEventPagesMock.mockResolvedValue({ data: { eventPages: [] } });
});

afterEach(() => {
  listContestConfigTemplatesMock.mockReset();
  listSportLeaguesMock.mockReset();
  listEventPagesMock.mockReset();
  listNextEventPagesMock.mockReset();
  listLeaguesMock.mockReset();
  authState.isAuthenticated = false;
});

/** Signs the viewer in to these leagues, in `role` in each. */
function signInTo(leagues: ReturnType<typeof buildLeague>[], role: LeagueRole = LeagueRole.COMMISSIONER) {
  authState.isAuthenticated = true;
  listLeaguesMock.mockResolvedValue({
    data: listLeaguesData(leagues, leagues.map((league) => buildLeagueMembership({ id: `m-${league.id}`, leagueId: league.id, role }))),
  });
}

/** The column of every sport and league beside the ways to play, on a computer. */
function leaguesColumn() {
  return screen.getByRole('navigation', { name: 'Sports and leagues' });
}

/** The column's lines, as their words. */
function columnLines() {
  return within(leaguesColumn()).getAllByRole('link').map((link) => link.textContent);
}

/** The line or chip the page shows as chosen. */
/** A phone's picker of every sport and league, in place of the column. */
const leaguePicker = () => screen.getByTestId('how-to-play-leagues-picker');

function chosenIn(container: HTMLElement) {
  return within(container).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.textContent);
}

/** The ways to play's heading: "3 ways to play hockey". */
async function waysToPlayHeading() {
  return within(await screen.findByTestId('how-to-play-formats')).getAllByRole('heading', { level: 2 })[0];
}

describe('How to Play', () => {
  it('zooms in on a chosen sport\'s coming events: a Coming up card per event page, linking to it', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    listEventPagesMock.mockResolvedValue({ data: { answeredAt: '2027-01-01T12:00:00.000Z', checkAgainAt: null, eventPages: [championshipWeekendFixture()] } });
    renderPage('/how-to-play?sport=football');

    expect(await screen.findByTestId('how-to-play-coming-up-championship-weekend')).toHaveAttribute('href', '/play/football/nfl/championship-weekend');
    expect(listEventPagesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'FOOTBALL' } }));
  });

  it('shows a signed-out visitor the ways to play first, counted in their heading, beside every sport, with the three steps as one slim strip and a way to create an account', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    expect(await screen.findByTestId('how-to-play-format-TIERED')).toHaveTextContent('Tiered');
    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play');
    expect(screen.getByTestId('how-to-play-steps')).toHaveTextContent('Start a league');
    expect(screen.getByTestId('how-to-play-steps')).toHaveTextContent('Pick a contest');
    // The slim strip names each step and says nothing more.
    expect(screen.getByTestId('how-to-play-steps')).not.toHaveTextContent('invites everyone with one link');
    expect(screen.getByTestId('how-to-play-format-SQUARES')).toHaveTextContent('Squares');
    expect(screen.getByTestId('how-to-play-format-SQUARES')).toHaveTextContent('Claim squares on a 10 × 10 grid.');
    expect(screen.queryByTestId('how-to-play-format-BRACKET')).not.toBeInTheDocument();
    expect(chosenIn(leaguesColumn())).toEqual(['All sports']);
    expect(leaguePicker()).toHaveDisplayValue('All sports');
    for (const register of screen.getAllByTestId('how-to-play-register')) {
      expect(register).toHaveAttribute('href', '/');
    }
  });

  it('ends for a signed-out visitor with "Every game day, done right." and the Create your account button, with no sentence', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    const closing = await screen.findByTestId('how-to-play-cta');
    expect(within(closing).getByRole('heading', { level: 2 })).toHaveTextContent('Every game day, done right.');
    expect(within(closing).queryByRole('paragraph')).not.toBeInTheDocument();
    expect(screen.queryByText('Ready to run your pool?')).not.toBeInTheDocument();
    expect(screen.queryByText('Create an account, start a league, and set up your first contest.')).not.toBeInTheDocument();
    expect(within(closing).getByTestId('how-to-play-register')).toHaveTextContent('Create your account');
  });

  it('opens the register form, not sign-in, from Create your account', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    fireEvent.click(within(await screen.findByTestId('how-to-play-cta')).getByTestId('how-to-play-register'));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    expect(screen.getByTestId('location')).toHaveAttribute('data-state', JSON.stringify({ authMode: 'register' }));
  });

  it('closes an open way to play on a second press', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    const toggle = await screen.findByTestId('how-to-play-format-TIERED-toggle');
    fireEvent.click(toggle);
    expect(screen.getByTestId('how-to-play-format-TIERED-details')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByTestId('how-to-play-format-TIERED-details')).not.toBeInTheDocument();
  });

  it('opens a way to play to its three steps and the sports that offer it, and choosing one of those sports narrows the page to it', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    fireEvent.click(await screen.findByTestId('how-to-play-format-TIERED-toggle'));
    const details = screen.getByTestId('how-to-play-format-TIERED-details');
    expect(within(within(details).getAllByRole('list')[0]).getAllByRole('listitem')).toHaveLength(3);
    // Each sport that offers it is a row naming its leagues, linking to the page narrowed to it.
    expect(within(details).getByTestId('how-to-play-format-TIERED-sport-GOLF')).toHaveTextContent('GolfPGA TOUR · LPGA Tour');
    expect(within(details).getByTestId('how-to-play-format-TIERED-sport-FOOTBALL')).toBeInTheDocument();

    fireEvent.click(within(details).getByTestId('how-to-play-format-TIERED-sport-GOLF'));
    expect(screen.getByTestId('location')).toHaveTextContent('/how-to-play?sport=golf');
    expect(chosenIn(leaguesColumn())).toEqual(['Golf 1']);
    expect(await waysToPlayHeading()).toHaveTextContent('1 way to play golf');
    expect(screen.queryByTestId('how-to-play-format-SQUARES')).not.toBeInTheDocument();
  });

  it('says under the steps of a type that picks games what a cancelled or moved game and a missed week do, and nothing under one that picks players', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [...GOLF_AND_FOOTBALL, template('nfl-pick-em', { sport: 'FOOTBALL', sportLeagueId: 'nfl', contestType: 'PICK_EM', configuration: { contestType: 'PICK_EM', mode: 'STRAIGHT_UP', rankedTopN: null, maxEntriesPerSquad: 1 } })] } });
    renderPage();

    fireEvent.click(await screen.findByTestId('how-to-play-format-PICK_EM-toggle'));
    expect(screen.getByTestId('how-to-play-format-PICK_EM-note')).toHaveTextContent('A cancelled game, or one moved out of its week, scores for nobody. A week you don’t submit scores nothing.');
    fireEvent.click(screen.getByTestId('how-to-play-format-TIERED-toggle'));
    expect(screen.queryByTestId('how-to-play-format-TIERED-note')).not.toBeInTheDocument();
  });

  it('names a sport\'s first three leagues on its Play it on row and counts the rest, so a sport with many leagues keeps one short line', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [...GOLF_AND_FOOTBALL, ...copiesFor(['dpw', 'liv'], 'golf-tiered-pick-6', {})] } });
    listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: [
      ...SPORT_LEAGUES,
      sportLeagueFixture({ id: 'dpw', sport: 'GOLF', name: 'DP World Tour', displayOrder: 30 }),
      sportLeagueFixture({ id: 'liv', sport: 'GOLF', name: 'LIV Golf', displayOrder: 40 }),
    ] } });
    renderPage();

    fireEvent.click(await screen.findByTestId('how-to-play-format-TIERED-toggle'));
    expect(screen.getByTestId('how-to-play-format-TIERED-sport-GOLF')).toHaveTextContent('GolfPGA TOUR · LPGA Tour · DP World Tour + 1 more');
  });

  it('names on a Play it on row only the leagues that offer the way to play', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    fireEvent.click(await screen.findByTestId('how-to-play-format-SQUARES-toggle'));
    expect(screen.getByTestId('how-to-play-format-SQUARES-sport-FOOTBALL')).toHaveTextContent(/^FootballNFL$/);
  });

  it('narrows the page to the sport its link names: its count and name in the heading, its line behind the (?), only its ways to play, and its default template inside each', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage('/how-to-play?sport=football');

    const formats = await screen.findByTestId('how-to-play-formats');
    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play football');
    // The sport's line sits behind the section's (?), never as a sentence in it.
    expect(formats).not.toHaveTextContent('Weekly pick\'em and survivor');
    fireEvent.click(within(formats).getAllByRole('button', { name: 'How this section works' })[0]);
    expect(screen.getByTestId('how-to-play-formats-help-callout')).toHaveTextContent('Weekly pick\'em and survivor');
    expect(screen.getByTestId('how-to-play-format-SQUARES')).toBeInTheDocument();
    // With one sport shown, a tile needs no sport icons.
    expect(screen.queryByTestId('how-to-play-format-SQUARES-icons')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('how-to-play-format-SQUARES-toggle'));
    expect(screen.getByTestId('how-to-play-format-SQUARES-details')).toHaveTextContent('nfl-squares name. nfl-squares description.');

    fireEvent.click(within(leaguesColumn()).getByTestId('how-to-play-leagues-column-all'));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/how-to-play$/);
    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play');
    // A new choice closes the open tile.
    expect(screen.queryByTestId('how-to-play-format-SQUARES-details')).not.toBeInTheDocument();
  });

  it('opens the way to play a contest page\'s link names, at its sport, and scrolls it into view', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage(buildHowToPlayFormatPath('golf', ContestType.TIERED));

    const details = await screen.findByTestId('how-to-play-format-TIERED-details');
    expect(within(within(details).getAllByRole('list')[0]).getAllByRole('listitem')).toHaveLength(3);
    expect(await waysToPlayHeading()).toHaveTextContent('1 way to play golf');
    await vi.waitFor(() => expect(scrollIntoView.mock.contexts).toContain(screen.getByTestId('how-to-play-format-TIERED')));
    scrollIntoView.mockRestore();
  });

  it('opens no way to play when the link names a format that is not one', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage('/how-to-play?format=NOT_A_FORMAT');

    await screen.findByTestId('how-to-play-format-TIERED');
    expect(screen.queryByTestId('how-to-play-format-TIERED-details')).not.toBeInTheDocument();
  });

  it('lists every sport in the column with its count of ways to play, the number its heading gives once chosen, the most popular first, each with its first leagues while every sport is shown, and the chosen sport opens to all of its leagues', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    await screen.findByTestId('how-to-play-format-TIERED');
    expect(columnLines()).toEqual(['All sports', 'Football 2', 'NFL', 'NCAA Men\'s Football', 'Golf 1', 'PGA TOUR', 'LPGA Tour']);

    fireEvent.click(within(leaguesColumn()).getByTestId('how-to-play-leagues-column-golf'));
    expect(screen.getByTestId('location')).toHaveTextContent('/how-to-play?sport=golf');
    // Another sport closes to its name and count while one is chosen.
    expect(columnLines()).toEqual(['All sports', 'Football 2', 'Golf 1', 'PGA TOUR', 'LPGA Tour']);
  });

  it('caps each sport at four lines with every sport shown, and counts the rest as "+ N more", which chooses that sport', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [...GOLF_AND_FOOTBALL, ...copiesFor(['dpw', 'liv', 'kft'], 'golf-tiered-pick-6', {})] } });
    listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: [
      ...SPORT_LEAGUES,
      sportLeagueFixture({ id: 'dpw', sport: 'GOLF', name: 'DP World Tour', displayOrder: 30 }),
      sportLeagueFixture({ id: 'liv', sport: 'GOLF', name: 'LIV Golf', displayOrder: 40 }),
      sportLeagueFixture({ id: 'kft', sport: 'GOLF', name: 'Korn Ferry Tour', displayOrder: 50 }),
    ] } });
    renderPage();

    await screen.findByTestId('how-to-play-format-TIERED');
    expect(columnLines()).toEqual(['All sports', 'Football 2', 'NFL', 'NCAA Men\'s Football', 'Golf 1', 'PGA TOUR', 'LPGA Tour', 'DP World Tour', 'LIV Golf', '+ 1 more']);
    expect(within(leaguesColumn()).getByTestId('how-to-play-leagues-column-golf-more')).toHaveAttribute('href', '/how-to-play?sport=golf');
  });

  it('narrows the page to a league chosen in the column: its name in the heading, only the ways to play it offers, and its own template inside each, kept in the link', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage('/how-to-play?sport=football');

    fireEvent.click(await screen.findByTestId('how-to-play-leagues-column-football-ncaamf'));
    expect(screen.getByTestId('location')).toHaveTextContent('/how-to-play?sport=football&league=ncaamf');
    expect(chosenIn(leaguesColumn())).toEqual(['NCAA Men\'s Football']);
    expect(await waysToPlayHeading()).toHaveTextContent('1 way to play NCAA Men\'s Football');
    expect(screen.queryByTestId('how-to-play-format-SQUARES')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('how-to-play-format-TIERED-toggle'));
    expect(screen.getByTestId('how-to-play-format-TIERED-details')).toHaveTextContent('cfp-tiered name. cfp-tiered description.');
  });

  it('opens on the league its link names, which a phone\'s picker shows chosen, with a line that goes back to its whole sport', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage('/how-to-play?sport=football&league=nfl');

    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play NFL');
    expect(leaguePicker()).toHaveDisplayValue('NFL');

    chooseOption(leaguePicker(), 'All football');
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/how-to-play\?sport=football$/);
    expect(leaguePicker()).toHaveDisplayValue('All football');
    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play football');
  });

  it('reads a link naming the football league\'s old long segment as no league, so it shows the whole sport', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage('/how-to-play?sport=football&league=college-football-playoff');

    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play football');
    expect(chosenIn(leaguesColumn())).toEqual(['Football 2']);
  });

  it('shows every sport when the link names a sport with no contest types', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage('/how-to-play?sport=curling');

    expect(await screen.findByTestId('how-to-play-format-SQUARES')).toBeInTheDocument();
    expect(chosenIn(leaguesColumn())).toEqual(['All sports']);
    expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play');
  });

  it('lists every sport\'s leagues under its name in a phone\'s picker, and goes to a league\'s own address when it is chosen', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
    renderPage();

    const golf = within(await screen.findByTestId('how-to-play-leagues-picker')).getByRole('group', { name: 'Golf' });
    expect(within(golf).getAllByRole('option').map((option) => option.textContent)).toEqual(['All golf', 'PGA TOUR', 'LPGA Tour']);

    chooseOption(leaguePicker(), 'LPGA Tour');
    expect(screen.getByTestId('location')).toHaveTextContent('/how-to-play?sport=golf&league=lpga-tour');
    expect(leaguePicker()).toHaveDisplayValue('LPGA Tour');
  });

  it('sends a signed-in member to their leagues instead of to registration', async () => {
    authState.isAuthenticated = true;
    listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [template('golf-tiered-pick-6', {})] } });
    renderPage();

    await screen.findByTestId('how-to-play-format-TIERED');
    expect(screen.getByTestId('how-to-play-leagues')).toHaveAttribute('href', '/welcome');
    // The ways to play are the page's main action, so this one is outlined.
    expect(screen.getByTestId('how-to-play-leagues')).toHaveAttribute('data-variant', 'secondary');
    expect(screen.queryByTestId('how-to-play-register')).not.toBeInTheDocument();
    expect(screen.queryByTestId('how-to-play-cta')).not.toBeInTheDocument();
  });

  describe('Create contest inside a way to play', () => {
    it('opens Create contest in the one league a commissioner runs, on the chosen sport league\'s template, opened on that sport league', async () => {
      signInTo([buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' })]);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage('/how-to-play?sport=football&league=ncaamf');

      fireEvent.click(await screen.findByTestId('how-to-play-format-TIERED-toggle'));
      expect(await screen.findByTestId('how-to-play-format-TIERED-create-OFFICE'))
        .toHaveAttribute('href', '/league/OFFICE/admin/contests/new?template=id-cfp-tiered&sportLeague=cfp');
    });

    it('starts on the most popular sport\'s first league\'s template and that league while every sport is shown', async () => {
      signInTo([buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' })]);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage();

      fireEvent.click(await screen.findByTestId('how-to-play-format-TIERED-toggle'));
      expect(await screen.findByTestId('how-to-play-format-TIERED-create-OFFICE'))
        .toHaveAttribute('href', '/league/OFFICE/admin/contests/new?template=id-nfl-tiered&sportLeague=nfl');
    });

    it('asks a commissioner of several active leagues which one, leaving out an inactive league', async () => {
      signInTo([
        buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' }),
        buildLeague({ id: 'family', leagueCode: 'FAMILY', name: 'Family pool' }),
        buildLeague({ id: 'old', leagueCode: 'OLD', name: 'Old pool', status: LeagueStatus.INACTIVE }),
      ]);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage('/how-to-play?sport=football&league=nfl');

      fireEvent.click(await screen.findByTestId('how-to-play-format-SQUARES-toggle'));
      const create = await screen.findByTestId('how-to-play-format-SQUARES-create');
      expect(create).toHaveTextContent('Create contest in');
      expect(within(create).getByTestId('how-to-play-format-SQUARES-create-OFFICE')).toHaveAttribute('href', '/league/OFFICE/admin/contests/new?template=id-nfl-squares&sportLeague=nfl');
      expect(within(create).getByTestId('how-to-play-format-SQUARES-create-FAMILY')).toHaveAttribute('href', '/league/FAMILY/admin/contests/new?template=id-nfl-squares&sportLeague=nfl');
      expect(within(create).queryByTestId('how-to-play-format-SQUARES-create-OLD')).not.toBeInTheDocument();
    });

    it('offers no Create contest to a member who runs no league, nor to a signed-out visitor', async () => {
      signInTo([buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' })], LeagueRole.MEMBER);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage('/how-to-play?sport=golf');

      fireEvent.click(await screen.findByTestId('how-to-play-format-TIERED-toggle'));
      await vi.waitFor(() => expect(listLeaguesMock).toHaveBeenCalled());
      expect(screen.getByTestId('how-to-play-format-TIERED-details')).toBeInTheDocument();
      expect(screen.queryByTestId('how-to-play-format-TIERED-create')).not.toBeInTheDocument();
    });

    it('never reads leagues for a signed-out visitor', async () => {
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage();

      fireEvent.click(await screen.findByTestId('how-to-play-format-TIERED-toggle'));
      expect(screen.queryByTestId('how-to-play-format-TIERED-create')).not.toBeInTheDocument();
      expect(listLeaguesMock).not.toHaveBeenCalled();
    });
  });

  describe('a sport with several leagues', () => {
    // The NHL's own tiered, and the NHL's and the PWHL's survivor.
    const HOCKEY = [
      template('nhl-tiered', { sport: 'HOCKEY', sportLeagueId: 'nhl' }),
      ...copiesFor(['nhl', 'pwhl'], 'hockey-survivor', { sport: 'HOCKEY', contestType: 'SURVIVOR', contestFormat: 'SURVIVOR', configuration: { contestType: 'SURVIVOR', maxEntriesPerSquad: 1 } }),
    ];
    const HOCKEY_LEAGUES = [
      sportLeagueFixture({ id: 'nhl', sport: 'HOCKEY', name: 'NHL', displayOrder: 10 }),
      sportLeagueFixture({ id: 'pwhl', sport: 'HOCKEY', name: 'PWHL', displayOrder: 20 }),
    ];

    beforeEach(() => {
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: HOCKEY } });
      listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: HOCKEY_LEAGUES } });
    });

    it('lists the sport\'s leagues in display order, one line each with no level under them', async () => {
      renderPage('/how-to-play?sport=hockey');

      expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play hockey');
      expect(columnLines()).toEqual(['All sports', 'Hockey 2', 'NHL', 'PWHL']);
      expect(within(leaguesColumn()).getByRole('link', { name: 'PWHL' })).toHaveAttribute('href', '/how-to-play?sport=hockey&league=pwhl');
      expect(within(within(leaguePicker()).getByRole('group', { name: 'Hockey' })).getAllByRole('option').map((option) => option.textContent)).toEqual(['All hockey', 'NHL', 'PWHL']);
    });

    it('narrows to one league, named in the heading and chosen in a phone\'s picker', async () => {
      renderPage('/how-to-play?sport=hockey&league=pwhl');

      expect(await waysToPlayHeading()).toHaveTextContent('1 way to play PWHL');
      expect(chosenIn(leaguesColumn())).toEqual(['PWHL']);
      expect(screen.queryByTestId('how-to-play-format-TIERED')).not.toBeInTheDocument();
      expect(screen.getByTestId('how-to-play-format-SURVIVOR')).toBeInTheDocument();

      expect(leaguePicker()).toHaveDisplayValue('PWHL');
      chooseOption(leaguePicker(), 'All hockey');
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/how-to-play\?sport=hockey$/);
    });

    it('leads a league\'s tile with its own template', async () => {
      renderPage('/how-to-play?sport=hockey&league=nhl');

      expect(await waysToPlayHeading()).toHaveTextContent('2 ways to play NHL');
      fireEvent.click(screen.getByTestId('how-to-play-format-TIERED-toggle'));
      expect(screen.getByTestId('how-to-play-format-TIERED-details')).toHaveTextContent('nhl-tiered name.');
    });
  });

  describe('a tile\'s sport icons', () => {
    let restoreLayout: () => void = () => undefined;
    afterEach(() => restoreLayout());

    /** Every element reads `width` px wide, as a tile's icon row would on a phone. */
    function layOutRowsAt(width: number) {
      const original = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
      restoreLayout = () => {
        delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
        if (original) Object.defineProperty(Element.prototype, 'clientWidth', original);
      };
    }

    it('keeps the icons to one line and counts the rest as "+N", naming every sport for screen readers', async () => {
      // Room for two icons at 24px each, after the 28px kept for "+N".
      layOutRowsAt(80);
      // In the API's order: by the sports' display order, football, basketball, hockey, then golf.
      listSportLeaguesMock.mockResolvedValue({ data: { sportLeagues: [
        ...SPORT_LEAGUES.filter((sportLeague) => sportLeague.sport === 'FOOTBALL'),
        sportLeagueFixture({ id: 'nba', sport: 'BASKETBALL', name: 'NBA' }),
        sportLeagueFixture({ id: 'nhl', sport: 'HOCKEY', name: 'NHL' }),
        ...SPORT_LEAGUES.filter((sportLeague) => sportLeague.sport === 'GOLF'),
      ] } });
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: [
        template('golf-tiered', {}),
        template('nfl-tiered', { sport: 'FOOTBALL', sportLeagueId: 'nfl' }),
        template('nba-tiered', { sport: 'BASKETBALL', sportLeagueId: 'nba' }),
        template('nhl-tiered', { sport: 'HOCKEY', sportLeagueId: 'nhl' }),
      ] } });
      renderPage();

      const icons = await screen.findByTestId('how-to-play-format-TIERED-icons');
      await vi.waitFor(() => expect(within(icons).getByTestId('how-to-play-format-TIERED-icons-more')).toHaveTextContent('+2'));
      expect(icons).toHaveAccessibleName('On Football, Basketball, Hockey, Golf');
    });

    it('shows every icon, with no "+N", when they all fit', async () => {
      layOutRowsAt(300);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage();

      const icons = await screen.findByTestId('how-to-play-format-TIERED-icons');
      expect(within(icons).queryByTestId('how-to-play-format-TIERED-icons-more')).not.toBeInTheDocument();
      expect(icons).toHaveAccessibleName('On Football, Golf');
    });
  });

  describe('"+ Create" on a closed tile', () => {
    it('opens Create contest on the tile\'s template in the one league a commissioner runs, named for its type, beside the tile\'s own button', async () => {
      signInTo([buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' })]);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage('/how-to-play?sport=football&league=nfl');

      const create = await screen.findByRole('link', { name: 'Create a Squares contest' });
      expect(create).toHaveTextContent('+ Create');
      expect(create).toHaveAttribute('href', '/league/OFFICE/admin/contests/new?template=id-nfl-squares&sportLeague=nfl');
      // A sibling of the tile's toggle, never inside it.
      expect(screen.getByTestId('how-to-play-format-SQUARES-toggle')).not.toContainElement(create);
      expect(screen.getByTestId('how-to-play-format-SQUARES-actions')).toContainElement(create);

      fireEvent.click(screen.getByTestId('how-to-play-format-SQUARES-toggle'));
      expect(screen.queryByRole('link', { name: 'Create a Squares contest' })).not.toBeInTheDocument();
    });

    it('opens the tile on its choice of league when a commissioner runs several, saying so, with the keyboard on the first', async () => {
      signInTo([
        buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' }),
        buildLeague({ id: 'family', leagueCode: 'FAMILY', name: 'Family pool' }),
      ]);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage('/how-to-play?sport=football&league=nfl');

      const create = await screen.findByRole('button', { name: 'Choose a league to create a Tiered contest' });
      expect(create).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(create);

      expect(screen.getByTestId('how-to-play-format-TIERED-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('link', { name: 'Office pool' })).toHaveFocus();
    });

    it('shows a member who runs no league no "+ Create"', async () => {
      signInTo([buildLeague({ id: 'office', leagueCode: 'OFFICE', name: 'Office pool' })], LeagueRole.MEMBER);
      listContestConfigTemplatesMock.mockResolvedValue({ data: { templates: GOLF_AND_FOOTBALL } });
      renderPage();

      await screen.findByTestId('how-to-play-format-TIERED');
      await vi.waitFor(() => expect(listLeaguesMock).toHaveBeenCalled());
      expect(screen.queryByTestId('how-to-play-format-TIERED-actions')).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /^Create a / })).not.toBeInTheDocument();
    });
  });

  it('says the contest types could not be loaded when the catalog fails', async () => {
    listContestConfigTemplatesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } }, response: { status: 500 } });
    renderPage();

    expect(await screen.findByText("We couldn't load the contest types.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });


});
