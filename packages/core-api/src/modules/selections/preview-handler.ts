/**
 * Pick preview handlers (#1612): the unsaved setup and trial picks off the request body, and the
 * DTO the route sends. The projections are in the selection and game-pick mappers.
 */

import type { FastifyRequest } from 'fastify';
import type {
  GamePickPreviewRequest,
  GamePickPreviewResponse,
  RosterPickPreviewRequest,
  RosterPickPreviewResponse,
} from '@poolmaster/shared/dto';
import { toGamePickChange, toGamePickPreviewResponse, toTrialGamePicks } from '../../mappers/game-picks.mapper';
import { toRosterPickPreviewResponse } from '../../mappers/selections.mapper';
import type { PredictionService } from './prediction-service';
import type { SelectionService } from './service';

type LeagueParams = { id: string };

/** Function-typed properties, as in `SelectionHandlers`: the route hands each to Fastify detached. */
export interface PickPreviewHandlers {
  previewRosterPicks: (request: FastifyRequest<{ Params: LeagueParams; Body: RosterPickPreviewRequest }>) => Promise<RosterPickPreviewResponse>;
  previewGamePicks: (request: FastifyRequest<{ Params: LeagueParams; Body: GamePickPreviewRequest }>) => Promise<GamePickPreviewResponse>;
}

/** The pick preview route handlers; each calls the selection or prediction service. */
export function createPickPreviewHandlers(selections: SelectionService, predictions: PredictionService): PickPreviewHandlers {
  return {
    previewRosterPicks: async (request) => toRosterPickPreviewResponse(await selections.previewLineup({
      sportEventId: request.body.sportEventId,
      viewer: { isRootAdmin: request.authUser?.isRootAdmin === true },
      rules: request.body.rules,
      sportEventParticipantIds: request.body.sportEventParticipantIds,
      change: request.body.change,
    })),
    previewGamePicks: async (request) => toGamePickPreviewResponse(await predictions.previewGames({
      sportEventId: request.body.sportEventId,
      viewer: { isRootAdmin: request.authUser?.isRootAdmin === true },
      rules: request.body.rules,
      pickBasis: request.body.pickBasis,
      picks: toTrialGamePicks(request.body),
      change: request.body.change === undefined ? undefined : toGamePickChange(request.body.change),
    })),
  };
}
