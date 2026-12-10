/** The route handlers for a league's favorite sports and event email settings (#851, #2709). */

import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UpdateLeagueEventEmailSettingsRequest } from '@poolmaster/shared/dto';
import { toLeagueDto, toLeagueFavoriteSportLeaguesDto } from '../../mappers/leagues.mapper';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { leagueGiftEndsAt } from '../plans/league-plan-service';
import type { LeagueEventEmailSettingsService } from './event-email-settings-service';
import { type LeagueService } from './service';

/** The league event email settings route handlers: the favorites read and the settings update, each calling its service. */
export function createLeagueEventEmailSettingsHandlers(
  settings: LeagueEventEmailSettingsService,
  planEntitlements: PlanEntitlementsService,
  leagues: Pick<LeagueService, 'countActivityFor'>,
  now: Clock,
) {
  async function getLeagueFavoriteSportLeagues(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const favorites = await settings.favoritesOf(request.params.id);
    return reply.send(toLeagueFavoriteSportLeaguesDto(favorites));
  }

  async function updateLeagueEventEmailSettings(
    request: FastifyRequest<{
      Params: { id: string };
      Body: UpdateLeagueEventEmailSettingsRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const league = await settings.update(request.params.id, request.body);
    const counts = await leagues.countActivityFor(league.id);
    return reply.send({ league: toLeagueDto(league, planEntitlements.forLeagueRow(league), counts, leagueGiftEndsAt(league, now())) });
  }

  return { getLeagueFavoriteSportLeagues, updateLeagueEventEmailSettings };
}
