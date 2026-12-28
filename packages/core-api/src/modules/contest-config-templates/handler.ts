import type { Clock } from '../../core/clock';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type {
  ContestConfigTemplateChoiceDto,
  ContestConfigTemplateDto,
  ContestTypesCatalogResponse,
  HowToPlayCatalogResponse,
  UpdateContestConfigTemplateRequest,
  ListContestConfigTemplateChoicesQuery,
  ListContestConfigTemplatesQuery,
} from '@poolmaster/shared/dto';
import { toContestTypesCatalogResponse, toHowToPlayCatalogResponse } from '../../mappers/contest-management.mapper';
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
  /** The root admin League page's lists, by sport league. */
  lists: ReadCache<ContestConfigTemplateDto[]>;
  /** Create contest's choices, by event's league and slot definitions. */
  choices: ReadCache<ContestConfigTemplateChoiceDto[]>;
  /**
   * The contest types pages' one grouping, both pages' answers built from it. A sport league save
   * clears it too, since it lists only switched-on leagues (`sportLeaguesModule`).
   */
  catalog: ReadCache<ContestTypeCatalogSport[]>;
}

export function createContestConfigTemplateHandlers(
  service: ContestConfigTemplateService,
  caches: ContestConfigTemplateReadCaches,
  now: Clock,
) {
  const lists = caches.lists;
  return {
    getHowToPlayCatalog,
    getContestTypesCatalog,
    listChoices,
    listTemplates,
    updateTemplate,
  };

  /** The contest types pages' one grouping, read once for both answers. */
  function catalog() {
    return caches.catalog.get('catalog', now(), () => service.contestTypeCatalog());
  }

  /** How to Play's answer, one for everyone. */
  async function getHowToPlayCatalog(): Promise<HowToPlayCatalogResponse> {
    return toHowToPlayCatalogResponse(await catalog());
  }

  /** A league's Contest types answer, one for everyone. */
  async function getContestTypesCatalog(): Promise<ContestTypesCatalogResponse> {
    return toContestTypesCatalogResponse(await catalog());
  }

  async function listChoices(request: FastifyRequest<{ Querystring: ListContestConfigTemplateChoicesQuery }>) {
    const { sportLeagueId, slotDefinitionIds } = request.query;
    // A cache key only, never read back: the definitions in one order, so any order asked hits it.
    const key = JSON.stringify([sportLeagueId, [...slotDefinitionIds].sort()]);
    return { templates: await caches.choices.get(key, now(), () => service.listChoices(sportLeagueId, slotDefinitionIds)) };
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
      caches.choices.clear();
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
