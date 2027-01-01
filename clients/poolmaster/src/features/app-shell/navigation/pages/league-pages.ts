import type { FrameRow, PageRow } from './page-row';

/** Where every page of one league sits. */
const LEAGUE = '/league/:leagueCode';
const YEAR = `${LEAGUE}/championships/:year`;

/** The frames a league's pages are drawn in. */
export const LEAGUE_FRAMES = {
  // One championship year: its header and year picker, over the year's pages.
  championshipYear: { path: YEAR, guard: 'member' },
} as const satisfies Record<string, FrameRow>;

/** A league's pages, as its members see them. */
export const LEAGUE_PAGES = {
  leagueHome: { path: LEAGUE, guard: 'member', title: 'page.pageNames.leagueHome' },
  leagueMyTeam: {
    path: `${LEAGUE}/team`,
    guard: 'member',
    title: 'page.pageNames.leagueMyTeam',
    // The viewer's own squad is "My team" whatever it is called; with no squad in the league it reads "Yours".
    titleWhen: { fact: 'viewerHasNoSquad', title: 'page.pageNames.leagueMyTeamWithNoSquad' },
  },
  leagueMyTeamEdit: { path: `${LEAGUE}/team/edit`, guard: 'member', title: 'page.pageNames.leagueMyTeamEdit' },
  leagueTeams: { path: `${LEAGUE}/teams`, guard: 'member', title: 'page.pageNames.leagueTeams' },
  leagueTeam: { path: `${LEAGUE}/teams/:teamId`, guard: 'member', title: 'page.pageNames.leagueTeam' },
  allYears: { path: `${LEAGUE}/history`, guard: 'member', title: 'page.pageNames.allYears' },
  teamAllTime: { path: `${LEAGUE}/history/teams/:teamId`, guard: 'member', title: 'page.pageNames.teamAllTime' },
  // Championships with no year named, which opens the league's current year.
  leagueChampionships: { path: `${LEAGUE}/championships`, guard: 'member', title: 'page.pageNames.leagueChampionships' },
  championship: { path: YEAR, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.championship' },
  trophyCase: { path: `${YEAR}/trophies`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.trophyCase' },
  // The year's Teams view, which opens the viewer's own team.
  championshipTeams: { path: `${YEAR}/teams`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.championshipTeams' },
  teamYear: { path: `${YEAR}/teams/:teamId`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.teamYear' },
  // The Points race, which opens the year's first cup on show.
  pointsRace: { path: `${YEAR}/race`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.pointsRace' },
  cupPointsRace: { path: `${YEAR}/race/cups/:cupId`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.pointsRace' },
  cupSquadPoints: { path: `${YEAR}/race/cups/:cupId/squads/:squadId`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.cupSquadPoints' },
  // Links from before cups had ids of their own named the sports league; their page moves them on.
  pointsRaceOldLink: { path: `${YEAR}/race/:sportLeagueId`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.pointsRace' },
  pointsRaceOldSquadLink: { path: `${YEAR}/race/:sportLeagueId/squads/:squadId`, guard: 'member', frame: 'championshipYear', title: 'page.pageNames.pointsRace' },
  contest: { path: `${LEAGUE}/contests/:contestId`, guard: 'member', title: 'page.pageNames.contest' },
  // The leaderboard's old address; its page moves the link on to the contest.
  contestLeaderboardLink: { path: `${LEAGUE}/contests/:contestId/leaderboard`, guard: 'member', title: 'page.pageNames.contest' },
  contestEntry: { path: `${LEAGUE}/contests/:contestId/entries/:entryId`, guard: 'member', title: 'page.pageNames.contestEntry' },
} as const satisfies Record<string, PageRow>;
