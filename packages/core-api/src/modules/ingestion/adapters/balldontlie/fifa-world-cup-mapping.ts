/**
 * Pure mappings from BALLDONTLIE's FIFA World Cup responses to the provider port's shapes
 * (#1496, 10h.3a). No I/O.
 *
 * A World Cup Season plays two competitions (#2971): its group stage, one event a matchday, and its
 * knockout, one event. The vendor's edition is one provider slate under its own season id (`2026`),
 * each match placed by `WORLD_CUP_MATCHES_ENDPOINT`'s row, and the sync makes each competition's
 * events from the slots the slate's matches take (`eventGroupOf`). A knockout match places on the
 * Season slot its stage's place maps to. A group stage match is what the feed's stage states it is,
 * and names no matchday we can confirm: it is read by its kickoff in the Season's group matchday
 * windows, and the slate places it in the matchday whose window holds it (#2241).
 *
 * A knockout match level after extra time is settled by a shoot-out, whose scores the vendor
 * gives apart from the match score (`home_score_penalties`); they go on the game for the writer
 * to name the winner by (#1532).
 *
 * The field is the edition's teams (the whole-field sweepstakes and the matchday pick'em read it),
 * from the vendor's teams list for the edition. Team ids are the provider's own
 * (`participantFeedId`, #2040), mapped per sport league.
 */

import { latestStart, ProviderEventIdKind, type ProviderDateSpan, type ProviderSlotPlay, type Sport, StartPrecision, type StartWithPrecision, ProviderCode, itemAt } from '@poolmaster/shared/domain';
import type { GameScoreUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderPlayoffSeed, ProviderScheduledGame, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import { bothTeamsStated, CompetitionStatusState, GAME_STATE_BY_STATUS, hasStarted } from './competition-status';
import { WORLD_CUP_MATCHES_ENDPOINT, type FifaMatch, type FifaStanding, type FifaTeam } from './fifa-world-cup-contract';
import { participantFeedId, teamsNamedBy } from './participant-feed-id';
import { gamePlaceOf, gameStartOf, slotPlaysOf, startsInSpan } from './provider-slot-places';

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
  const starts = matches.map((match) => worldCupMatchStart(required(match.datetime, WORLD_CUP_MATCHES_ENDPOINT.path, matchName(match), 'datetime')));
  const times = starts.map((start) => start.at.getTime());
  return {
    externalId,
    // A slot game league's events are read by the Season's slot places (#2338): the id names its slate.
    idKind: ProviderEventIdKind.SEASON_SLATE,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    startDate: new Date(Math.min(...times)),
    end: latestStart(starts),
    providerSlots: [
      // A group match names no place (#2241): a play of its own, with its two teams and its id, which
      // the Season slot whose date window holds it takes, placing the event on its group matchday.
      // Its teams are always set; one without both would be no game to place.
      ...matches.flatMap((match, index) => (gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match) === null && match.home_team && match.away_team
        ? [unplacedPlayOf(match, new Date(itemAt(times, index, 'match start')))] : [])),
      ...slotPlaysOf(matches.flatMap((match, index) => {
        const place = gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match);
        return place === null ? [] : [{ place, start: itemAt(starts, index, 'match start') }];
      })),
    ].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime()),
    teams: teamsNamedBy(matches.flatMap((match) => [match.home_team?.id, match.away_team?.id])),
  };
}

/** A match's start: the feed sends every World Cup kick-off with its time. One function for its slot and its schedule. */
function worldCupMatchStart(datetime: string): StartWithPrecision {
  return { at: new Date(datetime), precision: StartPrecision.DATE_TIME };
}

/** A match with no place as a play: its kick-off, its two teams' feed ids and its id. */
function unplacedPlayOf(match: FifaMatch, startsAt: Date): ProviderSlotPlay {
  const path = WORLD_CUP_MATCHES_ENDPOINT.path;
  return {
    place: null,
    startsAt,
    startsAtPrecision: StartPrecision.DATE_TIME,
    endsAt: startsAt,
    endsAtPrecision: StartPrecision.DATE_TIME,
    teams: [
      participantFeedId(required(match.home_team?.id, path, matchName(match), 'home team id')),
      participantFeedId(required(match.away_team?.id, path, matchName(match), 'away team id')),
    ],
    gameIds: [String(required(match.id, path, matchName(match), 'id'))],
  };
}

/**
 * An edition's matches as its one event under the provider's own season id (#2182, 10h.3a): its
 * placed matches, and its group matches kicking off in the Season's group matchday windows
 * (`span`, #2241), whose dates the event spans though they place no slot. None while no match is
 * either; a Season with no window yet reads no group match.
 */
export function toWorldCupSeasonEvents(sport: Sport, season: number, matches: readonly FifaMatch[], span: ProviderDateSpan | null): SportEvent[] {
  const kept = matches.filter((match) => gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match) !== null || inWindows(match, span));
  return kept.length === 0 ? [] : [toWorldCupGamesEvent(sport, String(season), kept)];
}

/** Whether a match no place names kicks off in the Season's group matchday windows (#2241). */
function inWindows(match: FifaMatch, span: ProviderDateSpan | null): boolean {
  const start = gameStartOf(WORLD_CUP_MATCHES_ENDPOINT, match);
  return span !== null && start !== null && startsInSpan(start, span);
}

export function toWorldCupTeamParticipant(sport: Sport, team: FifaTeam, path: string): ProviderParticipant {
  const id = required(team.id, path, 'a team', 'id');
  return {
    externalId: participantFeedId(id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: required(team.name, path, `team ${String(id)}`, 'name'),
    ...(team.abbreviation ? { abbreviation: team.abbreviation } : {}),
  };
}

/**
 * Each match with both teams decided, with its state, its score and any shoot-out's, for the GAME
 * live-score category. A match whose state the vendor calls `unknown` is left out.
 */
export function toWorldCupGameScoreUpdates(matches: readonly FifaMatch[]): GameScoreUpdate[] {
  return matches.flatMap((match) => {
    const teams = bothTeamsStated(match.home_team?.id, match.away_team?.id);
    if (match.status_state === CompetitionStatusState.UNKNOWN || teams === null) return [];
    const state = GAME_STATE_BY_STATUS[match.status_state];
    // A final with no score is passed on as one, and skipped there.
    const started = hasStarted(state);
    return [{
      providerGameId: String(required(match.id, WORLD_CUP_MATCHES_ENDPOINT.path, 'a match with both teams', 'id')),
      homeTeamExternalId: participantFeedId(teams.home),
      awayTeamExternalId: participantFeedId(teams.away),
      state,
      homeScore: started ? match.home_score ?? null : null,
      awayScore: started ? match.away_score ?? null : null,
      homeShootoutScore: started ? match.home_score_penalties ?? null : null,
      awayShootoutScore: started ? match.away_score_penalties ?? null : null,
    }];
  });
}

/**
 * Each match read with both teams decided (#2341, #2241): a knockout match with its place, which
 * puts it in the event's round whose Season slot the place maps to, and a group match with none,
 * which the slate places in the matchday whose window holds its kickoff. Its slot says neutral
 * site (#2154), the hosts' included. A match with neither team decided yet is passed on with none
 * (#3252), for its kickoff; one with one team decided is left out, the knockout's normal state
 * while the other side's tie is still to play.
 */
export function toWorldCupScheduledGames(matches: readonly FifaMatch[]): ProviderScheduledGame[] {
  return matches.flatMap((match) => {
    const slotPlace = gamePlaceOf(WORLD_CUP_MATCHES_ENDPOINT, match);
    const home = match.home_team?.id;
    const away = match.away_team?.id;
    if ((home === undefined) !== (away === undefined)) return [];
    return [{
      games: [{ providerGameId: String(required(match.id, WORLD_CUP_MATCHES_ENDPOINT.path, 'a match', 'id')), gameNumber: 1 }],
      ...(slotPlace !== null && { slotPlace }),
      teams: home === undefined || away === undefined ? null : { homeExternalId: participantFeedId(home), awayExternalId: participantFeedId(away) },
      scheduledAt: match.datetime ? worldCupMatchStart(match.datetime) : null,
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
