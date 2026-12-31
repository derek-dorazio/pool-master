import { displayString } from '@poolmaster/contract/display-strings';
import type { Params } from 'react-router';
import { championshipsYearTabPaths, parseChampionshipYearParam, type ChampionshipsYearTab } from '@/features/championships/championship-year';
import {
  buildContestBreadcrumb,
  buildLeagueAdminPath,
  buildLeagueChampionshipsPath,
  buildLeagueContestPath,
  buildLeagueHistoryPath,
  buildLeaguePath,
  buildLeagueTeamPath,
  buildLeagueTeamsPath,
} from '@/features/leagues/league-routing';
import { getContestOptions } from '@/lib/api';
import { recordWithRead, routeParam, type MapItem, type NavigationMap } from './navigation-map';

/*
 * The league's navigation: what a member sees on every page of one league. Declared here once; the
 * app shell draws it, and no page passes items or renders navigation.
 *
 * A third level is declared only where a second level page has parts of its own, and never on a
 * member page without a UX review. This map declares none.
 */

/** What the league's navigation reads from the API: the league context's viewer, and the league's current championship year. */
export type LeagueFacts = {
  /** Whether the viewer has a squad in the league: the league context's `mySquadId`. */
  hasSquad: boolean;
  /** The league context's `managesLeague`, the server's rule for who may open Commissioner tools. */
  managesLeague: boolean;
  /** The league's current championship year, read only on the pages that name no year; null until known or with none. */
  currentChampionshipYear: number | null;
};

const LEAGUE = '/league/:leagueCode';
const code = (params: Params) => routeParam(params, 'leagueCode');
/** The contest in the address, as its own page reads it. */
const contestRead = (params: Params) => getContestOptions({ path: { contestId: routeParam(params, 'contestId') } });

/** A year-based Championships page opens the year in the address, else the league's current one, else Championships, which finds it. */
function yearPage(tab: ChampionshipsYearTab) {
  return (params: Params, facts: LeagueFacts) => {
    const year = parseChampionshipYearParam(params['year']) ?? facts.currentChampionshipYear;
    return year === null ? buildLeagueChampionshipsPath(code(params)) : championshipsYearTabPaths(code(params), year)[tab];
  };
}

const CHAMPIONSHIP_VIEWS: readonly MapItem<LeagueFacts>[] = [
  {
    id: 'championship',
    testId: 'championships-tab-championship',
    label: () => displayString('page.championships.yearChampionship'),
    to: yearPage('championship'),
    under: [{ path: `${LEAGUE}/championships/:year`, end: true }],
  },
  {
    id: 'trophies',
    testId: 'championships-tab-trophies',
    label: () => displayString('page.championships.historyTrophyCase'),
    to: yearPage('trophies'),
    under: [{ path: `${LEAGUE}/championships/:year/trophies` }],
  },
  {
    id: 'race',
    testId: 'championships-tab-race',
    label: () => displayString('page.championships.championshipsHeaderPointsRace'),
    to: yearPage('race'),
    under: [{ path: `${LEAGUE}/championships/:year/race` }],
  },
  {
    id: 'teams',
    testId: 'championships-tab-teams',
    label: () => displayString('page.championships.teamHistoryTab'),
    to: yearPage('teams'),
    // A team's All time page sits with its year page, under Teams.
    under: [{ path: `${LEAGUE}/championships/:year/teams` }, { path: `${LEAGUE}/history/teams` }],
  },
  {
    id: 'allYears',
    testId: 'championships-tab-all-years',
    label: () => displayString('page.championships.allYearsAllYears'),
    to: (params) => buildLeagueHistoryPath(code(params)),
    under: [{ path: `${LEAGUE}/history` }],
  },
];

export const LEAGUE_MAP: NavigationMap<LeagueFacts> = {
  root: LEAGUE,
  label: () => displayString('page.leagues.menuBarLeague'),
  items: [
    {
      id: 'home',
      testId: 'league-menu-home',
      label: () => displayString('page.leagues.menuHome'),
      to: (params) => buildLeaguePath(code(params)),
      // Home is the one list of current contests, so a contest's pages keep it lit.
      under: [{ path: LEAGUE, end: true }, { path: `${LEAGUE}/contests` }],
    },
    {
      id: 'championships',
      testId: 'league-menu-championships',
      label: () => displayString('page.leagues.menuChampionships'),
      to: (params) => buildLeagueChampionshipsPath(code(params)),
      under: [{ path: `${LEAGUE}/championships` }, { path: `${LEAGUE}/history` }],
      second: { label: displayString('page.championships.championshipsHeaderChampionshipViews'), items: CHAMPIONSHIP_VIEWS },
    },
    {
      id: 'myTeam',
      testId: 'league-menu-my-team',
      // The viewer's own squad is "My team" whatever it is called; with no squad in the league the item reads "Yours".
      label: (facts) => (facts.hasSquad ? displayString('page.leagues.menuMyTeam') : displayString('page.leagues.menuYours')),
      to: (params) => buildLeagueTeamPath(code(params)),
      under: [{ path: `${LEAGUE}/team` }],
    },
    {
      id: 'members',
      testId: 'league-menu-teams',
      label: () => displayString('page.leagues.menuMembers'),
      to: (params) => buildLeagueTeamsPath(code(params)),
      under: [{ path: `${LEAGUE}/teams` }],
    },
  ],
  records: [
    {
      under: 'members',
      page: { path: `${LEAGUE}/teams/:teamId` },
      label: displayString('page.leagues.menuMembers'),
      wayBack: (params) => ({ label: displayString('page.leagues.menuMembers'), to: buildLeagueTeamsPath(code(params)) }),
      views: [],
    },
    recordWithRead({
      under: 'home',
      page: { path: `${LEAGUE}/contests/:contestId`, end: true },
      label: displayString('page.leagues.menuHome'),
      // A contest's list is Home while it runs and My team's past contests once it is final, so the way back reads the contest.
      read: contestRead,
      wayBack: (params, _facts, read) => {
        if (read.answer !== undefined) {
          const back = buildContestBreadcrumb(code(params), read.answer.contest);
          return { label: back.label, to: back.href };
        }
        // A contest that cannot be read still has a way out: Home, the league's one list of contests.
        return read.failed ? { label: displayString('page.leagues.menuHome'), to: buildLeaguePath(code(params)) } : null;
      },
      views: [],
    }),
    recordWithRead({
      under: 'home',
      page: { path: `${LEAGUE}/contests/:contestId/entries/:entryId` },
      label: displayString('page.appShell.navigationContest'),
      // An entry goes back to its contest, by the contest's name once the read the page also makes has answered.
      read: contestRead,
      wayBack: (params, _facts, read) => ({
        label: read.answer?.contest.name ?? displayString('page.appShell.navigationContest'),
        to: buildLeagueContestPath(code(params), routeParam(params, 'contestId')),
      }),
      views: [],
    }),
  ],
};

/** Commissioner tools, held at the end of the league's bar for those the API says manage the league. */
export function leagueEndLink(leagueCode: string, facts: LeagueFacts) {
  return facts.managesLeague
    ? { id: 'commissionerTools', label: displayString('page.leagues.commissionerToolsCommissionerTools'), testId: 'league-menu-commissioner-tools', to: buildLeagueAdminPath(leagueCode) }
    : undefined;
}
