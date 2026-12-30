/**
 * The Sport read (#236). Sports are seeded with the platform, so there is no write.
 * A root admin needs a sport's id to create a participant in it.
 */
import type { FastifyInstance } from 'fastify';
import { schemaRef } from '@poolmaster/shared/dto/schema-registry';
import { schemaComponentsPlugin } from '../../plugins/schema-components';
import '@poolmaster/shared/dto/sport-catalog.dto';
import type { SportListResponse } from '@poolmaster/shared/dto/sport-catalog.dto';
import { systemClock, type Clock } from '../../core/clock';
import type { ReadCache } from '../../core/read-cache';
import type { SportRepository } from '@poolmaster/shared/db';
import { mapSportToDto } from '../../mappers';
import { AccessRole } from '../../plugins/route-access';

export interface SportsModuleOptions {
  sports: Pick<SportRepository, 'findAll'>;
  /** The sports list this container read lately (#1181), built by the composition root (#3244). */
  sportListCache: ReadCache<SportListResponse>;
}

export function sportsModule(fastify: FastifyInstance, opts: SportsModuleOptions): void {
  void fastify.register(schemaComponentsPlugin);
  // Seeded with the platform and never written, so one read per TTL serves every request (#1181).
  const { sports, sportListCache: lists } = opts;

  fastify.get('/', {
    access: { roles: [AccessRole.SIGNED_IN] },
    schema: {
      tags: ['Sports'],
      summary: 'List sports',
      description: 'Every sport the platform runs contests on. Any signed-in user may read it.',
      operationId: 'listSports',
      response: { 200: schemaRef('SportListResponse') },
    },
    handler: listSports(sports, lists, systemClock),
  });
}

/** The sports list, kept in `lists` for its TTL as of `now`. */
function listSports(sports: Pick<SportRepository, 'findAll'>, lists: ReadCache<SportListResponse>, now: Clock): () => Promise<SportListResponse> {
  return () => lists.get('', now(), async () => ({ sports: (await sports.findAll()).map(mapSportToDto) }));
}
