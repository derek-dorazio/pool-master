import type { Clock } from '../../core/clock';
import type { SetSeasonSlotStatusRequest, SetSlotStatusResponse, SlotStatusMovesResponse } from '@poolmaster/shared/dto';
import { toLockProfileChangeConsequenceDto, toSlotStatusMoveConsequenceDto, toSlotStatusMovesResponse } from '../../mappers/admin-consequence.mapper';
import type { AdminSlotStatusService } from '../events/admin-slot-status-service';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type {
  AddSportLeagueSeasonProviderIdRequest,
  AddedSportLeagueSeasonProviderIdResponse,
  CreateSportLeagueSeasonRequest,
  CreatedSportLeagueSeasonResponse,
  CreateTestSlotRequest,
  NextSportLeagueSeasonProposalResponse,
  SportLeagueListQuery,
  SportLeagueListResponse,
  SportLeagueParticipantRankingsRequest,
  SportLeagueEventOverviewListResponse,
  SportLeagueOverviewListResponse,
  SportLeagueParticipantOverviewListResponse,
  SportLeagueConferenceListResponse,
  SportLeaguePositionListResponse,
  SportLeagueResponse,
  SportLeagueSeasonListResponse,
  SportLeagueSeasonSlotResponse,
  SportLeagueStructureResponse,
  SyncableProviderLeagueListResponse,
  UpdateSportLeagueRequest,
  UpdateSportLeagueResponse,
  SyncProvidersRequest,
  SyncProvidersResponse,
  SyncProviderChangeQuery,
  SyncProviderChangeDto,
  ProviderIdentityMappingsResponse,
  SeasonScheduleStateResponse,
  SetSeasonScheduleStateRequest,
  SetSeasonScheduleStateResponse,
} from '@poolmaster/shared/dto/sport-catalog.dto';
import type { ParticipantListResponse } from '@poolmaster/shared/dto/participants.dto';
import { sendError } from '../../core/error-handler';
import { requireAuthUser } from '../../plugins/auth-guard';
import type { ReadCache } from '../../core/read-cache';
import {
  mapParticipantToDto,
  mapSportLeagueEventOverviewToDto,
  mapSportLeagueOverviewToDto,
  mapSportLeagueParticipantOverviewToDto,
  mapSportLeagueSeasonSlotToDto,
  mapSyncableProviderLeagueToDto,
  mapSportLeagueSeasonToDto,
  mapSportLeagueConferenceToDto,
  mapSportLeaguePositionToDto,
  mapSportLeagueStructureToDto,
  mapSportLeagueSetupChecksToResponse,
  mapSportLeagueSyncsToResponse,
  mapSyncProviderChangeToDto,
  mapSportContestTypesToDto,
  mapSportLeagueToDto,
  mapSeasonScheduleStateToDto,
  mapSeasonScheduleCompleteEntryToDto,
} from '../../mappers';
import type { SportLeaguePageService } from '../sport-catalog/sport-league-page';
import type { SportLeagueSetupChecksService } from '../sport-catalog/sport-league-setup-checks';
import type { SportLeagueOverviewService } from '../sport-catalog/sport-league-overview';
import type { SeasonAdminService } from '../sport-catalog/season-admin-service';
import type { SeasonScheduleStateService } from '../sport-catalog/season-schedule-state-service';
import type { ProviderIdentityMappingService } from '../ingestion/provider-identity-mapping-service';
import { sportContestTypesOf, type SportLeagueService } from '../sport-catalog/sport-league-service';

type SportLeagueParams = { Params: { sportLeagueId: string } };

/**
 * Service errors carry their own code and status; the global error handler sends them. `lists`
 * keeps the public list by its filters (#1181); the routes clear it on every write.
 */
export function buildSportLeagueHandlers(
  sportLeagues: SportLeagueService,
  lists: ReadCache<SportLeagueListResponse>,
  overviews: SportLeagueOverviewService,
  page: SportLeaguePageService,
  seasonAdmin: SeasonAdminService,
  identityMappings: ProviderIdentityMappingService,
  setupChecks: SportLeagueSetupChecksService,
  seasonSchedules: SeasonScheduleStateService,
  slotStatuses: Pick<AdminSlotStatusService, 'unplayedSlotMoves' | 'setUnplayedSlotStatus'>,
  now: Clock,
) {
  const notFound = (reply: FastifyReply, sportLeagueId: string) => sendError(reply, 404, 'SPORT_LEAGUE_NOT_FOUND', `Sport league ${sportLeagueId} was not found.`);
  return {
    writeProviderIdentityMappings: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const response: ProviderIdentityMappingsResponse = { added: await identityMappings.apply(request.params.sportLeagueId) };
      return reply.send(response);
    },
    listSyncs: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const syncs = await page.listSyncs(request.params.sportLeagueId);
      if (syncs === null) return notFound(reply, request.params.sportLeagueId);
      return mapSportLeagueSyncsToResponse(syncs);
    },

    listSetupChecks: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const checks = await setupChecks.listSetupChecks(request.params.sportLeagueId);
      if (checks === null) return notFound(reply, request.params.sportLeagueId);
      return mapSportLeagueSetupChecksToResponse(checks);
    },

    listSyncableProviderLeagues: async (request: FastifyRequest<SportLeagueParams>): Promise<SyncableProviderLeagueListResponse> => {
      const providerLeagues = await sportLeagues.listSyncableProviderLeagues(request.params.sportLeagueId);
      return { providerLeagues: providerLeagues.map(mapSyncableProviderLeagueToDto) };
    },

    listPositions: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const positions = await page.listPositions(request.params.sportLeagueId);
      if (positions === null) return notFound(reply, request.params.sportLeagueId);
      return { positions: positions.map(mapSportLeaguePositionToDto) } satisfies SportLeaguePositionListResponse;
    },

    listConferences: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const conferences = await page.listConferences(request.params.sportLeagueId);
      if (conferences === null) return notFound(reply, request.params.sportLeagueId);
      return { conferences: conferences.map(mapSportLeagueConferenceToDto) } satisfies SportLeagueConferenceListResponse;
    },

    listEventOverviews: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const events = await page.listEvents(request.params.sportLeagueId);
      if (events === null) return notFound(reply, request.params.sportLeagueId);
      return { events: events.map(mapSportLeagueEventOverviewToDto) } satisfies SportLeagueEventOverviewListResponse;
    },

    listParticipantOverviews: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const participants = await page.listParticipants(request.params.sportLeagueId);
      if (participants === null) return notFound(reply, request.params.sportLeagueId);
      return { participants: participants.map(mapSportLeagueParticipantOverviewToDto) } satisfies SportLeagueParticipantOverviewListResponse;
    },

    getStructure: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const structure = await page.getStructure(request.params.sportLeagueId);
      if (structure === null) return notFound(reply, request.params.sportLeagueId);
      return mapSportLeagueStructureToDto(structure) satisfies SportLeagueStructureResponse;
    },

    listSeasons: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const list = await page.listSeasons(request.params.sportLeagueId);
      if (list === null) return notFound(reply, request.params.sportLeagueId);
      const at = now();
      return { seasons: list.seasons.map((season) => mapSportLeagueSeasonToDto(season, at, list)) } satisfies SportLeagueSeasonListResponse;
    },

    getNextSeasonProposal: async (request: FastifyRequest<SportLeagueParams>): Promise<NextSportLeagueSeasonProposalResponse> => {
      const proposal = await seasonAdmin.propose(request.params.sportLeagueId);
      return {
        previousName: proposal.previousName,
        previousProviderSeasonId: proposal.previousProviderSeasonId,
        championshipYear: proposal.championshipYear,
        startsAt: proposal.startsAt?.toISOString() ?? null,
        endsAt: proposal.endsAt?.toISOString() ?? null,
      };
    },

    createSeason: async (request: FastifyRequest<SportLeagueParams & { Body: CreateSportLeagueSeasonRequest }>, reply: FastifyReply) => {
      const { startsAt, endsAt, ...facts } = request.body;
      const sportLeagueSeasonId = await seasonAdmin.create(
        request.params.sportLeagueId,
        { ...facts, startsAt: new Date(startsAt), endsAt: new Date(endsAt) },
        requireAuthUser(request).userId,
      );
      return reply.status(201).send({ sportLeagueSeasonId } satisfies CreatedSportLeagueSeasonResponse);
    },

    addSeasonProviderId: async (
      request: FastifyRequest<{ Params: { sportLeagueId: string; sportLeagueSeasonId: string }; Body: AddSportLeagueSeasonProviderIdRequest }>,
      reply: FastifyReply,
    ) => {
      const sportLeagueSeasonProviderMappingId = await seasonAdmin.addProviderSeasonId(
        request.params.sportLeagueId,
        request.params.sportLeagueSeasonId,
        request.body,
        requireAuthUser(request).userId,
      );
      return reply.status(201).send({ sportLeagueSeasonProviderMappingId } satisfies AddedSportLeagueSeasonProviderIdResponse);
    },

    getSeasonScheduleState: async (request: FastifyRequest<{ Params: { sportLeagueId: string; sportLeagueSeasonId: string } }>): Promise<SeasonScheduleStateResponse> => {
      return mapSeasonScheduleStateToDto(await seasonSchedules.read(request.params.sportLeagueId, request.params.sportLeagueSeasonId));
    },

    setSeasonScheduleState: async (
      request: FastifyRequest<{ Params: { sportLeagueId: string; sportLeagueSeasonId: string }; Body: SetSeasonScheduleStateRequest }>,
    ): Promise<SetSeasonScheduleStateResponse> => {
      const entry = await seasonSchedules.enterComplete(request.params.sportLeagueId, request.params.sportLeagueSeasonId, { kind: 'ADMIN', userId: requireAuthUser(request).userId, note: request.body.note });
      return mapSeasonScheduleCompleteEntryToDto(entry);
    },

    /** The statuses a root admin may set a Season slot no event plays to (#2644), each with what it does. */
    listSeasonSlotStatusMoves: async (
      request: FastifyRequest<{ Params: { sportLeagueId: string; sportLeagueSeasonId: string; seasonSlotId: string } }>,
    ): Promise<SlotStatusMovesResponse> => toSlotStatusMovesResponse(request.params.seasonSlotId, await slotStatuses.unplayedSlotMoves(request.params)),

    /** A root admin completes or cancels a Season slot no event plays (#2644); answers what the move did. */
    setSeasonSlotStatus: async (
      request: FastifyRequest<{ Params: { sportLeagueId: string; sportLeagueSeasonId: string; seasonSlotId: string }; Body: SetSeasonSlotStatusRequest }>,
    ): Promise<SetSlotStatusResponse> => {
      const { consequence } = await slotStatuses.setUnplayedSlotStatus({ ...request.params, toStatus: request.body.toStatus, actorUserId: requireAuthUser(request).userId });
      return { seasonSlotId: request.params.seasonSlotId, consequence: consequence === null ? null : toSlotStatusMoveConsequenceDto(consequence) };
    },

    listSportLeagueOverviews: async (): Promise<SportLeagueOverviewListResponse> => {
      const rows = await overviews.listOverviews();
      return { sportLeagues: rows.map(mapSportLeagueOverviewToDto) };
    },

    listSportLeagues: async (request: FastifyRequest<{ Querystring: SportLeagueListQuery }>): Promise<SportLeagueListResponse> => {
      const { sport } = request.query;
      return lists.get(sport ?? '', now(), async () => {
        const rows = await sportLeagues.listSportLeagues({ sport });
        return { sportLeagues: rows.map(mapSportLeagueToDto), sports: sportContestTypesOf(rows).map(mapSportContestTypesToDto) };
      });
    },

    getSportLeague: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      const sportLeague = await sportLeagues.getSportLeague(request.params.sportLeagueId);
      if (!sportLeague) {
        return sendError(reply, 404, 'SPORT_LEAGUE_NOT_FOUND', `Sport league ${request.params.sportLeagueId} was not found.`);
      }
      return { sportLeague: mapSportLeagueToDto(sportLeague) } satisfies SportLeagueResponse;
    },

    createTestSlot: async (request: FastifyRequest<SportLeagueParams & { Body: CreateTestSlotRequest }>, reply: FastifyReply) => {
      const { startsAt, startsAtPrecision, endsAt, endsAtPrecision, ...input } = request.body;
      const slot = await sportLeagues.createTestSlot(request.params.sportLeagueId, {
        ...input,
        start: { at: new Date(startsAt), precision: startsAtPrecision },
        end: endsAt === undefined || endsAtPrecision === undefined ? null : { at: new Date(endsAt), precision: endsAtPrecision },
      });
      return reply.status(201).send({ slot: mapSportLeagueSeasonSlotToDto(slot) } satisfies SportLeagueSeasonSlotResponse);
    },

    deleteTestSlot: async (request: FastifyRequest<{ Params: { sportLeagueId: string; seasonSlotId: string } }>, reply: FastifyReply) => {
      await sportLeagues.deleteTestSlot(request.params.sportLeagueId, request.params.seasonSlotId);
      return reply.status(204).send();
    },

    updateSportLeague: async (request: FastifyRequest<SportLeagueParams & { Body: UpdateSportLeagueRequest }>): Promise<UpdateSportLeagueResponse> => {
      const { sportLeague, lockProfileChange } = await sportLeagues.updateSportLeague(request.params.sportLeagueId, request.body);
      return { sportLeague: mapSportLeagueToDto(sportLeague), lockProfileChange: lockProfileChange === null ? null : toLockProfileChangeConsequenceDto(lockProfileChange) };
    },

    selectSyncProviders: async (request: FastifyRequest<SportLeagueParams & { Body: SyncProvidersRequest }>): Promise<SyncProvidersResponse> => {
      const selected = await sportLeagues.selectSyncProviders(request.params.sportLeagueId, request.body);
      return { covered: selected.covered, uncovered: selected.uncovered };
    },

    previewSyncProviderChange: async (request: FastifyRequest<SportLeagueParams & { Querystring: SyncProviderChangeQuery }>): Promise<SyncProviderChangeDto> => {
      const { providerLeagueId, syncKinds } = request.query;
      const change = await sportLeagues.previewSyncProviderChange(request.params.sportLeagueId, { providerLeagueId: providerLeagueId ?? null, syncKinds });
      return mapSyncProviderChangeToDto(change);
    },

    deleteSportLeague: async (request: FastifyRequest<SportLeagueParams>, reply: FastifyReply) => {
      await sportLeagues.deleteSportLeague(request.params.sportLeagueId);
      return reply.status(204).send();
    },

    listParticipants: async (request: FastifyRequest<SportLeagueParams>): Promise<ParticipantListResponse> => {
      const participants = await sportLeagues.listParticipants(request.params.sportLeagueId);
      return { participants: participants.map(mapParticipantToDto) };
    },

    listTestParticipants: async (request: FastifyRequest<SportLeagueParams>): Promise<ParticipantListResponse> => {
      const participants = await sportLeagues.listTestParticipants(request.params.sportLeagueId);
      return { participants: participants.map(mapParticipantToDto) };
    },

    updateParticipantRankings: async (
      request: FastifyRequest<SportLeagueParams & { Body: SportLeagueParticipantRankingsRequest }>,
    ): Promise<ParticipantListResponse> => {
      const participants = await sportLeagues.updateRankings(request.params.sportLeagueId, request.body.rankings);
      return { participants: participants.map(mapParticipantToDto) };
    },

  };
}
