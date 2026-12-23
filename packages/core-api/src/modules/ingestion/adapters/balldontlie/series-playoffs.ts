/**
 * The league-neutral half of a best-of-series playoffs (#1496, #1545): the NBA's, NHL's, MLB's
 * and WNBA's are one shape that differs only in field names, so each league normalizes its games
 * and teams into the shapes here and shares everything else. Pure mappings, no I/O.
 *
 * The vendor has games, not events, so a league's playoffs are its Season's slate of postseason
 * games, named by the Season's provider id (`SEASON_SLATE`, #2182): no id is built for them, and
 * the event is found by its Season slots. A series is one match of the bracket, and the GAME
 * writer counts its games' winners, so every postseason game of the season is handed over on each
 * sync.
 *
 * A league whose feed sends a play-in (#2369) sends its games apart from the series: single games
 * the vendor places by their season type alone, so each is sent with that code and placed in the
 * slot its league's mapping names (the PLAY_IN slot), never grouped into a series.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040): a mapping is kept per sport
 * league and kind of participant.
 */

import { earliestStart, latestStart, ProviderEventIdKind, ProviderSeasonType, seasonPlace, type Sport, StartPrecision, type StartWithPrecision, ProviderCode, itemAt } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderScheduledGame, ProviderTeamConference, SportEvent } from '../../core/provider-interface';
import { CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted } from './competition-status';
import { participantFeedId, teamsNamedBy } from './participant-feed-id';

/** A team as a league's normalizer reads it. */
export interface PlayoffTeam {
  id: number;
  name: string;
  /** The team's abbreviation as the feed sends it, stored on the participant (#2025). */
  abbreviation?: string;
  /** The team's conference and division as the feed codes them (#2052). */
  conference?: ProviderTeamConference;
}

/** A postseason game as a league's normalizer reads it. */
export interface PlayoffGame {
  id: number;
  season: number;
  /** Whether the vendor marks it a playoff game; the reader keeps only those. */
  postseason: boolean;
  /** When it starts, in epoch milliseconds. */
  start: number;
  /** Whether the feed sent `start` as a day only or a time of day (#3068). */
  startPrecision: StartPrecision;
  home: PlayoffTeam;
  away: PlayoffTeam;
  state: CompetitionStatusState;
  /** Null until the vendor has one. */
  homeScore: number | null;
  awayScore: number | null;
}

/**
 * A postseason game the league lists before either of its teams is known (#3252), such as a final
 * scheduled ahead of its semifinals: its id, start and state, and no teams.
 */
export type TeamlessPlayoffGame = Omit<PlayoffGame, 'home' | 'away'> & { home: null; away: null };

/** A game as a league's normalizer reads it: with both its teams, or listed before either is known. */
export type ListedPlayoffGame = PlayoffGame | TeamlessPlayoffGame;

/** A normalized game, with both its teams or with none (#3252). */
export function listedPlayoffGame(game: Omit<PlayoffGame, 'home' | 'away'>, teams: { home: PlayoffTeam; away: PlayoffTeam } | null): ListedPlayoffGame {
  return teams === null ? { ...game, home: null, away: null } : { ...game, ...teams };
}

/** Whether a listed game names its two teams. */
export function hasTeams(game: ListedPlayoffGame): game is PlayoffGame {
  return game.home !== null;
}

/**
 * A season's postseason games: its series' games, and its play-in's where the league's feed sends
 * one, each with both teams; and those of each listed before their teams are known (#3252), which
 * make no series and give only their kickoff.
 */
export interface PostseasonGames {
  series: readonly PlayoffGame[];
  playIn: readonly PlayoffGame[];
  teamless: { series: readonly TeamlessPlayoffGame[]; playIn: readonly TeamlessPlayoffGame[] };
}

/** The place a play-in game is in: its season type alone, as the vendor places it (#2369). */
const PLAY_IN_PLACE = seasonPlace(ProviderSeasonType.PLAY_IN);
/** A series game's place: the postseason, with no round, since the vendor names none (#3214). */
const SERIES_PLACE = seasonPlace(ProviderSeasonType.POSTSEASON);

/** A game's two teams as one key, whichever is at home: two teams meet in one series a postseason. */
function pairOf(game: PlayoffGame): string {
  return [game.home.id, game.away.id].sort((left, right) => left - right).join('|');
}

/** One game of a series, with its number in it: 1 for the first played. */
export interface PlayoffSeriesGame {
  game: PlayoffGame;
  gameNumber: number;
}

/** One series: its games, numbered in the order they start (#2007). */
export interface PlayoffSeries {
  games: PlayoffSeriesGame[];
}

/** A series' Game 1: the game numbered 1, which every series has. */
function seriesGameOne(series: Pick<PlayoffSeries, 'games'>): PlayoffGame {
  const first = series.games.find((each) => each.gameNumber === 1);
  if (first === undefined) throw new Error('A series has no Game 1.');
  return first.game;
}

/**
 * Every series the games make, earliest first: two teams meet in one series a postseason, so a
 * series is the games between the same two teams. The vendor names no round, and none is worked
 * out here: the events sync places a series by the bracket match its two teams hold (#2182).
 */
function seriesOf(games: readonly PlayoffGame[]): PlayoffSeries[] {
  const byPair = new Map<string, PlayoffGame[]>();
  for (const game of games) byPair.set(pairOf(game), [...(byPair.get(pairOf(game)) ?? []), game]);
  return [...byPair.values()]
    .map((seriesGames) => [...seriesGames].sort((left, right) => left.start - right.start || left.id - right.id))
    .sort((left, right) => {
      const leftFirst = itemAt(left, 0, 'series game');
      const rightFirst = itemAt(right, 0, 'series game');
      return leftFirst.start - rightFirst.start || pairOf(leftFirst).localeCompare(pairOf(rightFirst));
    })
    // Sorted by start above: the series' games numbered in the order they are played.
    .map((seriesGames) => ({ games: seriesGames.map((game, index) => ({ game, gameNumber: index + 1 })) }));
}

/** A game's start as the slate takes it, with its precision (#3068). */
function playoffGameStart(game: Pick<PlayoffGame, 'start' | 'startPrecision'>): StartWithPrecision {
  return { at: new Date(game.start), precision: game.startPrecision };
}

/**
 * Each series as one game of the slate (domain-model-concepts §1 *The sync owns events*, #1728), at its Game 1 start, with each of its
 * games by number, Game 1's home team at home. The bracket it lands in is the Season's seats
 * (#2182): the slate finds a series' match by its two teams, never by the feed.
 */
export function toPlayoffSeriesGames(games: readonly PlayoffGame[]): ProviderScheduledGame[] {
  return seriesOf(games).map((series) => {
    const first = seriesGameOne(series);
    return {
      // A later game carries its own start (#2773); Game 1's is the series' `scheduledAt`.
      games: series.games.map(({ game, gameNumber }) => ({ providerGameId: String(game.id), gameNumber, ...(gameNumber > 1 && { startsAt: playoffGameStart(game) }) })),
      // The feed's postseason mark, with no round: found by its two teams, never by a week its start falls in (#3214).
      slotPlace: SERIES_PLACE,
      teams: { homeExternalId: participantFeedId(first.home.id), awayExternalId: participantFeedId(first.away.id) },
      scheduledAt: playoffGameStart(first),
    };
  });
}

/**
 * One season's playoffs as its Season's slate, named by the Season's provider id, from its games,
 * which must be at least one.
 */
export function toPlayoffsEvent(sport: Sport, providerSeasonId: string, { series: games, playIn }: Pick<PostseasonGames, 'series' | 'playIn'>): SportEvent {
  const times = [...games, ...playIn].map((game) => game.start);
  return {
    externalId: providerSeasonId,
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    startDate: new Date(Math.min(...times)),
    // The vendor's playoff games carry their time of day.
    end: { at: new Date(Math.max(...times)), precision: StartPrecision.DATE_TIME },
    // The vendor names no round, so a series' play is the postseason with no round, and its two teams:
    // the events sync places it in the slot of the bracket match they hold (#2182), and never in a
    // regular-season week, even one the playoffs start in (#3214). The play-in's games are placed by
    // their season type (#2369).
    providerSlots: [...playInSlots(playIn), ...seriesOf(games).map((series) => {
      const first = seriesGameOne(series);
      const starts = series.games.map(({ game }) => playoffGameStart(game));
      const start = earliestStart(starts);
      const end = latestStart(starts);
      return {
        place: SERIES_PLACE,
        startsAt: start.at,
        startsAtPrecision: start.precision,
        endsAt: end.at,
        endsAtPrecision: end.precision,
        teams: [participantFeedId(first.home.id), participantFeedId(first.away.id)],
      };
    })],
    teams: teamsNamedBy([...games, ...playIn].flatMap((game) => [game.home.id, game.away.id])),
  };
}

/** The play-in's one place, with its games' first and last starts and their ids; none without a play-in game. */
function playInSlots(playIn: readonly PlayoffGame[]): SportEvent['providerSlots'] {
  if (playIn.length === 0) return [];
  const starts = playIn.map(playoffGameStart);
  const start = earliestStart(starts);
  const end = latestStart(starts);
  return [{ place: PLAY_IN_PLACE, startsAt: start.at, startsAtPrecision: start.precision, endsAt: end.at, endsAtPrecision: end.precision, gameIds: playIn.map((game) => String(game.id)) }];
}

/** Each play-in game as one single-game match of the slate, placed by its season type (#2369). */
export function toPlayInGames(playIn: readonly PlayoffGame[]): ProviderScheduledGame[] {
  return playIn.map((game) => ({
    games: [{ providerGameId: String(game.id), gameNumber: 1 }],
    slotPlace: PLAY_IN_PLACE,
    teams: { homeExternalId: participantFeedId(game.home.id), awayExternalId: participantFeedId(game.away.id) },
    scheduledAt: playoffGameStart(game),
  }));
}

/**
 * Each game listed before its teams are known (#3252) as a game of the slate with no teams, for its
 * kickoff alone: a play-in game placed by its season type, a series game marked the postseason with
 * no round, as a paired series game is (#3214). That mark maps no slot and is never placed by week, so
 * a series game gives a kickoff only where its start falls in a one-match round's date window and it
 * is that round's only teamless game; otherwise nothing until its teams arrive.
 */
export function toTeamlessGames({ series, playIn }: PostseasonGames['teamless']): ProviderScheduledGame[] {
  const teamless = (game: TeamlessPlayoffGame) => ({ games: [{ providerGameId: String(game.id), gameNumber: 1 }], teams: null, scheduledAt: playoffGameStart(game) });
  return [...playIn.map((game) => ({ ...teamless(game), slotPlace: PLAY_IN_PLACE })), ...series.map((game) => ({ ...teamless(game), slotPlace: SERIES_PLACE }))];
}

export function toPlayoffsTeamParticipant(sport: Sport, team: PlayoffTeam): ProviderParticipant {
  return {
    externalId: participantFeedId(team.id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: team.name,
    ...(team.abbreviation === undefined ? {} : { abbreviation: team.abbreviation }),
    ...(team.conference === undefined ? {} : { conference: team.conference }),
  };
}

/** The teams playing the playoffs' games, each once, in the order they first appear. */
export function toPlayoffsFieldParticipants(sport: Sport, games: readonly PlayoffGame[]): ProviderParticipant[] {
  const teams = new Map<number, PlayoffTeam>();
  for (const game of games) {
    teams.set(game.home.id, game.home);
    teams.set(game.away.id, game.away);
  }
  return [...teams.values()].map((team) => toPlayoffsTeamParticipant(sport, team));
}

/**
 * Each game's teams, state, score and number in its match, for the GAME live-score category: a
 * series' game its number in the series, a play-in game 1 (#2369).
 */
export function toPlayoffsGameScoreUpdates({ series, playIn }: Pick<PostseasonGames, 'series' | 'playIn'>): GameScoreUpdate[] {
  const numberOf = new Map([
    ...seriesOf(series).flatMap((each) => each.games.map(({ game, gameNumber }) => [game, gameNumber] as const)),
    ...playIn.map((game) => [game, 1] as const),
  ]);
  return [...playIn, ...series].flatMap((game) => gameScoreUpdates(game, numberOf.get(game)));
}

/** Each single game's teams, state and score, each Game 1 of its own match (a regular-season week's games, 26.4d). */
export function toSingleGameScoreUpdates(games: readonly PlayoffGame[]): GameScoreUpdate[] {
  return games.flatMap((game) => gameScoreUpdates(game, 1));
}

/** A game's score update, numbered in its match where it has a number; none for a game whose state the vendor calls unknown. */
function gameScoreUpdates(game: PlayoffGame, gameNumber: number | undefined): GameScoreUpdate[] {
  if (game.state === CompetitionStatusState.UNKNOWN) return [];
  const state = GAME_STATE_BY_STATUS[game.state];
  // A game not under way can show 0-0 at the vendor; it has no score yet.
  const started = hasStarted(state);
  return [{
    providerGameId: String(game.id),
    ...(gameNumber !== undefined && { gameNumber }),
    homeTeamExternalId: participantFeedId(game.home.id),
    awayTeamExternalId: participantFeedId(game.away.id),
    state,
    homeScore: started ? game.homeScore : null,
    awayScore: started ? game.awayScore : null,
  }];
}

/**
 * Each single game as a one-game match with no place (a regular-season week's games, 26.4d): the
 * slate places it in its week's slot by its start, and its home team is the home side.
 */
export function toSingleGames(games: readonly PlayoffGame[]): ProviderScheduledGame[] {
  return games.map((game) => ({
    games: [{ providerGameId: String(game.id), gameNumber: 1 }],
    teams: { homeExternalId: participantFeedId(game.home.id), awayExternalId: participantFeedId(game.away.id) },
    scheduledAt: playoffGameStart(game),
  }));
}
