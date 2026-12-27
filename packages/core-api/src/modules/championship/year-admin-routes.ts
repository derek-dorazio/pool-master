/**
 * The root admin's championship years (#2666), under /api/v1/championship-years: read only, since
 * the hourly year check settles a year on its own.
 */
import type { FastifyInstance } from 'fastify';
import type { ChampionshipYearAdminListResponse } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
// Registers the named components these routes $ref (#192).
import '@poolmaster/shared/dto';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { toChampionshipYearAdminDto } from '../../mappers';
import type { ChampionshipYearAdminService } from './year-admin-service';
import { AccessRole } from '../../plugins/route-access';

export interface ChampionshipYearsAdminModuleOptions {
  championshipYearsAdmin: Pick<ChampionshipYearAdminService, 'listYears'>;
}

export function championshipYearsAdminModule(fastify: FastifyInstance, opts: ChampionshipYearsAdminModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  fastify.get('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Championship years'],
      summary: 'List the championship years',
      description: 'Every global championship year, newest first: OPEN, CLOSING once its leagues\' year ends are queued (nothing changes its events or results from then), or SETTLED with when; its settle date (its latest real slot end plus that league\'s stat correction window; null while a real slot of it has no end date), and the counted contests not yet final of a year not SETTLED, which hold it open past that date. Read only: the hourly year check settles a year on its own. A constant number of queries however many years and contests. Root admin only.',
      operationId: 'listPlatformChampionshipYears',
      response: { 200: schemaRef('ChampionshipYearAdminListResponse'), 401: schemaRef('ErrorEnvelope'), 403: schemaRef('ErrorEnvelope') },
    },
    handler: async (): Promise<ChampionshipYearAdminListResponse> => ({
      championshipYears: (await opts.championshipYearsAdmin.listYears()).map(toChampionshipYearAdminDto),
    }),
  });
}
