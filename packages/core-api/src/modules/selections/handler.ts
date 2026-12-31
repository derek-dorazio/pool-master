/**
 * Selection handlers (#324) — actor resolution, and the DTO the route sends.
 *
 * `docs/LAYERS.md` §2.4: a service never sees a `request`. So reading the caller off the
 * request and the entry off the path and body happens here, and `SelectionService` takes them as
 * arguments. The projection onto the published shape is `mappers/selections.mapper.ts`.
 *
 * Status codes: a `SelectionError` carries its own `code` and `statusCode`, so letting it
 * propagate to `core/error-handler`'s `globalErrorHandler` produces exactly the envelope the
 * route used to build by hand — the same convention `SportEventError` follows. That is why
 * there is no catch here and no `sendWithStatus` any more.
 */

import type { FastifyRequest } from 'fastify';
import { SaveGamePicksRequestSchema, SubmitContestEntryRequestSchema } from '@poolmaster/shared/dto';
import type {
  GamePicksResponse,
  SaveGamePicksRequest,
  SaveGamePicksResponse,
  SelectionPickParams,
  SelectionPickResponse,
  SelectionStateQuery,
  SelectionStateResponse,
  SubmitContestEntryRequest,
} from '@poolmaster/shared/dto';
import { toGamePickChange, toGamePicksResponse, toSaveGamePicksResponse } from '../../mappers/game-picks.mapper';
import { toSelectionPickResponse, toSelectionStateResponse } from '../../mappers/selections.mapper';
import type { PredictionService } from './prediction-service';
import type { SelectionService } from './service';
import type { EntryPickChangeService } from './entry-pick-change-service';
import { selectionErrors } from './selection-errors';

type ContestParams = { contestId: string };
type SelectionStateRequest = FastifyRequest<{ Params: ContestParams; Querystring: SelectionStateQuery }>;
type SelectionPickRequest = FastifyRequest<{ Params: SelectionPickParams }>;
type RunDrawRequest = FastifyRequest<{ Params: ContestParams }>;
type EntrySlotParams = ContestParams & { entryId: string; contestSeasonSlotId: string };
type GamePicksRequest = FastifyRequest<{ Params: EntrySlotParams }>;
/** Both submits: what they save beside the picks, or no body at all. */
type SubmitRequest = FastifyRequest<{ Params: EntrySlotParams; Body: SubmitContestEntryRequest | undefined }>;
type SaveGamePicksHttpRequest = FastifyRequest<{ Params: EntrySlotParams; Body: SaveGamePicksRequest }>;

/**
 * Function-typed properties rather than method shorthand: the route passes each of these to
 * Fastify detached from this object, which `@typescript-eslint/unbound-method` flags for a
 * declared method and not for a function property.
 */
export interface SelectionHandlers {
  getSelectionState: (request: SelectionStateRequest) => Promise<SelectionStateResponse>;
  selectContestPick: (request: SelectionPickRequest) => Promise<SelectionPickResponse>;
  unselectContestPick: (request: SelectionPickRequest) => Promise<SelectionPickResponse>;
  submitContestEntry: (request: SubmitRequest) => Promise<SelectionStateResponse>;
  runContestDraw: (request: RunDrawRequest) => Promise<SelectionStateResponse>;
  getGamePicks: (request: GamePicksRequest) => Promise<GamePicksResponse>;
  saveGamePicks: (request: SaveGamePicksHttpRequest) => Promise<SaveGamePicksResponse>;
  submitGamePicks: (request: SubmitRequest) => Promise<GamePicksResponse>;
}

/** The selection room, pick change and prediction route handlers; each calls its service. */
export function createSelectionHandlers(service: SelectionService, pickChanges: EntryPickChangeService, predictions: PredictionService): SelectionHandlers {
  async function getSelectionState(request: SelectionStateRequest): Promise<SelectionStateResponse> {
    const view = await service.getSelectionState({
      contestId: request.params.contestId,
      selectedEntryId: request.query.entryId,
      sportEventId: request.query.sportEventId,
      actorUserId: request.authUser?.userId,
      actorIsRootAdmin: request.authUser?.isRootAdmin === true,
    });
    return toSelectionStateResponse(view);
  }

  /** A pick change answers with only what it changed on the entry, never the whole room (#1259). */
  function pickChangeInput(request: SelectionPickRequest) {
    return {
      contestId: request.params.contestId,
      entryId: request.params.entryId,
      sportEventParticipantId: request.params.sportEventParticipantId,
      actorUserId: request.authUser?.userId,
    };
  }

  async function selectContestPick(request: SelectionPickRequest): Promise<SelectionPickResponse> {
    return toSelectionPickResponse(await pickChanges.selectPick(pickChangeInput(request)));
  }

  async function unselectContestPick(request: SelectionPickRequest): Promise<SelectionPickResponse> {
    return toSelectionPickResponse(await pickChanges.unselectPick(pickChangeInput(request)));
  }

  /**
   * The name and tiebreaker a submit carries; none with no body. Read by its own schema, as the
   * published one cannot trim a name before its length is checked. A null tiebreaker is none sent:
   * a submit never clears the saved one (#4323).
   */
  function submittedDetails(request: SubmitRequest): { entryName?: string; tiebreakerValue?: number } {
    const parsed = SubmitContestEntryRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw selectionErrors.requestInvalid(parsed.error.issues.map((issue) => issue.message).join(' '));
    return { entryName: parsed.data.entryName, tiebreakerValue: parsed.data.tiebreakerValue ?? undefined };
  }

  /** Submitting an entry's picks for one event answers with the refreshed room, as a pick does (#481, #713). */
  async function submitContestEntry(request: SubmitRequest): Promise<SelectionStateResponse> {
    const view = await service.submitEntry({
      contestId: request.params.contestId,
      entryId: request.params.entryId,
      contestSeasonSlotId: request.params.contestSeasonSlotId,
      actorUserId: request.authUser?.userId,
      ...submittedDetails(request),
    });
    return toSelectionStateResponse(view);
  }

  /** Running a random draw answers with the room as dealt (#601). */
  async function runContestDraw(request: RunDrawRequest): Promise<SelectionStateResponse> {
    const view = await service.runDraw({
      contestId: request.params.contestId,
      actorUserId: request.authUser?.userId,
    });
    return toSelectionStateResponse(view);
  }

  /** The entry and entry slot a game-pick request names, and who is asking (#716, #2016). */
  function gamePicksInput(request: { params: EntrySlotParams } & Pick<FastifyRequest, 'authUser'>) {
    return {
      contestId: request.params.contestId,
      entryId: request.params.entryId,
      contestSeasonSlotId: request.params.contestSeasonSlotId,
      actorUserId: request.authUser?.userId,
    };
  }

  async function getGamePicks(request: GamePicksRequest): Promise<GamePicksResponse> {
    return toGamePicksResponse(await predictions.getGamePicks(gamePicksInput(request)));
  }

  async function saveGamePicks(request: SaveGamePicksHttpRequest): Promise<SaveGamePicksResponse> {
    // Fastify has checked the body's structure against the published schema, which cannot hold the
    // refines: a pick names a team or a play-in-fed seat, exactly one, and each game once.
    const parsed = SaveGamePicksRequestSchema.safeParse(request.body);
    if (!parsed.success) throw selectionErrors.requestInvalid(parsed.error.issues.map((issue) => issue.message).join(' '));
    const view = await predictions.saveGamePicks({
      ...gamePicksInput(request),
      picks: parsed.data.picks.map(toGamePickChange),
      tiebreakerValue: parsed.data.tiebreakerValue,
      entryName: parsed.data.entryName,
    });
    return toSaveGamePicksResponse(view);
  }

  async function submitGamePicks(request: SubmitRequest): Promise<GamePicksResponse> {
    return toGamePicksResponse(await predictions.submitGamePicks({ ...gamePicksInput(request), ...submittedDetails(request) }));
  }

  return {
    getSelectionState,
    selectContestPick,
    unselectContestPick,
    submitContestEntry,
    runContestDraw,
    getGamePicks,
    saveGamePicks,
    submitGamePicks,
  };
}
