/**
 * The league-neutral half of a best-of-series playoffs (#1496, #1545): the NBA's, NHL's, MLB's
 * and WNBA's are one shape that differs only in field names, so each league normalizes its games
 * and teams into the shapes here and shares everything else. Pure mappings, no I/O.
 *
 * The vendor has games, not events, so a league's playoffs are a scope of games: one season's
 * postseason (`nba-2025-postseason`), the scope id being the event's externalId. A series is one
 * match of the bracket, and the GAME writer counts its games' winners, so every postseason game
 * of the season is handed over on each sync.
 *
 * A league whose feed sends a play-in (#2369) sends its games apart from the series: single games
 * the vendor places by their season type alone, so each is sent with that code and placed in the
 * slot its league's mapping names (the PLAY_IN slot), never grouped into a series.
 *
 * Team ids are the provider's own (`participantFeedId`, #2040): a mapping is kept per sport
 * league and kind of participant.
 */

import { ProviderEventIdKind, type Sport } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderScheduledGame, ProviderTeamConference, SportEvent } from '../../core/provider-interface';
import { CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted } from './competition-status';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { participantFeedId } from './participant-feed-id';
import { ProviderSeasonType, providerSlotCode } from './provider-slot-codes';

/** One league's playoffs, as the shared mapping needs it. */
export interface PlayoffsLeague {
  /** The vendor's path segment and the scope and team id prefix: `nba`. */
  key: string;
  sport: Sport;
  /** The event's name: "NBA Playoffs". */
  eventName: string;
  /**
   * Each round, first to final (#1497): its event name, how many games each of its series is played
   * over, and how many series it has. The playoffs end when a side wins the final's one series.
   */
  rounds: ReadonlyArray<{ name: string; seriesLength: number; seriesCount: number }>;
  /**
   * The years from the season's number to its playoffs: 1 where a season is numbered by the year
   * it starts and its playoffs fall in the next (the NBA's 2025 season, playoffs in 2026), 0
   * where they fall in the same year (MLB's, the WNBA's).
   */
  playoffYearOffset: 0 | 1;
}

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
  home: PlayoffTeam;
  away: PlayoffTeam;
  state: CompetitionStatusState;
  /** Null until the vendor has one. */
  homeScore: number | null;
  awayScore: number | null;
}

/** A season's postseason games: its series' games, and its play-in's where the league's feed sends one. */
export interface PostseasonGames {
  series: readonly PlayoffGame[];
  playIn: readonly PlayoffGame[];
}

/** The code a play-in game is placed by: its season type alone, as the vendor places it (#2369). */
const PLAY_IN_CODE = providerSlotCode(ProviderSeasonType.PLAY_IN);

export function playoffsScopeId(league: PlayoffsLeague, season: number): string {
  return `${league.key}-${String(season)}-postseason`;
}

/** The season an event id names the league's playoffs of, or null when it names none. */
export function parsePlayoffsScope(league: PlayoffsLeague, eventId: string): number | null {
  const match = new RegExp(`^${league.key}-(\\d{4})-postseason$`).exec(eventId);
  return match ? Number(match[1]) : null;
}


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
    .sort((left, right) => left[0].start - right[0].start || pairOf(left[0]).localeCompare(pairOf(right[0])))
    // Sorted by start above: the series' games numbered in the order they are played.
    .map((seriesGames) => ({ games: seriesGames.map((game, index) => ({ game, gameNumber: index + 1 })) }));
}

/**
 * Each series as one game of the slate (ADR 0011, #1728), at its Game 1 start, with each of its
 * games by number, Game 1's home team at home. The bracket it lands in is the Season's seats
 * (#2182): the slate finds a series' match by its two teams, never by the feed.
 */
export function toPlayoffSeriesGames(games: readonly PlayoffGame[]): ProviderScheduledGame[] {
  return seriesOf(games).map((series) => {
    const first = seriesGameOne(series);
    return {
      games: series.games.map(({ game, gameNumber }) => ({ providerGameId: String(game.id), gameNumber })),
      homeTeamExternalId: participantFeedId(first.home.id),
      awayTeamExternalId: participantFeedId(first.away.id),
      scheduledAt: new Date(first.start),
    };
  });
}

/** One season's playoffs as an event, from its games, which must be at least one. */
export function toPlayoffsEvent(league: PlayoffsLeague, season: number, { series: games, playIn }: PostseasonGames): SportEvent {
  const times = [...games, ...playIn].map((game) => game.start);
  return {
    externalId: playoffsScopeId(league, season),
    idKind: ProviderEventIdKind.EVENT,
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: league.sport,
    name: league.eventName,
    startDate: new Date(Math.min(...times)),
    endDate: new Date(Math.max(...times)),
    // The vendor names no round, so a series' play has no code, only its two teams: the events sync
    // places it in the slot of the bracket match they hold (#2182). The play-in's games are placed
    // by their code (#2369).
    providerSlots: [...playInSlots(playIn), ...seriesOf(games).map((series) => {
      const first = seriesGameOne(series);
      const times = series.games.map(({ game }) => game.start);
      return {
        code: null,
        startsAt: new Date(Math.min(...times)),
        endsAt: new Date(Math.max(...times)),
        teams: [participantFeedId(first.home.id), participantFeedId(first.away.id)],
      };
    })],
  };
}

/** The play-in's one place, with its games' first and last starts and their ids; none without a play-in game. */
function playInSlots(playIn: readonly PlayoffGame[]): SportEvent['providerSlots'] {
  if (playIn.length === 0) return [];
  const times = playIn.map((game) => game.start);
  return [{ code: PLAY_IN_CODE, startsAt: new Date(Math.min(...times)), endsAt: new Date(Math.max(...times)), gameIds: playIn.map((game) => String(game.id)) }];
}

/** Each play-in game as one single-game match of the slate, placed by its code (#2369). */
export function toPlayInGames(playIn: readonly PlayoffGame[]): ProviderScheduledGame[] {
  return playIn.map((game) => ({
    games: [{ providerGameId: String(game.id), gameNumber: 1 }],
    slotCode: PLAY_IN_CODE,
    homeTeamExternalId: participantFeedId(game.home.id),
    awayTeamExternalId: participantFeedId(game.away.id),
    scheduledAt: new Date(game.start),
  }));
}

/**
 * Each season's playoffs its games cover, play-in or series, as one event each, earliest first: a
 * play-in is read before the vendor lists any series game.
 */
export function toPlayoffsEvents(league: PlayoffsLeague, { series, playIn }: PostseasonGames): SportEvent[] {
  const seasons = new Set([...playIn, ...series].map((game) => game.season));
  return [...seasons]
    .map((season) => toPlayoffsEvent(league, season, { series: series.filter((game) => game.season === season), playIn: playIn.filter((game) => game.season === season) }))
    .sort((left, right) => left.startDate.getTime() - right.startDate.getTime());
}

export function toPlayoffsTeamParticipant(league: PlayoffsLeague, team: PlayoffTeam): ProviderParticipant {
  return {
    externalId: participantFeedId(team.id),
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport: league.sport,
    name: team.name,
    ...(team.abbreviation === undefined ? {} : { abbreviation: team.abbreviation }),
    ...(team.conference === undefined ? {} : { conference: team.conference }),
    metadata: {},
  };
}

/** The teams playing the playoffs' games, each once, in the order they first appear. */
export function toPlayoffsFieldParticipants(league: PlayoffsLeague, games: readonly PlayoffGame[]): ProviderParticipant[] {
  const teams = new Map<number, PlayoffTeam>();
  for (const game of games) {
    teams.set(game.home.id, game.home);
    teams.set(game.away.id, game.away);
  }
  return [...teams.values()].map((team) => toPlayoffsTeamParticipant(league, team));
}

/**
 * Each game's teams, state, score and number in its match, for the GAME live-score category: a
 * series' game its number in the series, a play-in game 1 (#2369).
 */
export function toPlayoffsGameScoreUpdates({ series, playIn }: PostseasonGames): GameScoreUpdate[] {
  const numberOf = new Map([
    ...seriesOf(series).flatMap((each) => each.games.map(({ game, gameNumber }) => [game, gameNumber] as const)),
    ...playIn.map((game) => [game, 1] as const),
  ]);
  return [...playIn, ...series].flatMap((game) => {
    if (game.state === CompetitionStatusState.UNKNOWN) return [];
    const gameNumber = numberOf.get(game);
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
  });
}
