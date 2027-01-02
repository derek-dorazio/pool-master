import type { FastifyReply, FastifyRequest } from 'fastify';
import { UpdateContestConfigurationRequestSchema, type UpdateContestConfigurationRequest, type GetChosenGameChoicesQuery, type GetContestOfferingAtSlotQuery, type ListContestOfferingParticipantsQuery, type GetCreateContestSetUpQuery, type SendContestEntryReminderResponse, type SetContestCoverageRequest } from '@poolmaster/shared/dto';
import { toChosenGameChoicesResponse, toContestEventListResponse, toCreateContestSetUpResponse, toContestOfferingParticipantListResponse, toContestStartDto, toCreateContestMenuResponse } from '../../mappers/contest-management.mapper';
import { createRequestContextLogger } from '../../core/logger';
import { sendValidationIssues } from '../../core/error-handler';
import {
  type ContestManagementService,
} from './service';
import type { CreateContestMenuReader } from './create-contest-menu';
import type { EntryReminderSends } from '../notifications/entry-reminder-sends';

/** The contest setup route handlers; each calls `ContestManagementService`, the menu `CreateContestMenuReader` and the entry reminder `EntryReminderSends`. */
export function createContestManagementHandlers(
  contestManagementService: ContestManagementService,
  createContestMenu: CreateContestMenuReader,
  entryReminderSends: Pick<EntryReminderSends, 'send'>,
) {
  return {
    getCreateContestMenu,
    listContestEvents,
    getCreateContestSetUp,
    listOfferingParticipants,
    getChosenGameChoices,
    getOfferingAtSlot,
    listContestStarts,
    getContest,
    updateContestConfiguration,
    openContest,
    setContestCoverage,
    sendContestEntryReminder,
  };

  async function getCreateContestMenu(
    request: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const leagueId = request.params.id;
    logger.debug({ leagueId }, 'contest management menu route start');
    const menu = await createContestMenu.menuOf(leagueId);
    logger.info({ leagueId, sportCount: menu.sports.length, yourLeagueCount: menu.yourLeagues.length }, 'contest management menu route completed');
    return reply.header('cache-control', 'private, no-cache').send(toCreateContestMenuResponse(menu));
  }

  async function listContestEvents(
    request: FastifyRequest<{ Params: { id: string; sportLeagueId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { id: leagueId, sportLeagueId } = request.params;
    logger.debug({ leagueId, sportLeagueId }, 'contest management event list route start');
    const list = await contestManagementService.listContestEvents(leagueId, sportLeagueId);
    logger.info({ leagueId, sportLeagueId, eventCount: list.listings.length }, 'contest management event list route completed');
    return reply.header('cache-control', 'private, no-cache').send(toContestEventListResponse(list));
  }

  async function getCreateContestSetUp(
    request: FastifyRequest<{ Params: { id: string }; Querystring: GetCreateContestSetUpQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { sportEventId } = request.query;
    logger.debug({ leagueId: request.params.id, sportEventId }, 'contest management set up route start');
    const { contestTypes, event, times } = await contestManagementService.createContestSetUpOn(request.params.id, sportEventId);
    logger.info({ leagueId: request.params.id, sportEventId, contestTypeCount: contestTypes.length }, 'contest management set up route completed');
    return reply.send(toCreateContestSetUpResponse(contestTypes, event, times));
  }

  async function listOfferingParticipants(
    request: FastifyRequest<{ Params: { id: string }; Querystring: ListContestOfferingParticipantsQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { sportEventId, seasonSlotIds } = request.query;
    logger.debug({ leagueId: request.params.id, sportEventId, slotCount: seasonSlotIds.length }, 'contest management offering participants route start');
    const participants = await contestManagementService.listOfferingParticipants(request.params.id, { sportEventId, seasonSlotIds });
    logger.info({ leagueId: request.params.id, sportEventId, participantCount: participants.length }, 'contest management offering participants route completed');
    return reply.send(toContestOfferingParticipantListResponse(participants));
  }

  async function getChosenGameChoices(
    request: FastifyRequest<{ Params: { id: string }; Querystring: GetChosenGameChoicesQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { sportEventId, templateId } = request.query;
    logger.debug({ leagueId: request.params.id, sportEventId, templateId }, 'contest management game choices route start');
    const choices = await contestManagementService.chosenGameChoices({ leagueId: request.params.id, sportEventId, templateId });
    logger.info({ leagueId: request.params.id, sportEventId, templateId, gameCount: choices.games.length, usedGameCount: choices.usedGames.length, setUpRefusal: choices.setUpRefusal }, 'contest management game choices route completed');
    return reply.send(toChosenGameChoicesResponse(choices));
  }

  async function getOfferingAtSlot(
    request: FastifyRequest<{ Params: { id: string }; Querystring: GetContestOfferingAtSlotQuery }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { templateId, seasonSlotId } = request.query;
    logger.debug({ leagueId: request.params.id, templateId, seasonSlotId }, 'contest management offering at slot route start');
    const { offering, existingContestId, sameFormatRunning, setUpRefusal } = await contestManagementService.offeringAtSlot({ leagueId: request.params.id, templateId, seasonSlotId });
    logger.info({ leagueId: request.params.id, templateId, seasonSlotId, hasOffering: offering !== null, existingContestId, sameFormatCount: sameFormatRunning.length, setUpRefusal }, 'contest management offering at slot route completed');
    return reply.send({ existingContestId, sameFormatRunning, setUpRefusal });
  }

  async function listContestStarts(
    request: FastifyRequest<{ Params: { id: string; contestId: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const logger = createRequestContextLogger(request);
    const { id: leagueId, contestId } = request.params;
    logger.debug({ leagueId, contestId }, 'contest management starts route start');
    const starts = await contestManagementService.listContestStarts(leagueId, contestId);
    logger.info({ leagueId, contestId, startCount: starts.length }, 'contest management starts route completed');
    return reply.send({ starts: starts.map(toContestStartDto) });
  }

  async function getContest(
    request: FastifyRequest<{ Params: { id: string; contestId: string } }>,
  ) {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management get route start');
    try {
      const contest = await contestManagementService.getContest(
        request.params.id,
        request.params.contestId,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management get route completed');
      return { contest };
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
  ) {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management update route start');
    // Fastify has validated the body against the published schema; the checks left for zod are the
    // refines it cannot carry (finishing places in order, their points never rising).
    const parsed = UpdateContestConfigurationRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      logger.warn({ contestId: request.params.contestId }, 'contest management update route refused a rule the published schema cannot carry');
      return sendValidationIssues(reply, 'FST_ERR_VALIDATION', parsed.error);
    }
    try {
      const contest = await contestManagementService.updateContestConfiguration(
        request.params.id,
        request.params.contestId,
        parsed.data,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management update route completed');
      return { contest };
    } catch (error) {
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management update route failed');
      throw error;
    }
  }

  async function openContest(
    request: FastifyRequest<{ Params: { id: string; contestId: string } }>,
  ) {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management open route start');
    try {
      const contest = await contestManagementService.openContest(
        request.params.id,
        request.params.contestId,
      );
      logger.info({ contestId: request.params.contestId }, 'contest management open route completed');
      return { contest };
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
  ) {
    const logger = createRequestContextLogger(request);
    logger.debug({ contestId: request.params.contestId }, 'contest management set coverage route start');
    try {
      const contest = await contestManagementService.setContestCoverage(
        request.params.id,
        request.params.contestId,
        request.body,
      );
      logger.info({ contestId: request.params.contestId, sportEventCount: contest.sportEvents.length }, 'contest management set coverage route completed');
      return { contest };
    } catch (error) {
      logger.error({ contestId: request.params.contestId, err: error }, 'contest management set coverage route failed');
      throw error;
    }
  }

  async function sendContestEntryReminder(
    request: FastifyRequest<{ Params: { id: string; contestId: string } }>,
  ): Promise<SendContestEntryReminderResponse> {
    const logger = createRequestContextLogger(request);
    const { id: leagueId, contestId } = request.params;
    logger.debug({ leagueId, contestId }, 'contest management send entry reminder route start');
    const { id, peopleCount } = await entryReminderSends.send(leagueId, contestId, request.authUser?.userId as string);
    logger.info({ leagueId, contestId, contestEntryReminderSendId: id, peopleCount }, 'contest management send entry reminder route completed');
    return { id, consequence: { peopleCount } };
  }
}
