/**
 * A Season slot's date window, as a root admin sets it (#2149). A feed that names no place for its
 * games (college football's playoff rounds) has them placed by each Season slot's window: the
 * schedule's own published dates for that Season. A root admin reads them off the published
 * schedule and sets them here, rather than a migration per Season. The next events sync places by
 * the new window. The event's lock times are worked out again in the write's unit of work (#3078,
 * #3111): a slot with no Game lock or start locks by its window.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ProviderDefinitionMappingRepository, SlotPlayReader, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { CodedError, slotWindowRefusalOf, type SlotWindow } from '@poolmaster/shared/domain';
import { EventWrite, type EventDerivations } from './event-derivations';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { yearClosedRefusal, type ChampionshipYearFrozenRead } from '../championship/year-open';

export interface SeasonSlotWindowServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`slotWindowRefusalOf`). */
  years: ChampionshipYearFrozenRead;
  seasons: Pick<SportLeagueSeasonRepository, 'findSlotWindowTarget' | 'setSlotWindow'>;
  /** Which slots the league's provider places by date window: only those take one. */
  placements: Pick<ProviderDefinitionMappingRepository, 'findPlacedByWindow'>;
  /** The event playing the slot, whose locks the window can move. */
  slotPlays: Pick<SlotPlayReader, 'findEventIdOnSlot'>;
  /** What follows the slot's dates moving (#3884): an event page shows a slot's window while it has no dates of its own. */
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** The facts a new window moves in the slot's event, derived in the write's unit of work (#3111). */
  derivations: Pick<EventDerivations, 'afterWrite'>;
  logger?: FastifyBaseLogger;
}

export class SeasonSlotWindowService {
  constructor(private readonly deps: SeasonSlotWindowServiceDeps) {}

  /**
   * Sets a Season slot's window: from (inclusive), to (exclusive) and whether it is the published
   * dates (CONFIRMED) or a best guess (TENTATIVE). Its three parts are written together. A
   * confirmed window resolves the slot's SLOT_DATES_NEEDED finding on the next events sync (#2909). 422 SEASON_SLOT_WINDOW_INVALID when it does not end after it starts;
   * 404 SEASON_SLOT_NOT_FOUND; 422 SEASON_SLOT_TAKES_NO_WINDOW for a slot the league's selected
   * provider does not place by date window, SEASON_SLOT_WINDOW_LOCKED once the slot has completed;
   * 422 SEASON_SLOT_WINDOW_OVERLAPS when it overlaps another window of the slot's competition.
   * 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async setWindow(seasonSlotId: string, window: SlotWindow, userId: string): Promise<SlotWindow> {
    if (window.endsAt.getTime() <= window.startsAt.getTime()) {
      throw new CodedError('SEASON_SLOT_WINDOW_INVALID', 'A slot\'s window must end after it starts.');
    }
    const target = await this.deps.seasons.findSlotWindowTarget(seasonSlotId);
    if (target === null) throw new CodedError('SEASON_SLOT_NOT_FOUND', `Season slot ${seasonSlotId} was not found.`);
    const yearClosed = await this.deps.years.isFrozen({ seasonSlotId });
    const byWindow = target.eventsMappingId === null
      ? new Set<string>()
      : await this.deps.placements.findPlacedByWindow(target.eventsMappingId, [target.slotDefinitionId, ...target.otherWindows.map((other) => other.slotDefinitionId)]);
    const refusal = slotWindowRefusalOf({ placedByWindow: byWindow.has(target.slotDefinitionId), status: target.status, yearClosed });
    if (refusal === 'CHAMPIONSHIP_YEAR_CLOSED') throw yearClosedRefusal(`Season slot ${seasonSlotId}`);
    if (refusal === 'SEASON_SLOT_TAKES_NO_WINDOW') {
      throw new CodedError('SEASON_SLOT_TAKES_NO_WINDOW', `Season slot ${seasonSlotId} is not placed by a date window, so it takes none.`);
    }
    if (refusal === 'SEASON_SLOT_WINDOW_LOCKED') {
      throw new CodedError('SEASON_SLOT_WINDOW_LOCKED', `Season slot ${seasonSlotId} has completed, so its window is locked.`);
    }
    // The sync places a game in the first window holding it, so a competition's windows never overlap.
    const overlapping = target.otherWindows.filter((other) => byWindow.has(other.slotDefinitionId) && other.startsAt < window.endsAt && window.startsAt < other.endsAt);
    if (overlapping.length > 0) {
      throw new CodedError('SEASON_SLOT_WINDOW_OVERLAPS', `The window overlaps ${overlapping.map((other) => `${other.key} (${other.seasonSlotId})`).join(', ')} in the same competition.`);
    }
    // A window an admin sets is its slot's published dates, or its guess at them: they moved (#3884).
    const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_DATES_MOVED, seasonSlotIds: [seasonSlotId] });
    await this.deps.seasons.setSlotWindow(seasonSlotId, window, followUps.jobs);
    followUps.queued();
    const sportEventId = await this.deps.slotPlays.findEventIdOnSlot(seasonSlotId);
    if (sportEventId !== null) await this.deps.derivations.afterWrite([sportEventId], [EventWrite.SLOT_WINDOW_SET]);
    this.deps.logger?.info(
      { action: 'events.seasonSlotWindow.set', seasonSlotId, userId, startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), status: window.status },
      'A root admin set a Season slot\'s date window',
    );
    return window;
  }
}
