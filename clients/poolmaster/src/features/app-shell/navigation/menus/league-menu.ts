import { pastContestsSearch } from '@/features/leagues/league-routing';
import { getContestOptions } from '@/lib/api';
import { recordWithRead, routeParam, type Menu, type MenuItem, type Params } from './menu';

/*
 * The league's menu: what a member sees on every page of one league. Declared here once; the app
 * shell draws it, and no page passes items or renders navigation.
 *
 * A third level is declared only where a second level page has parts of its own, and never on a
 * member page without a UX review. This menu declares none.
 */

/** The contest in the address, as its own page reads it. */
const contestRead = (params: Params) => getContestOptions({ path: { contestId: routeParam(params, 'contestId') } });

// A year's pages open the year in the address, else the league's current one (the shell adds it
// once the API has given it), else Championships, which finds it.
const CHAMPIONSHIP_VIEWS: readonly MenuItem[] = [
  { page: 'championship', testId: 'championships-tab-championship', otherwise: 'leagueChampionships' },
  { page: 'trophyCase', testId: 'championships-tab-trophies', otherwise: 'leagueChampionships' },
  {
    page: 'pointsRace',
    testId: 'championships-tab-race',
    otherwise: 'leagueChampionships',
    alsoLitBy: ['cupPointsRace', 'pointsRaceOldLink', 'pointsRaceOldSquadLink'],
  },
  // A team's All time page sits with its year page, under Teams.
  { page: 'championshipTeams', testId: 'championships-tab-teams', otherwise: 'leagueChampionships', alsoLitBy: ['teamYear', 'teamAllTime'] },
  { page: 'allYears', testId: 'championships-tab-all-years' },
];

export const LEAGUE_MENU: Menu = {
  name: 'page.menus.league',
  entries: [
    // Home is the one list of current contests, so a contest's pages keep it lit.
    { page: 'leagueHome', testId: 'league-menu-home', alsoLitBy: ['contestLeaderboardLink'] },
    { page: 'leagueChampionships', testId: 'league-menu-championships', views: { label: 'page.menus.championshipViews', items: CHAMPIONSHIP_VIEWS } },
    { page: 'leagueMyTeam', testId: 'league-menu-my-team', alsoLitBy: ['leagueMyTeamEdit'] },
    { page: 'leagueTeams', testId: 'league-menu-teams' },
  ],
  records: [
    { pages: ['leagueTeam'], lights: 'leagueTeams', wayBack: () => ({ page: 'leagueTeams' }) },
    // One team's points in a cup goes back to that cup's Points race.
    { pages: ['cupSquadPoints'], lights: 'leagueChampionships', wayBack: () => ({ page: 'cupPointsRace' }) },
    recordWithRead({
      pages: ['contest'],
      lights: 'leagueHome',
      // A contest's list is Home while it runs and My team's past contests, at its championship
      // year, once it is final. Either way the contest is in focus, so its row is scrolled to.
      read: contestRead,
      wayBack: (_params, read) => {
        if (read.answer === undefined) {
          // A contest that cannot be read still has a way out: Home, the league's one list of contests.
          return read.failed ? { page: 'leagueHome' } : null;
        }
        const { contest } = read.answer;
        // Which list holds the contest is the API's answer (`historyYear`, #4386): null while it is among the league's running contests.
        if (contest.historyYear === null) return { page: 'leagueHome', search: new URLSearchParams({ focus: contest.id }).toString() };
        // Past contests are listed by championship year, however late the contest went final.
        return { page: 'leagueMyTeam', search: pastContestsSearch({ focusContestId: contest.id, year: contest.historyYear }) };
      },
      name: (answer) => answer.contest.name,
    }),
    recordWithRead({
      pages: ['contestEntry'],
      lights: 'leagueHome',
      // An entry goes back to its contest, by the contest's name once the read the page also makes has answered.
      read: contestRead,
      wayBack: (_params, read) => ({ page: 'contest', ...(read.answer === undefined ? {} : { name: read.answer.contest.name }) }),
      name: (answer) => answer.contest.name,
    }),
  ],
  // Commissioner tools, for those the API says manage the league.
  endLink: { opens: 'leagueSettings', name: 'page.menus.tools', testId: 'league-menu-commissioner-tools' },
};
