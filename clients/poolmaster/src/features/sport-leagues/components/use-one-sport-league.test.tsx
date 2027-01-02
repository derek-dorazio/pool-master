import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router';
import { describe, expect, it } from 'vitest';
import { useOneSportLeague, type FilterableSport } from './index';

const league = (urlSegment: string) => ({ sportLeagueId: `id-${urlSegment}`, urlSegment, name: urlSegment.toUpperCase() });
const SPORTS = [
  { sport: 'HOCKEY', urlSegment: 'hockey', name: 'Hockey', leagues: [league('nhl')] },
  { sport: 'GOLF', urlSegment: 'golf', name: 'Golf', leagues: [league('pga'), league('lpga')] },
] satisfies FilterableSport[];

/** A page that always shows one league, its address, and how it last got there. */
function Page({ opensOn = null, sports = SPORTS }: { opensOn?: string | null; sports?: typeof SPORTS }) {
  const { sport, league: shown } = useOneSportLeague(sports, opensOn);
  const { search } = useLocation();
  return (
    <>
      <p data-testid="shown">{`${sport?.urlSegment ?? 'none'}/${shown?.urlSegment ?? 'none'}`}</p>
      <p data-testid="address">{search}</p>
      <p data-testid="arrived">{useNavigationType()}</p>
    </>
  );
}

const renderPage = (link: string, props: Parameters<typeof Page>[0] = {}) =>
  render(<MemoryRouter initialEntries={[link]}><Page {...props} /></MemoryRouter>);

describe('useOneSportLeague', () => {
  it.each([
    ['the league its link names', '/?sport=golf&league=lpga', 'golf/lpga'],
    ['the league its link names by id', '/?sportLeague=id-lpga', 'golf/lpga'],
    ['the first league listed of a sport its link names alone', '/?sport=golf', 'golf/pga'],
    ['the league it opens on when its link names none', '/', 'hockey/nhl'],
  ])('shows %s, and leaves the address as it is', (_what, link, shown) => {
    renderPage(link, { opensOn: 'id-nhl' });

    expect(screen.getByTestId('shown')).toHaveTextContent(shown);
    expect(screen.getByTestId('address')).toHaveTextContent(link.slice(1), { normalizeWhitespace: false });
  });

  it('opens on the league given, not its sport\'s first', () => {
    renderPage('/', { opensOn: 'id-lpga' });

    expect(screen.getByTestId('shown')).toHaveTextContent('golf/lpga');
  });

  it.each([
    ['by id', '/?template=t1&sportLeague=id-gone', '?template=t1&sport=golf&league=lpga'],
    ['by a sport it does not offer', '/?sport=curling&league=slam', '?sport=golf&league=lpga'],
    ['by a league its sport does not have', '/?sport=golf&league=gone', '?sport=golf&league=pga'],
  ])('corrects in place a link that names a league no longer offered %s, so Back does not return to it', (_how, link, corrected) => {
    renderPage(link, { opensOn: 'id-lpga' });

    expect(screen.getByTestId('address')).toHaveTextContent(corrected);
    expect(screen.getByTestId('arrived')).toHaveTextContent('REPLACE');
    expect(screen.getByTestId('shown')).toHaveTextContent(corrected.replace(/.*sport=(.*)&league=(.*)/, '$1/$2'));
  });

  it('shows none and changes nothing while there are no sports to choose from', () => {
    renderPage('/?sport=golf', { sports: [] });

    expect(screen.getByTestId('shown')).toHaveTextContent('none/none');
    expect(screen.getByTestId('address')).toHaveTextContent('?sport=golf');
  });
});
