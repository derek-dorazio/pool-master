import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FinishedContestListResponseSchema, GetSquadYearHistoryQuery, ListRecentlyFinalContestsQuery, ListSquadCountedContestsQuery, ListSquadEnteredContestsQuery, ListYearContestsQuery, SquadLatestContestsResponseSchema } from '@poolmaster/shared/dto';
import type { z } from 'zod';
import { toContestFinishedYearsResponse, toContestResultSummaryDto, toFinishedContestDto, toHistorySummaryDto, toPerpetualTrophyDto, toRecordDto, toSquadAllTimeHistoryDto, toSquadYearHistoryDto } from '../../mappers/history.mapper';
import type { PlanEntitlementsService } from '../plans/plan-entitlements-service';
import type { HistoryService } from './service';

/**
 * The history route handlers; each calls its service. A refusal the service throws (`CodedError`)
 * is not caught here: the app's error handler answers it.
 */
export function createHistoryHandlers(
  service: HistoryService,
  planEntitlements: Pick<PlanEntitlementsService, 'forLeague'>,
) {
  return { listContestFinishedYears, listYearContests, listYearFinishedContests, listSquadCountedContests, listSquadEnteredContests, listRecentlyFinalContests, getSquadLatestContests, getHistorySummary, getSquadYearHistory, getSquadAllTimeHistory, listRecords, listPerpetualTrophies };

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

  async function getSquadAllTimeHistory(
    request: FastifyRequest<{ Params: { id: string; squadId: string } }>,
  ) {
    const { features } = await planEntitlements.forLeague(request.params.id);
    const view = await service.getSquadAllTimeHistory(request.params.id, request.params.squadId, features);
    return { squadAllTimeHistory: toSquadAllTimeHistoryDto(view) };
  }

  async function getSquadYearHistory(
    request: FastifyRequest<{ Params: { id: string; squadId: string }; Querystring: GetSquadYearHistoryQuery }>,
  ) {
    const { features } = await planEntitlements.forLeague(request.params.id);
    const view = await service.getSquadYearHistory(request.params.id, request.params.squadId, request.query.year, features);
    return { squadYearHistory: toSquadYearHistoryDto(view) };
  }

  async function getHistorySummary(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    return reply.send({ summary: toHistorySummaryDto(await service.getSummary(request.params.id)) });
  }

  async function getSquadLatestContests(
    request: FastifyRequest<{ Params: { id: string; squadId: string } }>,
  ) {
    const latest = await service.listSquadLatestContests(request.params.id, request.params.squadId);
    const body: z.infer<typeof SquadLatestContestsResponseSchema> = { contests: latest.contests.map(toContestResultSummaryDto), hasMore: latest.hasMore };
    return body;
  }

  async function listRecentlyFinalContests(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListRecentlyFinalContestsQuery }>,
  ) {
    const contests = await service.listRecentlyFinal(request.params.id, request.query.finishOf ?? null);
    return { contests: contests.map(toContestResultSummaryDto) };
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
  ) {
    const { year, place } = request.query;
    const contests = await service.listSquadCountedContests(request.params.id, request.params.squadId, year, place ?? null);
    return { contests: contests.map(toContestResultSummaryDto) };
  }

  async function listSquadEnteredContests(
    request: FastifyRequest<{ Params: { id: string; squadId: string }; Querystring: ListSquadEnteredContestsQuery }>,
  ) {
    const contests = await service.listSquadEnteredContests(request.params.id, request.params.squadId, request.query.year);
    return { contests: contests.map(toContestResultSummaryDto) };
  }
}
