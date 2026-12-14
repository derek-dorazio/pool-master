import type { FastifyReply, FastifyRequest } from 'fastify';
import type { GetSquadYearQuery, ListContestResultsQuery, ListRecentlyFinalContestsQuery, SquadLatestContestsResponseSchema } from '@poolmaster/shared/dto';
import type { z } from 'zod';
import { sendError } from '../../core/error-handler';
import { toContestResultSummaryDto, toHistorySummaryDto, toPerpetualTrophyDto, toRecordDto, toRecurringSportLeagueDto, toSquadHistoryDto, toSquadYearDto } from '../../mappers/history.mapper';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { squadHistoryInPlan, squadYearInPlan } from './plan-visibility';
import { HistorySquadNotFoundError, HistorySquadRequiredError, type HistoryService } from './service';

/** The history route handlers; each calls its service. */
export function createHistoryHandlers(
  service: HistoryService,
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>,
) {
  return { listContestResults, listRecentlyFinalContests, getSquadLatestContests, getHistorySummary, getSquadYear, getSquadHistory, getSquadRecurringContests, listRecords, listPerpetualTrophies };

  async function listPerpetualTrophies(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send({ trophies: (await service.getPerpetualTrophies(request.params.id)).map(toPerpetualTrophyDto) });
  }

  async function listRecords(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send({ records: (await service.getRecords(request.params.id)).map(toRecordDto) });
  }

  async function getSquadHistory(
    request: FastifyRequest<{ Params: { id: string; squadId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const view = await service.getSquadHistory(request.params.id, request.params.squadId);
      const { features } = await planEntitlements.forLeague(request.params.id);
      return reply.send({ squadHistory: toSquadHistoryDto(squadHistoryInPlan(view, features)) });
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function getSquadRecurringContests(
    request: FastifyRequest<{ Params: { id: string; squadId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const sportLeagues = await service.getSquadRecurringContests(request.params.id, request.params.squadId);
      return reply.send({ sportLeagues: sportLeagues.map(toRecurringSportLeagueDto) });
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function getSquadYear(
    request: FastifyRequest<{ Params: { id: string; squadId: string }; Querystring: GetSquadYearQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const view = await service.getSquadYear(request.params.id, request.params.squadId, request.query.year);
      const { features } = await planEntitlements.forLeague(request.params.id);
      return reply.send({ squadYear: toSquadYearDto(squadYearInPlan(view, features)) });
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function getHistorySummary(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send({ summary: toHistorySummaryDto(await service.getSummary(request.params.id)) });
  }

  async function getSquadLatestContests(
    request: FastifyRequest<{ Params: { id: string; squadId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const latest = await service.listSquadLatestContests(request.params.id, request.params.squadId);
      const body: z.infer<typeof SquadLatestContestsResponseSchema> = { contests: latest.contests.map(toContestResultSummaryDto), hasMore: latest.hasMore };
      return reply.send(body);
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function listRecentlyFinalContests(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListRecentlyFinalContestsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const contests = await service.listRecentlyFinal(request.params.id, request.query.finishOf);
      return reply.send({ contests: contests.map(toContestResultSummaryDto) });
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function listContestResults(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListContestResultsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { year, squadId, place, finishOf, enteredOnly } = request.query;
    try {
      const contests = await service.listYearContests(request.params.id, year, { squadId, place, finishOf, enteredOnly });
      return reply.send({ contests: contests.map(toContestResultSummaryDto) });
    } catch (error) {
      if (error instanceof HistorySquadRequiredError) {
        return sendError(reply, 400, error.code, error.message);
      }
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }
}
