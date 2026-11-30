import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { buildChampionshipCalendar } from './test/fixtures';
import { useChampionshipsRoute } from './use-championships-route';

const { useChampionshipCalendarQueryMock, useLeagueContextMock } = vi.hoisted(() => ({ useChampionshipCalendarQueryMock: vi.fn(), useLeagueContextMock: vi.fn() }));
vi.mock('@/features/leagues/use-league-context', () => ({ useLeagueContext: useLeagueContextMock }));
vi.mock('./use-championship-query', () => ({ useChampionshipCalendarQuery: useChampionshipCalendarQueryMock }));

function at(path: string) {
  return function wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={children} path="/league/:leagueCode/championships/:year" />
          <Route element={children} path="/league/:leagueCode/championships" />
        </Routes>
      </MemoryRouter>
    );
  };
}

describe('useChampionshipsRoute', () => {
  it('reads the league code and year from the route, the league from its context, and whether the calendar closed the year', () => {
    useLeagueContextMock.mockReturnValue({ league: { id: 'league-1' }, viewer: { isMember: true } });
    useChampionshipCalendarQueryMock.mockReturnValue({ data: buildChampionshipCalendar() });

    const { result: openYear } = renderHook(() => useChampionshipsRoute(), { wrapper: at('/league/BIGDAWGS/championships/2026') });
    const { result: closedYear } = renderHook(() => useChampionshipsRoute(), { wrapper: at('/league/BIGDAWGS/championships/2025') });

    expect(useLeagueContextMock).toHaveBeenCalledWith('BIGDAWGS');
    expect(useChampionshipCalendarQueryMock).toHaveBeenCalledWith('league-1');
    expect(openYear.current).toMatchObject({ leagueCode: 'BIGDAWGS', leagueId: 'league-1', year: 2026, isYearClosed: false, viewer: { isMember: true } });
    expect(closedYear.current).toMatchObject({ year: 2025, isYearClosed: true });
  });

  it('gives an empty league id while the league loads, and year 0 when the route names none', () => {
    useLeagueContextMock.mockReturnValue({ league: undefined, viewer: null });
    useChampionshipCalendarQueryMock.mockReturnValue({ data: undefined });

    const { result } = renderHook(() => useChampionshipsRoute(), { wrapper: at('/league/BIGDAWGS/championships') });

    expect(result.current).toMatchObject({ leagueId: '', year: 0, calendar: undefined, isYearClosed: false });
  });
});
