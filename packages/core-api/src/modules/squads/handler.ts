import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TeamIconKey } from '@poolmaster/shared/domain';
import type { SquadService } from './service';
import { requireAuthUser } from '../../plugins/auth-guard';
import { requireSquadActor } from '../leagues/permissions';

/**
 * The squad route handlers; each calls `SquadService`. A refusal the service throws (`CodedError`)
 * is not caught here: the app's error handler answers it from the code's definition and logs it.
 */
export function createSquadHandlers(service: SquadService) {
  return {
    listSquads: async (
      request: FastifyRequest<{ Params: { id: string } }>,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.list.enter',
        data: { leagueId: request.params.id, userId: request.authUser?.userId ?? null },
      }, 'Handling list squads request');
      const userId = requireAuthUser(request).userId;
      const squads = await service.listSquads(
        request.params.id,
        userId,
      );
      logger.info({
        action: 'squadRoute.list.success',
        data: { leagueId: request.params.id, userId, squadCount: squads.length },
      }, 'Listed squads');
      return { squads };
    },

    listSquadNames: async (
      request: FastifyRequest<{ Params: { id: string } }>,
    ) => {
      return { squads: await service.listSquadNames(request.params.id) };
    },

    getSquad: async (
      request: FastifyRequest<{ Params: { id: string; squadId: string } }>,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.get.enter',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId: request.authUser?.userId ?? null },
      }, 'Handling get squad request');
      const userId = requireAuthUser(request).userId;
      const squad = await service.getSquad(
        request.params.id,
        request.params.squadId,
        userId,
      );
      logger.info({
        action: 'squadRoute.get.success',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId },
      }, 'Loaded squad');
      return { squad };
    },

    createSquad: async (
      request: FastifyRequest<{
        Params: { id: string };
        Body: { name?: string; iconKey?: string };
      }>,
      reply: FastifyReply,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.create.enter',
        data: {
          leagueId: request.params.id,
          userId: request.authUser?.userId ?? null,
          hasName: Boolean(request.body.name?.trim()),
          iconKey: request.body.iconKey ?? null,
        },
      }, 'Handling create squad request');
      const userId = requireAuthUser(request).userId;
      const squad = await service.createSquad(request.params.id, userId, {
        name: request.body.name,
        iconKey: request.body.iconKey as TeamIconKey | undefined,
      });
      logger.info({
        action: 'squadRoute.create.success',
        data: { leagueId: request.params.id, squadId: squad.id, userId },
      }, 'Created squad');
      reply.code(201);
      return { squad };
    },

    updateSquad: async (
      request: FastifyRequest<{
        Params: { id: string; squadId: string };
        Body: { name?: string; iconKey?: string };
      }>,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.update.enter',
        data: {
          leagueId: request.params.id,
          squadId: request.params.squadId,
          userId: request.authUser?.userId ?? null,
          updates: {
            hasName: request.body.name !== undefined,
            hasIconKey: request.body.iconKey !== undefined,
          },
        },
      }, 'Handling update squad request');
      const actor = requireSquadActor(request);
      const { userId } = actor;
      const squad = await service.updateSquad(
        request.params.id,
        request.params.squadId,
        actor,
        {
          name: request.body.name,
          iconKey: request.body.iconKey as TeamIconKey | undefined,
        },
      );
      logger.info({
        action: 'squadRoute.update.success',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId },
      }, 'Updated squad');
      return { squad };
    },

    inactivateSquad: async (
      request: FastifyRequest<{
        Params: { id: string; squadId: string };
      }>,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.inactivate.enter',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId: request.authUser?.userId ?? null },
      }, 'Handling inactivate squad request');
      const userId = requireAuthUser(request).userId;
      const squad = await service.inactivateSquad(
        request.params.id,
        request.params.squadId,
        userId,
      );
      logger.info({
        action: 'squadRoute.inactivate.success',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId },
      }, 'Inactivated squad');
      return { squad };
    },

    deleteSquad: async (
      request: FastifyRequest<{
        Params: { id: string; squadId: string };
      }>,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.delete.enter',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId: request.authUser?.userId ?? null },
      }, 'Handling delete squad request');
      // Root admin only: the route's `ROOT_ADMIN` access refuses everyone else (#292).
      const userId = requireAuthUser(request).userId;
      await service.deleteInactiveSquad(
        request.params.id,
        request.params.squadId,
        userId,
      );
      logger.info({
        action: 'squadRoute.delete.success',
        data: { leagueId: request.params.id, squadId: request.params.squadId, userId },
      }, 'Deleted squad');
      return { success: true as const };
    },

    removeOwner: async (
      request: FastifyRequest<{
        Params: { id: string; squadId: string; userId: string };
      }>,
    ) => {
      const logger = request.contextLogger;
      logger.debug({
        action: 'squadRoute.removeOwner.enter',
        data: {
          leagueId: request.params.id,
          squadId: request.params.squadId,
          actorUserId: request.authUser?.userId ?? null,
          targetUserId: request.params.userId,
        },
      }, 'Handling remove squad owner request');
      const actor = requireSquadActor(request);
      const actorUserId = actor.userId;
      const membership = await service.removeOwner(
        request.params.id,
        request.params.squadId,
        actor,
        request.params.userId,
      );
      logger.info({
        action: 'squadRoute.removeOwner.success',
        data: { leagueId: request.params.id, squadId: request.params.squadId, actorUserId, targetUserId: request.params.userId },
      }, 'Removed squad owner');
      return { membership };
    },
  };
}

