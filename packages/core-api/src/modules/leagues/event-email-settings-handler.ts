/** The route handlers for the League settings read (#4390) and a league's favorite sports and event email settings (#851, #2709). */

import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UpdateLeagueEventEmailSettingsRequest } from '@poolmaster/shared/dto';
import { toLeagueDto, toLeagueEventEmailSettingsResponse, toLeagueSettingsResponse } from '../../mappers/leagues.mapper';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { leagueGiftEndsAt } from '../plans/league-plan-service';
import type { LeagueEventEmailSettingsService } from './event-email-settings-service';
import type { LeagueSettingsService } from './league-settings-service';

/** The league event email settings route handlers: the League settings read and the settings update, each calling its service. */
export function createLeagueEventEmailSettingsHandlers(
  leagueSettings: LeagueSettingsService,
  settings: LeagueEventEmailSettingsService,
  planEntitlements: PlanEntitlementsService,
  now: Clock,
) {
  async function getLeagueSettings(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send(toLeagueSettingsResponse(await leagueSettings.settingsOf(request.params.id)));
  }

  async function updateLeagueEventEmailSettings(
    request: FastifyRequest<{
      Params: { id: string };
      Body: UpdateLeagueEventEmailSettingsRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { league, favoriteSportLeagueIds } = await settings.update(request.params.id, request.body);
    const leagueDto = toLeagueDto(league, planEntitlements.forLeagueRow(league), leagueGiftEndsAt(league, now()));
    return reply.send(toLeagueEventEmailSettingsResponse(leagueDto, favoriteSportLeagueIds));
  }

  return { getLeagueSettings, updateLeagueEventEmailSettings };
}
