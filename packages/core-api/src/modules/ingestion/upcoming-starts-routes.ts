/**
 * Upcoming starts route (#3065, epic #3063), mounted at /api/v1/ingestion/upcoming-starts: the root
 * admin's watch of every synced slot and Game starting soon. Root admin only.
 */
import type { FastifyInstance } from 'fastify';
// Registers ErrorEnvelope, which this module's error responses $ref (#192).
import '@poolmaster/shared/dto/errors.dto';
// Registers the named components this route $refs.
import '@poolmaster/shared/dto/upcoming-starts.dto';
import type { UpcomingStartsQuery } from '@poolmaster/shared/dto';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { toUpcomingStartsResponse } from '../../mappers/upcoming-starts.mapper';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import { type UpcomingStartsService } from './upcoming-starts-service';
import { AccessRole } from '../../plugins/route-access';

export interface UpcomingStartsModuleOptions {
  upcomingStarts: UpcomingStartsService;
}

export function upcomingStartsModule(fastify: FastifyInstance, opts: UpcomingStartsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);

  const envelope = schemaRef('ErrorEnvelope');

  fastify.get<{ Querystring: UpcomingStartsQuery }>('/', {
    access: { roles: [AccessRole.ROOT_ADMIN] },
    schema: {
      tags: ['Ingestion'],
      summary: 'List upcoming starts',
      description: 'Every Season slot of a synced league whose posted start is from 12 hours ago to the end of the horizon (48 hours ahead, or 7 days for horizon NEXT_7_DAYS, #3308), and every Game whose own kickoff is, grouped under its slot; plus every slot or Game holding an open start finding (START_TIME_MISSING, GAME_KICKOFF_MISSING, SLOT_GAMES_NOT_PLACED_AT_START) at any age (#3065). '
        + 'Each row carries where it stands against its posted start (watchState) and the actions it offers, both decided here; the slots that need a look now come first, and stateCounts says how many rows are in each state shown above the list. Test slots are left out. Never paged. Root admin only.',
      operationId: 'listUpcomingStarts',
      querystring: schemaRef('UpcomingStartsQuery'),
      response: { 200: schemaRef('UpcomingStartsResponse'), 400: envelope, 401: envelope, 403: envelope, 429: envelope },
    },
  }, async (request, reply) => {
    const starts = await opts.upcomingStarts.list(request.query.horizon);
    request.log.info({ action: 'ingestion.upcomingStarts.listed', horizon: starts.horizon, count: starts.slots.length }, 'Listed upcoming starts');
    return reply.send(toUpcomingStartsResponse(starts));
  });
}
