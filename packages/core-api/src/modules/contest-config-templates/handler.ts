import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type {
  ContestConfigTemplateDto,
  ContestTypeCatalogResponse,
  UpdateContestConfigTemplateRequest,
  ListContestConfigTemplateChoicesQuery,
  ListContestConfigTemplatesQuery,
} from '@poolmaster/shared/dto';
import { toContestTypeCatalogResponse } from '../../mappers/contest-management.mapper';
import { sendError } from '../../core/error-handler';
import type { ReadCache } from '../../core/read-cache';
import {
  ContestConfigTemplateNotFoundError,
  ContestConfigTemplateCoverageError,
  ContestConfigTemplateRankedTopNError,
  ContestConfigTemplateRulesProblemError,
  ContestConfigTemplateRulesMismatchError,
  ContestConfigTemplateScoringMismatchError,
  type ContestConfigTemplateService,
  type ContestTypeCatalogSport,
} from './service';

/** The public reads this container answered lately (#1181), by what each asked; an update that lands clears them. */
export interface ContestConfigTemplateReadCaches {
  lists: ReadCache<ContestConfigTemplateDto[]>;
  catalog: ReadCache<ContestTypeCatalogSport[]>;
}

export function createContestConfigTemplateHandlers(
  service: ContestConfigTemplateService,
  caches: ContestConfigTemplateReadCaches,
  now: Clock,
) {
  const lists = caches.lists;
  return {
    getCatalog,
    listChoices,
    listTemplates,
    updateTemplate,
  };

  /** The contest types pages' catalog, one answer for everyone. */
  async function getCatalog(): Promise<ContestTypeCatalogResponse> {
    return toContestTypeCatalogResponse(await caches.catalog.get('catalog', now(), () => service.contestTypeCatalog()));
  }

  async function listChoices(request: FastifyRequest<{ Querystring: ListContestConfigTemplateChoicesQuery }>) {
    const { sportLeagueId, slotDefinitionIds } = request.query;
    // A cache key only, never read back: the definitions in one order, so any order asked hits it.
    const key = JSON.stringify(['choices', sportLeagueId, [...slotDefinitionIds].sort()]);
    return { templates: await lists.get(key, now(), () => service.listChoices(sportLeagueId, slotDefinitionIds)) };
  }

  async function listTemplates(request: FastifyRequest<{ Querystring: ListContestConfigTemplatesQuery }>) {
    const { sportLeagueId } = request.query;
    return { templates: await lists.get(JSON.stringify(['league', sportLeagueId]), now(), () => service.listSportLeagueTemplates(sportLeagueId)) };
  }

  async function updateTemplate(
    request: FastifyRequest<{
      Params: { templateId: string };
      Body: UpdateContestConfigTemplateRequest;
    }>,
    reply: FastifyReply,
  ) {
    try {
      const template = await service.updateTemplate(
        request.params.templateId,
        request.body,
      );
      lists.clear();
      caches.catalog.clear();
      return { template };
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
