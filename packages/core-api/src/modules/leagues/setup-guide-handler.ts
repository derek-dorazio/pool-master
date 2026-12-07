/**
 * The route handlers for a league's setup guide (#2705); each calls its service. A refusal (a
 * missing league, an inactive one) carries its own code and status to the global error handler.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { toLeagueSetupGuideDto } from '../../mappers/leagues.mapper';
import type { LeagueSetupGuide, LeagueSetupGuideService } from './setup-guide-service';

type LeagueRequest = FastifyRequest<{ Params: { id: string } }>;

/** The setup guide's read, settings confirmation and dismissal, each answering the guide. */
export function createLeagueSetupGuideHandlers(guides: LeagueSetupGuideService) {
  function answer(work: (leagueId: string) => Promise<LeagueSetupGuide>) {
    return async function handle(request: LeagueRequest, reply: FastifyReply): Promise<void> {
      const guide = await work(request.params.id);
      return reply.send({ guide: toLeagueSetupGuideDto(guide) });
    };
  }

  return {
    getLeagueSetupGuide: answer((leagueId) => guides.read(leagueId)),
    confirmLeagueSetupSettings: answer((leagueId) => guides.confirmSettings(leagueId)),
    dismissLeagueSetupGuide: answer((leagueId) => guides.dismiss(leagueId)),
  };
}
