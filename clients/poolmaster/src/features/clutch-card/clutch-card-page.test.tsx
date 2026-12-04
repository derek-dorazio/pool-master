import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import type { EventPageOfferScoringProfileDto } from '@/lib/api';
import { championshipWeekendFixture, offerFixture } from '@/features/event-pages/event-page-test-fixtures';
import { ClutchCardPage } from './clutch-card-page';

const { listEventPagesMock, mockLogger } = vi.hoisted(() => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() };
  logger.child.mockImplementation(() => logger);
  return { listEventPagesMock: vi.fn(), mockLogger: logger };
});

bindApiMocks({ listEventPages: listEventPagesMock });

vi.mock('@/lib/logger', () => ({
  getOrCreateClientTraceId: () => 'test-trace-id',
  logger: mockLogger,
  getLogger: () => mockLogger,
}));

const REDZONE: EventPageOfferScoringProfileDto = {
  code: 'REDZONE',
  weights: [{ stat: 'RUSHING_TOUCHDOWNS', points: 6, perUnits: 1 }, { stat: 'RUSHING_YARDS', points: 1, perUnits: 10 }],
};

function clutchOffer(templateKey: string, state: 'OPEN' | 'NOT_YET') {
  return offerFixture(templateKey, {
    state,
    closesAt: '2027-01-24T20:00:00.000Z',
    scoringProfile: REDZONE,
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
});

describe('Clutch Card page', () => {
  it('asks the API for the upcoming pages with a Clutch Card, then shows one card type per scoring profile with its formula from the weights, and the calendar with each card\'s state and cutoff', async () => {
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [
      championshipWeekendFixture({ offers: [clutchOffer('nfl-clutch', 'OPEN')] }),
      championshipWeekendFixture({ id: 'page-sb', urlSegment: 'super-bowl', path: '/play/football/nfl/super-bowl', offers: [clutchOffer('nfl-clutch-sb', 'NOT_YET')] }),
    ] } });
    renderPage();

    expect(await screen.findByTestId('clutch-card-type-REDZONE-formula')).toHaveTextContent('6 × rushing touchdowns + rushing yards ÷ 10');
    expect(screen.getByTestId('clutch-card-type-REDZONE')).toHaveTextContent('Redzone');
    expect(screen.getByTestId('clutch-card-type-REDZONE')).toHaveTextContent('NFL');
    expect(screen.getByTestId('clutch-card-calendar-championship-weekend-state')).toHaveTextContent('Open now');
    expect(screen.getByTestId('clutch-card-calendar-super-bowl-state')).toHaveTextContent('Opens soon');
    expect(screen.getByTestId('clutch-card-calendar-championship-weekend-closes')).toHaveTextContent('Picks close');
    expect(screen.getByTestId('clutch-card-start')).toHaveAttribute('href', expect.stringContaining('template-nfl-clutch'));
    expect(listEventPagesMock).toHaveBeenCalledWith(expect.objectContaining({ query: { upcoming: 'true', contestType: 'CLUTCH_CARD' } }));
  });

  it('tells the story without card types or a calendar when no Clutch Card is coming, and points to How to Play', async () => {
    listEventPagesMock.mockResolvedValue({ data: { eventPages: [] } });
    renderPage();

    expect(await screen.findByTestId('clutch-card-no-cards')).toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-tagline')).toHaveTextContent('The biggest stars on the biggest stage.');
    expect(screen.queryByTestId('clutch-card-types')).not.toBeInTheDocument();
    expect(screen.queryByTestId('clutch-card-calendar')).not.toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-how-it-plays')).toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-faq')).toBeInTheDocument();
    expect(screen.getByTestId('clutch-card-start')).toHaveAttribute('href', '/how-to-play');
  });
});
