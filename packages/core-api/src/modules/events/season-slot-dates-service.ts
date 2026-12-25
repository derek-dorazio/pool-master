/**
 * Dates an event's Season slots from their placed Games (#2689). A slot's `startsAt` is the cutoff
 * of every contest covering it, so a kickoff the game slate moves moves it here, minutes after the
 * write, not at the next events sync. Once a slot has a Game with a kickoff its Games are its one
 * source: the events sync dates only a slot with none (`SyncSeasonSlot.datedByGames`), so the two
 * never date a slot differently. A COMPLETED slot keeps its dates (`slotDatesChange`); otherwise the
 * start follows the feed both ways, and the slot's lock, worked out next in the same derivation
 * (`EventDerivations`, #3117), keeps a passed lock where it was (#3078). A late game the feed still places in a COMPLETED slot is
 * the events sync's SLOT_CHANGED_AFTER_COMPLETED finding.
 *
 * A Game's timed kickoff counts as the feed's timed start of its slot (#3498): it replaces a root
 * admin's start fill and closes it, flagged where it differs, by the one rule of both the slot's
 * feed writers (`fedSlotStarts`). A Game with no kickoff, or a day only, leaves the fill standing.
 * The fills are read with no lock of their own: a fill is entered only while its slot has no Game
 * placed, under the slot's event's lock that every writer of its Games holds, so no entry runs
 * between this read and the write (taking the Season's lock here would break the lock order, as
 * the event's is already held).
 */
import type { AdminOverrideRepository, SportLeagueSeasonRepository, SyncedSlotsRecord } from '@poolmaster/shared/db';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { AdminOverrideFact, AdminOverrideSubject, slotDatesChange, slotDatesFromKickoffs, type BackgroundJobOutcome, type StartPrecision } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { AutoWriteDecision } from '../admin-overrides/decide-auto-write';
import { fedSlotStarts } from './season-slot-start-service';

export interface SeasonSlotDatesServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findEventSlotKickoffs' | 'recordSyncedSlots'>;
  /** The root admins' start fills of the slots (#3498). */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOn'>;
  /** What follows slots' dates moving (#3884): an event page shows its offer's slot's dates. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** A replaced fill's warning, and a closed fill's findings resolved, in the write's unit of work. */
  findings: Pick<ProviderSyncFindingService, 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  now: () => Date;
  logger?: Pick<FastifyBaseLogger, 'info'>;
}

export class SeasonSlotDatesService {
  constructor(private readonly deps: SeasonSlotDatesServiceDeps) {}

  /**
   * The sync's one write of Season slots' dates (#3884), from their Games here or the feed's dates
   * in the events sync (`importProviderSeason`), with the event slots and windows it records
   * beside them. Each slot date given is a move (`slotDatesChange`), so SEASON_SLOT_DATES_MOVED is
   * said with them, once for the write.
   */
  async record(input: Omit<SyncedSlotsRecord, 'jobs'>): Promise<void> {
    const followUps = input.slotDates.length === 0 ? null : await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: input.slotDates.map(({ seasonSlotId }) => seasonSlotId) });
    await this.deps.seasons.recordSyncedSlots({ ...input, jobs: followUps?.jobs ?? [] });
    followUps?.queued();
  }

  /**
   * Dates each synced slot of the events from its placed Games' kickoffs, earliest to latest, and
   * writes the slots whose dates changed: one read and one transaction however many events
   * (#3117). The derivation that runs it works out the moved slots' locks and tiebreaker games
   * itself, so the write raises nothing. Answers how many slots it moved. Run again, it moves
   * nothing.
   */
  async refreshFromGames(sportEventIds: readonly string[]): Promise<BackgroundJobOutcome> {
    const slots = await this.deps.seasons.findEventSlotKickoffs(sportEventIds);
    const dated = slots.flatMap((slot) => {
      const dates = slotDatesFromKickoffs(slot.kickoffs);
      return dates === null ? [] : [{ slot, dates }];
    });
    const fills = dated.length === 0 ? [] : await this.deps.overrides.standingOverridesOn(AdminOverrideSubject.SEASON_SLOT, dated.map(({ slot }) => slot.seasonSlotId));
    const decided = fedSlotStarts(fills, dated.map(({ slot, dates }) => ({
      seasonSlotId: slot.seasonSlotId,
      stored: slot.startsAt === null || slot.startsAtPrecision === null ? null : { at: slot.startsAt, precision: slot.startsAtPrecision },
      play: dates,
    })));
    const kept = new Map(decided.met.flatMap((met) => (met.decision === AutoWriteDecision.KEEP_ENTRY ? [[met.seasonSlotId, met.play] as const] : [])));
    const slotDates: Array<{ seasonSlotId: string; startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; endsAtPrecision: StartPrecision }> = [];
    for (const { slot, dates } of dated) {
      const change = slotDatesChange(slot, kept.get(slot.seasonSlotId) ?? dates);
      if (change?.kind !== 'MOVE') continue;
      slotDates.push({ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision });
    }
    if (slotDates.length === 0 && decided.effects.length === 0) return { changedCount: 0 };
    await this.record({ eventSlots: [], slotDates, confirmedWindows: [], startFills: { at: this.deps.now(), effects: decided.effects } });
    // A replaced fill's warning names the slot's event, whose Game replaced it.
    const eventOf = new Map(dated.map(({ slot }) => [slot.seasonSlotId, slot.sportEventId] as const));
    for (const fill of fills) {
      const flags = decided.flags.filter(({ overrideId }) => overrideId === fill.id);
      if (flags.length > 0 && fill.fact === AdminOverrideFact.SEASON_SLOT_START) await this.deps.findings.raiseOverrideFlags({ sportLeagueId: fill.where.sportLeagueId, sportEventId: eventOf.get(fill.where.seasonSlotId) ?? null, flags });
    }
    if (decided.closedOverrideIds.length > 0) await this.deps.findings.resolveOfClosedOverrides(decided.closedOverrideIds);
    this.deps.logger?.info({ sportEventIds, slotDates, startFillsMet: decided.met.map(({ overrideId, decision }) => ({ overrideId, decision })) }, 'Dated Season slots from their placed Games');
    return { changedCount: slotDates.length };
  }
}
