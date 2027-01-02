/**
 * The vendor's golf reads behind the adapter (#1496): a season's tournaments, one tournament with
 * its field and world rankings, its live rounds, and the tour's players. Its endpoints are its
 * league's row of the vendor's paths, handed in by the adapter (#2442); it names no league.
 */

import { SyncWriteSubject, type ProviderTimedStart, type Sport } from '@poolmaster/shared/domain';
import type { ProviderLiveScores, ProviderParticipant, ProviderSeasonEvents, SportEventDetail } from '../../core/provider-interface';
import type { FailedSyncRow, FeedRows } from '../../core/sync-write-diagnostics';
import { BALLDONTLIE_MAX_PER_PAGE, BalldontlieContractError, type BalldontlieClient, type BalldontlieQuery } from './balldontlie-client';
import {
  PgaCompetitorType,
  pgaPlayerListSchema,
  pgaTeeGroupListSchema,
  pgaPlayerSchema,
  pgaTournamentCompetitorSchema,
  pgaTournamentListSchema,
  pgaTournamentResultSchema,
  type PgaPlayerSummary,
  type PgaTournament,
} from './pga-contract';
import {
  isClassifiedTournament,
  isTournamentCancelled,
  isTournamentFinal,
  requireStrokePlay,
  playerOfCompetitor,
  toFieldParticipant,
  toGolfRoundUpdates,
  toFirstTeeTime,
  toSportEvent,
  toTourParticipant,
} from './pga-mapping';
import { participantFeedId } from './participant-feed-id';
import { vendorEventIdOf } from './vendor-event-id';
import { failedPlayerRow, fieldsOf, partlyRead, participantRows, readEachRow, unreadRow } from './vendor-row';

/** The endpoints a tour is read from. */
export interface TourLeaguePaths {
  readonly tournaments: string;
  readonly competitors: string;
  readonly results: string;
  readonly teeTimes: string;
  readonly players: string;
}

/**
 * The vendor serves `format_type` only when `include_format=true` is sent, and the tournament
 * schema requires it, so every tournament read adds the flag here.
 */
function withFormat(query: BalldontlieQuery): BalldontlieQuery {
  return { ...query, include_format: true };
}

/** The player a result row's competitor nests, as the vendor sent it. */
function playerNestedIn(competitor: unknown): unknown {
  const { player } = fieldsOf(competitor);
  return player;
}

export class PgaReader {
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport, private readonly paths: TourLeaguePaths) {}

  /**
   * One season's PGA TOUR tournaments. A tournament whose lifecycle the vendor marks `unknown` is
   * left out: it cannot be shown with an honest status. One that could not be read is a failed row
   * beside the rest (#4602).
   */
  async seasonEvents(season: number): Promise<ProviderSeasonEvents> {
    const listed = await this.client.getAllRows(this.paths.tournaments, withFormat({ season }), pgaTournamentListSchema.shape.data.element);
    const { rows, unread } = partlyRead(readEachRow(
      { rows: listed.rows.filter(isClassifiedTournament), unread: listed.unread },
      (tournament) => toSportEvent(tournament, this.sport, this.paths.tournaments),
    ), this.paths.tournaments);
    return { rows, failedRows: unread.map((row) => failedPlayerRow(SyncWriteSubject.SPORT_EVENT, row, (raw) => raw)), unreadGames: [] };
  }

  /**
   * The first round-one tee time of each tournament the codes name (#2781), one read of its round
   * one's tee groups each; a code that is not the vendor's, or a tournament with no tee time yet,
   * gives none.
   */
  async firstTeeTimes(codes: readonly string[]): Promise<ProviderTimedStart[]> {
    const ids = [...new Set(codes.flatMap((code) => {
      const id = vendorEventIdOf(code);
      return id === null ? [] : [id];
    }))];
    const starts: ProviderTimedStart[] = [];
    for (const tournamentId of ids) {
      const groups = await this.client.getAllPages(this.paths.teeTimes, { tournament_id: tournamentId, round_number: 1 }, pgaTeeGroupListSchema);
      const start = toFirstTeeTime(tournamentId, groups);
      if (start !== null) starts.push(start);
    }
    return starts;
  }

  /**
   * A tournament with its field and each golfer's world ranking, each golfer read on their own
   * (#4494): one whose competitor or ranking cannot be read is a failed row beside the field. Null
   * when the vendor has no such tournament.
   * Don't use for: every golfer of the tour. Use `players`.
   */
  async tournamentDetails(eventId: string): Promise<SportEventDetail | null> {
    const tournament = await this.findTournament(eventId);
    if (!tournament) {
      return null;
    }
    const competitors = await this.client.getAllRows(
      this.paths.competitors,
      { tournament_id: tournament.id, 'competitor_types[]': [PgaCompetitorType.PLAYER] },
      pgaTournamentCompetitorSchema,
    );
    const golfers = readEachRow(
      { rows: competitors.rows.filter((competitor) => competitor.type === PgaCompetitorType.PLAYER), unread: competitors.unread },
      (competitor) => playerOfCompetitor(competitor, this.paths.competitors),
    );
    const rankings = await this.readWorldRankings(golfers.rows.map((golfer) => golfer.id));
    const failed = (issues: readonly string[], golfer: PgaPlayerSummary): FailedSyncRow => ({ ...unreadRow(SyncWriteSubject.SPORT_EVENT_PARTICIPANT, issues), externalId: String(golfer.id), name: golfer.display_name });
    return {
      ...toSportEvent(tournament, this.sport, this.paths.tournaments),
      participants: golfers.rows.filter((golfer) => !rankings.unread.has(golfer.id)).map((golfer) => toFieldParticipant(golfer, rankings.owgrOf.get(golfer.id), this.sport)),
      unreadGames: [],
      failedRows: [
        ...golfers.unread.map((unread) => failedPlayerRow(SyncWriteSubject.SPORT_EVENT_PARTICIPANT, unread, ({ player }) => player)),
        ...golfers.rows.flatMap((golfer) => {
          const issues = rankings.unread.get(golfer.id);
          return issues === undefined ? [] : [failed(issues, golfer)];
        }),
      ],
    };
  }

  /**
   * Every started round of every golfer in a stroke-play tournament, each golfer read on their own
   * (#4494): one whose result cannot be read is a failed row beside the rounds.
   */
  async tournamentScores(eventId: string): Promise<ProviderLiveScores> {
    const tournament = await this.findTournament(eventId);
    if (!tournament) {
      throw new Error(`BALLDONTLIE has no PGA TOUR tournament ${eventId}.`);
    }
    requireStrokePlay(tournament);
    const results = readEachRow(
      await this.client.getAllRows(this.paths.results, { tournament_id: tournament.id }, pgaTournamentResultSchema),
      (result) => ({ rounds: toGolfRoundUpdates(tournament, result, this.paths.results), golfer: playerOfCompetitor(result.competitor, this.paths.results) }),
    );
    return {
      category: 'GOLF',
      externalEventId: eventId,
      rounds: results.rows.flatMap(({ rounds }) => rounds),
      final: isTournamentFinal(tournament),
      cancelled: isTournamentCancelled(tournament),
      notStartedExternalIds: results.rows.filter(({ rounds }) => rounds.length === 0).map(({ golfer }) => participantFeedId(golfer.id)),
      failedRows: results.unread.map((unread) => failedPlayerRow(SyncWriteSubject.SPORT_EVENT_PARTICIPANT_STANDING, unread, ({ competitor }) => playerNestedIn(competitor))),
    };
  }

  /**
   * Every active golfer the vendor lists for the tour, to add and match the league's participants.
   * Don't use for: who is in a tournament. Use `tournamentDetails`.
   */
  async players(): Promise<FeedRows<ProviderParticipant>> {
    return participantRows(await this.client.getAllRows(this.paths.players, { active: true }, pgaPlayerListSchema.shape.data.element), this.paths.players, (player) => toTourParticipant(player, this.sport));
  }

  /** One page of tournaments, for a tournament read by its id. */
  private readTournamentPage(query: BalldontlieQuery) {
    return this.client.get(this.paths.tournaments, withFormat(query), pgaTournamentListSchema);
  }

  private async findTournament(eventId: string): Promise<PgaTournament | null> {
    const tournamentId = vendorEventIdOf(eventId);
    if (tournamentId === null) return null;
    const page = await this.readTournamentPage({ 'tournament_ids[]': [tournamentId] });
    return page.data.find((tournament) => tournament.id === tournamentId) ?? null;
  }

  /**
   * Each player's world ranking, read a page of ids at a time, and what was wrong with each player
   * whose row could not be read. A row that names no player fails the read: whose ranking is
   * missing is not known.
   */
  private async readWorldRankings(playerIds: readonly number[]): Promise<{ owgrOf: ReadonlyMap<number, number | null>; unread: ReadonlyMap<number, readonly string[]> }> {
    const owgrOf = new Map<number, number | null>();
    const unread = new Map<number, readonly string[]>();
    for (let start = 0; start < playerIds.length; start += BALLDONTLIE_MAX_PER_PAGE) {
      const players = await this.client.getAllRows(
        this.paths.players,
        { 'player_ids[]': playerIds.slice(start, start + BALLDONTLIE_MAX_PER_PAGE) },
        pgaPlayerSchema,
      );
      for (const player of players.rows) owgrOf.set(player.id, player.owgr ?? null);
      for (const { raw, issues } of players.unread) {
        const { id } = fieldsOf(raw);
        if (typeof id !== 'number') throw new BalldontlieContractError(this.paths.players, ['a player has no id', ...issues]);
        unread.set(id, issues);
      }
    }
    return { owgrOf, unread };
  }
}
