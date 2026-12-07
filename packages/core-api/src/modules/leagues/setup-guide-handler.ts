/** The route handlers for a league's setup guide (#2705); each calls its service. */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { sendError } from '../../core/error-handler';
import { toLeagueSetupGuideDto } from '../../mappers/leagues.mapper';
import type { LeagueSetupGuide, LeagueSetupGuideService } from './setup-guide-service';
import { LeagueNotFoundError, LeagueOperationError } from './service';

type LeagueRequest = FastifyRequest<{ Params: { id: string } }>;

/** The setup guide's read, settings confirmation and dismissal, each answering the guide. */
export function createLeagueSetupGuideHandlers(guides: LeagueSetupGuideService) {
  function answer(action: string, work: (leagueId: string) => Promise<LeagueSetupGuide>) {
    return async function handle(request: LeagueRequest, reply: FastifyReply): Promise<void> {
      const logger = request.contextLogger ?? request.log;
      try {
        const guide = await work(request.params.id);
        return reply.send({ guide: toLeagueSetupGuideDto(guide) });
      } catch (err) {
        if (err instanceof LeagueNotFoundError) {
          logger.warn({ action: `leagueRoute.setupGuide.${action}.notFound`, data: { leagueId: request.params.id } }, 'League setup guide for a missing league');
          return sendError(reply, 404, 'LEAGUE_NOT_FOUND', err.message);
        }
        if (err instanceof LeagueOperationError) {
          logger.warn({ action: `leagueRoute.setupGuide.${action}.invalid`, data: { leagueId: request.params.id, errorCode: err.code } }, 'Rejected a league setup guide change');
          return sendError(reply, err.statusCode, err.code, err.message);
        }
        throw err;
      }
    };
  }

  return {
    getLeagueSetupGuide: answer('read', (leagueId) => guides.read(leagueId)),
    confirmLeagueSetupSettings: answer('confirmSettings', (leagueId) => guides.confirmSettings(leagueId)),
    dismissLeagueSetupGuide: answer('dismiss', (leagueId) => guides.dismiss(leagueId)),
  };
}
