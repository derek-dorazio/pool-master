import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type {
  ContestConfigTemplateDto,
  UpdateContestConfigTemplateRequest,
  ListContestConfigTemplatesQuery,
} from '@poolmaster/shared/dto';
import { sendError } from '../../core/error-handler';
import type { ReadCache } from '../../core/read-cache';
import {
  ContestConfigTemplateListQueryError,
  ContestConfigTemplateNotFoundError,
  ContestConfigTemplateCoverageError,
  ContestConfigTemplateRankedTopNError,
  ContestConfigTemplateRulesProblemError,
  ContestConfigTemplateRulesMismatchError,
  ContestConfigTemplateScoringMismatchError,
  type ContestConfigTemplateService,
} from './service';

/** `lists` keeps the public list by its filters (#1181); an update that lands clears it. */
export function createContestConfigTemplateHandlers(
  service: ContestConfigTemplateService,
  lists: ReadCache<ContestConfigTemplateDto[]>,
  now: Clock,
) {
  return {
    listTemplates,
    updateTemplate,
  };

  async function listTemplates(
    request: FastifyRequest<{
      Querystring: ListContestConfigTemplatesQuery;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { sportLeagueId, slotDefinitionIds, active } = request.query;
    // A cache key only, never read back: the definitions in one order, so any order asked hits it.
    const key = JSON.stringify([sportLeagueId ?? null, slotDefinitionIds === undefined ? null : [...slotDefinitionIds].sort(), active ?? null]);
    try {
      const templates = await lists.get(key, now(), () => service.listTemplates(request.query));
      return reply.send({ templates });
    } catch (error) {
      if (error instanceof ContestConfigTemplateListQueryError) {
        return sendError(reply, 400, error.code, error.message);
      }
      throw error;
    }
  }

  async function updateTemplate(
    request: FastifyRequest<{
      Params: { templateId: string };
      Body: UpdateContestConfigTemplateRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    try {
      const template = await service.updateTemplate(
        request.params.templateId,
        request.body,
      );
      lists.clear();
      return reply.send({ template });
    } catch (error) {
      if (error instanceof ContestConfigTemplateNotFoundError) {
        return sendError(reply, 404, 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND', error.message);
      }
      if (error instanceof ContestConfigTemplateRulesMismatchError) {
        return sendError(reply, 422, 'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH', error.message);
      }
      if (error instanceof ContestConfigTemplateScoringMismatchError) {
        return sendError(reply, 422, 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH', error.message);
      }
      if (error instanceof ContestConfigTemplateRankedTopNError) {
        return sendError(reply, 422, error.code, error.message);
      }
      if (error instanceof ContestConfigTemplateRulesProblemError) {
        return sendError(reply, 422, error.code, error.message);
      }
      if (error instanceof ContestConfigTemplateCoverageError) {
        return sendError(reply, 422, error.code, error.message);
      }

      throw error;
    }
  }
}
