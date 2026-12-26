/**
 * The vendor's golf reads behind the adapter (#1496): a season's tournaments, one tournament with
 * its field and world rankings, its live rounds, and the tour's players. Its endpoints are its
 * league's row of the vendor's paths, handed in by the adapter (#2442); it names no league.
 */

import type { ProviderTimedStart, Sport } from '@poolmaster/shared/domain';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import type { ProviderParticipant, SportEvent, SportEventDetail } from '../../core/provider-interface';
import { BALLDONTLIE_MAX_PER_PAGE, type BalldontlieClient, type BalldontlieQuery } from './balldontlie-client';
import {
  PgaCompetitorType,
  pgaPlayerListSchema,
  pgaTeeGroupListSchema,
  pgaTournamentCompetitorListSchema,
  pgaTournamentListSchema,
  pgaTournamentResultListSchema,
  type PgaTournament,
} from './pga-contract';
import {
  fieldPlayerIds,
  isClassifiedTournament,
  isTournamentCancelled,
  isTournamentFinal,
  requireStrokePlay,
  toFieldParticipants,
  toGolfRoundUpdates,
  toFirstTeeTime,
  toSportEvent,
  toTourParticipant,
} from './pga-mapping';
import { vendorEventIdOf } from './vendor-event-id';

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

export class PgaReader {
  constructor(private readonly client: BalldontlieClient, private readonly sport: Sport, private readonly paths: TourLeaguePaths) {}

  /**
   * One season's PGA TOUR tournaments. A tournament whose lifecycle the vendor marks `unknown` is
   * left out: it cannot be shown with an honest status.
   */
  async seasonEvents(season: number): Promise<SportEvent[]> {
    const tournaments = await this.client.getAllPages(this.paths.tournaments, withFormat({ season }), pgaTournamentListSchema);
    return tournaments.filter(isClassifiedTournament).map((tournament) => toSportEvent(tournament, this.sport, this.paths.tournaments));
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
   * A tournament with its field and each golfer's world ranking; null when the vendor has no such
   * tournament.
   * Don't use for: every golfer of the tour. Use `players`.
   */
  async tournamentDetails(eventId: string): Promise<SportEventDetail | null> {
    const tournament = await this.findTournament(eventId);
    if (!tournament) {
      return null;
    }
    const competitors = await this.client.getAllPages(
      this.paths.competitors,
      { tournament_id: tournament.id, 'competitor_types[]': [PgaCompetitorType.PLAYER] },
      pgaTournamentCompetitorListSchema,
    );
    const rankings = await this.readWorldRankings(fieldPlayerIds(competitors, this.paths.competitors));
    const participants = toFieldParticipants(competitors, rankings, this.sport, this.paths.competitors);
    return { ...toSportEvent(tournament, this.sport, this.paths.tournaments), participants };
  }

  /** Every started round of every golfer in a stroke-play tournament. */
  async tournamentScores(eventId: string): Promise<LiveScoreResult> {
    const tournament = await this.findTournament(eventId);
    if (!tournament) {
      throw new Error(`BALLDONTLIE has no PGA TOUR tournament ${eventId}.`);
    }
    requireStrokePlay(tournament);
    const results = await this.client.getAllPages(
      this.paths.results,
      { tournament_id: tournament.id },
      pgaTournamentResultListSchema,
    );
    return { category: 'GOLF', externalEventId: eventId, rounds: toGolfRoundUpdates(tournament, results, this.paths.results), final: isTournamentFinal(tournament), cancelled: isTournamentCancelled(tournament) };
  }

  /**
   * Every active golfer the vendor lists for the tour, to add and match the league's participants.
   * Don't use for: who is in a tournament. Use `tournamentDetails`.
   */
  async players(): Promise<ProviderParticipant[]> {
    const players = await this.client.getAllPages(
      this.paths.players,
      { active: true },
      pgaPlayerListSchema,
    );
    return players.map((player) => toTourParticipant(player, this.sport));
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

  /** Each player's world ranking, read a page of ids at a time. */
  private async readWorldRankings(playerIds: readonly number[]): Promise<Map<number, number | null>> {
    const rankings = new Map<number, number | null>();
    for (let start = 0; start < playerIds.length; start += BALLDONTLIE_MAX_PER_PAGE) {
      const players = await this.client.getAllPages(
        this.paths.players,
        { 'player_ids[]': playerIds.slice(start, start + BALLDONTLIE_MAX_PER_PAGE) },
        pgaPlayerListSchema,
      );
      for (const player of players) {
        rankings.set(player.id, player.owgr ?? null);
      }
    }
    return rankings;
  }
}
