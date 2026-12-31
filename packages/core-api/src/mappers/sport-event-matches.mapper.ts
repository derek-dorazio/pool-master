/**
 * Bracket mapper (#698) — an event's matches → their DTOs, dates as ISO strings.
 */

import {
  MatchStatus,
  gameKickoffOf,
  gameScheduleNaming,
  isMatchUnplayed,
  matchCompletedAt,
  matchScheduleNaming,
  runningPeriodScores,
  shootoutScoreOf,
  type SportEventRoundMatchSchedule,
  type SportEventRoundMatchGame,
  type SportEventRoundMatchStructure,
  type SportEventRoundSlot,
  type SquaresGameChoice,
  homeAwayOf,
} from '@poolmaster/shared/domain';
import type { GameResultDto, SportEventRoundMatchDto, SportEventRoundMatchGameDto, SportEventRoundMatchupsResponse, SportEventRoundSlotDto, SquaresGameChoicesResponse } from '@poolmaster/shared/dto/bracket.dto';
import type { RoundMatchup } from '../modules/events/bracket-reseed';

/** A match for the wire as it is scheduled, with who won it: no score, which is read one Game at a time (`toGameResultDto`). */
export function mapSportEventRoundMatchToDto(match: SportEventRoundMatchSchedule): SportEventRoundMatchDto {
  const { isNeutralSite, sides } = matchScheduleNaming(match);
  return {
    id: match.id,
    sportEventId: match.sportEventId,
    roundNumber: match.roundNumber,
    slot: mapRoundSlotToDto(match.slot),
    matchNumber: match.matchNumber,
    isNeutralSite,
    scheduledDate: match.scheduledDate?.toISOString() ?? null,
    status: match.status,
    isFinal: match.status === MatchStatus.COMPLETED,
    isUnplayed: isMatchUnplayed(match.status),
    ending: match.ending,
    completedAt: matchCompletedAt(match)?.toISOString() ?? null,
    advancesTo: match.advancesToMatchId === null || match.advancesToSideNumber === null
      ? null
      : { matchId: match.advancesToMatchId, sideNumber: match.advancesToSideNumber },
    seedGroupId: match.seedGroupId,
    seedGroupCode: match.seedGroupCode,
    seedGroupName: match.seedGroupName,
    sides: sides.map((side) => ({
      sideNumber: side.sideNumber,
      sportEventParticipantId: side.sportEventParticipantId,
      outcome: side.outcome,
      spread: side.spread,
    })),
    games: match.games.map((game) => ({
      id: game.id,
      gameNumber: game.gameNumber,
      status: game.status,
      isFinal: game.status === MatchStatus.COMPLETED,
      // Game 1's kickoff is its match's (`gameKickoffOf`).
      scheduledDate: gameKickoffOf(game, match)?.toISOString() ?? null,
      sides: gameScheduleNaming(game, match.sides).sides.map(({ sideNumber }) => ({ sideNumber, homeAway: homeAwayOf(game, sideNumber) })),
    })),
  };
}

/** One Game of a match with its result (`toGameSideResults`). */
export function mapMatchGameToDto(game: SportEventRoundMatchGame, match: Pick<SportEventRoundMatchStructure, 'scheduledDate'>): SportEventRoundMatchGameDto {
  const { isNeutralSite, sides } = gameScheduleNaming(game, game.sideResults);
  return {
    id: game.id,
    gameNumber: game.gameNumber,
    status: game.status,
    isFinal: game.status === MatchStatus.COMPLETED,
    // Game 1's kickoff is its match's (`gameKickoffOf`).
    scheduledDate: gameKickoffOf(game, match)?.toISOString() ?? null,
    isNeutralSite,
    sideResults: toGameSideResults(game, sides),
  };
}

/** One Game's result alone, for a read by the Game's id. */
export function toGameResultDto(game: SportEventRoundMatchGame): GameResultDto {
  return { gameId: game.id, sideResults: toGameSideResults(game, gameScheduleNaming(game, game.sideResults).sides) };
}

/** Each side's result in a Game, in the order given, its period scores as running totals (a shoot-out is never a period there). */
function toGameSideResults(game: SportEventRoundMatchGame, results: SportEventRoundMatchGame['sideResults']): GameResultDto['sideResults'] {
  const periods = runningPeriodScores(game);
  return results.map((result) => ({
    sideNumber: result.sideNumber,
    score: result.score,
    homeAway: homeAwayOf(game, result.sideNumber),
    shootoutScore: shootoutScoreOf(game, result.sideNumber),
    periodScores: periods.map(({ kind, periodNumber, totals }) => ({ kind, periodNumber, score: totals.get(result.sideNumber) ?? 0 })),
  }));
}

/** The slot a round is played in, for the wire (#2006): its series length and pairing stay server-side. */
export function mapRoundSlotToDto({ seasonSlotId, name, slotKind, weekNumber, periods }: SportEventRoundSlot): SportEventRoundSlotDto {
  return { seasonSlotId, name, slotKind, weekNumber, periods: periods === null ? null : { unit: periods.unit, count: periods.count } };
}

/** The Games a squares board can be on, each with its kickoff (`gameKickoffOf`), its round and who plays where; the first is the default. */
export function toSquaresGameChoicesResponse(choices: readonly SquaresGameChoice[]): SquaresGameChoicesResponse {
  return {
    games: choices.map(({ game, match }) => {
      const { isNeutralSite, sides } = gameScheduleNaming(game, match.sides);
      return {
        sportEventRoundMatchGameId: game.id,
        gameNumber: game.gameNumber,
        scheduledDate: gameKickoffOf(game, match)?.toISOString() ?? null,
        roundNumber: match.roundNumber,
        isNeutralSite,
        sides: sides.map(({ sideNumber, sportEventParticipantId }) => ({ sideNumber, sportEventParticipantId, homeAway: homeAwayOf(game, sideNumber) })),
      };
    }),
    defaultSportEventRoundMatchGameId: choices.at(0)?.game.id ?? null,
  };
}

/** A reseeded round's proposed matchups, each match's sides as the admin would set them. */
export function toRoundMatchupsResponse(matchups: readonly RoundMatchup[]): SportEventRoundMatchupsResponse {
  return { matches: matchups.map(({ matchNumber, sides }) => ({ matchNumber, sides: [...sides] })) };
}
