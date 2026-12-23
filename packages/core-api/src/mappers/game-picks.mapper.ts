/**
 * A prediction contest entry's game picks → DTO (#716). `PredictionService` answers with a
 * `GamePicksView` in domain terms; the published `GamePicksResponse` is shaped here.
 */

import type { ContestEntryRoundMatchPredictionWrite } from '@poolmaster/shared/db';
import { finalRoundsOfMatches, matchIsNeutralSite } from '@poolmaster/shared/domain';
import {
  type GamePickGameDto,
  type GamePickPreviewGameDto,
  type GamePickPreviewRequest,
  type GamePickPreviewResponse,
  type GamePicksResponse,
  type GamePicksSlateDto,
  type SaveGamePicksRequest,
} from '@poolmaster/shared/dto';
import type { GamePickGame, GamePickSide, GamePicksSlate, GamePicksView, GamePreview, GamesPreview } from '../modules/selections/prediction-service';
import { mapRoundSlotToDto } from './sport-event-matches.mapper';

/**
 * The side a pick is on among a game's predicted sides: a seat pick's the side its fed seat is
 * predicted on (10h.2f.2), a team pick's the side its team is; null while it is on neither.
 */
function pickedSideNumber(sides: readonly GamePickSide[], pick: { sportEventParticipantId: string | null; fedSeasonSeatId: string | null }): number | null {
  const { sportEventParticipantId, fedSeasonSeatId } = pick;
  const side = fedSeasonSeatId === null
    ? sides.find((each) => each.predictedFedSeat === null && each.predictedTeam !== null && each.predictedTeam.sportEventParticipantId === sportEventParticipantId)
    : sides.find((each) => each.predictedFedSeat?.seasonSeatId === fedSeasonSeatId);
  return side?.sideNumber ?? null;
}

/** A ranked pick'em's slate (#2165), its set time as an ISO string. */
function slateDto(slate: GamePicksSlate | null): GamePicksSlateDto | null {
  return slate === null ? null : { rankedTopN: slate.rankedTopN, setAt: slate.setAt?.toISOString() ?? null };
}

function toGamePickGameDto(game: GamePickGame, finalRounds: ReadonlySet<number>): GamePickGameDto {
  const { match, pick, pickScore } = game;
  return {
    sportEventRoundMatchId: match.id,
    matchNumber: match.matchNumber,
    roundNumber: match.roundNumber,
    slot: mapRoundSlotToDto(match.slot),
    isFinal: finalRounds.has(match.roundNumber),
    kickoff: game.kickoff.toISOString(),
    kickoffScheduled: game.kickoffScheduled,
    locksAt: game.locksAt?.toISOString() ?? null,
    status: match.status,
    isNeutralSite: matchIsNeutralSite(match),
    seedGroupId: match.seedGroupId,
    seedGroupName: match.seedGroupName,
    sides: game.sides,
    locked: game.locked,
    inSlate: game.inSlate,
    revealed: game.revealed,
    pick: pick === null
      ? null
      : {
        sportEventParticipantId: pick.sportEventParticipantId,
        fedSeasonSeatId: pick.fedSeasonSeatId,
        sideNumber: pickedSideNumber(game.sides, pick),
        confidence: pick.confidence,
        pickedAt: pick.pickedAt.toISOString(),
        outcome: pickScore?.outcome ?? null,
        points: pickScore?.points ?? null,
        survivorOutcome: game.survivorOutcome,
      },
  };
}

export function toGamePicksResponse(view: GamePicksView): GamePicksResponse {
  // A pick'em's games: its final is its FINAL slot's or where its links end; a fed draw's is not named here (#3722).
  const finalRounds = finalRoundsOfMatches(view.games.map(({ match }) => match), null);
  return {
    contestId: view.contestId,
    entryId: view.entryId,
    entryName: view.entryName,
    sportEventId: view.sportEventId,
    contestSeasonSlotId: view.contestSeasonSlotId,
    contestType: view.contestType,
    mode: view.mode,
    againstTheSpread: view.againstTheSpread,
    slate: slateDto(view.slate),
    survivor: view.survivor,
    status: view.status,
    ownEntry: view.ownEntry,
    canSubmit: view.canSubmit,
    missedWeek: view.missedWeek,
    canEdit: view.canEdit,
    pickedCount: view.pickedCount,
    gameCount: view.gameCount,
    confidenceCount: view.confidenceCount,
    confidenceValues: view.confidenceValues,
    tiebreakerMatchId: view.tiebreakerMatchId,
    tiebreakerValue: view.tiebreakerValue,
    tiebreaker: view.tiebreaker,
    points: view.points,
    maxPossiblePoints: view.maxPossiblePoints,
    games: view.games.map((game) => toGamePickGameDto(game, finalRounds)),
    voidedPicks: view.voidedPicks,
  };
}

/** The picks a save request, or a preview's trial picks (#1612), name: a team or a fed seat (10h.2f.2), with an omitted one, or confidence, as none. */
export function toGamePickWrites(request: SaveGamePicksRequest | GamePickPreviewRequest): ContestEntryRoundMatchPredictionWrite[] {
  return request.picks.map((pick) => ({
    sportEventRoundMatchId: pick.sportEventRoundMatchId,
    sportEventParticipantId: pick.sportEventParticipantId ?? null,
    fedSeasonSeatId: pick.fedSeasonSeatId ?? null,
    confidence: pick.confidence ?? null,
  }));
}

function toGamePickPreviewGameDto(game: GamePreview, finalRounds: ReadonlySet<number>): GamePickPreviewGameDto {
  const { match, pick } = game;
  return {
    sportEventRoundMatchId: match.id,
    matchNumber: match.matchNumber,
    roundNumber: match.roundNumber,
    slot: mapRoundSlotToDto(match.slot),
    isFinal: finalRounds.has(match.roundNumber),
    kickoff: game.kickoff.toISOString(),
    kickoffScheduled: game.kickoffScheduled,
    locksAt: game.locksAt?.toISOString() ?? null,
    status: match.status,
    isNeutralSite: matchIsNeutralSite(match),
    seedGroupId: match.seedGroupId,
    seedGroupName: match.seedGroupName,
    sides: game.sides,
    locked: game.locked,
    inSlate: game.inSlate,
    pick: pick === null
      ? null
      : {
        sportEventParticipantId: pick.sportEventParticipantId,
        fedSeasonSeatId: pick.fedSeasonSeatId,
        sideNumber: pickedSideNumber(game.sides, pick),
        confidence: pick.confidence,
      },
  };
}

/** A game setup's pick preview (#1612): its games, with the trial picks that stand. */
export function toGamePickPreviewResponse(preview: GamesPreview): GamePickPreviewResponse {
  const finalRounds = finalRoundsOfMatches(preview.games.map(({ match }) => match), null);
  return {
    sportEventId: preview.sportEventId,
    contestType: preview.contestType,
    mode: preview.mode,
    againstTheSpread: preview.againstTheSpread,
    slate: slateDto(preview.slate),
    pickedCount: preview.pickedCount,
    gameCount: preview.gameCount,
    confidenceCount: preview.confidenceCount,
    confidenceValues: preview.confidenceValues,
    tiebreakerMatchId: preview.tiebreakerMatchId,
    games: preview.games.map((game) => toGamePickPreviewGameDto(game, finalRounds)),
  };
}
