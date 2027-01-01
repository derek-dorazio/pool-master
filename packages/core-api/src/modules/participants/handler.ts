/**
 * Participant route handlers — CRUD, and season records.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ParticipantService } from './service';
import type {
  SportLeagueProviderMappingListQuery,
  UpdateParticipantRequest,
} from '@poolmaster/shared/dto/participants.dto';
import { mapSportLeagueParticipantProviderMappingToDto, mapSportLeagueParticipantToDto } from '../../mappers';
import { requireAuthUser } from '../../plugins/auth-guard';
import { CodedError } from '@poolmaster/shared/domain';

/** The participant route handlers; each calls `ParticipantService`. */
export function createParticipantHandlers(participantService: ParticipantService) {
  return {
    getParticipant,
    updateParticipant,
    deleteParticipant,
    listProviderMappings,
    listSportLeagueProviderMappings,
  };

  async function listProviderMappings(
    request: FastifyRequest<{ Params: { id: string } }>,
  ) {
    const participant = await participantService.findById(request.params.id);
    if (!participant) {
      throw new CodedError('PARTICIPANT_NOT_FOUND', `Participant ${request.params.id} was not found.`);
    }
    const providerMappings = await participantService.getProviderMappings(request.params.id);
    return { providerMappings: providerMappings.map(mapSportLeagueParticipantProviderMappingToDto) };
  }

  // The service's not-found and in-use errors carry their own code and status; the global error
  // handler sends them.
  async function deleteParticipant(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
    await participantService.delete(request.params.id);
    return reply.status(204).send();
  }

  async function listSportLeagueProviderMappings(request: FastifyRequest<{ Querystring: SportLeagueProviderMappingListQuery }>) {
    const { providerId, sportLeagueId } = request.query;
    const providerMappings = await participantService.listSportLeagueProviderMappings(providerId, sportLeagueId);
    return { providerMappings: providerMappings.map(mapSportLeagueParticipantProviderMappingToDto) };
  }

  async function getParticipant(
    request: FastifyRequest<{ Params: { id: string } }>,
  ) {
    const logger = request.contextLogger;

    logger.debug(
      {
        action: 'participants.route.detail.start',
        data: {
          participantId: request.params.id,
        },
      },
      'Handling participant detail request',
    );

    const participant = await participantService.findById(request.params.id).catch((error: unknown) => {
      logger.error(
        {
          action: 'participants.route.detail.failed',
          err: error,
          data: {
            participantId: request.params.id,
          },
        },
        'Participant detail request failed',
      );
      throw error;
    });
    if (!participant) {
      logger.warn(
        {
          action: 'participants.route.detail.not_found',
          data: {
            participantId: request.params.id,
          },
        },
        'Participant detail target not found',
      );
      throw new CodedError('PARTICIPANT_NOT_FOUND', 'Participant not found');
    }

    logger.info(
      {
        action: 'participants.route.detail.success',
        data: {
          participantId: request.params.id,
        },
      },
      'Participant detail succeeded',
    );

    return { participant: mapSportLeagueParticipantToDto(participant) };
  }

  async function updateParticipant(
    request: FastifyRequest<{
      Params: { id: string };
      Body: UpdateParticipantRequest;
    }>,
  ) {
    const logger = request.contextLogger;

    logger.debug(
      {
        action: 'participants.route.update.start',
        data: {
          participantId: request.params.id,
          updatedFields: Object.keys(request.body),
        },
      },
      'Handling participant update request',
    );

    const { note, ...edit } = request.body;
    const participant = await participantService.update(request.params.id, edit, { userId: requireAuthUser(request).userId, note: note ?? null });
    logger.info(
      {
        action: 'participants.route.update.success',
        data: {
          participantId: request.params.id,
        },
      },
      'Participant update succeeded',
    );
    return { participant: mapSportLeagueParticipantToDto(participant) };
  }

}
