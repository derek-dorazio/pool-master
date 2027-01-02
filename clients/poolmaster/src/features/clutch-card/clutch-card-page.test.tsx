import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import type { EventPageScoringProfileDto } from '@/lib/api';
import { championshipWeekendFixture, offerFixture } from '@/features/event-pages/test/event-page-fixtures';
import { ClutchCardPage } from './clutch-card-page';

const { getEventPageScoringProfilesMock, listEventPagesMock } = vi.hoisted(() => {
  return { getEventPageScoringProfilesMock: vi.fn(), listEventPagesMock: vi.fn() };
});

bindApiMocks({ getEventPageScoringProfiles: getEventPageScoringProfilesMock, listEventPages: listEventPagesMock });

const REDZONE: EventPageScoringProfileDto = {
  code: 'REDZONE',
  weights: [{ stat: 'RUSHING_TOUCHDOWNS', points: 6, perUnits: 1 }, { stat: 'RUSHING_YARDS', points: 1, perUnits: 10 }],
  sportLeagueNames: ['NFL'],
};

function clutchOffer(templateKey: string, state: 'OPEN' | 'NOT_YET') {
  return offerFixture(templateKey, {
    state,
    closesAt: '2027-01-24T20:00:00.000Z',
    template: { ...offerFixture(templateKey).template, contestType: 'CLUTCH_CARD' },
  });
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/play/clutch-card']}>
        <ClutchCardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  listEventPagesMock.mockReset();
  getEventPageScoringProfilesMock.mockReset();
});

describe('Clutch Card page', () => {
  it('asks the API for the upcoming pages with a Clutch Card, then shows one card type per scoring profile with its formula from the weights, and the calendar with each card\'s state and cutoff', async () => {
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [
      championshipWeekendFixture({ offers: [clutchOffer('nfl-clutch', 'OPEN')] }),
      championshipWeekendFixture({ id: 'page-sb', urlSegment: 'super-bowl', path: '/play/football/nfl/super-bowl', offers: [clutchOffer('nfl-clutch-sb', 'NOT_YET')] }),
    ] } });
    getEventPageScoringProfilesMock.mockResolvedValue({ data: { scoringProfiles: [REDZONE] } });
    renderPage();

    expect(await screen.findByTestId('clutch-card-type-REDZONE-formula')).toHaveTextContent('6 × rushing touchdowns + rushing yards ÷ 10');
    expect(screen.getByTestId('clutch-card-type-REDZONE')).toHaveTextContent('Redzone');
    expect(screen.getByTestId('clutch-card-type-REDZONE')).toHaveTextContent('NFL');
    expect(screen.getByTestId('clutch-card-calendar-championship-weekend-state')).toHaveTextContent('Open now');
    expect(screen.getByTestId('clutch-card-calendar-super-bowl-state')).toHaveTextContent('Opens soon');
    expect(screen.getByTestId('clutch-card-calendar-championship-weekend-closes')).toHaveTextContent('Picks close Jan 24, 2027, 8:00 PM UTC');
    expect(screen.getByTestId('clutch-card-calendar-championship-weekend')).toHaveTextContent('NFL · Jan 9, 2027');
    // The card that can be started now is the one to look at first.
    expect(screen.getByTestId('clutch-card-calendar-championship-weekend')).toHaveAttribute('data-emphasis', 'featured');
    expect(screen.getByTestId('clutch-card-calendar-super-bowl')).not.toHaveAttribute('data-emphasis');
    // The button at the end goes where the one at the top goes.
    expect(screen.getByTestId('clutch-card-closing-start')).toHaveAttribute('href', screen.getByTestId('clutch-card-start').getAttribute('href') ?? '');
    expect(screen.getByTestId('clutch-card-start')).toHaveAttribute('href', expect.stringContaining('template-nfl-clutch'));
    expect(screen.getByRole('link', { name: 'See the cards' })).toHaveAttribute('href', '/play/clutch-card#card-types');
    expect(listEventPagesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { contestType: 'CLUTCH_CARD' } }));
    expect(getEventPageScoringProfilesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { contestType: 'CLUTCH_CARD' } }));
  });

  it('keeps its calendar and says the card types could not be read when only they cannot', async () => {
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [championshipWeekendFixture({ offers: [clutchOffer('nfl-clutch', 'OPEN')] })] } });
    getEventPageScoringProfilesMock.mockResolvedValue({ error: { error: { code: 'FST_ERR_VALIDATION', kind: 'VALIDATION', message: 'Refused.' } }, status: 400 });
    renderPage();

    expect(await screen.findByTestId('clutch-card-calendar-championship-weekend-state')).toHaveTextContent('Open now');
    expect(screen.queryByTestId('clutch-card-types')).not.toBeInTheDocument();
    expect(await screen.findByTestId('clutch-card-types-read-error')).toBeInTheDocument();
  });

  it('tells the story without card types or a calendar when no Clutch Card is coming, and points to How to Play', async () => {
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [] } });
    getEventPageScoringProfilesMock.mockResolvedValue({ data: { scoringProfiles: [] } });
    renderPage();

    expect(await screen.findByTestId('clutch-card-no-cards')).toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-page-title')).toHaveTextContent('The biggest stars on the biggest stage.');
    expect(screen.queryByTestId('clutch-card-types')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'See the cards' })).not.toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-page-small-print')).toHaveTextContent('Not affiliated with any sports league.');
    expect(screen.queryByTestId('clutch-card-calendar')).not.toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-how-it-plays')).toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-faq')).toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-start')).toHaveAttribute('href', '/how-to-play');
  });
});
