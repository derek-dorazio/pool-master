import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import type { CreateContestMenuLeagueDto, CreateContestMenuSportDto } from '@/lib/api';

/**
 * A sport league as the switch offers it: its name, and its URL segment, its name in the page's
 * link. `isUsed` is the API's own mark that the office league's contests use it under its plan
 * (Create contest), which the chooser ticks; left out where the page marks none.
 */
export type FilterableLeague = Pick<CreateContestMenuLeagueDto, 'name' | 'urlSegment'> & Partial<Pick<CreateContestMenuLeagueDto, 'isUsed'>>;

/**
 * A sport as the switch offers it: its name, its URL segment (`?sport=horse-racing`), its leagues
 * and its own used mark.
 */
export type FilterableSport = Pick<CreateContestMenuSportDto, 'name' | 'sport' | 'urlSegment'> & Partial<Pick<CreateContestMenuSportDto, 'isUsed'>> & {
  leagues: readonly FilterableLeague[];
  /**
   * The number beside it: how many contest types the page lists with the sport chosen (#1716),
   * How to Play's ways to play or Contest types' tiles under all its leagues. Left out where the
   * page has no count to give before a league is chosen (Create contest's event list).
   */
  count?: number;
};

/** A league of a short group above the column's sports (Create contest's "Your leagues"), with its sport's link segment. */
export type PinnedLeague = FilterableLeague & Pick<CreateContestMenuLeagueDto, 'sportUrlSegment'>;

/** A short group of leagues the column lists first, under its own heading. */
export interface PinnedLeagueGroup {
  title: string;
  leagues: readonly PinnedLeague[];
}

/** What a page's link has chosen: a whole sport, or one of its leagues. */
export interface SportLeagueChoice<S extends FilterableSport> {
  sport: S | null;
  league: S['leagues'][number] | null;
  choose: (sportUrlSegment: string | null, leagueUrlSegment?: string) => void;
}

/** A choice as a page's link spells it, by URL segments: `?sport=hockey&league=nhl`. */
export function sportLeagueChoiceSearch(sportUrlSegment: string | null, leagueUrlSegment?: string) {
  if (!sportUrlSegment) {
    return '';
  }
  const params = new URLSearchParams({ sport: sportUrlSegment });
  if (leagueUrlSegment) {
    params.set('league', leagueUrlSegment);
  }
  return `?${params.toString()}`;
}

/**
 * The sport and league a page's link names, among the ones it offers, and how to choose another,
 * kept in the link. A link naming a sport or league the page does not offer drops back to the
 * widest choice it does. How to Play and Contest types both read the choice this way.
 */
export function useSportLeagueChoice<S extends FilterableSport>(sports: readonly S[]): SportLeagueChoice<S> {
  const [searchParams, setSearchParams] = useSearchParams();
  const sport = sports.find((candidate) => candidate.urlSegment === searchParams.get('sport')) ?? null;
  const league = sport?.leagues.find((candidate) => candidate.urlSegment === searchParams.get('league')) ?? null;
  const choose = (chosen: string | null, chosenLeague?: string) => {
    setSearchParams(new URLSearchParams(sportLeagueChoiceSearch(chosen, chosenLeague)), { replace: true });
  };
  return { choose, league, sport };
}

/** A menu that opens on one league: its sports, each naming its own opening league, and the league it opens on with no link (`getCreateContestMenu`). */
interface OneLeagueMenu {
  openingSportLeagueId: string | null;
  sports: readonly (Omit<FilterableSport, 'leagues'> & Pick<CreateContestMenuSportDto, 'openingSportLeagueId'> & {
    leagues: readonly (FilterableLeague & Pick<CreateContestMenuLeagueDto, 'sportLeagueId'>)[];
  })[];
}

/** The link's parameter that names a sport league by its id, as the contest types page links to Create contest. */
const SPORT_LEAGUE_ID_PARAM = 'sportLeague';

/**
 * The one league a page shows when it always shows one (`SportLeagueChooser` with
 * `withAllSports={false}`), and its sport: the league the link names, by its segments or by its id
 * (`?sportLeague=`); for a link that names a sport alone, the league the API opens that sport on;
 * else the league it opens the menu on. Both are null only when the menu is empty.
 *
 * A link that names a sport or league the menu does not hold, such as one switched off since, is
 * corrected in place to the league shown, so the address, the chooser and the page agree and Back
 * does not return to it. The link's other parameters stay.
 *
 * Use it for: Create contest's event list. Do not use it for: a page that can show every sport, or
 * a whole sport (`useSportLeagueChoice`).
 */
export function useOneSportLeague<M extends OneLeagueMenu>({ openingSportLeagueId, sports }: M): { sport: M['sports'][number] | null; league: M['sports'][number]['leagues'][number] | null } {
  const [searchParams, setSearchParams] = useSearchParams();
  const chosen = useSportLeagueChoice<M['sports'][number]>(sports);
  const byId = (id: string | null) => {
    const sport = sports.find(({ leagues }) => leagues.some(({ sportLeagueId }) => sportLeagueId === id));
    return sport === undefined ? null : { sport, league: sport.leagues.find(({ sportLeagueId }) => sportLeagueId === id) ?? null };
  };

  const linkedId = searchParams.get(SPORT_LEAGUE_ID_PARAM);
  const linked = chosen.sport === null
    ? byId(linkedId)
    : chosen.league === null ? byId(chosen.sport.openingSportLeagueId) : { sport: chosen.sport, league: chosen.league };
  const shown = linked ?? byId(openingSportLeagueId) ?? { sport: null, league: null };

  const isDead = (searchParams.has('sport') && chosen.sport === null)
    || (searchParams.has('league') && chosen.league === null)
    || (chosen.sport === null && linkedId !== null && linked === null);
  const shownSport = shown.sport?.urlSegment;
  const shownLeague = shown.league?.urlSegment;
  useEffect(() => {
    if (!isDead || shownSport === undefined || shownLeague === undefined) return;
    setSearchParams((current) => {
      const corrected = new URLSearchParams(current);
      corrected.delete(SPORT_LEAGUE_ID_PARAM);
      corrected.set('sport', shownSport);
      corrected.set('league', shownLeague);
      return corrected;
    }, { replace: true });
  }, [isDead, setSearchParams, shownLeague, shownSport]);

  return shown;
}

/** What a heading plays: "hockey", "NHL". Null with every sport shown. */
export function sportLeagueChoiceObject(choice: Pick<SportLeagueChoice<FilterableSport>, 'sport' | 'league'>) {
  return choice.league?.name ?? choice.sport?.name.toLowerCase() ?? null;
}
