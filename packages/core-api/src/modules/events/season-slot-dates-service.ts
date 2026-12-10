/**
 * Dates an event's Season slots from their placed Games (#2689). A slot's `startsAt` is the cutoff
 * of every contest covering it, so a kickoff the game slate moves moves it here, minutes after the
 * write, not at the next events sync. Once a slot has a Game with a kickoff its Games are its one
 * source: the events sync dates only a slot with none (`SyncSeasonSlot.datedByGames`), so the two
 * never date a slot differently. A COMPLETED slot keeps its dates, and a posted start that has passed
 * never moves later (`slotDatesChange`); a late game the feed still places in a COMPLETED slot is
 * the events sync's SLOT_CHANGED_AFTER_COMPLETED finding.
 */
import type { SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../core/clock';
import { slotDatesChange, slotDatesFromKickoffs, type BackgroundJobOutcome } from '@poolmaster/shared/domain';
import { DomainEventType } from '../domain-events/domain-event';
import type { DomainEvents } from '../domain-events/domain-events';
import type { FastifyBaseLogger } from 'fastify';

export interface SeasonSlotDatesServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findEventSlotKickoffs' | 'recordSyncedSlots'>;
  /** What follows a slot's new dates (`SEASON_SLOTS_RESCHEDULED`): written with them. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  logger?: Pick<FastifyBaseLogger, 'info'>;
  /** The clock a slot's posted start is judged passed by (`slotDatesChange`). */
  now: Clock;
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
    let movedLater = false;
    const now = this.deps.now();
    for (const slot of slots) {
      const dates = slotDatesFromKickoffs(slot.kickoffs);
      if (dates === null) continue;
      const change = slotDatesChange(slot, { place: null, ...dates }, now);
      if (change?.kind !== 'MOVE') continue;
      slotDates.push({ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, endsAt: change.endsAt });
      if (slot.startsAt !== null && change.startsAt > slot.startsAt) movedLater = true;
    }
    if (slotDates.length === 0) return { changedCount: 0 };
    const rescheduled = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId, movedLater }] });
    await this.deps.seasons.recordSyncedSlots({ eventSlots: [], slotDates, confirmedWindows: [], jobs: rescheduled.jobs });
    rescheduled.queued();
    this.deps.logger?.info({ sportEventId, slotDates, movedLater }, 'Dated an event\'s Season slots from their placed Games');
    return { changedCount: slotDates.length };
  }
}
