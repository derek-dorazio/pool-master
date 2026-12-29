/** Prisma adapter for ChampionshipEventReader (#3998): the events on the Season slots a contest or a cup covers. */

import type { ChampionshipEventReader, SlotEventName } from '@poolmaster/shared/db';
import { FROZEN_CHAMPIONSHIP_YEAR_STATUSES } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { eventNameIn, eventNamesOf } from './event-names';

export class PrismaChampionshipEventReader implements ChampionshipEventReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findNamesOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, SlotEventName>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportEventSlot.findMany({
      where: onSlots(seasonSlotIds),
      select: { sportLeagueSeasonCompetitionSlotId: true, sportEvent: { select: { id: true, name: true } } },
    });
    const names = await eventNamesOf(this.prisma, rows.map((row) => row.sportEvent));
    return new Map(rows.map(({ sportLeagueSeasonCompetitionSlotId, sportEvent }) => [sportLeagueSeasonCompetitionSlotId, { sportEventId: sportEvent.id, name: eventNameIn(names, sportEvent.id) }] as const));
  }

  async findStartsOnSlots(seasonSlotIds: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    if (seasonSlotIds.length === 0) return new Map();
    const rows = await this.prisma.sportEventSlot.findMany({
      where: onSlots(seasonSlotIds),
      select: { sportLeagueSeasonCompetitionSlotId: true, sportEvent: { select: { startDate: true } } },
    });
    return new Map(rows.map((row) => [row.sportLeagueSeasonCompetitionSlotId, row.sportEvent.startDate] as const));
  }

  async findFrozen(sportEventIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (sportEventIds.length === 0) return new Set();
    const rows = await this.prisma.sportEvent.findMany({
      where: { id: { in: [...sportEventIds] }, sportLeagueSeason: { year: { status: { in: [...FROZEN_CHAMPIONSHIP_YEAR_STATUSES] } } } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }
}

/**
 * The events on these Season slots. Asked through the slot, whose Season the slot's event is found
 * by: the index on an event's slots leads on the Season, so a slot's id alone reads every one.
 */
function onSlots(seasonSlotIds: readonly string[]) {
  return { seasonSlot: { id: { in: [...new Set(seasonSlotIds)] } } };
}
