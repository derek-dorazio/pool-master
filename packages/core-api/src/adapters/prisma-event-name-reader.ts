/** Prisma adapter for EventNameReader (#2314): the names of events other owners' rows are about. */
import type { EventNameReader, EventNameRow } from '@poolmaster/shared/db';
import type { EventName } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { eventNamesOf } from './event-names';

export class PrismaEventNameReader implements EventNameReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  namesOf(events: readonly EventNameRow[]): Promise<ReadonlyMap<string, EventName>> {
    return eventNamesOf(this.prisma, events);
  }
}
