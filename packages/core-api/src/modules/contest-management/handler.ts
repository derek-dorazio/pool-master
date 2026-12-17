import type { FastifyReply, FastifyRequest } from 'fastify';
import { UpdateContestConfigurationRequestSchema, type UpdateContestConfigurationRequest, type GetContestOfferingAtSlotQuery, type SetContestCoverageRequest } from '@poolmaster/shared/dto';
import { toContestOfferingDto } from '../../mappers/contest-management.mapper';
import { createRequestContextLogger } from '../../core/logger';
import { issueDetails, sendError } from '../../core/error-handler';
import {
  type ContestManagementService,
} from './service';
import type { LeaguePickerOrderReader } from './picker-order';

/** The contest setup route handlers; each calls `ContestManagementService`. */
export function createContestManagementHandlers(
  contestManagementService: ContestManagementService,
  pickerOrder: Pick<LeaguePickerOrderReader, 'read'>,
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
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    logger.debug({ leagueId: request.params.id }, 'contest management offerings route start');
    const [{ offerings, events }, order] = await Promise.all([
      contestManagementService.listOfferings(request.params.id),
      pickerOrder.read(request.params.id),
    ]);
    logger.info({ leagueId: request.params.id, offeringCount: offerings.length, favoriteCount: order.favoriteSportLeagueIds.size }, 'contest management offerings route completed');
    return reply.send({
      offerings: offerings.map(toContestOfferingDto),
      events: order.eventsInPickerOrder({ offerings, events }),
      sports: order.sports,
    });
  }

  async function getOfferingAtSlot(
    request: FastifyRequest<{ Params: { id: string }; Querystring: GetContestOfferingAtSlotQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { templateId, seasonSlotId } = request.query;
    logger.debug({ leagueId: request.params.id, templateId, seasonSlotId }, 'contest management offering at slot route start');
    const { offering, existingContestId, sameFormatRunning } = await contestManagementService.offeringAtSlot({ leagueId: request.params.id, templateId, seasonSlotId });
    logger.info({ leagueId: request.params.id, templateId, seasonSlotId, hasOffering: offering !== null, existingContestId, sameFormatCount: sameFormatRunning.length }, 'contest management offering at slot route completed');
    return reply.send({ existingContestId, sameFormatRunning });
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
    // Fastify has validated the body against the published schema; the checks left for zod are the
    // refines it cannot carry (finishing places in order, their points never rising).
    const parsed = UpdateContestConfigurationRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      logger.warn({ contestId: request.params.contestId }, 'contest management update route refused a rule the published schema cannot carry');
      return sendError(reply, 400, 'FST_ERR_VALIDATION', 'The contest rules break a rule of the request; details name each field.', issueDetails(parsed.error));
    }
    try {
      const contest = await contestManagementService.updateContestConfiguration(
        request.params.id,
        request.params.contestId,
        parsed.data,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management update route completed');
      return reply.send({ contest });
    } catch (error) {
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
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management set coverage route failed');
      throw error;
    }
  }
}
