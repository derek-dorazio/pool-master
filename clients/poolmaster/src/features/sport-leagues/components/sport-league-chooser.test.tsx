import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { SportLeagueChooser, useSportLeagueChoice, type FilterableSport } from './index';

const league = (urlSegment: string) => ({ urlSegment, name: urlSegment.toUpperCase() });
const SPORTS: readonly FilterableSport[] = [
  { sport: 'HOCKEY', urlSegment: 'hockey', name: 'Hockey', count: 2, leagues: [league('nhl')] },
  { sport: 'GOLF', urlSegment: 'golf', name: 'Golf', count: 3, leagues: ['pga', 'lpga', 'dpwt', 'liv', 'champions'].map(league) },
];

/** A page as the callers build one: it reads the choice from its link and hands it back. */
function Page({ onPick, shownOn }: { onPick?: () => void; shownOn: 'computer' | 'phone' }) {
  const choice = useSportLeagueChoice(SPORTS);
  return (
    <>
      <SportLeagueChooser choice={choice} onPick={onPick} shownOn={shownOn} sports={SPORTS} testId="leagues" />
      <p data-testid="chosen">{choice.league?.urlSegment ?? choice.sport?.urlSegment ?? 'all'}</p>
    </>
  );
}

const renderPage = (shownOn: 'computer' | 'phone', link = '/', onPick?: () => void) =>
  render(<MemoryRouter initialEntries={[link]}><Page onPick={onPick} shownOn={shownOn} /></MemoryRouter>);

describe('SportLeagueChooser', () => {
  it('lists every sport it is given with its leagues, and leads to the rest of a long one', () => {
    renderPage('computer');

    expect(screen.getByTestId('leagues-hockey-nhl')).toHaveTextContent('NHL');
    expect(screen.getByTestId('leagues-golf-liv')).toBeInTheDocument();
    expect(screen.queryByTestId('leagues-golf-champions')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('leagues-golf-more'));
    expect(screen.getByTestId('leagues-golf-champions')).toBeInTheDocument();
  });

  it('hands the page the league pressed, marks it, and folds the other sports', () => {
    const onPick = vi.fn();
    renderPage('computer', '/', onPick);

    fireEvent.click(screen.getByTestId('leagues-hockey-nhl'));

    expect(screen.getByTestId('chosen')).toHaveTextContent('nhl');
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('leagues-hockey-nhl')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByTestId('leagues-golf-pga')).not.toBeInTheDocument();
  });

  it('lists a pinned group first, and leaves out All sports where a page always shows one league', () => {
    render(
      <MemoryRouter>
        <SportLeagueChooser choice={{ sport: null, league: null }} pinned={{ title: 'Your leagues', leagues: [{ ...league('pga'), sportUrlSegment: 'golf' }] }} shownOn="computer" sports={SPORTS} testId="leagues" withAllSports={false} />
      </MemoryRouter>,
    );

    expect(within(screen.getByTestId('leagues')).getAllByRole('link')[0]).toHaveTextContent('Your leagues');
    expect(screen.getByTestId('leagues-pinned-golf-pga')).toBeInTheDocument();
    expect(screen.queryByTestId('leagues-all')).not.toBeInTheDocument();
  });

  it('offers a phone the same leagues as one picker, showing the one chosen', () => {
    renderPage('phone', '/?sport=hockey&league=nhl');

    expect(screen.getByTestId('leagues')).toHaveTextContent('NHL');
    expect(screen.queryByTestId('leagues-hockey')).not.toBeInTheDocument();
  });
});
