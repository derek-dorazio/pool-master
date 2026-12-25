/**
 * Customers module (#1882) — the root admin's grids of every league and every user. Mounted at
 * /api/v1/customers. Root admin only.
 */

import type { FastifyInstance } from 'fastify';
import type { CustomerLeagueListResponse, CustomerUserListResponse } from '@poolmaster/shared/dto';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this module's routes $ref (#192).
import '@poolmaster/shared/dto/customers.dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { toCustomerLeagueDto, toCustomerUserDto } from '../../mappers';
import type { CustomerService } from './customer-service';
import { AccessRole } from '../../plugins/route-access';
import type { ReadsWhole } from '../../core/reads-whole';

/** The Customers › Leagues grid reads every league (#2825); its repository test runs under the same declaration. */
export const CUSTOMER_LEAGUES_READ_WHOLE: ReadsWhole = {
  table: 'leagues',
  why: 'the Customers grid loads every league and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260).',
};

/** The Customers › Users grid reads every user (#2825); its repository test runs under the same declaration. */
export const CUSTOMER_USERS_READ_WHOLE: ReadsWhole = {
  table: 'users',
  why: 'the Customers grid loads every user and filters in the browser, with no server paging or search (Derek, 2026-11-18; decisions log #3260).',
};

export interface CustomersModuleOptions {
  customers: CustomerService;
}


export function customersModule(fastify: FastifyInstance, opts: CustomersModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');
  const errors = { 401: envelope, 403: envelope, 429: envelope };

  fastify.get('/leagues', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    readsWhole: CUSTOMER_LEAGUES_READ_WHOLE,
    schema: {
      tags: ['Customers'],
      summary: 'List every league for the Customers grid',
      description: 'Every league on the platform, active or not, by name: never paged and never searched on the server, since the grid filters on the client. '
        + 'Each row carries its plan, owner (its longest-serving active commissioner), active member and open-or-live contest counts, and when its Premium preview ends. '
        + 'Read from four queries, however many leagues. Change the plan with updateLeaguePlan and the preview with extendLeaguePlanRenewal. Root admin only.',
      operationId: 'listCustomerLeagues',
      response: { 200: schemaRef('CustomerLeagueListResponse'), ...errors },
    },
    handler: async (): Promise<CustomerLeagueListResponse> => ({
      leagues: (await opts.customers.listLeagues()).map(toCustomerLeagueDto),
    }),
  });

  fastify.get('/users', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    readsWhole: CUSTOMER_USERS_READ_WHOLE,
    schema: {
      tags: ['Customers'],
      summary: 'List every user for the Customers grid',
      description: 'Every user on the platform, active or not, by last then first name: never paged and never searched on the server, since the grid filters on the client. '
        + 'Each row carries its role, status, the leagues it is an active member of, when it joined and when it last signed in. '
        + 'Read from two queries, however many users. Change the name with updateUserProfile and the role with setUserRootAdmin. Root admin only.',
      operationId: 'listCustomerUsers',
      response: { 200: schemaRef('CustomerUserListResponse'), ...errors },
    },
    handler: async (): Promise<CustomerUserListResponse> => ({
      users: (await opts.customers.listUsers()).map(toCustomerUserDto),
    }),
  });
}
