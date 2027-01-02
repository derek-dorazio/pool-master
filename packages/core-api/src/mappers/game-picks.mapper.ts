/**
 * A prediction contest entry's game picks → DTO (#716). `PredictionService` answers with a
 * `GamePicksView` in domain terms; the published `GamePicksResponse` is shaped here.
 */

import type { ContestEntryRoundMatchPredictionWrite } from '@poolmaster/shared/db';
import { PickHolderKind, finalRoundsOfMatches } from '@poolmaster/shared/domain';
import {
  type GamePickGameDto,
  type PickHolderDto,
  type GamePickPreviewGameDto,
  type GamePickPreviewPickDto,
  type GamePickPreviewRequest,
  type GamePickPreviewResponse,
  type GamePicksResponse,
  type GamePicksSlateDto,
  type SaveGamePicksRequest,
  type SaveGamePicksResponse,
} from '@poolmaster/shared/dto';
import { type GamePickGame, type GamePicksSlate, type GamePicksView, type GamePickChange, type GamePreview, type GamesPreview, type SavedGamePicksView } from '../modules/selections/prediction-service';
import { columnsOf, holderOf, pickedSideOf, type PickHolder } from '../modules/scoring-families/head-to-head/pick-holder';
import { toCheckTimes } from './contest-board.mapper';
import { mapRoundSlotToDto } from './sport-event-matches.mapper';

/** A ranked pick'em's slate (#2165), its set time as an ISO string. */
function slateDto(slate: GamePicksSlate | null): GamePicksSlateDto | null {
  return slate === null ? null : { rankedTopN: slate.rankedTopN, setAt: slate.setAt?.toISOString() ?? null };
}

/** A holder as the API names it (#3847): a team by its field row, a fed seat by its Season seat. */
export function toPickHolderDto(holder: PickHolder): PickHolderDto {
  return holder.kind === PickHolderKind.TEAM
    ? { kind: PickHolderKind.TEAM, sportEventParticipantId: holder.participantId }
    : { kind: PickHolderKind.FED_SEAT, seasonSeatId: holder.seasonSeatId };
}

/** The holder a request names, as the domain reads it. */
function toPickHolder(holder: PickHolderDto): PickHolder {
  return holder.kind === PickHolderKind.TEAM
    ? { kind: PickHolderKind.TEAM, participantId: holder.sportEventParticipantId }
    : { kind: PickHolderKind.FED_SEAT, seasonSeatId: holder.seasonSeatId };
}

/** A game's sides as the API sends them: each with the holder a pick of it names. */
function toSideDtos(sides: GamePickGame['sides']): GamePickGameDto['sides'] {
  return sides.map((side) => ({ ...side, pickHolder: side.pickHolder === null ? null : toPickHolderDto(side.pickHolder) }));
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
    sides: toSideDtos(game.sides),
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
    holder: toPickHolderDto(holderOf(pick)),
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

/** One pick a request makes: its holder, a team or a fed seat (10h.2f.2), as the two columns a pick is saved in. An omitted confidence stays left out, which keeps the pick's own, or gives a first pick the highest value free. */
export function toGamePickChange(pick: SaveGamePicksRequest['picks'][number]): GamePickChange {
  return {
    sportEventRoundMatchId: pick.sportEventRoundMatchId,
    ...columnsOf(toPickHolder(pick.holder)),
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
