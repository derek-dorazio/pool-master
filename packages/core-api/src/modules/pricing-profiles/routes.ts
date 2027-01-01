/**
 * What each pricing profile is (#4427): the one read of the `PricingProfileDefinition` set. The
 * definitions are fixed between deployments and loaded from a code package
 * (`packages/shared/domain/static-data/`), so there is no write: a definition changes by PR. Which
 * profile a sport league names is the league's own setting (`updateSportLeague`).
 */
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the components this module's route $refs (#192).
import '@poolmaster/shared/dto';
import { errorResponses, schemaComponentsPlugin } from '../../plugins/schema-components';
import { AccessRole } from '../../plugins/route-access';
import { createPricingProfileHandlers } from './handler';
import type { PricingProfileDefinitionService } from './service';

export interface PricingProfilesModuleOptions {
  pricingProfileDefinitionService: PricingProfileDefinitionService;
}

export function pricingProfilesModule(fastify: FastifyInstance, opts: PricingProfilesModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const handlers = createPricingProfileHandlers(opts.pricingProfileDefinitionService);

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Pricing profiles'],
      summary: 'List pricing profiles',
      description: 'What each pricing profile is, the default first: the choices for a sport league\'s pricing profile. The facts are fixed between deployments and the same for every sport league; nothing creates, edits or deletes one in the app. '
        + 'Don\'t use for: which profile a sport league names, which its settings send as pricingProfile (getSportLeagueSettings); or an event\'s own salary cap, kept when its prices were worked out (getEvent). Root admin only.',
      operationId: 'listPricingProfiles',
      response: { 200: schemaRef('PricingProfileListResponse'), ...errorResponses(401, 403) },
    },
    handler: handlers.listPricingProfiles,
  });
}
