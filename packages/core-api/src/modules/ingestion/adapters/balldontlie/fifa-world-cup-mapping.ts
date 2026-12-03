/**
 * Pure mappings from BALLDONTLIE's FIFA World Cup responses to the provider port's shapes
 * (#1496, 10h.3a). No I/O.
 *
 * PoolMaster's World Cup event is an edition's tournament competition: its group matchdays and its
 * knockout rounds. The vendor's edition is one provider event under its own season id (`2026`),
 * each match placed by `WORLD_CUP_MATCHES_ENDPOINT`'s row, so a knockout match places on the Season
 * slot its stage's place maps to. A group stage match has no place until its matchday is fed, and
 * places on no slot. The bracket is the Season's seats (10h.3a), never the feed's: the feed's
 * sources and teams are a check, by the game linking only to the match its two teams hold.
 *
 * A knockout match level after extra time is settled by a shoot-out, whose scores the vendor
 * gives apart from the match score (`home_score_penalties`); they go on the game for the writer
 * to name the winner by (#1532).
 *
 * The field is the edition's teams (the whole-field sweepstakes and the matchday pick'em read it),
 * from the vendor's teams list for the edition. Team ids are the provider's own
 * (`participantFeedId`, #2040), mapped per sport league.
 */

import { ProviderEventIdKind, type Sport } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted } from './competition-status';
import { WORLD_CUP_MATCHES_ENDPOINT, type FifaMatch, type FifaStanding, type FifaTeam } from './fifa-world-cup-contract';
import { BALLDONTLIE_PROVIDER_ID } from './pga-mapping';
import { participantFeedId } from './participant-feed-id';
import { feedPeriodScores } from './period-scores';
import { gamePlaceOf, slotPlaysOf } from './provider-slot-places';

/** A field the document leaves optional but without which a row cannot be used. */
function required<Value>(value: Value | null | undefined, path: string, row: string, field: string): Value {
  if (value === undefined || value === null) {
    throw new BalldontlieContractError(path, [`${row} has no ${field}`]);
  }
  return value;
}

const matchName = (match: FifaMatch) => `match ${match.id === undefined ? '(no id)' : String(match.id)}`;

/**
 * One slate of matches, which must be at least one, by the id it is given: an edition's, or a slot
 * event's read by its slots' codes (#2182), which keeps the id it was asked by. Only a coded match
 * places a slot. A slate names none of our events (#2442): its competitions do.
 */
export function toWorldCupGamesEvent(sport: Sport, externalId: string, matches: readonly FifaMatch[]): SportEvent {
  const times = matches.map((match) => Date.parse(required(match.datetime, WORLD_CUP_MATCHES_ENDPOINT.path, matchName(match), 'datetime')));
  return {
    externalId,
    // A slot game league's events are read by the Season's slot places (#2338): the id names its slate.
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport,
    startDate: new Date(Math.min(...times)),
    endDate: new Date(Math.max(...times)),
    providerSlots: slotPlaysOf(matches.flatMap((match, index) => {
      const place = gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match);
      return place === null ? [] : [{ place, start: times[index] }];
    })),
  };
}

/**
 * An edition's matches as its one event under the provider's own season id (#2182, 10h.3a); none
 * while no match has a place.
 */
export function toWorldCupSeasonEvents(sport: Sport, season: number, matches: readonly FifaMatch[]): SportEvent[] {
  const placed = matches.filter((match) => gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match) !== null);
  return placed.length === 0 ? [] : [toWorldCupGamesEvent(sport, String(season), placed)];
}

export function toWorldCupTeamParticipant(sport: Sport, team: FifaTeam, path: string): ProviderParticipant {
  const id = required(team.id, path, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerId: BALLDONTLIE_PROVIDER_ID,
    sport,
    name: required(team.name, path, `team ${String(id)}`, 'name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
    metadata: {},
  };
}

/**
 * Each match with both teams decided, with its state, its score and any shoot-out's, for the GAME
 * live-score category. A match whose state the vendor calls `unknown` is left out.
 */
export function toWorldCupGameScoreUpdates(matches: readonly FifaMatch[]): GameScoreUpdate[] {
  return matches.flatMap((match) => {
    if (match.status_state === CompetitionStatusState.UNKNOWN || !match.home_team || !match.away_team) return [];
    const state = GAME_STATE_BY_STATUS[match.status_state];
    // A final with no score is passed on as one, and skipped there.
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(match.id, WORLD_CUP_MATCHES_ENDPOINT.path, 'a match with both teams', 'id')),
      homeTeamExternalId: participantFeedId(required(match.home_team.id, WORLD_CUP_MATCHES_ENDPOINT.path, matchName(match), 'home team id')),
      awayTeamExternalId: participantFeedId(required(match.away_team.id, WORLD_CUP_MATCHES_ENDPOINT.path, matchName(match), 'away team id')),
      state,
      homeScore: started ? match.home_score ?? null : null,
      awayScore: started ? match.away_score ?? null : null,
      homeShootoutScore: started ? match.home_score_penalties ?? null : null,
      awayShootoutScore: started ? match.away_score_penalties ?? null : null,
      // The document names no period in play, so the halves are taken once the match is final;
      // extra time as one period, where the feed says the match had it (#2476).
      ...feedPeriodScores({
        state,
        regular: [
          { home: match.first_half_home_score, away: match.first_half_away_score },
          { home: match.second_half_home_score, away: match.second_half_away_score },
        ],
        overtime: match.has_extra_time === true ? [{ home: match.extra_time_home_score, away: match.extra_time_away_score }] : [],
      }),
    }];
  });
}

/**
 * Each placed match with both teams decided, with its place (#2341): the schedule sync puts it in
 * the event's round whose Season slot the place maps to, and links it to the match its two teams
 * hold there, so a match the seats do not pair is no match's game (10h.2d). Its slot says neutral
 * site (#2154), the hosts' included.
 */
export function toWorldCupScheduledGames(matches: readonly FifaMatch[]): ProviderScheduledGame[] {
  return matches.flatMap((match) => {
    const slotPlace = gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match);
    const home = match.home_team?.id;
    const away = match.away_team?.id;
    if (slotPlace === null || home === undefined || away === undefined) return [];
    return [{
      games: [{ providerGameId: String(required(match.id, WORLD_CUP_MATCHES_ENDPOINT.path, 'a match', 'id')), gameNumber: 1 }],
      slotPlace,
      homeTeamExternalId: participantFeedId(home),
      awayTeamExternalId: participantFeedId(away),
      scheduledAt: match.datetime ? new Date(match.datetime) : null,
    }];
  });
}

/**
 * Each team's place in its group from an edition's group standings (10h.3a), as its seed and the
 * feed's group value, read only when a root admin loads the Season's seats: the seed load reads
 * the group through its provider mapping row, and seats a team only where a seat of that group
 * holds that seed (a group's winner and runner-up). A third-placed team's seat takes its group each
 * Season, from FIFA's published bracket, so no place here fills it. The standings say where each
 * team stands now; the root admin loads them once the group stage is over.
 */
export function toWorldCupPlayoffSeeds(standings: readonly FifaStanding[], path: string): ProviderPlayoffSeed[] {
  return standings.map((standing) => {
    const team = required(standing.team?.id, path, 'a standing', 'team id');
    const row = `team ${String(team)}'s standing`;
    return {
      externalId: participantFeedId(team),
      seed: required(standing.position, path, row, 'position'),
      groupValue: required(standing.group?.name, path, row, 'group name'),
    };
  });
}
