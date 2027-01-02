/**
 * Create contest's side menu (#3960): every active sport league under its sport in the platform's
 * order, the leagues the office league's contests use in an open year marked, and its "Your
 * leagues" group, the used leagues first and then its favorites, each once.
 */
import { Sport } from '@poolmaster/shared/domain';
import { buildSportConfig, buildSportLeague } from '../../factories';
import { CreateContestMenuReader } from '../../../packages/core-api/src/modules/contest-management/create-contest-menu';

const FOOTBALL = buildSportConfig({ id: 'sport-football', sport: Sport.FOOTBALL, urlSegment: 'football', displayOrder: 1 });
const GOLF = buildSportConfig({ id: 'sport-golf', sport: Sport.GOLF, urlSegment: 'golf', displayOrder: 2 });
/** In the platform's order, as the repository reads them: the NFL, the NCAAF (switched off), the PGA TOUR, the LPGA Tour. */
const NFL = buildSportLeague({ id: 'sl-nfl', sportId: FOOTBALL.id, name: 'NFL', urlSegment: 'nfl' });
const NCAAF = buildSportLeague({ id: 'sl-ncaaf', sportId: FOOTBALL.id, name: 'NCAAF', urlSegment: 'ncaaf', isActive: false });
const PGA = buildSportLeague({ id: 'sl-pga', sportId: GOLF.id, name: 'PGA TOUR', urlSegment: 'pga-tour' });
const LPGA = buildSportLeague({ id: 'sl-lpga', sportId: GOLF.id, name: 'LPGA Tour', urlSegment: 'lpga-tour' });

function reader({ favorites = [], sportLeagues = [NFL, NCAAF, PGA, LPGA], years = [] }: { favorites?: string[]; sportLeagues?: (typeof NFL)[]; years?: { championshipYear: number; sportLeagueIds: string[] }[] } = {}) {
  const deps = {
    sports: { findAll: jest.fn(async () => [FOOTBALL, GOLF]) },
    sportLeagues: { findAll: jest.fn(async () => sportLeagues) },
    favorites: { findByLeague: jest.fn(async (_leagueId: string) => favorites) },
    openYears: { listOpenYearSportLeagues: jest.fn(async (_leagueId: string) => years) },
  };
  return { deps, menu: new CreateContestMenuReader(deps) };
}

describe('CreateContestMenuReader.menuOf', () => {
  it('lists every active sport league under its sport in the platform\'s order, leaving a switched-off league out, each sport opening on its first', async () => {
    const { deps, menu } = reader();

    const read = await menu.menuOf('league-1');

    expect(read.sports.map((sport) => [sport.sport, sport.leagues.map((league) => league.urlSegment)])).toEqual([[Sport.FOOTBALL, ['nfl']], [Sport.GOLF, ['pga-tour', 'lpga-tour']]]);
    expect(read.sports[1]?.leagues[1]).toEqual({ sportLeagueId: LPGA.id, name: 'LPGA Tour', urlSegment: 'lpga-tour', sportUrlSegment: 'golf', isUsed: false });
    expect(read.sports.map((sport) => sport.openingSportLeagueId)).toEqual([NFL.id, PGA.id]);
    expect(deps.sportLeagues.findAll).toHaveBeenCalledWith({});
    expect(deps.openYears.listOpenYearSportLeagues).toHaveBeenCalledWith('league-1');
  });

  it('marks used only the leagues, and their sports, of the open years the plan usage owner lists, and gives those years as it gives them', async () => {
    const years = [{ championshipYear: 2026, sportLeagueIds: [LPGA.id] }, { championshipYear: 2027, sportLeagueIds: [LPGA.id] }];
    const { menu } = reader({ years });

    const read = await menu.menuOf('league-1');

    expect(read.sports.map((sport) => [sport.sport, sport.isUsed])).toEqual([[Sport.FOOTBALL, false], [Sport.GOLF, true]]);
    expect(read.sports.flatMap((sport) => sport.leagues).filter((league) => league.isUsed).map((league) => league.sportLeagueId)).toEqual([LPGA.id]);
    expect(read.years).toEqual(years);
  });

  it('marks as many leagues used as an open year counts, so the "n of m" line matches the marks', async () => {
    const { menu } = reader({ years: [{ championshipYear: 2026, sportLeagueIds: [NFL.id, PGA.id] }] });

    const read = await menu.menuOf('league-1');

    const marked = read.sports.flatMap((sport) => sport.leagues).filter((league) => league.isUsed);
    expect(marked).toHaveLength(read.years[0]?.sportLeagueIds.length ?? -1);
  });

  it('lists "Your leagues" with the used leagues first, then the favorites not already there, each once in the platform\'s order, and opens on the first', async () => {
    const { menu } = reader({ favorites: [NFL.id, LPGA.id], years: [{ championshipYear: 2026, sportLeagueIds: [PGA.id, LPGA.id] }] });

    const read = await menu.menuOf('league-1');

    expect(read.yourLeagues.map((league) => [league.sportLeagueId, league.isUsed])).toEqual([[PGA.id, true], [LPGA.id, true], [NFL.id, false]]);
    expect(read.openingSportLeagueId).toBe(PGA.id);
  });

  it('lists only the favorites when the league uses no sports league, and only the used ones when it has no favorites', async () => {
    const favoritesOnly = await reader({ favorites: [LPGA.id, NFL.id] }).menu.menuOf('league-1');
    const usedOnly = await reader({ years: [{ championshipYear: 2026, sportLeagueIds: [LPGA.id] }] }).menu.menuOf('league-1');

    expect(favoritesOnly.yourLeagues.map((league) => league.sportLeagueId)).toEqual([NFL.id, LPGA.id]);
    expect(usedOnly.yourLeagues.map((league) => league.sportLeagueId)).toEqual([LPGA.id]);
  });

  it('gives no "Your leagues" with neither, leaves a switched-off favorite out, and opens on the first league of the full menu', async () => {
    const neither = await reader().menu.menuOf('league-1');
    const offFavorite = await reader({ favorites: [NCAAF.id] }).menu.menuOf('league-1');

    expect([neither.yourLeagues, neither.openingSportLeagueId]).toEqual([[], NFL.id]);
    expect([offFavorite.yourLeagues, offFavorite.openingSportLeagueId]).toEqual([[], NFL.id]);
  });

  it('names no opening league when no sport league is active, since the menu then has none to open on', async () => {
    const read = await reader({ sportLeagues: [NCAAF] }).menu.menuOf('league-1');

    expect([read.sports, read.openingSportLeagueId]).toEqual([[], null]);
  });
});
