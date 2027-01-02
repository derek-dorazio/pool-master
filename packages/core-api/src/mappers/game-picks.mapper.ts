/**
 * A prediction contest entry's game picks → DTO (#716). `PredictionService` answers with a
 * `GamePicksView` in domain terms; the published `GamePicksResponse` is shaped here.
 */

import type { ContestEntryRoundMatchPredictionWrite } from '@poolmaster/shared/db';
import { finalRoundsOfMatches } from '@poolmaster/shared/domain';
import {
  type GamePickGameDto,
  type GamePickPreviewGameDto,
  type GamePickPreviewPickDto,
  type GamePickPreviewRequest,
  type GamePickPreviewResponse,
  type GamePicksResponse,
  type GamePicksSlateDto,
  type SaveGamePicksRequest,
  type SaveGamePicksResponse,
} from '@poolmaster/shared/dto';
import { pickedSideOf, type GamePickGame, type GamePicksSlate, type GamePicksView, type GamePickChange, type GamePreview, type GamesPreview, type SavedGamePicksView } from '../modules/selections/prediction-service';
import { toCheckTimes } from './contest-board.mapper';
import { mapRoundSlotToDto } from './sport-event-matches.mapper';

/** A ranked pick'em's slate (#2165), its set time as an ISO string. */
function slateDto(slate: GamePicksSlate | null): GamePicksSlateDto | null {
  return slate === null ? null : { rankedTopN: slate.rankedTopN, setAt: slate.setAt?.toISOString() ?? null };
}

/** A game's row as every pick screen reads it, an entry's or a setup's preview: everything but whether it is revealed and its pick. */
function gameRowDto(game: Omit<GamePreview, 'pick' | 'revealed'>, finalRounds: ReadonlySet<number>): Omit<GamePickGameDto, 'revealed' | 'pick'> {
  const { match } = game;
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
    isNeutralSite: game.isNeutralSite,
    seedGroupId: match.seedGroupId,
    seedGroupName: match.seedGroupName,
    sides: game.sides,
    locked: game.locked,
    inSlate: game.inSlate,
    canPick: game.canPick,
  };
}

/** A pick as every pick screen reads it, but for when it was made; a pick with no score has no outcome or points. */
function pickDto(
  game: Pick<GamePreview, 'sides'>,
  pick: NonNullable<GamePreview['pick']>,
  score: Pick<NonNullable<GamePickGame['pickScore']>, 'outcome' | 'points'> | null,
  survivorOutcome: GamePickGame['survivorOutcome'],
): GamePickPreviewPickDto {
  return {
    sportEventParticipantId: pick.sportEventParticipantId,
    fedSeasonSeatId: pick.fedSeasonSeatId,
    sideNumber: pickedSideOf(game.sides, pick)?.sideNumber ?? null,
    confidence: pick.confidence,
    outcome: score?.outcome ?? null,
    points: score?.points ?? null,
    survivorOutcome,
  };
}

function toGamePickGameDto(game: GamePickGame, finalRounds: ReadonlySet<number>): GamePickGameDto {
  const { pick } = game;
  return {
    ...gameRowDto(game, finalRounds),
    revealed: game.revealed,
    pick: pick === null
      ? null
      : { ...pickDto(game, pick, game.pickScore, game.survivorOutcome), pickedAt: pick.pickedAt.toISOString() },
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
    bracket: view.bracket,
    status: view.status,
    ownEntry: view.ownEntry,
    submitRefusal: view.submitRefusal,
    missedWeek: view.missedWeek,
    canEdit: view.canEdit,
    pickedCount: view.pickedCount,
    gameCount: view.gameCount,
    confidenceCount: view.confidenceCount,
    confidenceValues: view.confidenceValues,
    tiebreakerMatchId: view.tiebreakerMatchId,
    tiebreakerSeriesFormat: view.tiebreakerSeriesFormat,
    tiebreakerValue: view.tiebreakerValue,
    tiebreaker: view.tiebreaker,
    tiebreakerRefusal: view.tiebreakerRefusal,
    points: view.points,
    maxPossiblePoints: view.maxPossiblePoints,
    games: view.games.map((game) => toGamePickGameDto(game, finalRounds)),
    voidedPicks: view.voidedPicks,
    ...toCheckTimes(view.times),
  };
}

/** A save's answer: the picks as the save left them, and whether it sent a submitted week back to draft. */
export function toSaveGamePicksResponse(view: SavedGamePicksView): SaveGamePicksResponse {
  return { ...toGamePicksResponse(view), returnedToDraft: view.returnedToDraft };
}

/** One pick a request makes: a team or a fed seat (10h.2f.2), an omitted one as none. An omitted confidence stays left out, which keeps the pick's own, or gives a first pick the highest value free. */
export function toGamePickChange(pick: SaveGamePicksRequest['picks'][number]): GamePickChange {
  return {
    sportEventRoundMatchId: pick.sportEventRoundMatchId,
    sportEventParticipantId: pick.sportEventParticipantId ?? null,
    fedSeasonSeatId: pick.fedSeasonSeatId ?? null,
    ...(pick.confidence === undefined ? {} : { confidence: pick.confidence }),
  };
}

/** A preview's trial picks (#1612), with an omitted confidence as none: they are the whole of what stands. */
export function toTrialGamePicks(request: GamePickPreviewRequest): ContestEntryRoundMatchPredictionWrite[] {
  return request.picks.map((pick) => ({ ...toGamePickChange(pick), confidence: pick.confidence ?? null }));
}

function toGamePickPreviewGameDto(game: GamePreview, finalRounds: ReadonlySet<number>): GamePickPreviewGameDto {
  return {
    ...gameRowDto(game, finalRounds),
    revealed: game.revealed,
    pick: game.pick === null ? null : pickDto(game, game.pick, null, null),
  };
}

/** A game setup's pick preview (#1612): its games, with the trial picks that stand. */
export function toGamePickPreviewResponse(preview: GamesPreview): GamePickPreviewResponse {
  const finalRounds = finalRoundsOfMatches(preview.games.map(({ match }) => match), null);
  return {
    sportEventId: preview.sportEventId,
    contestType: preview.contestType,
    entryMethod: preview.entryMethod,
    ownEntry: preview.ownEntry,
    onePickPerRound: preview.onePickPerRound,
    mode: preview.mode,
    againstTheSpread: preview.againstTheSpread,
    slate: slateDto(preview.slate),
    pickedCount: preview.pickedCount,
    gameCount: preview.gameCount,
    confidenceCount: preview.confidenceCount,
    confidenceValues: preview.confidenceValues,
    tiebreakerMatchId: preview.tiebreakerMatchId,
    tiebreakerSeriesFormat: preview.tiebreakerSeriesFormat,
    bracket: preview.bracket,
    games: preview.games.map((game) => toGamePickPreviewGameDto(game, finalRounds)),
  };
}
