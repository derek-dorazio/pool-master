import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UpdateContestConfigurationRequest, ListContestOfferingsQuery, GetContestOfferingAtSlotQuery, SetContestCoverageRequest } from '@poolmaster/shared/dto';
import { toContestOfferingDto } from '../../mappers/contest-management.mapper';
import { createRequestContextLogger } from '../../core/logger';
import { sendError } from '../../core/error-handler';
import {
  ContestManagementError,
  type ContestManagementService,
} from './service';

/** The contest setup route handlers; each calls `ContestManagementService`. */
export function createContestManagementHandlers(
  contestManagementService: ContestManagementService,
) {
  return {
    listOfferings,
    getOfferingAtSlot,
    getContest,
    updateContestConfiguration,
    openContest,
    setContestCoverage,
  };

  async function listOfferings(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListContestOfferingsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { sportLeagueId } = request.query;
    logger.debug({ leagueId: request.params.id, sportLeagueId }, 'contest management offerings route start');
    const { offerings, events } = await contestManagementService.listOfferings({ ...(sportLeagueId !== undefined && { sportLeagueId }) });
    logger.info({ leagueId: request.params.id, sportLeagueId, offeringCount: offerings.length }, 'contest management offerings route completed');
    return reply.send({ offerings: offerings.map(toContestOfferingDto), events });
  }

  async function getOfferingAtSlot(
    request: FastifyRequest<{ Params: { id: string }; Querystring: GetContestOfferingAtSlotQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { templateId, seasonSlotId } = request.query;
    logger.debug({ leagueId: request.params.id, templateId, seasonSlotId }, 'contest management offering at slot route start');
    const { offering, existingContestId } = await contestManagementService.offeringAtSlot({ leagueId: request.params.id, templateId, seasonSlotId });
    logger.info({ leagueId: request.params.id, templateId, seasonSlotId, hasOffering: offering !== null, existingContestId }, 'contest management offering at slot route completed');
    return reply.send({ existingContestId });
  }

  async function getContest(
    request: FastifyRequest<{ Params: { id: string; contestId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management get route start');
    try {
      const contest = await contestManagementService.getContest(
        request.params.id,
        request.params.contestId,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management get route completed');
      return reply.send({ contest });
    } catch (error) {
      if (error instanceof ContestManagementError) {
        logger.warn({ contestId: request.params.contestId, error: error.message }, 'contest management get route rejected');
        return sendError(reply, error.statusCode, error.code, error.message);
      }
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management get route failed');
      throw error;
    }
  }

  async function updateContestConfiguration(
    request: FastifyRequest<{
      Params: { id: string; contestId: string };
      Body: UpdateContestConfigurationRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management update route start');
    try {
      const contest = await contestManagementService.updateContestConfiguration(
        request.params.id,
        request.params.contestId,
        request.body,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management update route completed');
      return reply.send({ contest });
    } catch (error) {
      if (error instanceof ContestManagementError) {
        logger.warn({
          contestId: request.params.contestId,
          error: error.message,
          code: error.code,
          statusCode: error.statusCode,
        }, 'contest management update route rejected');
        return sendError(reply, error.statusCode, error.code, error.message);
      }
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management update route failed');
      throw error;
    }
  }

  async function openContest(
    request: FastifyRequest<{ Params: { id: string; contestId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management open route start');
    try {
      const contest = await contestManagementService.openContest(
        request.params.id,
        request.params.contestId,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management open route completed');
      return reply.send({ contest });
    } catch (error) {
      if (error instanceof ContestManagementError) {
        logger.warn({
          contestId: request.params.contestId,
          error: error.message,
          code: error.code,
          statusCode: error.statusCode,
        }, 'contest management open route rejected');
        return sendError(reply, error.statusCode, error.code, error.message);
      }
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management open route failed');
      throw error;
    }
  }

  async function setContestCoverage(
    request: FastifyRequest<{
      Params: { id: string; contestId: string };
      Body: SetContestCoverageRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management set coverage route start');
    try {
      const contest = await contestManagementService.setContestCoverage(
        request.params.id,
        request.params.contestId,
        request.body,
      );
      logger.info({ contestId: request.params.contestId, sportEventCount: contest.sportEvents.length }, 'contest management set coverage route completed');
      return reply.send({ contest });
    } catch (error) {
      if (error instanceof ContestManagementError) {
        logger.warn({
          contestId: request.params.contestId,
          error: error.message,
          code: error.code,
          statusCode: error.statusCode,
        }, 'contest management set coverage route rejected');
        return sendError(reply, error.statusCode, error.code, error.message);
      }
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management set coverage route failed');
      throw error;
    }
  }
}
