import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ListCupsQuery } from '@poolmaster/shared/dto';
import { toCupDto, toCupProjectionDto, toCupSquadPointsDto } from '../../mappers/cups.mapper';
import type { CupService } from './service';

/**
 * The cup route handlers; each calls `CupService`. A refusal it throws (`CodedError`) is not
 * caught here: the app's error handler answers it.
 */
export function createCupHandlers(service: CupService) {
  return { listCups, getCupSquadPoints, getCupProjection };

  async function listCups(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListCupsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const cups = await service.listSeasonCups(request.params.id, request.query.championshipYear);
    return reply.send({ cups: cups.map(toCupDto) });
  }

  async function getCupSquadPoints(
    request: FastifyRequest<{ Params: { id: string; cupId: string; squadId: string } }>,
  ) {
    const points = await service.getSquadPoints(request.params.id, request.params.cupId, request.params.squadId);
    return { squadPoints: toCupSquadPointsDto(points) };
  }

  async function getCupProjection(
    request: FastifyRequest<{ Params: { id: string; cupId: string } }>,
  ) {
    const projection = await service.getProjection(request.params.id, request.params.cupId);
    return { projection: toCupProjectionDto(projection) };
  }
}
