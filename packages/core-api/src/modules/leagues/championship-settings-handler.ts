/** The route handler for a league's championship settings (#4123): its switches and its cup settings, saved as one. */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UpdateLeagueChampionshipSettingsRequest } from '@poolmaster/shared/dto';
import type { Clock } from '../../core/clock';
import { toLeagueDto } from '../../mappers/leagues.mapper';
import { leagueGiftEndsAt } from '../plans/league-plan-service';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { LeagueChampionshipSettingsService } from './championship-settings-service';

/** Saves the settings and answers the league, with what its features now are. */
export function createLeagueChampionshipSettingsHandler(
  settings: LeagueChampionshipSettingsService,
  planEntitlements: Pick<PlanEntitlementsService, 'forLeagueRow'>,
  now: Clock,
) {
  return async function updateLeagueChampionshipSettings(
    request: FastifyRequest<{ Params: { id: string }; Body: UpdateLeagueChampionshipSettingsRequest }>,
    reply: FastifyReply,
  ): Promise<void> {
    const league = await settings.save(request.params.id, request.body);
    return reply.send({ league: toLeagueDto(league, planEntitlements.forLeagueRow(league), leagueGiftEndsAt(league, now())) });
  };
}
