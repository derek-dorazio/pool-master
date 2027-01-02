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
function Page({ onPick }: { onPick?: () => void }) {
  const choice = useSportLeagueChoice(SPORTS);
  return (
    <SportLeagueChooser choice={choice} lead={<p>Every contest type.</p>} onPick={onPick} sports={SPORTS} testId="leagues">
      <p data-testid="chosen">{choice.league?.urlSegment ?? choice.sport?.urlSegment ?? 'all'}</p>
    </SportLeagueChooser>
  );
}

const renderPage = (link = '/', onPick?: () => void) =>
  render(<MemoryRouter initialEntries={[link]}><Page onPick={onPick} /></MemoryRouter>);

describe('SportLeagueChooser', () => {
  it('lists every sport it is given with its leagues, and leads to the rest of a long one', () => {
    renderPage();

    expect(screen.getByTestId('leagues-column-hockey-nhl')).toHaveTextContent('NHL');
    expect(screen.getByTestId('leagues-column-golf-liv')).toBeInTheDocument();
    expect(screen.queryByTestId('leagues-column-golf-champions')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('leagues-column-golf-more'));
    expect(screen.getByTestId('leagues-column-golf-champions')).toBeInTheDocument();
  });

  it('hands the page the league pressed, marks it, and folds the other sports', () => {
    const onPick = vi.fn();
    renderPage('/', onPick);

    fireEvent.click(screen.getByTestId('leagues-column-hockey-nhl'));

    expect(screen.getByTestId('chosen')).toHaveTextContent('nhl');
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('leagues-column-hockey-nhl')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByTestId('leagues-column-golf-pga')).not.toBeInTheDocument();
  });

  it('lists a pinned group first, and leaves out All sports where a page always shows one league', () => {
    render(
      <MemoryRouter>
        <SportLeagueChooser choice={{ sport: null, league: null }} pinned={{ title: 'Your leagues', leagues: [{ ...league('pga'), sportUrlSegment: 'golf' }] }} sports={SPORTS} testId="leagues" withAllSports={false}>Events</SportLeagueChooser>
      </MemoryRouter>,
    );

    expect(within(screen.getByTestId('leagues-column')).getAllByRole('link')[0]).toHaveTextContent('Your leagues');
    expect(screen.getByTestId('leagues-column-pinned-golf-pga')).toBeInTheDocument();
    expect(screen.queryByTestId('leagues-column-all')).not.toBeInTheDocument();
  });

  it('marks what the API says is used: a tick that says why in the list, and a word in the picker', () => {
    const sports = [{ ...SPORTS[0], isUsed: true, leagues: [{ ...league('nhl'), isUsed: true }] }, SPORTS[1]];
    render(<MemoryRouter><SportLeagueChooser choice={{ sport: sports[0], league: sports[0].leagues[0] }} sports={sports} testId="leagues">Events</SportLeagueChooser></MemoryRouter>);

    expect(screen.getByTestId('leagues-column-hockey-nhl-mark')).toHaveAttribute('title', 'Has a contest counted by your plan');
    expect(screen.getByTestId('leagues-column-hockey-mark')).toBeInTheDocument();
    expect(screen.queryByTestId('leagues-column-golf-mark')).not.toBeInTheDocument();
    expect(screen.getByTestId('leagues-picker')).toHaveDisplayValue('NHL, in use');
  });

  it('offers a phone the same leagues as one picker, showing the one chosen', () => {
    renderPage('/?sport=hockey&league=nhl');

    const picker = screen.getByTestId<HTMLSelectElement>('leagues-picker');
    expect(picker).toHaveDisplayValue('NHL');
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(expect.arrayContaining(['NHL', 'PGA', 'CHAMPIONS']));
  });

  it('draws one list, then the lead, the picker and what it narrows, so the picker stands between the two on a phone', () => {
    renderPage();

    const inOrder = [screen.getByTestId('leagues-column'), screen.getByText('Every contest type.'), screen.getByTestId('leagues-picker'), screen.getByTestId('chosen')];
    for (const [index, element] of inOrder.slice(1).entries()) {
      expect(inOrder[index].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});
