import { displayString } from '@poolmaster/contract/display-strings';
/**
 * Redirects kept for deep-links to routes that have since moved.
 *
 * Split out of `routes/index.tsx` for `react-refresh/only-export-components`
 * (#345 Phase 0, from #167): that module's only export is the `router` object, so
 * the two components defined in it could never be hot-updated -- an edit to either
 * reloaded the whole app. Here they are ordinary component modules.
 */
import { Navigate, Outlet, useLocation, useParams, useSearchParams } from 'react-router';
import { parseChampionshipYearParam } from '@/features/championships/championship-year';
import { HOW_TO_PLAY_PATH } from '@/features/event-pages/event-page-paths';
import { useLeagueContextGuard } from '@/features/leagues/league-context-guard';
import {
  buildLeagueAdminContestCreatePath,
  buildLeagueAdminContestPath,
  buildLeagueAdminContestsPath,
  buildLeagueAdminEditPath,
  buildLeagueContestTypesPath,
  buildLeaguePath,
  buildLeagueTeamPastContestsPath,
  buildLeagueTeamYearIndexPath,
  buildLeagueTeamYearPath,
} from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { ACTIVITY_PATH, buildManageUserPath, FINDINGS_PATH, LEGACY_SYNC_PATH, PROVIDERS_PATH, STARTING_SOON_PATH } from '@/features/root-admin/manage-navigation';

export function LegacyJoinInviteRedirect() {
  const { inviteCode = '' } = useParams<{ inviteCode: string }>();
  return <Navigate replace to={`/invite/${inviteCode}`} />;
}

/**
 * The Contests tab folded into League Home (#1763): an old link to its list opens Home, keeping
 * `?focus` so the contest it named is still tinted there.
 */
export function LegacyLeagueContestsRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { search } = useLocation();
  const focus = new URLSearchParams(search).get('focus');
  const query = focus ? `?${new URLSearchParams({ focus }).toString()}` : '';
  return <Navigate replace to={`${buildLeaguePath(leagueCode)}${query}`} />;
}

/**
 * Contests › Past moved to My team's Past contests (#1763): an old link opens its full list at
 * the year and contest it named.
 */
export function LegacyContestHistoryRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const year = Number(params.get('year'));
  return (
    <Navigate
      replace
      to={buildLeagueTeamPastContestsPath(leagueCode, {
        focusContestId: params.get('focus'),
        year: Number.isInteger(year) && year > 0 ? year : null,
      })}
    />
  );
}

/**
 * A team's year moved from its team page to Championships (#4122): an old link with `?year=`, such as
 * an earlier Year in review email's, opens the team's page of that year. Any other opens the team page.
 */
export function TeamPageYearLinkRedirect() {
  const { leagueCode = '', teamId } = useParams<{ leagueCode: string; teamId: string }>();
  const [searchParams] = useSearchParams();
  const year = parseChampionshipYearParam(searchParams.get('year') ?? undefined);
  if (year === null) {
    return <Outlet />;
  }
  return <Navigate replace to={teamId === undefined ? buildLeagueTeamYearIndexPath(leagueCode, year) : buildLeagueTeamYearPath(leagueCode, year, teamId)} />;
}

export function LegacyLeagueEntriesRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return <Navigate replace to={`/league/${leagueCode}`} />;
}

// Contest setup moved into Commissioner tools (#557).
export function LegacyManageContestsRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return <Navigate replace to={buildLeagueAdminContestsPath(leagueCode)} />;
}

export function LegacyContestCreateRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return <Navigate replace to={buildLeagueAdminContestCreatePath(leagueCode)} />;
}

export function LegacyContestManageRedirect() {
  const { contestId = '', leagueCode = '' } = useParams<{ contestId: string; leagueCode: string }>();
  return <Navigate replace to={buildLeagueAdminContestPath(leagueCode, contestId)} />;
}

/**
 * Contest types left the member menu for Commissioner tools (#1392): a commissioner's old link
 * opens it there, and a member's opens How to Play, which explains every contest type.
 */
export function LegacyContestTypesRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const { query, viewer } = useLeagueContext(leagueCode);
  const leagueContext = useLeagueContextGuard(query, { loadingBody: displayString('page.shared.legacyRedirectsLoadingContestTypes') });
  if (leagueContext.state === 'blocked') {
    return leagueContext.element;
  }
  const canManage = viewer.managesLeague;
  return <Navigate replace to={canManage ? buildLeagueContestTypesPath(leagueCode) : HOW_TO_PLAY_PATH} />;
}

/** The old Edit league page: General's Edit is now a dialog on League settings. */
export function LegacyEditLeagueRedirect() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  return <Navigate replace to={buildLeagueAdminEditPath(leagueCode)} />;
}

/**
 * The sync run history page at /manage/sync became Activity, and its Unmapped participants page
 * moved under Providers (#1887): an old link opens where its page went, keeping its query.
 * Unmapped participants then became Findings (#1999), which its old path opens. Run event sync
 * moved the same way and was then removed (#3282): an event's own Syncs rows run its syncs, so
 * its old paths open Providers.
 */
export function LegacyManageSyncRedirect() {
  const { pathname, search } = useLocation();
  const rest = pathname.slice(LEGACY_SYNC_PATH.length).replace(/\/$/, '');
  return <Navigate replace to={rest === '' ? ACTIVITY_PATH : `${PROVIDERS_PATH}${rest}${search}`} />;
}

/** Run event sync was removed (#3282): its old address opens Providers. */
export function LegacyRunEventSyncRedirect() {
  return <Navigate replace to={PROVIDERS_PATH} />;
}

/** A user's old Manage page now opens their dialog on Customers › Users (#1883). */
export function LegacyManageUserRedirect() {
  const { userId = '' } = useParams<{ userId: string }>();
  return <Navigate replace to={buildManageUserPath(userId)} />;
}

/**
 * Findings moved from under Providers to its own menu item (#3308): an old link, its filters and a
 * finding's map page included, opens the same place under Findings.
 */
export function LegacyFindingsRedirect() {
  const { '*': rest = '' } = useParams();
  const { search } = useLocation();
  return <Navigate replace to={`${rest === '' ? FINDINGS_PATH : `${FINDINGS_PATH}/${rest}`}${search}`} />;
}

/** Upcoming starts became Findings' Starting soon tab (#3308): an old link, with its filters, opens the tab. */
export function LegacyUpcomingStartsRedirect() {
  const { search } = useLocation();
  return <Navigate replace to={`${STARTING_SOON_PATH}${search}`} />;
}
