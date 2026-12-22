/**
 * Dates an event's Season slots from their placed Games (#2689). A slot's `startsAt` is the cutoff
 * of every contest covering it, so a kickoff the game slate moves moves it here, minutes after the
 * write, not at the next events sync. Once a slot has a Game with a kickoff its Games are its one
 * source: the events sync dates only a slot with none (`SyncSeasonSlot.datedByGames`), so the two
 * never date a slot differently. A COMPLETED slot keeps its dates (`slotDatesChange`); otherwise the
 * start follows the feed both ways, and the slot's lock, worked out next in the same derivation
 * (`EventDerivations`, #3117), keeps a passed lock where it was (#3078). A late game the feed still places in a COMPLETED slot is
 * the events sync's SLOT_CHANGED_AFTER_COMPLETED finding.
 */
import type { SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { slotDatesChange, slotDatesFromKickoffs, type BackgroundJobOutcome, type StartPrecision } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';

export interface SeasonSlotDatesServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findEventSlotKickoffs' | 'recordSyncedSlots'>;
  logger?: Pick<FastifyBaseLogger, 'info'>;
}

export class SeasonSlotDatesService {
  constructor(private readonly deps: SeasonSlotDatesServiceDeps) {}

  /**
   * Dates each synced slot of the events from its placed Games' kickoffs, earliest to latest, and
   * writes the slots whose dates changed: one read and one transaction however many events
   * (#3117). The derivation that runs it works out the moved slots' locks and tiebreaker games
   * itself, so the write raises nothing. Answers how many slots it moved. Run again, it moves
   * nothing.
   */
  async refreshFromGames(sportEventIds: readonly string[]): Promise<BackgroundJobOutcome> {
    const slots = await this.deps.seasons.findEventSlotKickoffs(sportEventIds);
    const slotDates: Array<{ seasonSlotId: string; startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; endsAtPrecision: StartPrecision }> = [];
    for (const slot of slots) {
      const dates = slotDatesFromKickoffs(slot.kickoffs);
      if (dates === null) continue;
      const change = slotDatesChange(slot, dates);
      if (change?.kind !== 'MOVE') continue;
      slotDates.push({ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision });
    }
    if (slotDates.length === 0) return { changedCount: 0 };
    await this.deps.seasons.recordSyncedSlots({ eventSlots: [], slotDates, confirmedWindows: [] });
    this.deps.logger?.info({ sportEventIds, slotDates }, 'Dated Season slots from their placed Games');
    return { changedCount: slotDates.length };
  }
}
