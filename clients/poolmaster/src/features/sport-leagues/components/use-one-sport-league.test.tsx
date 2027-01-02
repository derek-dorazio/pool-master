import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, useNavigationType } from 'react-router';
import { describe, expect, it } from 'vitest';
import { useOneSportLeague } from './index';

const league = (urlSegment: string) => ({ sportLeagueId: `id-${urlSegment}`, urlSegment, name: urlSegment.toUpperCase() });
/** Golf opens on its second league, so a test shows the API's word is read, not the first place. */
const MENU: Parameters<typeof useOneSportLeague>[0] = {
  openingSportLeagueId: 'id-nhl',
  sports: [
    { sport: 'HOCKEY', urlSegment: 'hockey', name: 'Hockey', openingSportLeagueId: 'id-nhl', leagues: [league('nhl')] },
    { sport: 'GOLF', urlSegment: 'golf', name: 'Golf', openingSportLeagueId: 'id-lpga', leagues: [league('pga'), league('lpga')] },
  ],
};

/** A page that always shows one league, its address, and how it last got there. */
function Page({ menu = MENU }: { menu?: typeof MENU }) {
  const { sport, league: shown } = useOneSportLeague(menu);
  const { pathname, search } = useLocation();
  const arrived = useNavigationType();
  const navigate = useNavigate();
  if (pathname === '/before') return <p>The page before</p>;
  return (
    <>
      <button onClick={() => void navigate(-1)} type="button">Back</button>
      <p data-testid="shown">{`${sport?.urlSegment ?? 'none'}/${shown?.urlSegment ?? 'none'}`}</p>
      <p data-testid="address">{search}</p>
      <p data-testid="arrived">{arrived}</p>
    </>
  );
}

const renderPage = (link: string, props: Parameters<typeof Page>[0] = {}) =>
  render(<MemoryRouter initialEntries={[link]}><Page {...props} /></MemoryRouter>);

describe('useOneSportLeague', () => {
  it.each([
    ['the league its link names', '/?sport=golf&league=pga', 'golf/pga'],
    ['the league its link names by id', '/?sportLeague=id-pga', 'golf/pga'],
    ['the league the API opens a sport on when its link names the sport alone', '/?sport=golf', 'golf/lpga'],
    ['the league the API opens the menu on when its link names none', '/', 'hockey/nhl'],
  ])('shows %s, and leaves the address as it is', (_what, link, shown) => {
    renderPage(link);

    expect(screen.getByTestId('shown')).toHaveTextContent(shown);
    expect(screen.getByTestId('address')).toHaveTextContent(link.slice(1), { normalizeWhitespace: false });
  });

  it.each([
    ['by id', '/?template=t1&sportLeague=id-gone', '?template=t1&sport=hockey&league=nhl'],
    ['by a sport it does not offer', '/?sport=curling&league=slam', '?sport=hockey&league=nhl'],
    ['by a sport it does not offer and no league', '/?sport=curling', '?sport=hockey&league=nhl'],
    ['by a league its sport does not have', '/?sport=golf&league=gone', '?sport=golf&league=lpga'],
  ])('corrects in place a link that names a league no longer offered %s', (_how, link, corrected) => {
    renderPage(link);

    expect(screen.getByTestId('address')).toHaveTextContent(corrected);
    expect(screen.getByTestId('arrived')).toHaveTextContent('REPLACE');
    expect(screen.getByTestId('shown')).toHaveTextContent(corrected.replace(/.*sport=(.*)&league=(.*)/, '$1/$2'));
  });

  it('goes back from a corrected address to the page before, not to the dead link', async () => {
    render(<MemoryRouter initialEntries={['/before', '/?sport=curling']} initialIndex={1}><Page /></MemoryRouter>);
    expect(screen.getByTestId('address')).toHaveTextContent('?sport=hockey&league=nhl');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    expect(await screen.findByText('The page before')).toBeInTheDocument();
  });

  it('shows none and changes nothing while there is no menu to choose from', () => {
    renderPage('/?sport=golf', { menu: { openingSportLeagueId: null, sports: [] } });

    expect(screen.getByTestId('shown')).toHaveTextContent('none/none');
    expect(screen.getByTestId('address')).toHaveTextContent('?sport=golf');
  });
});
