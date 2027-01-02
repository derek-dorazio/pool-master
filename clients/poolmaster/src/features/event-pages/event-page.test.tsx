import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { EventPage, EventPageAtSportAddress } from './event-page';
import { championshipWeekendFixture } from './test/event-page-fixtures';

const { authState, getEventPageMock, getEventPageAtSportAddressMock, listEventPagesMock, listLeaguePlansMock } = vi.hoisted(() => {
  return {
    authState: { isAuthenticated: false, isLoading: false, isRootAdmin: false, user: null },
    getEventPageMock: vi.fn(),
    getEventPageAtSportAddressMock: vi.fn(),
    listEventPagesMock: vi.fn(),
    listLeaguePlansMock: vi.fn(),
  };
});

bindApiMocks({ getEventPage: getEventPageMock, getEventPageAtSportAddress: getEventPageAtSportAddressMock, listEventPages: listEventPagesMock, listLeaguePlans: listLeaguePlansMock });

vi.mock('@/features/auth/auth-context', () => ({ useAuth: () => authState }));

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}

function renderPage(entry = '/play/football/nfl/championship-weekend') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<EventPage />} path="/play/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment" />
          <Route element={<EventPageAtSportAddress />} path="/play/:sportUrlSegment/:urlSegment" />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  getEventPageMock.mockReset();
  listEventPagesMock.mockReset();
  listLeaguePlansMock.mockReset();
  authState.isAuthenticated = false;
});

describe('Event page', () => {
  it('dates the page by its offered slot, and says the date is to be set while that slot has none', async () => {
    const fixture = championshipWeekendFixture();
    const undated = { ...fixture, offers: fixture.offers.map((offer) => ({ ...offer, nextSlot: { ...offer.nextSlot, startDate: null } })) };
    getEventPageMock.mockResolvedValue({ data: { eventPage: undated, nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByTestId('event-page-facts')).toHaveTextContent('Date to be set');
  });

  it('says the offer opens once the game time is set while its slot has no lock yet, never a start in its place', async () => {
    const fixture = championshipWeekendFixture();
    const unlocked = { ...fixture, offers: fixture.offers.map((offer) => ({ ...offer, state: 'NOT_YET' as const, closesAt: null })) };
    getEventPageMock.mockResolvedValue({ data: { eventPage: unlocked, nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByTestId('event-page-facts')).toHaveTextContent('Opens once the game time is set');
    expect(screen.getByTestId('event-page-facts')).not.toHaveTextContent('Entries close');
  });

  it('shows Championship Weekend\'s hook, its date, and a card per way to play, the bracket saying when it opens', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByTestId('event-page-title')).toHaveTextContent('Championship Weekend');
    expect(screen.getByTestId('event-page-line')).toHaveTextContent('Four teams, two games, one Sunday.');
    expect(screen.getByTestId('event-page-facts')).toHaveTextContent('Jan 24, 2027Entries close Jan 9, 2027, 6:00 PM UTC');
    expect(getEventPageMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' } }));

    expect(screen.getByTestId('event-page-offer-nfl-bracket-doubling')).toHaveTextContent('Bracket');
    expect(screen.getByTestId('event-page-offer-nfl-bracket-doubling-opens')).toHaveTextContent('Opens when the four teams are set');
    expect(screen.getByTestId('event-page-offer-nfl-bracket-doubling')).toHaveTextContent("We'll email you when it does.");
    expect(screen.getByTestId('event-page-offer-nfl-squares')).not.toHaveTextContent("We'll email you");
    // The offer that heads the page is the one to look at first.
    expect(screen.getByTestId('event-page-offer-nfl-bracket-doubling')).toHaveAttribute('data-emphasis', 'featured');
    expect(screen.getByTestId('event-page-offer-nfl-squares')).not.toHaveAttribute('data-emphasis');
    expect(screen.getByTestId('event-page-offer-nfl-squares-start')).toHaveTextContent('Start with Squares');
    expect(await screen.findByTestId('event-page-note')).toHaveTextContent('Premium free for 6 months');
    expect(screen.getByTestId('event-page-small-print')).toHaveTextContent('Not affiliated with the NFL or any sports league.');
  });

  it('leads back to How to Play at the event\'s sport, and to all of it, above the title', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: null, paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByRole('link', { name: 'Football' })).toHaveAttribute('href', '/how-to-play?sport=football');
    expect(screen.getByRole('link', { name: 'How to Play' })).toHaveAttribute('href', '/how-to-play');
  });

  it('shows no gift chip while the plan list offers no preview', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: null, paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByTestId('event-page-title')).toHaveTextContent('Championship Weekend');
    await vi.waitFor(() => expect(listLeaguePlansMock).toHaveBeenCalled());
    // Let the resolved plan list render before checking that it adds nothing.
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(screen.queryByTestId('event-page-note')).not.toBeInTheDocument();
  });

  it('heads the page with its sport\'s photo, the same file as the email header, as decoration the screen reader skips', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    const photo = await screen.findByTestId('event-page-photo');
    expect(photo).toHaveAttribute('src', '/email/sports/football.jpg');
    expect(photo).toHaveAttribute('alt', '');
  });

  it('sends every button to the start flow with its page and contest setup, the top one with the headline offer\'s', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    const start = '/start?sport=football&league=nfl&page=championship-weekend&template=';
    expect(await screen.findByTestId('event-page-start')).toHaveAttribute('href', `${start}template-nfl-bracket-doubling`);
    expect(screen.getByTestId('event-page-offer-nfl-bracket-doubling-start')).toHaveTextContent('Start your league now');
    expect(screen.getByTestId('event-page-offer-nfl-squares-start')).toHaveAttribute('href', `${start}template-nfl-squares`);
  });

  it('links the page the API names as next up, reading no list of the sport\'s pages', async () => {
    const superBowl = championshipWeekendFixture({
      id: 'page-sb',
      urlSegment: 'super-bowl',
      path: '/play/football/nfl/super-bowl',
      offers: [championshipWeekendFixture().offers[0]].map((offer) => ({ ...offer, nextSlot: { ...offer.nextSlot, startDate: '2027-02-07T23:30:00.000Z' } })),
    });
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: superBowl } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    const nextUp = await screen.findByTestId('event-page-next-up');
    expect(nextUp).toHaveTextContent('Super bowl');
    expect(screen.getByRole('link', { name: /Super bowl/ })).toHaveAttribute('href', '/play/football/nfl/super-bowl');
    expect(listEventPagesMock).not.toHaveBeenCalled();
  });

  it('shows no next up when the API names none', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByTestId('event-page')).toBeInTheDocument();
    expect(screen.queryByTestId('event-page-next-up')).not.toBeInTheDocument();
  });

  it('says when the next slot is not on the schedule yet for a page between seasons', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture({ offers: [] }), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage();

    expect(await screen.findByTestId('event-page-offers')).toHaveTextContent('The next one is not on the schedule yet.');
    expect(screen.queryByTestId('event-page-facts')).not.toBeInTheDocument();
    expect(screen.getByTestId('event-page-start')).toHaveAttribute('href', '/start?sport=football&league=nfl&page=championship-weekend');
  });

  it('sends a retired page with a successor to the successor\'s address', async () => {
    const retired = championshipWeekendFixture({ id: 'page-old', urlSegment: 'conference-weekend', path: '/play/football/nfl/conference-weekend', isActive: false, offers: [], redirectTo: { sport: 'FOOTBALL', sportName: 'Football', sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend', path: '/play/football/nfl/championship-weekend' } });
    getEventPageMock.mockImplementation((options: { path?: { urlSegment?: string } }) => ({
      data: { eventPage: options.path?.urlSegment === 'conference-weekend' ? retired : championshipWeekendFixture(), nextUp: null },
    }));
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage('/play/football/nfl/conference-weekend');

    expect(await screen.findByTestId('event-page-title')).toHaveTextContent('Championship Weekend');
    expect(screen.getByTestId('location')).toHaveTextContent('/play/football/nfl/championship-weekend');
  });

  it('moves an address from before the league was in it to the page\'s own path, asking for the page by its sport and page segments', async () => {
    getEventPageAtSportAddressMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture() } });
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture(), nextUp: null } });
    listLeaguePlansMock.mockResolvedValue({ data: { plans: [], previewPeriodMonths: 6, previewPlan: 'PREMIUM', paymentsEnabled: false, expansionPrices: {} } });
    renderPage('/play/football/championship-weekend');

    expect(await screen.findByTestId('event-page-title')).toHaveTextContent('Championship Weekend');
    expect(screen.getByTestId('location')).toHaveTextContent('/play/football/nfl/championship-weekend');
    expect(getEventPageAtSportAddressMock).toHaveBeenCalledWith(expect.objectContaining({ path: { sportUrlSegment: 'football', urlSegment: 'championship-weekend' } }));
  });

  it('says an address from before the league was in it has moved when the API has no page there', async () => {
    getEventPageAtSportAddressMock.mockResolvedValue({ error: { error: { code: 'EVENT_PAGE_NOT_FOUND', kind: 'NOT_FOUND', message: 'There is no event page at that address.' } }, status: 404 });
    renderPage('/play/football/no-such-page');
    expect(await screen.findByTestId('event-page-not-found')).toBeInTheDocument();
  });

  it('shows the error state with a retry when an address from before the league was in it cannot be read', async () => {
    getEventPageAtSportAddressMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down.' } }, status: 500 });
    renderPage('/play/football/championship-weekend');

    expect(await screen.findByTestId('event-page-error')).toBeInTheDocument();
  });

  it('says a retired page with no successor has moved, linking to How to Play', async () => {
    getEventPageMock.mockResolvedValue({ data: { eventPage: championshipWeekendFixture({ isActive: false, offers: [] }), nextUp: null } });
    renderPage();

    expect(await screen.findByTestId('event-page-not-found')).toHaveTextContent('This page has moved');
    expect(screen.getByRole('link', { name: 'See every way to play' })).toHaveAttribute('href', '/how-to-play');
  });

  it('says an address with no page has moved, with the way on to How to Play', async () => {
    getEventPageMock.mockResolvedValue({ error: { error: { code: 'EVENT_PAGE_NOT_FOUND', kind: 'NOT_FOUND', message: 'There is no event page at that address.' } }, status: 404 });
    renderPage('/play/football/nfl/no-such-page');
    expect(await screen.findByTestId('event-page-not-found')).toHaveTextContent('This page has moved');
    expect(screen.getByRole('link', { name: 'See every way to play' })).toHaveAttribute('href', '/how-to-play');
  });

  it('shows an error, not the moved page, when the page cannot load, and Try again reads the page again', async () => {
    getEventPageMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down.' } }, status: 500 });
    renderPage();

    expect(await screen.findByTestId('event-page-error')).toHaveTextContent("We couldn't load this event.");
    const reads = getEventPageMock.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(getEventPageMock.mock.calls.length).toBeGreaterThan(reads));
  });
});
