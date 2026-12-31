import { displayString } from '@poolmaster/contract/display-strings';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { matchPath, useLocation } from 'react-router';
import { useCurrentChampionshipYear } from '@/features/championships/use-championship-query';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { useAuth } from '@/features/auth/auth-context';
import { useSyncFindingCountsQuery } from '@/features/root-admin/use-sync-findings';
import { MANAGE_FINDINGS_ITEM, MANAGE_MAP, type ManageFacts } from './manage-map';
import { LEAGUE_MAP, leagueEndLink, type LeagueFacts } from './league-map';
import { NavigationBar } from '@/features/shared/ui';
import { TOOLS_MAP, toolsExit, type ToolsFacts } from './tools-map';
import { recordAt, resolveNavigation, type NavigationMap, type RecordReadState } from './navigation-map';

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

/** Commissioner tools' bar and its rows, from the tools map and the address, for those the API says manage the league. */
function ToolsNavigation({ leagueCode, pathname }: { leagueCode: string; pathname: string }) {
  const { viewer } = useLeagueContext(leagueCode);
  const facts: ToolsFacts = { managesLeague: viewer.managesLeague };
  const recordRead = useRecordRead(TOOLS_MAP, pathname);
  const resolved = resolveNavigation(TOOLS_MAP, pathname, facts, recordRead);
  // The route's guard sends anyone else back to the league; the tools' bar is not drawn for them meanwhile.
  if (resolved === null || !facts.managesLeague) return null;
  return <NavigationBar {...resolved} exit={toolsExit(leagueCode)} mode="tools" modeName={displayString('page.leagues.commissionerToolsCommissionerTools')} />;
}

/** Manage's bar and its rows, from the Manage map and the address, with the API's count of findings that need an action. */
function ManageNavigation({ pathname }: { pathname: string }) {
  const { data: findingsCount, refetch: readFindingsCount } = useSyncFindingCountsQuery();
  const facts: ManageFacts = { findingsCount: findingsCount ?? null };
  const recordRead = useRecordRead(MANAGE_MAP, pathname);
  const resolved = resolveNavigation(MANAGE_MAP, pathname, facts, recordRead);
  // The count sits beside the findings' own list, so it is read again each time a Findings page
  // opens; a read already on its way (Manage opening on Findings) is not asked twice.
  const onFindings = resolved?.current === MANAGE_FINDINGS_ITEM;
  useEffect(() => {
    if (onFindings) void readFindingsCount({ cancelRefetch: false });
  }, [onFindings, pathname, readFindingsCount]);
  return resolved === null ? null : <NavigationBar {...resolved} mode="manage" modeName="Manage" />;
}

/**
 * The app's navigation, drawn under the app bar: the mode comes from the address, and the bar, its
 * rows and the chosen item of each from that mode's map. No page renders navigation or passes it
 * anything.
 */
export function ShellNavigation() {
  const { pathname } = useLocation();
  const { isRootAdmin } = useAuth();
  // Manage is the root admin's; the route's guard sends anyone else away, and no bar is drawn for them meanwhile.
  if (matchPath({ path: MANAGE_MAP.root, end: false }, pathname)) return isRootAdmin ? <ManageNavigation pathname={pathname} /> : null;
  const league = matchPath({ path: LEAGUE_MAP.root, end: false }, pathname);
  const leagueCode = league?.params['leagueCode'];
  if (leagueCode === undefined) return null;
  // Commissioner tools sits under the league's address and has its own bar.
  return matchPath({ path: TOOLS_MAP.root, end: false }, pathname)
    ? <ToolsNavigation leagueCode={leagueCode} pathname={pathname} />
    : <LeagueNavigation leagueCode={leagueCode} pathname={pathname} />;
}
