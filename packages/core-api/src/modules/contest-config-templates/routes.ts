/**
 * ContestConfigTemplate's operations. Templates are global under A11 — platform-seeded, no owner,
 * identical for every viewer — so anyone reads them, signed in or not (#803: the public How to Play
 * page), through the one list (#245) that the commissioner's create flow, the league's contest
 * types page and the root-admin screens all call; the write is root-admin
 * only, guarded like every other global-object write. The write lived at
 * /api/v1/admin/contest-config-templates as `adminUpdateContestConfigTemplate` until #248, the
 * last route under /admin: the permission, not the place, is what makes it an admin operation.
 */
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
import type { ContestConfigTemplateDto } from '@poolmaster/shared/dto';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import type { CdnInvalidator } from '../../core/cdn-invalidator';
import { PublicReadPath, readPublicReadCacheTtlMs } from '../../core/public-cache';
import { ReadCache } from '../../core/read-cache';
import { getAppPrisma } from '../../core/prisma-context';
import { PrismaClutchCardOfferingReader, PrismaContestConfigTemplateRepository, PrismaPollRankReader } from '../../adapters';
import { createContestConfigTemplateHandlers } from './handler';
import { ContestConfigTemplateService } from './service';
import { AccessRole, PublicReason } from '../../plugins/route-access';

export interface ContestConfigTemplatesModuleOptions {
  cdn: CdnInvalidator;
}

export function contestConfigTemplatesModule(fastify: FastifyInstance, opts: ContestConfigTemplatesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handlers = createContestConfigTemplateHandlers(new ContestConfigTemplateService(
    new PrismaContestConfigTemplateRepository(getAppPrisma(fastify)),
    new PrismaClutchCardOfferingReader(getAppPrisma(fastify)),
    new PrismaPollRankReader(getAppPrisma(fastify)),
    fastify.log,
  ), new ReadCache<ContestConfigTemplateDto[]>(readPublicReadCacheTtlMs(process.env)), systemClock);

  // A template update that lands changes How to Play and the event pages that offer it (#1181).
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'PUT' && reply.statusCode < 400) {
      opts.cdn.invalidate([PublicReadPath.CONTEST_CONFIG_TEMPLATES, PublicReadPath.EVENT_PAGES]);
    }
    return payload;
  });

  fastify.get('/', {
    // #803 — platform-seeded product copy read by the public How to Play page, identical for every viewer.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Contest Config Templates'],
      summary: 'List contest configuration templates',
      description:
        'The seeded configurations a contest can be created from. Anyone may read them, signed in or not: they are product copy shown on the public How to Play page. The query asks one of three questions: one sport league\'s templates, active or not (sportLeagueId); every active template (active=true); or Create contest\'s choices, the sport league\'s active templates covering one of the chosen event\'s slot definitions (sportLeagueId and slotDefinitionIds). Any other combination is refused (400 CONTEST_CONFIG_TEMPLATE_LIST_QUERY_UNSUPPORTED).',
      operationId: 'listContestConfigTemplates',
      querystring: schemaRef('ListContestConfigTemplatesQuery'),
      response: {
        200: schemaRef('ContestConfigTemplateListResponse'),
        400: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.listTemplates,
  });

  fastify.put('/:templateId', {
    schema: {
      tags: ['Contest Config Templates'],
      summary: 'Update a contest configuration template',
      description:
        'Updates a seeded template that future contests are created from. Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise); contests already created from it keep their own configuration. A configuration must be the template\'s own contest type\'s rules (422 CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH otherwise). The slots it lists must be its own sport league\'s (422 CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT), all in one competition for ALL_LISTED and FROM_SLOT, since no contest crosses competitions (422 CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS), and fit its coverage: ALL_LISTED lists one event\'s slots (422 CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS), and a bracket only knockout slots (422 CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT). A configuration\'s scoring settings must be the template\'s own scoring definition\'s (422 CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH otherwise). Setting isDefault unsets the default its sport league and contest type had.',
      operationId: 'updateContestConfigTemplate',
      body: schemaRef('UpdateContestConfigTemplateRequest'),
      response: {
        200: schemaRef('ContestConfigTemplateResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.ROOT_ADMIN] },
    handler: handlers.updateTemplate,
  });
}
