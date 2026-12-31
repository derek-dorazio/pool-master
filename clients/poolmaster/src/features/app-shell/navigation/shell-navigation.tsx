import { skipToken, useQuery } from '@tanstack/react-query';
import { matchPath, useLocation } from 'react-router';
import { useCurrentChampionshipYear } from '@/features/championships/use-championship-query';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { LEAGUE_MAP, leagueEndLink, type LeagueFacts } from './league-map';
import { NavigationBar } from '@/features/shared/ui';
import { recordAt, resolveNavigation, type NavigationMap, type RecordReadState } from './navigation-map';

/** The pages of Commissioner tools, which have their own navigation and so stand outside the league's. */
const TOOLS_ROOT = '/league/:leagueCode/admin';

/** A read that is never made: what a page whose record names no read asks for. */
const NO_RECORD_READ = { queryKey: ['navigation', 'no-record-read'], queryFn: skipToken } as const;

/** How the read the address's record page names stands, shared with the page through the query cache. */
function useRecordRead<Facts>(map: NavigationMap<Facts>, pathname: string): RecordReadState {
  const at = recordAt(map, pathname);
  const read = at?.record.read?.(at.params);
  const query = useQuery({ ...(read ?? NO_RECORD_READ), retry: false });
  return { answer: query.data, failed: query.isError };
}

/** The league's bar and its rows, from the league map, the address and the league context the pages already read. */
function LeagueNavigation({ leagueCode, pathname }: { leagueCode: string; pathname: string }) {
  const { league, viewer } = useLeagueContext(leagueCode);
  // Only the pages that name no year ask for the league's current one: the others link to the year they show.
  const namesNoYear = matchPath({ path: `${LEAGUE_MAP.root}/history`, end: false }, pathname) !== null;
  const currentChampionshipYear = useCurrentChampionshipYear(namesNoYear ? league?.id ?? '' : '');
  const facts: LeagueFacts = { hasSquad: viewer.mySquadId !== null, managesLeague: viewer.managesLeague, currentChampionshipYear };
  const recordRead = useRecordRead(LEAGUE_MAP, pathname);
  const resolved = resolveNavigation(LEAGUE_MAP, pathname, facts, recordRead);
  return resolved === null ? null : <NavigationBar {...resolved} endLink={leagueEndLink(leagueCode, facts)} mode="league" />;
}

/**
 * The app's navigation, drawn under the app bar: the mode comes from the address, and the bar, its
 * rows and the chosen item of each from that mode's map. No page renders navigation or passes it
 * anything.
 */
export function ShellNavigation() {
  const { pathname } = useLocation();
  if (matchPath({ path: TOOLS_ROOT, end: false }, pathname)) return null;
  const league = matchPath({ path: LEAGUE_MAP.root, end: false }, pathname);
  const leagueCode = league?.params['leagueCode'];
  return leagueCode === undefined ? null : <LeagueNavigation leagueCode={leagueCode} pathname={pathname} />;
}
