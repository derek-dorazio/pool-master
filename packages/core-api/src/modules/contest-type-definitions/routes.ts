/**
 * What each contest type is (#4419): the one read of the `ContestTypeDefinition` set. The
 * definitions are fixed between deployments and loaded from a code package
 * (`packages/shared/domain/static-data/`), so there is no write: a definition changes by PR.
 */
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { listResponseRef } from '@poolmaster/shared/dto/summary-detail';
import { ContestTypeDefinitionListResponseSchema } from '@poolmaster/shared/dto/contest-type-definitions.dto';
// Registers ErrorEnvelope, which this module's route $refs (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { typedRoutes } from '../../core/typed-routes';
import { AccessRole } from '../../plugins/route-access';
import { createContestTypeDefinitionHandlers } from './handler';
import type { ContestTypeDefinitionService } from './service';

export interface ContestTypeDefinitionsModuleOptions {
  contestTypeDefinitionService: ContestTypeDefinitionService;
}

export function contestTypeDefinitionsModule(fastify: FastifyInstance, opts: ContestTypeDefinitionsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  const routes = typedRoutes(fastify);
  const handlers = createContestTypeDefinitionHandlers(opts.contestTypeDefinitionService);

  routes.get('/', {
    access: { roles: [AccessRole.SIGNED_IN] },
    noScreen: { decision: '#4419', why: 'It is how an agent or a root admin reads what each contest type is, through the API; a contest page reads its own contest\'s board, format and entry method from the contest.' },
    schema: {
      tags: ['Contest Type Definitions'],
      summary: 'List what each contest type is',
      description: 'The same answer for every viewer and every sport league. Any signed-in user may read it.',
      operationId: 'listContestTypeDefinitions',
      response: {
        200: listResponseRef(ContestTypeDefinitionListResponseSchema),
        401: schemaRef('ErrorEnvelope'),
      },
    },
    handler: handlers.listContestTypeDefinitions,
  });
}
