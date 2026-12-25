/**
 * Participant route handlers — CRUD, and season records.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ParticipantService } from './service';
import { ParticipantNotFoundError } from './service';
import type {
  SportLeagueProviderMappingListQuery,
  UpdateParticipantRequest,
} from '@poolmaster/shared/dto/participants.dto';
import { mapSportLeagueParticipantProviderMappingToDto, mapSportLeagueParticipantToDto } from '../../mappers';
import { sendError } from '../../core/error-handler';
import { requireAuthUser } from '../../plugins/auth-guard';
import { ParticipantFactEntryError } from './participant-fact-entries';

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
    reply: FastifyReply,
  ) {
    const participant = await participantService.findById(request.params.id);
    if (!participant) {
      return sendError(reply, 404, 'PARTICIPANT_NOT_FOUND', `Participant ${request.params.id} was not found.`);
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
    reply: FastifyReply,
  ): Promise<void> {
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

    try {
      const participant = await participantService.findById(request.params.id);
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
        return sendError(reply, 404, 'PARTICIPANT_NOT_FOUND', 'Participant not found');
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

      return reply.send({ participant: mapSportLeagueParticipantToDto(participant) });
    } catch (error) {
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
    }
  }

  async function updateParticipant(
    request: FastifyRequest<{
      Params: { id: string };
      Body: UpdateParticipantRequest;
    }>,
    reply: FastifyReply,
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

    try {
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
      return reply.send({ participant: mapSportLeagueParticipantToDto(participant) });
    } catch (err) {
      if (err instanceof ParticipantFactEntryError) {
        logger.warn({ action: 'participants.route.update.refused', data: { participantId: request.params.id, code: err.code } }, 'A participant correction was refused');
        return sendError(reply, err.statusCode, err.code, err.message);
      }
      if (err instanceof ParticipantNotFoundError) {
        logger.warn(
          {
            action: 'participants.route.update.not_found',
            data: {
              participantId: request.params.id,
            },
          },
          'Participant update target not found',
        );
        return sendError(reply, 404, 'PARTICIPANT_NOT_FOUND', err.message);
      }
      logger.error(
        {
          action: 'participants.route.update.failed',
          err,
          data: {
            participantId: request.params.id,
            updatedFields: Object.keys(request.body),
          },
        },
        'Participant update request failed',
      );
      throw err;
    }
  }

}
