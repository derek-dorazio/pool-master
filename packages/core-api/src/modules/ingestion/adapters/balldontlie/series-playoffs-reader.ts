/**
 * The reads of a best-of-series playoffs (#1496), shared by every league whose playoffs are
 * series: each season's postseason as an event, its teams, every team of the league, and the
 * postseason's game scores. A league supplies its reads, already normalized; this does the
 * rest through `series-playoffs.ts`.
 *
 * A postseason's scores are every one of its games on each sync, never only the latest: the GAME
 * writer counts a series' wins from the games it is handed (#1545).
 */

import { ProviderSeasonType, type ProviderDateSpan, type Sport } from '@poolmaster/shared/domain';
import type { BalldontlieQuery, UnreadVendorRow, VendorRows } from './balldontlie-client';
import { CompetitionStatusState } from './competition-status';
import { participantFeedId } from './participant-feed-id';
import { dateSpanQuery, joinedRows, seasonTypeReads, startsInSpan, type DateSpanRequest, type SeasonTypeRequest } from './provider-slot-places';
import type { ProviderLiveScores, ProviderParticipant, ProviderRegularSeasonGame, ProviderPlayoffSeed, ProviderRosterPlayer, SportEventDetail, ProviderSeasonEvents } from '../../core/provider-interface';
import type { FeedRows } from '../../core/sync-write-diagnostics';
import {
  toPlayoffsEvent,
  toPlayoffsFieldParticipants,
  toPlayoffsGameScoreUpdates,
  toPlayoffSeriesGames,
  toPlayoffsTeamParticipant,
  toPlayInGames,
  toSingleGames,
  toSingleGameScoreUpdates,
  toTeamlessGames,
  hasTeams,
  type ListedPlayoffGame,
  type PlayoffGame,
  type TeamlessPlayoffGame,
  type PostseasonGames,
  type PlayoffTeam,
} from './series-playoffs';
import { everyRow, fieldsOf, partlyRead, participantRows, unreadGame } from './vendor-row';
import { weekEventDetail } from './week-event-detail';

/** A league's own reads, normalized. */
/**
 * The endpoints a series league's source reads, as the adapter hands it its league's row of the
 * vendor's paths: the source names no league code of its own (#2442).
 */
export interface SeriesLeaguePaths {
  readonly games: string;
  readonly teams: string;
}

export interface PlayoffsSource {
  /**
   * How the league's games endpoint is asked for some season types' games (#2442); absent where it
   * takes no such filter, and every game of the season is read.
   */
  seasonTypeRequest?: SeasonTypeRequest;
  /** How the league's games endpoint is asked for some days' games (#2142). */
  dateRequest: DateSpanRequest;
  /**
   * A season's games as the league's games endpoint returns them for one read's season-type filter
   * (`filter`, empty for none). The reader keeps only the games marked as that season's postseason,
   * so an endpoint that ignores a filter cannot pass a regular season or another season off as the
   * playoffs; a play-in's games (#2369), read by their own season type, it keeps whatever the
   * vendor's postseason mark on them says. A game that could not be read is answered beside them.
   */
  games(season: number, filter: BalldontlieQuery): Promise<VendorRows<ListedPlayoffGame>>;
  /** Every team of the league. */
  teams(): Promise<VendorRows<PlayoffTeam>>;
  /**
   * Each team's playoff seed as the league's feed sends it for a season, by the team's feed id
   * (`participantFeedId`), for a league whose feed sends seeds (the WNBA's `playoff_seed`); a team it seeds nowhere is
   * left out, read only when a root admin loads the Season's seats (#2182). A league whose feed sends
   * none has no read here: a root admin keys its seats in. Seeds are never worked out from a rank or a record.
   */
  seeds?(season: number): Promise<ReadonlyMap<string, number>>;
  /**
   * The league's roster (#2777): every player with their team and position code, through the one
   * roster read (`roster-read.ts`), for a league whose feed lists its players. An active players
   * list takes no season and answers for the league's current Season, the only one the roster sync
   * reads; a season list (the NHL's) is asked for `season`. A league without it has no roster read.
   */
  roster?(season: number | undefined): Promise<FeedRows<ProviderRosterPlayer>>;
}

/** A league's playoffs as one event a season. */
export class PlayoffsReader {
  /** `sport` is the league's Provider league row's (#2442). */
  constructor(private readonly source: PlayoffsSource, private readonly sport: Sport) {}

  /**
   * The league's roster (#2777), where its source reads one; absent otherwise. A getter, not a method
   * like the reader's other reads: a source may have no roster read, and `seasonSlateReader` wires a
   * league's `roster` only where this is defined, so a league without one keeps answering no roster.
   */
  get roster(): ((season: number | undefined) => Promise<FeedRows<ProviderRosterPlayer>>) | undefined {
    return this.source.roster?.bind(this.source);
  }

  /**
   * One Season's playoffs as its slate, named by the Season's provider id (the events sync asks
   * for a Season by its id, #2003). A season whose postseason has no game scheduled yet lists nothing.
   */
  async seasonEvents(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[]): Promise<ProviderSeasonEvents> {
    const { rows: games, unread } = await this.postseasonGames(season, seasonTypes);
    const listsNone = games.series.length + games.playIn.length === 0;
    if (listsNone) everyRow({ rows: [], unread }, GAMES_LIST);
    return {
      rows: listsNone ? [] : [toPlayoffsEvent(this.sport, providerSeasonId, games)],
      failedRows: [],
      // The vendor names no round: a series' slot is found by the pair its match holds, so none is named here.
      unreadGames: unread.map((row) => ({ failedRow: unreadGame(row).failedRow, place: null })),
    };
  }

  /**
   * A season's playoffs with the teams in them, each series as one game of the slate; null when
   * the vendor has no postseason game yet, play-in or series: a play-in is read before the vendor
   * lists any series game, so its games place and score while it is played. Its bracket is the Season's seats, which a root admin
   * sets (#2182): the field carries no seed.
   */
  async eventDetails(providerSeasonId: string, season: number, seasonTypes: readonly ProviderSeasonType[]): Promise<SportEventDetail | null> {
    const { rows: games, unread } = await this.postseasonGames(season, seasonTypes);
    if (games.series.length + games.playIn.length === 0) {
      everyRow({ rows: [], unread }, GAMES_LIST);
      return null;
    }
    return {
      ...toPlayoffsEvent(this.sport, providerSeasonId, games),
      participants: toPlayoffsFieldParticipants(this.sport, [...games.playIn, ...games.series]),
      games: [...toPlayInGames(games.playIn), ...toPlayoffSeriesGames(games.series), ...toTeamlessGames(games.teamless)],
      failedRows: [],
      unreadGames: unread.map((row) => unreadGame(row)),
    };
  }

  /**
   * The season's playoff seeds as the league's feed sends them (#2182, 10h.2c.4), read only when a
   * root admin loads the Season's seats; none for a league whose feed sends none. A refusal by the
   * plan is thrown, so the admin sees it.
   */
  async playoffSeeds(season: number): Promise<ProviderPlayoffSeed[]> {
    if (this.source.seeds === undefined) return [];
    const seeds = await this.source.seeds(season);
    return [...seeds].map(([externalId, seed]) => ({ externalId, seed, groupValue: null }));
  }

  /**
   * A season's regular-season games starting in a span (#2142, 26.4), each with its id, start,
   * teams and whether it is completed (`regularSeasonRows`).
   */
  async regularSeasonGames(season: number, span: ProviderDateSpan): Promise<FeedRows<ProviderRegularSeasonGame>> {
    const { rows, unread } = partlyRead(await this.regularSeasonRows(season, span), GAMES_LIST);
    const games = rows.map((game) => ({
      providerGameId: String(game.id),
      startsAt: new Date(game.start),
      startsAtPrecision: game.startPrecision,
      completed: game.state === CompetitionStatusState.FINAL,
      teams: [participantFeedId(game.home.id), participantFeedId(game.away.id)] as const,
    }));
    return { rows: games, failedRows: unread.map((row) => unreadGame(row).failedRow) };
  }

  /**
   * A rating window's week event (26.4d): its weeks' regular-season games, each a one-game match
   * with no place, and their teams as its field; null for weeks with no game.
   */
  async weekDetails(providerSeasonId: string, season: number, weeks: readonly ProviderDateSpan[]): Promise<SportEventDetail | null> {
    const { rows: games, unread } = await this.weekRows(season, weeks);
    if (games.length === 0) everyRow({ rows: games, unread }, GAMES_LIST);
    return weekEventDetail({ providerSeasonId, sport: this.sport, participants: toPlayoffsFieldParticipants(this.sport, games), games: toSingleGames(games), unreadGames: unread.map((row) => unreadGame(row)) });
  }

  /** The scores of a rating window's week event's games (26.4d): every regular-season game of its weeks. */
  async weekScores(season: number, weeks: readonly ProviderDateSpan[]): Promise<ProviderLiveScores> {
    const { rows, unread } = await this.weekRows(season, weeks);
    return { category: 'GAME', games: toSingleGameScoreUpdates(rows), unreadGames: unread.map((row) => unreadGame(row)) };
  }

  /** The regular-season games of some weeks, one read a week. */
  private async weekRows(season: number, weeks: readonly ProviderDateSpan[]): Promise<VendorRows<PlayoffGame>> {
    return joinedRows(await Promise.all(weeks.map((week) => this.regularSeasonRows(season, week))));
  }

  /**
   * A season's regular-season games starting in a span: asked for by the regular season's season
   * type where the endpoint takes one, and kept only where the vendor marks it no postseason game
   * of that season.
   */
  private async regularSeasonRows(season: number, span: ProviderDateSpan): Promise<VendorRows<PlayoffGame>> {
    const days = dateSpanQuery(this.source.dateRequest, span);
    const reads = seasonTypeReads(this.source.seasonTypeRequest, [ProviderSeasonType.REGULAR_SEASON]);
    const games = joinedRows(await Promise.all(reads.map((read) => this.source.games(season, { ...read.query, ...days }))));
    // A game listed before its teams are known (#3252) is nobody's regular-season game yet.
    return {
      rows: games.rows.filter(hasTeams).filter((game) => !game.postseason && game.season === season && startsInSpan(game.start, span)),
      unread: games.unread.filter((row) => mayBeOf(row, season, false)),
    };
  }

  /** Every team of the league. */
  async teams(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.source.teams(), TEAMS_LIST, (team) => toPlayoffsTeamParticipant(this.sport, team));
  }

  /** Every game of a season's postseason, with its teams, state and score. */
  async liveScores(season: number, seasonTypes: readonly ProviderSeasonType[]): Promise<ProviderLiveScores> {
    const { rows, unread } = await this.postseasonGames(season, seasonTypes);
    return { category: 'GAME', games: toPlayoffsGameScoreUpdates(rows), unreadGames: unread.map((row) => unreadGame(row)) };
  }

  /**
   * The season's games of the season types the league's slot mappings name (#2442): those the
   * vendor marks as its postseason, whatever the query's filters did, and its play-in's games of
   * that season, from the read of the play-in's own season type, where the mappings name one.
   * A series league's reader keeps only its postseason's games: its events are its playoffs, placed
   * by their teams, so a regular-season game a REGULAR_SEASON mapping asked for is read and left out
   * here (the league's regular season is matched by calendar week, never by this read).
   */
  private async postseasonGames(season: number, seasonTypes: readonly ProviderSeasonType[]): Promise<{ rows: PostseasonGames; unread: UnreadVendorRow[] }> {
    const reads = await Promise.all(seasonTypeReads(this.source.seasonTypeRequest, seasonTypes)
      .map(async (read) => ({ seasonType: read.seasonType, games: await this.source.games(season, read.query) })));
    const ofSeason = (game: ListedPlayoffGame) => game.season === season;
    const isPlayIn = (read: { seasonType: ProviderSeasonType | null }) => read.seasonType === ProviderSeasonType.PLAY_IN;
    const series = reads.filter((read) => !isPlayIn(read)).flatMap((read) => read.games.rows).filter((game) => game.postseason && ofSeason(game));
    const playIn = reads.filter(isPlayIn).flatMap((read) => read.games.rows).filter(ofSeason);
    const teamless = (games: ListedPlayoffGame[]) => games.filter((game): game is TeamlessPlayoffGame => !hasTeams(game));
    return {
      rows: {
        series: series.filter(hasTeams),
        playIn: playIn.filter(hasTeams),
        teamless: { series: teamless(series), playIn: teamless(playIn) },
      },
      unread: reads.flatMap((read) => read.games.unread.filter((row) => mayBeOf(row, season, isPlayIn(read) ? null : true))),
    };
  }
}

/** What a refused list is called in its error: the reader is handed games, not their path. */
const GAMES_LIST = 'games';
const TEAMS_LIST = 'teams';

/**
 * Whether a game that could not be read may be one a read keeps: unless what it does say puts it in
 * another season, or on the other side of the vendor's postseason mark (`postseason`, null where
 * the read keeps a game whatever its mark).
 */
function mayBeOf({ raw }: UnreadVendorRow, season: number, postseason: boolean | null): boolean {
  const game = fieldsOf(raw);
  const isOther = (value: unknown, kept: unknown) => typeof value === typeof kept && value !== kept;
  return !isOther(game['season'], season) && !isOther(game['postseason'], postseason);
}
