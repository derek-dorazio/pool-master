import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FinishedContestListResponseSchema, GetSquadYearQuery, ListRecentlyFinalContestsQuery, ListSquadCountedContestsQuery, ListSquadEnteredContestsQuery, ListYearContestsQuery, SquadLatestContestsResponseSchema } from '@poolmaster/shared/dto';
import type { z } from 'zod';
import { sendError } from '../../core/error-handler';
import { toContestFinishedYearsResponse, toContestResultSummaryDto, toFinishedContestDto, toHistorySummaryDto, toPerpetualTrophyDto, toRecordDto, toRecurringSportLeagueDto, toSquadHistoryDto, toSquadYearDto } from '../../mappers/history.mapper';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import { squadHistoryInPlan, squadYearInPlan } from './plan-visibility';
import { HistorySquadNotFoundError, type HistoryService } from './service';

/** The history route handlers; each calls its service. */
export function createHistoryHandlers(
  service: HistoryService,
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>,
) {
  return { listContestFinishedYears, listYearContests, listYearFinishedContests, listSquadCountedContests, listSquadEnteredContests, listRecentlyFinalContests, getSquadLatestContests, getHistorySummary, getSquadYear, getSquadHistory, getSquadRecurringContests, listRecords, listPerpetualTrophies };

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
  ) {
    try {
      const view = await service.getSquadHistory(request.params.id, request.params.squadId);
      const { features } = await planEntitlements.forLeague(request.params.id);
      return { squadHistory: toSquadHistoryDto(squadHistoryInPlan(view, features)) };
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
  ) {
    try {
      const sportLeagues = await service.getSquadRecurringContests(request.params.id, request.params.squadId);
      return { sportLeagues: sportLeagues.map(toRecurringSportLeagueDto) };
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
  ) {
    try {
      const view = await service.getSquadYear(request.params.id, request.params.squadId, request.query.year);
      const { features } = await planEntitlements.forLeague(request.params.id);
      return { squadYear: toSquadYearDto(squadYearInPlan(view, features)) };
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
  ) {
    try {
      const latest = await service.listSquadLatestContests(request.params.id, request.params.squadId);
      const body: z.infer<typeof SquadLatestContestsResponseSchema> = { contests: latest.contests.map(toContestResultSummaryDto), hasMore: latest.hasMore };
      return body;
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
  ) {
    try {
      const contests = await service.listRecentlyFinal(request.params.id, request.query.finishOf ?? null);
      return { contests: contests.map(toContestResultSummaryDto) };
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function listContestFinishedYears(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send(toContestFinishedYearsResponse(await service.listContestYears(request.params.id)));
  }

  async function listYearContests(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListYearContestsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const contests = await service.listYearContests(request.params.id, request.query.year);
    return reply.send({ contests: contests.map(toContestResultSummaryDto) });
  }

  async function listYearFinishedContests(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListYearContestsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const contests = await service.listYearFinishedContests(request.params.id, request.query.year);
    const body: z.infer<typeof FinishedContestListResponseSchema> = { contests: contests.map(toFinishedContestDto) };
    return reply.send(body);
  }

  async function listSquadCountedContests(
    request: FastifyRequest<{ Params: { id: string; squadId: string }; Querystring: ListSquadCountedContestsQuery }>,
    reply: FastifyReply,
  ) {
    const { year, place } = request.query;
    try {
      const contests = await service.listSquadCountedContests(request.params.id, request.params.squadId, year, place ?? null);
      return { contests: contests.map(toContestResultSummaryDto) };
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }

  async function listSquadEnteredContests(
    request: FastifyRequest<{ Params: { id: string; squadId: string }; Querystring: ListSquadEnteredContestsQuery }>,
    reply: FastifyReply,
  ) {
    try {
      const contests = await service.listSquadEnteredContests(request.params.id, request.params.squadId, request.query.year);
      return { contests: contests.map(toContestResultSummaryDto) };
    } catch (error) {
      if (error instanceof HistorySquadNotFoundError) {
        return sendError(reply, 404, error.code, error.message);
      }
      throw error;
    }
  }
}
