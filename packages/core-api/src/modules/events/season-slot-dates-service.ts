/**
 * Dates an event's Season slots from their placed Games (#2689). A slot's `startsAt` is the cutoff
 * of every contest covering it, so a kickoff the game slate moves moves it here, minutes after the
 * write, not at the next events sync. Once a slot has a Game with a kickoff its Games are its one
 * source: the events sync dates only a slot with none (`SyncSeasonSlot.datedByGames`), so the two
 * never date a slot differently. A COMPLETED slot keeps its dates (`slotDatesChange`); otherwise the
 * start follows the feed both ways, and the slot's lock, refreshed by the jobs the move queues,
 * keeps a passed lock where it was (#3078). A late game the feed still places in a COMPLETED slot is
 * the events sync's SLOT_CHANGED_AFTER_COMPLETED finding.
 */
import type { SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { slotDatesChange, slotDatesFromKickoffs, type BackgroundJobOutcome } from '@poolmaster/shared/domain';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { FastifyBaseLogger } from 'fastify';

export interface SeasonSlotDatesServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findEventSlotKickoffs' | 'recordSyncedSlots'>;
  /** What follows a slot's new dates (`SEASON_SLOTS_RESCHEDULED`): written with them. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: Pick<FastifyBaseLogger, 'info'>;
}

export class SeasonSlotDatesService {
  constructor(private readonly deps: SeasonSlotDatesServiceDeps) {}

  /**
   * Dates each synced slot of the event from its placed Games' kickoffs, earliest to latest, and
   * writes the slots whose dates changed with `SEASON_SLOTS_RESCHEDULED`'s jobs: one read, then
   * one transaction. Answers how many slots it moved. Run again, it moves nothing.
   */
  async refreshFromGames(sportEventId: string): Promise<BackgroundJobOutcome> {
    const slots = await this.deps.seasons.findEventSlotKickoffs(sportEventId);
    const slotDates: Array<{ seasonSlotId: string; startsAt: Date; endsAt: Date }> = [];
    for (const slot of slots) {
      const dates = slotDatesFromKickoffs(slot.kickoffs);
      if (dates === null) continue;
      const change = slotDatesChange(slot, { place: null, ...dates });
      if (change?.kind !== 'MOVE') continue;
      slotDates.push({ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, endsAt: change.endsAt });
    }
    if (slotDates.length === 0) return { changedCount: 0 };
    const rescheduled = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId }] });
    await this.deps.seasons.recordSyncedSlots({ eventSlots: [], slotDates, confirmedWindows: [], jobs: rescheduled.jobs });
    rescheduled.queued();
    this.deps.logger?.info({ sportEventId, slotDates }, 'Dated an event\'s Season slots from their placed Games');
    return { changedCount: slotDates.length };
  }
}
