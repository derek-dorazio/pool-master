/**
 * Bracket mapper (#698) — an event's matches → their DTOs, dates as ISO strings.
 */

import {
  MatchStatus,
  gameKickoffOf,
  isMatchUnplayed,
  matchCompletedAt,
  matchIsNeutralSite,
  matchScoreOf,
  runningPeriodScores,
  shootoutScoreOf,
  type SportEventRoundMatch,
  type SportEventRoundMatchGame,
  type SportEventRoundSlot,
} from '@poolmaster/shared/domain';
import type { SportEventRoundMatchDto, SportEventRoundMatchGameDto, SportEventRoundSlotDto } from '@poolmaster/shared/dto/bracket.dto';

/**
 * A match for the wire, on its sides (#2184): each side's score is its Games' (`matchScoreOf`), and
 * each Game's side results carry their running period scores (`runningPeriodScores`).
 */
export function mapSportEventRoundMatchToDto(match: SportEventRoundMatch): SportEventRoundMatchDto {
  return {
    id: match.id,
    sportEventId: match.sportEventId,
    roundNumber: match.roundNumber,
    slot: mapRoundSlotToDto(match.slot),
    matchNumber: match.matchNumber,
    isNeutralSite: matchIsNeutralSite(match),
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
    sides: match.sides.map((side) => ({
      sideNumber: side.sideNumber,
      sportEventParticipantId: side.sportEventParticipantId,
      outcome: side.outcome,
      score: matchScoreOf(match, side.sideNumber),
      spread: side.spread,
    })),
    games: match.games.map((game) => mapMatchGameToDto(game, match)),
  };
}

/** One Game of a match, each side's period scores as running totals (a shoot-out is never a period there). */
function mapMatchGameToDto(game: SportEventRoundMatchGame, match: Pick<SportEventRoundMatch, 'scheduledDate'>): SportEventRoundMatchGameDto {
  const periods = runningPeriodScores(game);
  return {
    id: game.id,
    gameNumber: game.gameNumber,
    status: game.status,
    isFinal: game.status === MatchStatus.COMPLETED,
    // Game 1's kickoff is its match's (`gameKickoffOf`).
    scheduledDate: gameKickoffOf(game, match)?.toISOString() ?? null,
    sideResults: game.sideResults.map((result) => ({
      sideNumber: result.sideNumber,
      score: result.score,
      homeAway: result.homeAway,
      shootoutScore: shootoutScoreOf(game, result.sideNumber),
      periodScores: periods.map(({ kind, periodNumber, totals }) => ({ kind, periodNumber, score: totals.get(result.sideNumber) ?? 0 })),
    })),
  };
}

/** The slot a round is played in, for the wire (#2006): its series length and pairing stay server-side. */
export function mapRoundSlotToDto({ seasonSlotId, name, slotKind, weekNumber, periods }: SportEventRoundSlot): SportEventRoundSlotDto {
  return { seasonSlotId, name, slotKind, weekNumber, periods: periods === null ? null : { unit: periods.unit, count: periods.count } };
}
