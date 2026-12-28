/** Prisma adapter for EventNameReader (#2314): the names of events other owners' rows are about. */
import type { EventNameReader, EventNameRow, NamedLeagueEvent } from '@poolmaster/shared/db';
import type { EventName } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { eventNameIn, eventNamesOf } from './event-names';

export class PrismaEventNameReader implements EventNameReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  namesOf(events: readonly EventNameRow[]): Promise<ReadonlyMap<string, EventName>> {
    return eventNamesOf(this.prisma, events);
  }

  async findNamed(sportEventIds: readonly string[]): Promise<ReadonlyMap<string, NamedLeagueEvent>> {
    if (sportEventIds.length === 0) return new Map();
    const events = await this.prisma.sportEvent.findMany({ where: { id: { in: [...new Set(sportEventIds)] } }, select: { id: true, name: true, sportLeagueId: true } });
    const names = await eventNamesOf(this.prisma, events);
    return new Map(events.map(({ id, sportLeagueId }) => [id, { name: eventNameIn(names, id), sportLeagueId }] as const));
  }
}
