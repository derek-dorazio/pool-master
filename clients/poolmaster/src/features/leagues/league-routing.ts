import type { ContestType, RefusalOffer } from '@poolmaster/contract';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { LeagueDto } from '@/lib/api';
import { readCookie } from '@/lib/cookies';

export const RECENT_LEAGUE_COOKIE = 'poolmaster_recent_league';

/**
 * A league's full web address on this site, for people to open or share. The code is shown in
 * lower case, which reads better in a message; the league page takes it in any case
 * (`CanonicalLeagueCode`).
 */
export function buildLeagueWebAddress(leagueCode: string) {
  return `${window.location.origin}${buildLeaguePath(leagueCode.toLowerCase())}`;
}

export function buildLeaguePath(leagueCode: string) {
  return pathTo('leagueHome', { leagueCode });
}

export function buildLeagueTeamPath(leagueCode: string) {
  return pathTo('leagueMyTeam', { leagueCode });
}

export function buildLeagueTeamEditPath(leagueCode: string) {
  return pathTo('leagueMyTeamEdit', { leagueCode });
}

export function buildLeagueTeamHomePath(leagueCode: string, teamId: string) {
  return pathTo('leagueTeam', { leagueCode, teamId });
}

export function buildLeagueTeamsPath(leagueCode: string) {
  return pathTo('leagueTeams', { leagueCode });
}

/** All years (#837): every year's champions, under Championships. */
export function buildLeagueHistoryPath(leagueCode: string) {
  return pathTo('allYears', { leagueCode });
}

/** A team's history over every year (#4122), beside All years. */
export function buildLeagueTeamAllTimePath(leagueCode: string, teamId: string) {
  return pathTo('teamAllTime', { leagueCode, teamId });
}

/** The Teams tab of a championship year (#4122), which opens the viewer's own team. */
export function buildLeagueTeamYearIndexPath(leagueCode: string, year: number) {
  return pathTo('championshipTeams', { leagueCode, year });
}

/** A team's championship year (#4122), or with a place the contests it finished there. */
export function buildLeagueTeamYearPath(leagueCode: string, year: number, teamId: string, place: number | null = null) {
  const path = pathTo('teamYear', { leagueCode, year, teamId });
  return place === null ? path : `${path}?place=${place}`;
}

/** Championships (#841, #863): the year's page, which lands on its current tab. */
export function buildLeagueChampionshipsPath(leagueCode: string, year?: number) {
  return year === undefined ? pathTo('leagueChampionships', { leagueCode }) : pathTo('championship', { leagueCode, year });
}

/** The Trophy case: a card per sports league cup of the year. */
export function buildLeagueTrophyCasePath(leagueCode: string, year: number) {
  return pathTo('trophyCase', { leagueCode, year });
}

/** The Points race, which opens the year's first cup on show. */
export function buildLeaguePointsRaceIndexPath(leagueCode: string, year: number) {
  return pathTo('pointsRace', { leagueCode, year });
}

/** The Points race of one cup of the year, by its id (#2036). */
export function buildLeaguePointsRacePath(leagueCode: string, year: number, cupId: string) {
  return pathTo('cupPointsRace', { leagueCode, year, cupId });
}

/** One squad's points in a cup, contest by contest. */
export function buildLeagueCupSquadPath(leagueCode: string, year: number, cupId: string, squadId: string) {
  return pathTo('cupSquadPoints', { leagueCode, year, cupId, squadId });
}

/**
 * Every contest type the league could run (#803), with create links: in Commissioner tools
 * beside Create contest (#1392). Members learn the contest types from How to Play.
 */
export function buildLeagueContestTypesPath(leagueCode: string) {
  return pathTo('contestTypes', { leagueCode });
}

/** The query keys My team's Past contests reads (#1763): its full list, its year, the contest in focus. */
export const PAST_CONTESTS_PARAMS = { all: 'past', focus: 'focus', year: 'pastYear' } as const;

/** What My team's Past contests opens on: a year (else its newest), and a contest tinted and scrolled to. */
type PastContestsFocus = { focusContestId?: string | null; year?: number | null };

/** The query that opens My team's Past contests on its full list, at `year` and on `focusContestId` when given. */
export function pastContestsSearch({ focusContestId = null, year = null }: PastContestsFocus = {}) {
  const query = new URLSearchParams({ [PAST_CONTESTS_PARAMS.all]: 'all' });
  if (year !== null) {
    query.set(PAST_CONTESTS_PARAMS.year, String(year));
  }
  if (focusContestId !== null) {
    query.set(PAST_CONTESTS_PARAMS.focus, focusContestId);
  }
  return query.toString();
}

/**
 * My team's Past contests (#1763), where the old Contests > Past view moved: its full list,
 * at `year` when given (else its newest), with `focusContestId` tinted and scrolled to.
 */
export function buildLeagueTeamPastContestsPath(leagueCode: string, focus: PastContestsFocus = {}) {
  return `${buildLeagueTeamPath(leagueCode)}?${pastContestsSearch(focus)}`;
}

/**
 * A contest's one page (#1739), whatever its status: the entry list while entries are open, the
 * leaderboard once it is live or final.
 */
export function buildLeagueContestPath(leagueCode: string, contestId: string) {
  return pathTo('contest', { leagueCode, contestId });
}

/**
 * One entry opened in its contest's leaderboard (`?entry=`, #1762): the leaderboard's own expanded
 * row, and where a squares entry's address lands. Don't use for: a link to an entry. Use
 * `buildLeagueContestEntryPath`.
 */
export function buildLeagueContestEntryLinkPath(leagueCode: string, contestId: string, entryId: string) {
  return `${buildLeagueContestPath(leagueCode, contestId)}?entry=${encodeURIComponent(entryId)}`;
}


/** An entry's one page (#4105): every link to an entry names it, whatever the contest's type or stage. */
export function buildLeagueContestEntryPath(leagueCode: string, contestId: string, entryId: string) {
  return pathTo('contestEntry', { leagueCode, contestId, entryId });
}

export function buildLeagueAdminPath(leagueCode: string) {
  return pathTo('leagueSettings', { leagueCode });
}

export function buildLeagueAdminContestsPath(leagueCode: string) {
  return pathTo('manageContests', { leagueCode });
}

export function buildLeagueAdminContestCreatePath(leagueCode: string) {
  return pathTo('createContest', { leagueCode });
}

/** What a Set up link starts on (#3960): a format, a template (preset) and the slot it starts at. */
export interface ContestSetupStart {
  format?: ContestType;
  templateId?: string;
  startingSlotId?: string;
}

/**
 * Create contest's Set up page for one event (#3960): what event emails, event pages and the
 * event list link to, with the format, template and starting slot chosen when the link names them.
 */
export function buildLeagueAdminContestSetupPath(leagueCode: string, sportEventId: string, start: ContestSetupStart = {}) {
  const query = new URLSearchParams();
  if (start.format !== undefined) query.set('format', start.format);
  if (start.templateId !== undefined) query.set('template', start.templateId);
  if (start.startingSlotId !== undefined) query.set('slot', start.startingSlotId);
  const search = query.toString();
  return `${pathTo('setUpContest', { leagueCode, sportEventId: encodeURIComponent(sportEventId) })}${search === '' ? '' : `?${search}`}`;
}

/**
 * Create contest started on one contest template (#803), as the contest types page links to it,
 * and on an event of one sport league when the link names one (#1716).
 */
export function buildLeagueAdminContestCreateFromTemplatePath(leagueCode: string, templateId: string, sportLeagueId?: string) {
  const league = sportLeagueId ? `&sportLeague=${encodeURIComponent(sportLeagueId)}` : '';
  return `${buildLeagueAdminContestCreatePath(leagueCode)}?template=${encodeURIComponent(templateId)}${league}`;
}

export function buildLeagueAdminContestPath(leagueCode: string, contestId: string) {
  return pathTo('manageContest', { leagueCode, contestId });
}

export function buildLeagueAdminContestEditPath(leagueCode: string, contestId: string) {
  return pathTo('editContest', { leagueCode, contestId });
}

export function buildLeagueAdminTeamsPath(leagueCode: string) {
  return pathTo('manageTeams', { leagueCode });
}

export function buildLeagueAdminTeamPath(leagueCode: string, teamId: string) {
  return pathTo('manageTeam', { leagueCode, teamId });
}

export function buildLeagueAdminTeamEditPath(leagueCode: string, teamId: string) {
  return pathTo('manageTeamEdit', { leagueCode, teamId });
}

export function buildLeagueAdminInvitesPath(leagueCode: string) {
  return pathTo('invites', { leagueCode });
}

/** League settings with General's Edit dialog open; the query keeps it open on reload and Back closes it. */
export const LEAGUE_SETTINGS_EDIT_PARAM = 'edit';

/**
 * Router state the in-app Edit link carries, so closing the dialog steps Back over the entry the
 * link pushed instead of leaving a second League settings entry in history. A dialog reached by
 * an old link or a reload has no such entry to step over.
 */
export const LEAGUE_SETTINGS_EDIT_OPENED_IN_APP_STATE = { leagueSettingsEditOpenedInApp: true } as const;

export function isLeagueSettingsEditOpenedInApp(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'leagueSettingsEditOpenedInApp' in state;
}

/**
 * Router state the setup guide's championships step carries (#3454), so Championship settings
 * returns to League Home, where the guide is, on save or cancel. Reached any other way it returns
 * to League settings.
 */
export const OPENED_FROM_SETUP_GUIDE_STATE = { openedFromSetupGuide: true } as const;

export function isOpenedFromSetupGuide(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'openedFromSetupGuide' in state;
}

export function buildLeagueAdminEditPath(leagueCode: string) {
  return `${pathTo('leagueSettings', { leagueCode })}?${LEAGUE_SETTINGS_EDIT_PARAM}=general`;
}

/** The league's championship name and points table (#841, #863). */
export function buildLeagueAdminChampionshipsEditPath(leagueCode: string) {
  return pathTo('championshipSettings', { leagueCode });
}

/** Which sport leagues' upcoming events the league's commissioners are emailed about (#851). */
export function buildLeagueAdminEventEmailsEditPath(leagueCode: string) {
  return pathTo('eventEmails', { leagueCode });
}

/** Where each next step a refusal offers takes the viewer (#4312): the one table from an offer to a page. */
const REFUSAL_OFFER_PATHS: Readonly<Record<RefusalOffer, (leagueCode: string) => string>> = {
  SEE_PLANS: buildLeagueAdminPlanPath,
  GO_TO_LEAGUE: buildLeaguePath,
};

/** The page a refusal's offered step opens in the league. */
export function buildRefusalOfferPath(offer: RefusalOffer, leagueCode: string) {
  return REFUSAL_OFFER_PATHS[offer](leagueCode);
}

/** The league's Plan page (#972): its plan and usage, the plans to move to, and the comparison. */
export function buildLeagueAdminPlanPath(leagueCode: string) {
  return pathTo('leaguePlan', { leagueCode });
}

export function buildInvitePath(inviteCode: string) {
  return pathTo('joinLeague', { inviteCode });
}

/** The join page for an invite code someone typed (#3436): Welcome's and the league menu's one way in. */
export function buildTypedInvitePath(typedCode: string) {
  return buildInvitePath(encodeURIComponent(typedCode));
}

export function buildTeamInvitePath(inviteCode: string) {
  return pathTo('joinTeam', { inviteCode });
}

export function getRecentLeagueCode() {
  return readCookie(RECENT_LEAGUE_COOKIE);
}

// Keep this signal fresh from league-scoped route entry points (selector, League Home,
// Contest Board, contest management, My Team, joins) so deep links retain context.
export function rememberRecentLeagueCode(leagueCode: string) {
  if (typeof document === 'undefined') {
    return;
  }

  document.cookie = `${RECENT_LEAGUE_COOKIE}=${encodeURIComponent(leagueCode)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`;
}

/**
 * The league `/welcome` opens: the one the member was last in, while it is still theirs, or their
 * only league. Null for a member of several with no remembered league (#2706): the app cannot
 * know which they want, so Welcome lists them instead of picking one.
 */
export function resolveDefaultLeagueCode(leagues: LeagueDto[]) {
  const recentLeagueCode = getRecentLeagueCode();
  if (recentLeagueCode && leagues.some((league) => league.leagueCode === recentLeagueCode)) {
    return recentLeagueCode;
  }

  return leagues.length === 1 ? leagues[0]?.leagueCode ?? null : null;
}
