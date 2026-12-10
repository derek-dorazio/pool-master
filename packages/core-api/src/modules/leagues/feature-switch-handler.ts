/** The route handler for a league's championship and cups switches (#2667). */

import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UpdateLeagueFeatureSwitchesRequest } from '@poolmaster/shared/dto';
import { toLeagueDto } from '../../mappers/leagues.mapper';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { leagueGiftEndsAt } from '../plans/league-plan-service';
import type { LeagueFeatureSwitchService } from './feature-switch-service';
import { type LeagueService } from './service';

/** Saves the switches and answers the league, with what its features now are. */
export function createLeagueFeatureSwitchHandler(
  switches: LeagueFeatureSwitchService,
  planEntitlements: Pick<PlanEntitlementsService, 'forLeagueRow'>,
  leagues: Pick<LeagueService, 'countActivityFor'>,
  now: Clock,
) {
  return async function updateLeagueFeatureSwitches(
    request: FastifyRequest<{ Params: { id: string }; Body: UpdateLeagueFeatureSwitchesRequest }>,
    reply: FastifyReply,
  ): Promise<void> {
    const league = await switches.update(request.params.id, request.body);
    const counts = await leagues.countActivityFor(league.id);
    return reply.send({ league: toLeagueDto(league, planEntitlements.forLeagueRow(league), counts, leagueGiftEndsAt(league, now())) });
  };
}
