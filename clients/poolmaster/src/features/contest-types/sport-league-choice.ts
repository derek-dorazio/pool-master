import { useSearchParams } from 'react-router';
import type { Sport } from '@poolmaster/contract';

/**
 * A mark on a sport or league: its full name, which the side column's tick gives on hover, and the
 * same in a word or two, which a phone's closed picker has room for after the longest league name.
 */
export interface SportLeagueMark {
  name: string;
  short: string;
}

/** A sport league as the switch offers it: its name, and its URL segment, its name in the page's link. */
export interface FilterableLeague {
  urlSegment: string;
  name: string;
  /** A small mark, where the page's API answer says it (Create contest's leagues in use); none left out. */
  mark?: SportLeagueMark;
}

/**
 * A sport as the switch offers it: its name, its leagues, and the number beside it, which is how many contest types the page lists with the sport chosen (#1716):
 * How to Play's ways to play, Contest types' tiles under all its leagues.
 */
export interface FilterableSport {
  sport: Sport;
  /** Its URL segment, as the API gives it: its name in the page's link, `?sport=horse-racing`. */
  urlSegment: string;
  name: string;
  leagues: readonly FilterableLeague[];
  /** Left out where the page has no count to give before a league is chosen (Create contest's event list). */
  count?: number;
  /** A small mark, as for a league. */
  mark?: SportLeagueMark;
}

/** A league of a short group above the column's sports (Create contest's "Your leagues"), with its sport's link segment. */
export interface PinnedLeague extends FilterableLeague {
  sportUrlSegment: string;
}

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

/** What a heading plays: "hockey", "NHL". Null with every sport shown. */
export function sportLeagueChoiceObject(choice: Pick<SportLeagueChoice<FilterableSport>, 'sport' | 'league'>) {
  return choice.league?.name ?? choice.sport?.name.toLowerCase() ?? null;
}

/** What the sport and league pickers take, the phone's picker and the computer's side column alike. */
export interface SportLeaguePickerProps {
  choice: Pick<SportLeagueChoice<FilterableSport>, 'sport' | 'league'>;
  className?: string;
  onPick?: () => void;
  /** Whether the picker offers "All sports" first: not where a page always shows one league (Create contest's event list). */
  withAllSports?: boolean;
  /** A group listed first, above every sport (Create contest's "Your leagues"); left out for none. */
  pinned?: PinnedLeagueGroup;
  sports: readonly FilterableSport[];
  testId: string;
}
