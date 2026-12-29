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
 * The fills are read with no lock of their own: a root admin enters one under the Season's lock,
 * which this derivation cannot take, as it holds the event's and Season comes first in the lock
 * order (`architecture-rules.md` §5). So the write of a slot's dates is a compare and set on the
 * start this run read (`recordSyncedSlots`, #3909): an entry committed between the read and the
 * write stands, the slot is skipped with what this run decided for its fill, and the next
 * derivation decides it with the fill in view.
 */
import type { AdminOverrideRepository, BracketSeatRepository, EventSlotKickoffs, EventSlotTake, SeasonSlotDates, SlotPlayReader, SlotPlayWriter, SportLeagueSeasonRepository, SyncedSlotsRecord, SyncedSlotsWritten } from '@poolmaster/shared/db';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { AdminOverrideFact, AdminOverrideSubject, slotDatesChange, slotDatesFromKickoffs, type BackgroundJobOutcome } from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import { AutoWriteDecision } from '../admin-overrides/decide-auto-write';
import { fedSlotStarts, fedSlotStartsWritten } from './season-slot-start-service';

export interface SeasonSlotDatesServiceDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotDates' | 'recordSyncedSlots'>;
  /** The kickoffs that date the slots, and the slots an event plays. */
  slotPlays: Pick<SlotPlayReader, 'findSlotKickoffs' | 'findSlotIdsOfEvents'>;
  slotPlayWriter: Pick<SlotPlayWriter, 'takeSlots'>;
  /** A test event's play-in links, copied as it takes its slots (#3693). */
  bracketSeats: Pick<BracketSeatRepository, 'linkTestPlayInSlots'>;
  /** The root admins' start fills of the slots (#3498). */
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOn'>;
  /** What follows slots' dates moving (#3884): an event page shows its offer's slot's dates. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** A replaced fill's warning, and a closed fill's findings resolved, in the write's unit of work. */
  findings: Pick<ProviderSyncFindingService, 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  now: () => Date;
  logger?: Pick<FastifyBaseLogger, 'info'>;
}

/** What a sync writes of Season slots: the slots its events now play, with the slots' dates, windows and start fills. */
export interface SeasonSlotDatesWrite extends Omit<SyncedSlotsRecord, 'jobs'> {
  eventSlots: readonly EventSlotTake[];
}

/** A slot an event plays, with its Games' kickoffs and the dates it holds. */
type DatedEventSlot = EventSlotKickoffs & SeasonSlotDates;

export class SeasonSlotDatesService {
  constructor(private readonly deps: SeasonSlotDatesServiceDeps) {}

  /**
   * The sync's one write of Season slots' dates (#3884), from their Games here or the feed's dates
   * in the events sync (`importProviderSeason`), with the event slots and windows it records
   * beside them. Each slot date given is a move (`slotDatesChange`), so SEASON_SLOT_DATES_MOVED is
   * said with them, once for the write. Answers the slots whose start moved under the writer,
   * which it left alone (#3909).
   */
  async record({ eventSlots, ...input }: SeasonSlotDatesWrite): Promise<SyncedSlotsWritten> {
    const followUps = input.slotDates.length === 0 ? null : await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: input.slotDates.map(({ seasonSlotId }) => seasonSlotId) });
    if (eventSlots.length > 0) await this.takeSlots(eventSlots);
    const written = await this.deps.seasons.recordSyncedSlots({ ...input, jobs: followUps?.jobs ?? [] });
    followUps?.queued();
    return written;
  }

  /** The events take their slots, and a test event's play-in links join them (#3693). */
  private async takeSlots(eventSlots: readonly EventSlotTake[]): Promise<void> {
    await this.deps.slotPlayWriter.takeSlots(eventSlots);
    const slotIds = await this.deps.slotPlays.findSlotIdsOfEvents(eventSlots.map(({ sportEventId }) => sportEventId));
    await this.deps.bracketSeats.linkTestPlayInSlots([...slotIds.values()]);
  }

  /** Each fed slot the events play, with its Games' kickoffs and the dates it holds: two reads however many events. */
  private async eventSlots(sportEventIds: readonly string[]): Promise<DatedEventSlot[]> {
    const slots = await this.deps.slotPlays.findSlotKickoffs(sportEventIds);
    const held = await this.deps.seasons.findSlotDates(slots.map(({ seasonSlotId }) => seasonSlotId));
    return slots.flatMap((slot) => {
      const dates = held.get(slot.seasonSlotId);
      return dates === undefined ? [] : [{ ...slot, ...dates }];
    });
  }

  /**
   * Dates each synced slot of the events from its placed Games' kickoffs, earliest to latest, and
   * writes the slots whose dates changed: two reads and one transaction however many events
   * (#3117). The derivation that runs it works out the moved slots' locks and tiebreaker games
   * itself, so the write raises nothing. Answers how many slots it moved. Run again, it moves
   * nothing.
   */
  async refreshFromGames(sportEventIds: readonly string[]): Promise<BackgroundJobOutcome> {
    const slots = await this.eventSlots(sportEventIds);
    const dated = slots.flatMap((slot) => {
      const dates = slotDatesFromKickoffs(slot.kickoffs);
      return dates === null ? [] : [{ slot, dates }];
    });
    const fills = dated.length === 0 ? [] : await this.deps.overrides.standingOverridesOn(AdminOverrideSubject.SEASON_SLOT, dated.map(({ slot }) => slot.seasonSlotId));
    const decidedOnRead = fedSlotStarts(fills, dated.map(({ slot, dates }) => ({
      seasonSlotId: slot.seasonSlotId,
      stored: slot.startsAt === null || slot.startsAtPrecision === null ? null : { at: slot.startsAt, precision: slot.startsAtPrecision },
      play: dates,
    })));
    const kept = new Map(decidedOnRead.met.flatMap((met) => (met.decision === AutoWriteDecision.KEEP_ENTRY ? [[met.seasonSlotId, met.play] as const] : [])));
    const slotDates: SyncedSlotsRecord['slotDates'][number][] = [];
    for (const { slot, dates } of dated) {
      const change = slotDatesChange(slot, kept.get(slot.seasonSlotId) ?? dates);
      if (change?.kind !== 'MOVE') continue;
      slotDates.push({ seasonSlotId: slot.seasonSlotId, startsAt: change.startsAt, startsAtPrecision: change.startsAtPrecision, endsAt: change.endsAt, endsAtPrecision: change.endsAtPrecision, read: { startsAt: slot.startsAt, startsAtPrecision: slot.startsAtPrecision } });
    }
    if (slotDates.length === 0 && decidedOnRead.effects.length === 0) return { changedCount: 0 };
    const written = await this.record({ eventSlots: [], slotDates, confirmedWindows: [], startFills: { at: this.deps.now(), effects: decidedOnRead.effects } });
    const decided = fedSlotStartsWritten(decidedOnRead, written);
    // A replaced fill's warning names the slot's event, whose Game replaced it.
    const eventOf = new Map(dated.map(({ slot }) => [slot.seasonSlotId, slot.sportEventId] as const));
    for (const fill of fills) {
      const flags = decided.flags.filter(({ overrideId }) => overrideId === fill.id);
      if (flags.length > 0 && fill.fact === AdminOverrideFact.SEASON_SLOT_START) await this.deps.findings.raiseOverrideFlags({ sportLeagueId: fill.where.sportLeagueId, sportEventId: eventOf.get(fill.where.seasonSlotId) ?? null, flags });
    }
    if (decided.closedOverrideIds.length > 0) await this.deps.findings.resolveOfClosedOverrides(decided.closedOverrideIds);
    // A slot whose start moved since the read (a root admin's entry) kept it; the next derivation decides it again.
    this.deps.logger?.info({ sportEventIds, slotDates, skippedSeasonSlotIds: written.skippedSeasonSlotIds, startFillsMet: decided.met.map(({ overrideId, decision }) => ({ overrideId, decision })) }, 'Dated Season slots from their placed Games');
    return { changedCount: slotDates.length - written.skippedSeasonSlotIds.length };
  }
}
