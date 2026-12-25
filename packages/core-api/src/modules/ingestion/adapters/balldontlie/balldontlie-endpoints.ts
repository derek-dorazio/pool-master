/** One league's row: each of its endpoints the adapter reads, by what it serves. */
type BalldontliePaths = Readonly<Record<string, string>>;

/**
 * The vendor's endpoint paths, one table keyed by the provider league code (#2442): the vendor's
 * own words for where each league's data is, as the Provider's league rows name the league. Every
 * mapping, reader and endpoint schema reads its paths here; no other adapter file spells a path.
 * A row is only where to ask: which games are asked for, what they are and where they go come
 * from the model.
 */
export const BALLDONTLIE_PATHS = {
  // poolmaster-allow-league-name: the vendor's golf endpoints, under the provider league code
  pga: { tournaments: '/pga/v2/tournaments', competitors: '/pga/v2/tournament_competitors', results: '/pga/v2/tournament_results', teeTimes: '/pga/v2/tee_times', players: '/pga/v1/players' },
  // poolmaster-allow-league-name: the vendor's NFL endpoints, under the provider league code
  nfl: { games: '/nfl/v1/games', teams: '/nfl/v1/teams', standings: '/nfl/v1/standings', activePlayers: '/nfl/v1/players/active', stats: '/nfl/v1/stats' },
  // poolmaster-allow-league-name: the vendor's college football endpoints, under the provider league code
  ncaaf: { games: '/ncaaf/v1/games', teams: '/ncaaf/v1/teams', activePlayers: '/ncaaf/v1/players/active', stats: '/ncaaf/v1/player_stats', rankings: '/ncaaf/v1/rankings' },
  // poolmaster-allow-league-name: the vendor's men's college basketball endpoints, under the provider league code
  ncaab: { bracket: '/ncaab/v1/bracket', teams: '/ncaab/v1/teams', games: '/ncaab/v1/games', activePlayers: '/ncaab/v1/players/active', stats: '/ncaab/v1/player_stats' },
  // poolmaster-allow-league-name: the vendor's women's college basketball endpoints, under the provider league code
  ncaaw: { bracket: '/ncaaw/v1/bracket', teams: '/ncaaw/v1/teams', games: '/ncaaw/v1/games', activePlayers: '/ncaaw/v1/players/active', stats: '/ncaaw/v1/player_stats' },
  // poolmaster-allow-league-name: the vendor's NBA endpoints, under the provider league code
  nba: { games: '/nba/v1/games', teams: '/nba/v1/teams', activePlayers: '/nba/v1/players/active', stats: '/nba/v1/stats' },
  // poolmaster-allow-league-name: the vendor's WNBA endpoints, under the provider league code
  wnba: { games: '/wnba/v1/games', teams: '/wnba/v1/teams', standings: '/wnba/v1/standings', activePlayers: '/wnba/v1/players/active', stats: '/wnba/v1/player_stats' },
  // poolmaster-allow-league-name: the vendor's NHL endpoints, under the provider league code
  nhl: { games: '/nhl/v1/games', teams: '/nhl/v1/teams', players: '/nhl/v1/players', stats: '/nhl/v1/box_scores' },
  // poolmaster-allow-league-name: the vendor's MLB endpoints, under the provider league code
  mlb: { games: '/mlb/v1/games', teams: '/mlb/v1/teams', activePlayers: '/mlb/v1/players/active', stats: '/mlb/v1/stats' },
  // poolmaster-allow-league-name: the vendor's Premier League endpoints, under the provider league code
  epl: { games: '/epl/v2/matches', teams: '/epl/v2/teams', rosters: '/epl/v2/rosters', stats: '/epl/v2/player_match_stats' },
  // poolmaster-allow-league-name: the vendor's MLS endpoints, under the provider league code
  mls: { games: '/mls/v1/matches', teams: '/mls/v1/teams', rosters: '/mls/v1/rosters', stats: '/mls/v1/player_match_stats' },
  // poolmaster-allow-league-name: the vendor's World Cup endpoints, under the provider league code
  worldcup: { games: '/fifa/worldcup/v1/matches', teams: '/fifa/worldcup/v1/teams', rosters: '/fifa/worldcup/v1/rosters', standings: '/fifa/worldcup/v1/group_standings', stats: '/fifa/worldcup/v1/player_match_stats' },
  // poolmaster-allow-league-name: the vendor's Formula 1 endpoints, under the provider league code
  f1: { events: '/f1/v1/events', sessions: '/f1/v1/sessions', sessionResults: '/f1/v1/session_results', driverStandings: '/f1/v1/driver_standings', drivers: '/f1/v1/drivers' },
} as const satisfies Readonly<Record<string, BalldontliePaths>>;

/**
 * The vendor's league codes the adapter reads, as the Provider's league rows name them: the table's
 * keys. The adapter's readers are keyed by exactly these, so a code with paths and no reader, or a
 * reader with no paths, fails to compile (#2442).
 */
export type BalldontlieLeagueCode = keyof typeof BALLDONTLIE_PATHS;

/** Whether a Provider league row's code is one the adapter reads. */
export function isBalldontlieLeagueCode(code: string): code is BalldontlieLeagueCode {
  return Object.hasOwn(BALLDONTLIE_PATHS, code);
}
