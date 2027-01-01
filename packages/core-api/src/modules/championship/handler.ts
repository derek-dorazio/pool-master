import type { FastifyReply, FastifyRequest } from 'fastify';
import { toChampionshipCalendarResponse, toChampionshipDto, toChampionshipProfilesResponse, toCurrentChampionshipYearResponse } from '../../mappers/championship.mapper';
import type { ChampionshipCalendarService } from './calendar-service';
import type { ChampionshipService } from './service';

/**
 * The championship and calendar route handlers; each calls its service and holds no rule of its
 * own. A refusal a service throws (`CodedError`) is not caught here: the app's error handler
 * answers it.
 */
export function createChampionshipHandlers(service: ChampionshipService, calendar: ChampionshipCalendarService) {
  return { getChampionship, getChampionshipCalendar, getCurrentChampionshipYear, listChampionshipProfiles };

  async function listChampionshipProfiles(
    request: FastifyRequest<{ Params: { id: string }; Querystring: { year: number } }>,
  ) {
    return toChampionshipProfilesResponse(await service.listProfiles(request.params.id, request.query.year));
  }

  async function getChampionshipCalendar(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const viewer = { userId: request.authUser?.userId as string, isRootAdmin: request.authUser?.isRootAdmin === true };
    return reply.send(toChampionshipCalendarResponse(await calendar.getCalendar(request.params.id, viewer)));
  }

  async function getCurrentChampionshipYear(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send(toCurrentChampionshipYearResponse(await calendar.getCurrentYear(request.params.id)));
  }

  async function getChampionship(
    request: FastifyRequest<{ Params: { id: string; year: number } }>,
  ) {
    const championship = await service.getYear(request.params.id, request.params.year);
    return { championship: toChampionshipDto(championship) };
  }
}
