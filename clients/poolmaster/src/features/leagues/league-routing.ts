import { displayString } from '@poolmaster/contract/display-strings';
import { ContestStatus, type ContestType, type RefusalOffer } from '@poolmaster/contract';
import type { ContestDetailDto, LeagueDto } from '@/lib/api';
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
  return `/league/${leagueCode}`;
}

export function buildLeagueTeamPath(leagueCode: string) {
  return `/league/${leagueCode}/team`;
}

export function buildLeagueTeamEditPath(leagueCode: string) {
  return `/league/${leagueCode}/team/edit`;
}

export function buildLeagueTeamHomePath(leagueCode: string, teamId: string) {
  return `/league/${leagueCode}/teams/${teamId}`;
}

export function buildLeagueTeamsPath(leagueCode: string) {
  return `/league/${leagueCode}/teams`;
}

/** All years (#837): every year's champions, under Championships. */
export function buildLeagueHistoryPath(leagueCode: string) {
  return `/league/${leagueCode}/history`;
}

/** A team's history over every year (#4122), beside All years. */
export function buildLeagueTeamAllTimePath(leagueCode: string, teamId: string) {
  return `${buildLeagueHistoryPath(leagueCode)}/teams/${teamId}`;
}

/** The Teams tab of a championship year (#4122), which opens the viewer's own team. */
export function buildLeagueTeamYearIndexPath(leagueCode: string, year: number) {
  return `${buildLeagueChampionshipsPath(leagueCode, year)}/teams`;
}

/** A team's championship year (#4122), or with a place the contests it finished there. */
export function buildLeagueTeamYearPath(leagueCode: string, year: number, teamId: string, place: number | null = null) {
  const path = `${buildLeagueTeamYearIndexPath(leagueCode, year)}/${teamId}`;
  return place === null ? path : `${path}?place=${place}`;
}

/** Championships (#841, #863): the year's page, which lands on its current tab. */
export function buildLeagueChampionshipsPath(leagueCode: string, year?: number) {
  return year === undefined ? `/league/${leagueCode}/championships` : `/league/${leagueCode}/championships/${year}`;
}

/** The Trophy case: a card per sports league cup of the year. */
export function buildLeagueTrophyCasePath(leagueCode: string, year: number) {
  return `${buildLeagueChampionshipsPath(leagueCode, year)}/trophies`;
}

/** The Points race, which opens the year's first cup on show. */
export function buildLeaguePointsRaceIndexPath(leagueCode: string, year: number) {
  return `${buildLeagueChampionshipsPath(leagueCode, year)}/race`;
}

/** The Points race of one cup of the year, by its id (#2036). */
export function buildLeaguePointsRacePath(leagueCode: string, year: number, cupId: string) {
  return `${buildLeaguePointsRaceIndexPath(leagueCode, year)}/cups/${cupId}`;
}

/** One squad's points in a cup, contest by contest. */
export function buildLeagueCupSquadPath(leagueCode: string, year: number, cupId: string, squadId: string) {
  return `${buildLeaguePointsRacePath(leagueCode, year, cupId)}/squads/${squadId}`;
}

/**
 * Every contest type the league could run (#803), with create links: in Commissioner tools
 * beside Create contest (#1392). Members learn the contest types from How to Play.
 */
export function buildLeagueContestTypesPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/contest-types`;
}

/** The query keys My team's Past contests reads (#1763): its full list, its year, the contest in focus. */
export const PAST_CONTESTS_PARAMS = { all: 'past', focus: 'focus', year: 'pastYear' } as const;

/**
 * My team's Past contests (#1763), where the old Contests > Past view moved: its full list,
 * at `year` when given (else its newest), with `focusContestId` tinted and scrolled to.
 */
export function buildLeagueTeamPastContestsPath(
  leagueCode: string,
  { focusContestId = null, year = null }: { focusContestId?: string | null; year?: number | null } = {},
) {
  const query = new URLSearchParams({ [PAST_CONTESTS_PARAMS.all]: 'all' });
  if (year !== null) {
    query.set(PAST_CONTESTS_PARAMS.year, String(year));
  }
  if (focusContestId !== null) {
    query.set(PAST_CONTESTS_PARAMS.focus, focusContestId);
  }
  return `${buildLeagueTeamPath(leagueCode)}?${query.toString()}`;
}

/**
 * A contest's one page (#1739), whatever its status: the entry list while entries are open, the
 * leaderboard once it is live or final.
 */
export function buildLeagueContestPath(leagueCode: string, contestId: string) {
  return `/league/${leagueCode}/contests/${contestId}`;
}

/**
 * One entry opened in its contest's leaderboard (`?entry=`, #1762): the leaderboard's own expanded
 * row, and where a squares entry's address lands. Don't use for: a link to an entry. Use
 * `buildLeagueContestEntryPath`.
 */
export function buildLeagueContestEntryLinkPath(leagueCode: string, contestId: string, entryId: string) {
  return `${buildLeagueContestPath(leagueCode, contestId)}?entry=${encodeURIComponent(entryId)}`;
}

/**
 * A contest page's way back (#1392, #1763): League Home, where a current contest is listed, or
 * My team's Past contests at its championship year, with the contest in focus, so its row is
 * scrolled to and tinted.
 */
export function buildContestBreadcrumb(
  leagueCode: string,
  contest: Pick<ContestDetailDto, 'championshipYear' | 'id' | 'status'>,
): { href: string; label: string } {
  if (contest.status !== ContestStatus.COMPLETED) {
    return { href: `${buildLeaguePath(leagueCode)}?focus=${encodeURIComponent(contest.id)}`, label: displayString('page.leagues.menuHome') };
  }
  // Past contests are listed by championship year (#2021), however late the contest went final.
  return { href: buildLeagueTeamPastContestsPath(leagueCode, { focusContestId: contest.id, year: contest.championshipYear }), label: displayString('page.leagues.menuMyTeam') };
}

/** An entry's one page (#4105): every link to an entry names it, whatever the contest's type or stage. */
export function buildLeagueContestEntryPath(leagueCode: string, contestId: string, entryId: string) {
  return `/league/${leagueCode}/contests/${contestId}/entries/${entryId}`;
}

export function buildLeagueAdminPath(leagueCode: string) {
  return `/league/${leagueCode}/admin`;
}

export function buildLeagueAdminContestsPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/contests`;
}

export function buildLeagueAdminContestCreatePath(leagueCode: string) {
  return `/league/${leagueCode}/admin/contests/new`;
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
  return `${buildLeagueAdminContestCreatePath(leagueCode)}/${encodeURIComponent(sportEventId)}${search === '' ? '' : `?${search}`}`;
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
  return `/league/${leagueCode}/admin/contests/${contestId}`;
}

export function buildLeagueAdminContestEditPath(leagueCode: string, contestId: string) {
  return `/league/${leagueCode}/admin/contests/${contestId}/edit`;
}

export function buildLeagueAdminTeamsPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/teams`;
}

export function buildLeagueAdminTeamPath(leagueCode: string, teamId: string) {
  return `/league/${leagueCode}/admin/teams/${teamId}`;
}

export function buildLeagueAdminTeamEditPath(leagueCode: string, teamId: string) {
  return `/league/${leagueCode}/admin/teams/${teamId}/edit`;
}

export function buildLeagueAdminInvitesPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/invites`;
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
  return `/league/${leagueCode}/admin?${LEAGUE_SETTINGS_EDIT_PARAM}=general`;
}

/** The league's championship name and points table (#841, #863). */
export function buildLeagueAdminChampionshipsEditPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/championships/edit`;
}

/** Which sport leagues' upcoming events the league's commissioners are emailed about (#851). */
export function buildLeagueAdminEventEmailsEditPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/event-emails/edit`;
}

/** Where each next step a refusal offers takes the viewer (#4312): the one table from an offer to a page. */
const REFUSAL_OFFER_PATHS: Readonly<Record<RefusalOffer, (leagueCode: string) => string>> = {
  SEE_PLANS: buildLeagueAdminPlanPath,
  OPEN_CHAMPIONSHIP_SETTINGS: buildLeagueAdminChampionshipsEditPath,
};

/** The page a refusal's offered step opens in the league. */
export function buildRefusalOfferPath(offer: RefusalOffer, leagueCode: string) {
  return REFUSAL_OFFER_PATHS[offer](leagueCode);
}

/** The league's Plan page (#972): its plan and usage, the plans to move to, and the comparison. */
export function buildLeagueAdminPlanPath(leagueCode: string) {
  return `/league/${leagueCode}/admin/plan`;
}

export function buildInvitePath(inviteCode: string) {
  return `/invite/${inviteCode}`;
}

/** The join page for an invite code someone typed (#3436): Welcome's and the league menu's one way in. */
export function buildTypedInvitePath(typedCode: string) {
  return buildInvitePath(encodeURIComponent(typedCode));
}

export function buildTeamInvitePath(inviteCode: string) {
  return `/team-invite/${inviteCode}`;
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
