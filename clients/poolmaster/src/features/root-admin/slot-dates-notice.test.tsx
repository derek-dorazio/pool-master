import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { listSportLeagueSeasonsQueryKey, type SportLeagueSeasonListResponse } from '@/lib/api';
import { seasonsNeedingDatesText } from './league-structure-rows';
import { SlotDatesNotice } from './slot-dates-notice';

const needing = (name: string, slotsNeedingDates: number) => ({ sportLeagueSeasonId: `season-${name}`, name, slotsNeedingDates });

/** The notice over a cache already holding the league's Seasons that need dates. */
function renderNotice(seasonsNeedingDates: SportLeagueSeasonListResponse['seasonsNeedingDates']) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(listSportLeagueSeasonsQueryKey({ path: { sportLeagueId: 'league-1' } }), { seasons: [], seasonsNeedingDates });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
  );
  return render(<SlotDatesNotice sportLeagueId="league-1" seasonPath="/manage/sports/football/leagues/league-1/season" />, { wrapper });
}

describe('seasonsNeedingDatesText', () => {
  it('names each Season with slots that need dates and how many, in the order given, and nothing when none do', () => {
    expect(seasonsNeedingDatesText([needing('2027-28', 2), needing('2025-26', 1)])).toBe('2027-28 (2), 2025-26 (1)');
    expect(seasonsNeedingDatesText([])).toBeNull();
  });
});

describe('SlotDatesNotice', () => {
  it('warns while a Season has slots that need dates, naming it, with a link to the Season tab', () => {
    renderNotice([needing('2027-28', 2)]);

    expect(screen.getByTestId('root-admin-league-slot-dates-notice')).toHaveTextContent('2027-28 (2)');
    expect(screen.getByTestId('root-admin-league-slot-dates-open')).toHaveAttribute('href', '/manage/sports/football/leagues/league-1/season');
  });

  it('shows nothing once no Season has slots that need dates', () => {
    renderNotice([]);

    expect(screen.queryByTestId('root-admin-league-slot-dates-notice')).not.toBeInTheDocument();
  });
});
