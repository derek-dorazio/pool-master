import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ComingUpRow } from './coming-up-row';
import { championshipWeekendFixture } from './event-page-test-fixtures';

const { listEventPagesMock, listNextEventPagesMock } = vi.hoisted(() => ({ listEventPagesMock: vi.fn(), listNextEventPagesMock: vi.fn() }));

bindApiMocks({ listEventPages: listEventPagesMock, listNextEventPages: listNextEventPagesMock });

/** When the list was answered, and no more to ask. */
const ANSWERED = { answeredAt: '2027-01-01T12:00:00.000Z', checkAgainAt: null };

function renderRow(sport?: 'FOOTBALL') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ComingUpRow sport={sport} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  listEventPagesMock.mockReset();
  listNextEventPagesMock.mockReset();
});

describe('Coming up row', () => {
  it('asks only for the pages with a slot coming and shows a card for each in the order the server sends, soonest first, naming its contest types and linking to the page', async () => {
    const superBowl = championshipWeekendFixture({
      id: 'page-sb',
      urlSegment: 'super-bowl',
      path: '/play/football/nfl/super-bowl',
      offers: [{ ...championshipWeekendFixture().offers[0], nextSlot: { seasonSlotId: 'season-slot-sb', sportEventId: 'sb', name: 'Super Bowl', weekName: null, championshipYear: 2027, startDate: '2027-02-07T23:30:00.000Z', endDate: null, hasStarted: false } }],
    });
    listEventPagesMock.mockResolvedValue({ data: { ...ANSWERED, eventPages: [championshipWeekendFixture(), superBowl] } });
    renderRow('FOOTBALL');

    const row = await screen.findByTestId('coming-up');
    const cards = within(row).getAllByRole('link');
    expect(cards.map((card) => card.getAttribute('href'))).toEqual(['/play/football/nfl/championship-weekend', '/play/football/nfl/super-bowl']);
    expect(cards[0]).toHaveTextContent('Championship Weekend');
    expect(cards[0]).toHaveTextContent('Bracket · Squares');
    expect(listEventPagesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'FOOTBALL' } }));
  });

  it('with no sport chosen, asks for the next pages of every sport and shows every one it is given, cutting none', async () => {
    const pages = ['one', 'two', 'three', 'four'].map((slug) => championshipWeekendFixture({ id: `page-${slug}`, urlSegment: slug, path: `/play/football/nfl/${slug}` }));
    listNextEventPagesMock.mockResolvedValue({ data: { ...ANSWERED, eventPages: pages } });
    renderRow();

    const row = await screen.findByTestId('coming-up');
    expect(within(row).getAllByRole('link').map((card) => card.getAttribute('href'))).toEqual([
      '/play/football/nfl/one',
      '/play/football/nfl/two',
      '/play/football/nfl/three',
      '/play/football/nfl/four',
    ]);
    expect(listEventPagesMock).not.toHaveBeenCalled();
  });

  it('leaves out a page between seasons, and shows nothing when no page has a slot coming', async () => {
    listNextEventPagesMock.mockResolvedValue({ data: { ...ANSWERED, eventPages: [championshipWeekendFixture({ offers: [] })] } });
    renderRow();

    await vi.waitFor(() => expect(listNextEventPagesMock).toHaveBeenCalled());
    expect(screen.queryByTestId('coming-up')).not.toBeInTheDocument();
  });

  const pageStarting = (nextSlot: { startDate: string | null; hasStarted: boolean }) => {
    const [offer] = championshipWeekendFixture().offers;
    return championshipWeekendFixture({ offers: [{ ...offer, nextSlot: { ...offer.nextSlot, ...nextSlot } }] });
  };

  it('reads the pages again when the API says to, so a slot that has started says Under way', async () => {
    vi.useFakeTimers({ now: new Date(ANSWERED.answeredAt), shouldAdvanceTime: true });
    try {
      const startDate = '2027-01-01T12:01:00.000Z';
      listNextEventPagesMock.mockResolvedValue({ data: { answeredAt: ANSWERED.answeredAt, checkAgainAt: startDate, eventPages: [pageStarting({ startDate, hasStarted: false })] } });
      renderRow();
      expect(await screen.findByRole('link')).toHaveAccessibleName(/^1\/1\/2027/);

      listNextEventPagesMock.mockResolvedValue({ data: { ...ANSWERED, eventPages: [pageStarting({ startDate, hasStarted: true })] } });
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(screen.getByRole('link')).toHaveAccessibleName(/^Under way/);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['its date and how far off it is', { startDate: '2027-01-06T18:00:00.000Z', hasStarted: false }, '1/6/2027 · In 5 days'],
    ['under way once the API says the slot has started, whatever its date', { startDate: '2027-01-22T18:00:00.000Z', hasStarted: true }, 'Under way'],
    ['its date alone once that has come and the API does not say it has started', { startDate: '2026-12-31T18:00:00.000Z', hasStarted: false }, '12/31/2026'],
    ['that the date is to be set while the slot has none', { startDate: null, hasStarted: false }, 'Date to be set'],
  ])('says %s', async (_what, nextSlot, words) => {
    listNextEventPagesMock.mockResolvedValue({ data: { ...ANSWERED, eventPages: [pageStarting(nextSlot)] } });
    renderRow();

    expect(await screen.findByRole('link')).toHaveAccessibleName(new RegExp(`^${words} Championship Weekend`));
  });
});
