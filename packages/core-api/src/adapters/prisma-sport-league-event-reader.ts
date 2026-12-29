/**
 * Prisma adapter for SportLeagueEventReader (#1865, #1889, #3994): a league's events, one event and
 * its player rows as the root admin's League, Seasons and Event pages read them.
 */
import type { Prisma } from '@prisma/client';
import type { PlayerFieldRowIds, SportLeagueEventReader, SportLeaguePageEventRow } from '@poolmaster/shared/db';
import { TierSetKind, type EventName, type SeasonSlotEvent } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { eventNameIn, eventNamesOf } from './event-names';
import { NAMED_AT_OUR_KEYS_COUNT, nameableAtOurKeys } from './prisma-sync-provider';

const EVENT_SELECT = {
  id: true, name: true, sportLeagueId: true, sportLeagueSeasonId: true, startDate: true, endDate: true, status: true, releasedAt: true,
  autoReleaseCheckedAt: true, autoReleaseOutcome: true, autoReleaseFailedChecks: true,
  slots: { select: { sportLeagueSeasonCompetitionSlotId: true } },
  // Each count is a lateral subquery on the event, so every read of it joins (`NAMED_AT_OUR_KEYS_COUNT`).
  _count: NAMED_AT_OUR_KEYS_COUNT,
} as const satisfies Prisma.SportEventSelect;
type EventRow = Prisma.SportEventGetPayload<{ select: typeof EVENT_SELECT }>;

function toPageEventRow({ autoReleaseCheckedAt, autoReleaseOutcome, autoReleaseFailedChecks, slots, _count, ...event }: EventRow, names: ReadonlyMap<string, EventName>): SportLeaguePageEventRow {
  return {
    ...event,
    ...eventNameIn(names, event.id),
    seasonSlotIds: slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId),
    namedAtOurKeys: nameableAtOurKeys(_count),
    // The check constraint sets the time and the outcome together.
    lastReleaseCheck: autoReleaseCheckedAt === null || autoReleaseOutcome === null
      ? null
      : { checkedAt: autoReleaseCheckedAt, outcome: autoReleaseOutcome, failedChecks: autoReleaseFailedChecks },
  };
}

export class PrismaSportLeagueEventReader implements SportLeagueEventReader {
  constructor(private readonly prisma: ClientFor<'events'>) {}

  async findEventsOfLeague(sportLeagueId: string): Promise<SportLeaguePageEventRow[]> {
    const events = await this.prisma.sportEvent.findMany({ relationLoadStrategy: 'join', where: { sportLeagueId }, select: EVENT_SELECT, orderBy: [{ startDate: 'asc' }, { id: 'asc' }] });
    const names = await eventNamesOf(this.prisma, events);
    return events.map((event) => toPageEventRow(event, names));
  }

  async findEvent(sportEventId: string): Promise<SportLeaguePageEventRow | null> {
    const event = await this.prisma.sportEvent.findUnique({ relationLoadStrategy: 'join', where: { id: sportEventId }, select: EVENT_SELECT });
    return event === null ? null : toPageEventRow(event, await eventNamesOf(this.prisma, [event]));
  }

  async findEventSeason(sportEventId: string): Promise<Pick<SportLeaguePageEventRow, 'sportLeagueId' | 'sportLeagueSeasonId'> | null> {
    return this.prisma.sportEvent.findUnique({ where: { id: sportEventId }, select: { sportLeagueId: true, sportLeagueSeasonId: true } });
  }

  async findSlotEvents(sportEventIds: readonly string[]): Promise<SeasonSlotEvent[]> {
    if (sportEventIds.length === 0) return [];
    const events = await this.prisma.sportEvent.findMany({ where: { id: { in: [...sportEventIds] } }, select: { id: true, name: true, status: true, autoReleaseOutcome: true }, orderBy: { id: 'asc' } });
    const names = await eventNamesOf(this.prisma, events);
    return events.map((event) => ({ id: event.id, name: eventNameIn(names, event.id), status: event.status, autoReleaseOutcome: event.autoReleaseOutcome }));
  }

  async findPlayerRows(sportEventId: string): Promise<PlayerFieldRowIds[]> {
    const rows = await this.prisma.sportEventParticipant.findMany({
      relationLoadStrategy: 'join',
      where: { sportEventId, teamSportEventParticipantId: { not: null } },
      select: { id: true, participantId: true, status: true, teamSportEventParticipantId: true, teamRow: { select: { participantId: true } } },
    });
    return rows.flatMap((row) => (row.teamSportEventParticipantId === null || row.teamRow === null ? [] : [{
      sportEventParticipantId: row.id,
      participantId: row.participantId,
      status: row.status,
      teamSportEventParticipantId: row.teamSportEventParticipantId,
      teamId: row.teamRow.participantId,
    }]));
  }

  async findPlayerTierNumbers(sportEventId: string, seasonSlotId: string): Promise<ReadonlyMap<string, number | null>> {
    // One valuation per slot and row (a unique key).
    const tiers = await this.prisma.sportEventSlotParticipantValuation.findMany({
      where: { sportEventId, setKind: TierSetKind.PLAYER, slot: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } },
      select: { sportEventParticipantId: true, tier: { select: { tierNumber: true } } },
    });
    return new Map(tiers.map((valuation) => [valuation.sportEventParticipantId, valuation.tier?.tierNumber ?? null]));
  }
}
