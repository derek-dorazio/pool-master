import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { ComingUpRow } from './coming-up-row';
import { formatStartsIn } from './event-page-copy';
import { championshipWeekendFixture } from './event-page-test-fixtures';

const { listEventPagesMock } = vi.hoisted(() => ({ listEventPagesMock: vi.fn() }));

bindApiMocks({ listEventPages: listEventPagesMock });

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
});

describe('Coming up row', () => {
  it('asks only for the pages with a slot coming and shows a card for each in the order the server sends, soonest first, naming its contest types and linking to the page', async () => {
    const superBowl = championshipWeekendFixture({
      id: 'page-sb',
      urlSegment: 'super-bowl',
      path: '/play/football/nfl/super-bowl',
      offers: [{ ...championshipWeekendFixture().offers[0], nextSlot: { seasonSlotId: 'season-slot-sb', sportEventId: 'sb', name: 'Super Bowl', weekName: null, championshipYear: 2027, startDate: '2027-02-07T23:30:00.000Z', endDate: null, hasStarted: false } }],
    });
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [championshipWeekendFixture(), superBowl] } });
    renderRow('FOOTBALL');

    const row = await screen.findByTestId('coming-up');
    const cards = within(row).getAllByRole('link');
    expect(cards.map((card) => card.getAttribute('href'))).toEqual(['/play/football/nfl/championship-weekend', '/play/football/nfl/super-bowl']);
    expect(cards[0]).toHaveTextContent('Championship Weekend');
    expect(cards[0]).toHaveTextContent('Bracket · Squares');
    expect(listEventPagesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { sport: 'FOOTBALL', upcoming: 'true' } }));
  });

  it('shows every sport\'s next three pages, asking for the upcoming pages of every sport', async () => {
    const pages = ['one', 'two', 'three', 'four'].map((slug) => championshipWeekendFixture({ id: `page-${slug}`, urlSegment: slug, path: `/play/football/nfl/${slug}` }));
    listEventPagesMock.mockResolvedValue({ data: { eventPages: pages } });
    renderRow();

    const row = await screen.findByTestId('coming-up');
    expect(within(row).getAllByRole('link').map((card) => card.getAttribute('href'))).toEqual([
      '/play/football/nfl/one',
      '/play/football/nfl/two',
      '/play/football/nfl/three',
    ]);
    expect(listEventPagesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { upcoming: 'true' } }));
  });

  it('leaves out a page between seasons, and shows nothing when no page has a slot coming', async () => {
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [championshipWeekendFixture({ offers: [] })] } });
    renderRow();

    await vi.waitFor(() => expect(listEventPagesMock).toHaveBeenCalled());
    expect(screen.queryByTestId('coming-up')).not.toBeInTheDocument();
  });
});

describe('formatStartsIn', () => {
  const NOW = new Date('2027-01-01T12:00:00.000Z');

  const coming = (startDate: string | null) => ({ startDate, hasStarted: false });

  it('says how far off the next slot starts: tomorrow, in days under two weeks, else in weeks', () => {
    expect(formatStartsIn(coming('2027-01-02T12:00:00.000Z'), NOW)).toBe('Tomorrow');
    expect(formatStartsIn(coming('2027-01-06T12:00:00.000Z'), NOW)).toBe('In 5 days');
    expect(formatStartsIn(coming('2027-01-22T12:00:00.000Z'), NOW)).toBe('In 3 weeks');
  });

  it('says under way only when the API says the slot has started, never from its date alone', () => {
    expect(formatStartsIn({ startDate: '2027-01-22T12:00:00.000Z', hasStarted: true }, NOW)).toBe('Under way');
    expect(formatStartsIn(coming('2026-12-31T12:00:00.000Z'), NOW)).toBe('Soon');
  });

  it('says the date is to be set while the slot has no date, never falling back to its event\'s start', () => {
    expect(formatStartsIn(coming(null), NOW)).toBe('Date to be set');
  });
});
