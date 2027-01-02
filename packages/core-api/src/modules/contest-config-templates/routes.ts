/**
 * ContestConfigTemplate's operations. Templates are global under A11 — platform-seeded, no owner,
 * identical for every viewer — so anyone reads them, signed in or not (#803: the public How to Play
 * page). Each read answers one question (#2984, #3977): the contest types pages' catalog, one sport
 * league's templates for the root admin, and Create contest's choices on an event; the write is root-admin
 * only, guarded like every other global-object write. The write lived at
 * /api/v1/admin/contest-config-templates as `adminUpdateContestConfigTemplate` until #248, the
 * last route under /admin: the permission, not the place, is what makes it an admin operation.
 */
import { systemClock } from '../../core/clock';
import type { FastifyInstance } from 'fastify';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import type { CdnInvalidator } from '../../core/cdn-invalidator';
import { PublicReadPath } from '../../core/public-cache';
import { createContestConfigTemplateHandlers, type ContestConfigTemplateReadCaches } from './handler';
import type { ContestConfigTemplateService } from './service';
import { AccessRole, PublicReason } from '../../plugins/route-access';

export interface ContestConfigTemplatesModuleOptions {
  cdn: CdnInvalidator;
  contestConfigTemplateService: ContestConfigTemplateService;
  /** The public reads this container answered lately (#1181), built by the composition root (#3244). */
  contestConfigTemplateReadCaches: ContestConfigTemplateReadCaches;
}

export function contestConfigTemplatesModule(fastify: FastifyInstance, opts: ContestConfigTemplatesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const handlers = createContestConfigTemplateHandlers(opts.contestConfigTemplateService, opts.contestConfigTemplateReadCaches, systemClock);

  // A template update that lands changes How to Play and the event pages that offer it (#1181).
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'PUT' && reply.statusCode < 400) {
      opts.cdn.invalidate([PublicReadPath.CONTEST_CONFIG_TEMPLATES, PublicReadPath.EVENT_PAGES]);
    }
    return payload;
  });

  fastify.get('/how-to-play', {
    // #803, #3977 — platform-seeded product copy read by the public How to Play page, identical for every viewer.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Contest Config Templates'],
      summary: 'Read How to Play\'s contest types',
      description:
        'How to Play\'s contest types (#3977). First every way to play across all sports (`waysToPlay`), with the sports and leagues that offer each; then every sport with a switched-on sport league that has an active setup, in the sports\' display order, with its formats each shown by one setup; then each such sport league in the platform order with its formats, each shown by its default (else its first setup). '
        + 'Each setup is its id, key, name and description only: no slots, rules or scoring, and no other setups of a format, which the page never shows. Built from the same grouping as getContestTypesCatalog, so the two pages agree. A player-pick setup of a league that does not offer the Clutch Card is left out, as Create contest leaves it out (#2030). Anyone may read it, signed in or not. '
        + 'Don\'t use for: a league\'s Contest types page, which lists every setup (getContestTypesCatalog); what a contest is made from (listContestConfigTemplateChoices on an event); or the root admin\'s list of a sport league\'s setups (listContestConfigTemplates).',
      operationId: 'getHowToPlayCatalog',
      response: { 200: schemaRef('HowToPlayCatalogResponse') },
    },
    handler: handlers.getHowToPlayCatalog,
  });

  fastify.get('/contest-types', {
    // #3977 — platform-seeded product copy read by a league's Contest types page, identical for every viewer.
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Contest Config Templates'],
      summary: 'Read the Contest types page\'s setups',
      description:
        'A league\'s Contest types page (#3977): every switched-on sport league that has an active setup, by sport in the sports\' display order, then the platform order, each with its formats in its own order, one tile each led by its default (else its first setup), with its other setups of the format as variations. '
        + 'Each setup is its id, key, name and description only: no slots, rules or scoring. Built from the same grouping as getHowToPlayCatalog, so the two pages agree. A player-pick setup of a league that does not offer the Clutch Card is left out (#2030). The page shows it as sent. Anyone may read it, signed in or not. '
        + 'Don\'t use for: How to Play, which shows one setup per format (getHowToPlayCatalog); what a contest is made from (listContestConfigTemplateChoices on an event); the root admin\'s list of a sport league\'s setups (listContestConfigTemplates); or what a contest type itself is, its facts with no words and no sport league (listContestTypeDefinitions).',
      operationId: 'getContestTypesCatalog',
      response: { 200: schemaRef('ContestTypesCatalogResponse') },
    },
    handler: handlers.getContestTypesCatalog,
  });

  fastify.get('/choices', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Contest Config Templates'],
      summary: 'List Create contest\'s template choices on an event',
      description:
        'Create contest\'s choices for one event: its sport league\'s active templates covering one of its slot definitions (#2010), with their rules and scoring, in the catalog order. No template\'s slots, which the read matched to the event and Set up never shows. Another league\'s template is never listed, whatever it covers. Anyone may read them, signed in or not. '
        + 'Don\'t use for: the contest types pages (getHowToPlayCatalog, getContestTypesCatalog), or a sport league\'s templates active or not, with their slots (listContestConfigTemplates).',
      operationId: 'listContestConfigTemplateChoices',
      querystring: schemaRef('ListContestConfigTemplateChoicesQuery'),
      response: { 200: schemaRef('ContestConfigTemplateChoiceListResponse'), 400: schemaRef('ErrorEnvelope') },
    },
    handler: handlers.listChoices,
  });

  fastify.get('/', {
    access: { roles: [AccessRole.PUBLIC], reason: PublicReason.REFERENCE_DATA },
    schema: {
      tags: ['Contest Config Templates'],
      summary: 'List a sport league\'s contest configuration templates',
      description:
        'One sport league\'s templates, active or not, whole, in the catalog order: the root admin League page. Anyone may read them, signed in or not: they are platform reference data. '
        + 'Don\'t use for: the contest types pages (getHowToPlayCatalog, getContestTypesCatalog), or Create contest\'s choices on an event (listContestConfigTemplateChoices, active ones covering its slots).',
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
        'Updates a seeded template that future contests are created from. Root admin only (403 ROOT_ADMIN_ACCESS_REQUIRED otherwise); contests already created from it keep their own configuration. A configuration must be the template\'s own contest type\'s rules (422 CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH otherwise). The slots it lists must be its own sport league\'s (422 CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT), all in one competition for ALL_LISTED and FROM_SLOT, since no contest but a whole-Season one crosses competitions (422 CONTEST_CONFIG_TEMPLATE_SPANS_COMPETITIONS), and fit its coverage: ALL_LISTED lists one event\'s slots (422 CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS), a bracket only knockout slots (422 CONTEST_CONFIG_TEMPLATE_BRACKET_OUTSIDE_KNOCKOUT), and SEASON, every listed slot of the Season, is taken only by a contest type that allows it (422 CONTEST_CONFIG_TEMPLATE_SEASON_NOT_ALLOWED). The coverage mode cannot change once a contest was made from the template (409 CONTEST_CONFIG_TEMPLATE_COVERAGE_MODE_IN_USE). A configuration\'s scoring settings must be the template\'s own scoring definition\'s (422 CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH otherwise). Setting isDefault unsets the default its sport league and contest type had.',
      operationId: 'updateContestConfigTemplate',
      body: schemaRef('UpdateContestConfigTemplateRequest'),
      response: {
        200: schemaRef('ContestConfigTemplateResponse'),
        400: schemaRef('ErrorEnvelope'),
        401: schemaRef('ErrorEnvelope'),
        403: schemaRef('ErrorEnvelope'),
        404: schemaRef('ErrorEnvelope'),
        409: schemaRef('ErrorEnvelope'),
        422: schemaRef('ErrorEnvelope'),
      },
    },
    access: { roles: [AccessRole.ROOT_ADMIN] },
    handler: handlers.updateTemplate,
  });
}
