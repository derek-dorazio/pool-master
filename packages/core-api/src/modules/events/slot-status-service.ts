/**
 * Status bubbling (#2013): a Match's status is written by its result writer with its Games, and the
 * writer's event derivations (`EventDerivations`, #3111) recompute the event's Season slots here,
 * then the event's status from its slots, moved through `EventLifecycleService`, the one writer of
 * an event's status, all in the writer's own unit of work. A slot that moves still raises
 * SEASON_SLOT_STATUS_CHANGED for the actions that follow it (settling, rating, crowning cups).
 *
 * Every write is guarded by the status it was read in, so two jobs on one event cannot both move
 * it. A COMPLETED slot is final: nothing here moves it again. A Match change that would take it out
 * of COMPLETED raises SLOT_CHANGED_AFTER_COMPLETED for a root admin instead. A root admin's move of
 * a slot by hand is `AdminSlotStatusService`'s, which derives through the same `EventDerivations`.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { EventSlotPlay, EventSlotState, SlotPlayReader, SlotStatusRepository, SportEventRepository, UnitOfWork, SportEventPlay } from '@poolmaster/shared/db';
import {
  declaredStatusMove,
  SEASON_SLOT_STATUS_MOVES,
  isSlotChangedAfterCompleted,
  ProviderSyncFindingKind,
  type SeasonSlotStatus,
  ProviderSyncFindingSeverity,
  seasonSlotStatusOf,
  sportEventStatusStepsOfSlots,
} from '@poolmaster/shared/domain';
import type { DomainEvents } from '../domain-events';
import { DomainEventType } from '../domain-events/domain-event';
import type { EventLifecycleService, SportEventStatusTransitionActor } from './event-lifecycle-service';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { SeasonCompetitionStatusService } from './season-competition-status-service';

export interface SlotStatusServiceDeps {
  slots: Pick<SlotStatusRepository, 'findStates' | 'moveStatus' | 'findUnplayedCandidate' | 'cancelUnplayed'>;
  /** What the events have played in their slots (#3994), which each slot's status is worked out from. */
  slotPlays: Pick<SlotPlayReader, 'findOfEvents'>;
  sportEvents: Pick<SportEventRepository, 'findPlays'>;
  eventLifecycle: Pick<EventLifecycleService, 'applySportEventStatusTransition'>;
  domainEvents: Pick<DomainEvents, 'collect'>;
  /** A completed slot changed after it completed (#2013): the finding a root admin sees. */
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  /** The one writer of Season competition status (#2158): an unplayed week's cancel moves its competition (#3111). */
  competitions: Pick<SeasonCompetitionStatusService, 'refreshCompetition'>;
  /** The unplayed week's cancel and its competition's move, one unit of work (#3111): its caller's, where one is open. */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What one refresh moved, for the job's record. */
export interface StatusRefreshResult {
  changedCount: number;
}

/** What a refresh of events' slots moved, and the Season competitions of the real slots it moved, whose status may follow. */
export interface SlotRefreshResult extends StatusRefreshResult {
  movedCompetitionIds: string[];
  /** The events as the refresh read them, for the steps that follow it; one not found is left out. */
  events: SportEventPlay[];
  /**
   * Moves each event to the status its slots now give it, from the events and slots this refresh
   * already read, so a derivation reads each event once (#3111). A draft stays a draft (only release
   * moves it), and an event whose automatic lifecycle is switched off keeps its status until a root
   * admin sets one of its slots by hand.
   */
  followEvents(): Promise<StatusRefreshResult>;
}

/**
 * A slot a root admin has just set by hand (#2013), which a refresh in the same unit of work leaves
 * as set (#3389), with its event's slots as the admin's write left them, so the refresh reads none
 * of them again.
 */
export interface SlotSetByAdmin {
  sportEventId: string;
  seasonSlotId: string;
  /** Every slot of the event, the set one at the status the admin set. No Matches: the admin's move recomputes none. */
  slots: readonly EventSlotState[];
}

/**
 * The one writer of Season slot status (`seasonSlotStatusOf`); moves an event's status through
 * `EventLifecycleService`.
 */
export class SlotStatusService {
  constructor(private readonly deps: SlotStatusServiceDeps) {}

  /**
   * Recomputes each Season slot of the events from its Matches, and writes each one that moved: one
   * read of the events, one of the play in all their slots and one of the slots, however many events. A COMPLETED slot whose
   * Matches no longer complete it stays COMPLETED and raises its own SLOT_CHANGED_AFTER_COMPLETED
   * finding, one per slot (#2347), with its event, all in one write. An event whose automatic
   * lifecycle is off holds its slots too: a root admin moves them by hand, and no
   * SLOT_CHANGED_AFTER_COMPLETED is raised for it, since the admin is in charge of its slots. An
   * event the caller holds as its write left it (`held`) is not read again.
   *
   * An event one of whose slots a root admin has just set by hand in this unit of work
   * (`setByAdmin`, #3389) keeps its slots as they stand, the set one as the admin set it, and that
   * slot's competition follows it; the event follows its slots as the admin's move, its automatic
   * lifecycle on or off. A later refresh recomputes it from its Matches like any other
   * slot: a slot started by hand whose Matches have not started goes back to SCHEDULED
   * (`ADMIN_SLOT_STATUS_MOVES`).
   */
  async refreshSlots(sportEventIds: readonly string[], held: readonly SportEventPlay[] = [], setByAdmin: readonly SlotSetByAdmin[] = []): Promise<SlotRefreshResult> {
    const heldById = new Map(held.filter((event) => sportEventIds.includes(event.id)).map((event) => [event.id, event]));
    const missing = sportEventIds.filter((sportEventId) => !heldById.has(sportEventId));
    const read = missing.length === 0 ? [] : await this.deps.sportEvents.findPlays(missing);
    const events = [...heldById.values(), ...read].sort((a, b) => sportEventIds.indexOf(a.id) - sportEventIds.indexOf(b.id));
    const setSlotIds = new Set(setByAdmin.map((set) => set.seasonSlotId));
    const adminEventIds = new Set(setByAdmin.map((set) => set.sportEventId));
    const auto = events.filter((event) => event.autoLifecycleEnabled);
    // The events whose own status follows their slots: the system's, and those a root admin moved.
    const followed = events.filter((event) => event.autoLifecycleEnabled || adminEventIds.has(event.id));
    const unread = followed.filter((event) => !adminEventIds.has(event.id)).map((event) => event.id);
    const computed = unread.length === 0 ? [] : await this.playedSlots(unread);
    const slots: EventSlotState[] = [
      ...setByAdmin.filter((set) => followed.some((event) => event.id === set.sportEventId)).flatMap((set) => set.slots),
      ...computed,
    ];
    const slotsOf = new Map(followed.map((event) => [event.id, slots.filter((slot) => slot.sportEventId === event.id)]));
    // An event a root admin just moved by hand keeps every slot as it stands, so none of its slots is
    // among these: the admin's request moves one slot, and its other slots follow their Matches on
    // the event's next derivation.
    const ruled = (event: SportEventPlay) => computed.filter((slot) => slot.sportEventId === event.id);
    const changedAfterCompleted = auto.flatMap((event) => ruled(event).filter((slot) => (
      isSlotChangedAfterCompleted(event.scoringFamily, { current: slot.status, matchStatuses: slot.matchStatuses, feedFinal: slot.feedFinal })
    )).map((slot) => ({ event, slot })));
    if (changedAfterCompleted.length > 0) {
      this.deps.logger?.warn(
        { seasonSlots: changedAfterCompleted.map(({ slot }) => ({ sportEventId: slot.sportEventId, seasonSlotId: slot.seasonSlotId })) },
        'Kept completed slots COMPLETED although their Matches changed; raised a finding for a root admin',
      );
      await this.deps.findings.raise(changedAfterCompleted.map(({ event, slot }) => ({
        kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId: event.sportLeagueId,
        sportEventId: event.id,
        providerId: null,
        providerValue: null,
        providerValueName: null,
        seasonSlotId: slot.seasonSlotId,
      })));
    }
    let changedCount = 0;
    // A test slot is never one a competition's rule reads, so its move moves no competition.
    const movedCompetitionIds = new Set(slots.filter((slot) => setSlotIds.has(slot.seasonSlotId) && !slot.isTestData).map((slot) => slot.seasonCompetitionId));
    const statuses = new Map(slots.map((slot) => [slot.seasonSlotId, slot.status]));
    const changedAt = this.deps.now();
    for (const event of auto) {
      const sportEventId = event.id;
      for (const slot of ruled(event)) {
        const to = seasonSlotStatusOf(event.scoringFamily, { current: slot.status, matchStatuses: slot.matchStatuses, feedFinal: slot.feedFinal });
        const move = declaredStatusMove(SEASON_SLOT_STATUS_MOVES, slot.status, to);
        // The rule moves a slot only along a declared move, so a slot it leaves where it is has none.
        if (move === null) continue;
        const followUps = await this.deps.domainEvents.collect({
          type: DomainEventType.SEASON_SLOT_STATUS_CHANGED,
          sportEventId,
          sportLeagueId: slot.sportLeagueId,
          isTestSlot: slot.isTestData,
          seasonSlotId: slot.seasonSlotId,
          seasonCompetitionId: slot.seasonCompetitionId,
          from: slot.status,
          to,
          changedAt,
        });
        // poolmaster-allow-query-in-loop: one event's slots, each a guarded write of its own
        const moved = await this.deps.slots.moveStatus(slot.seasonSlotId, { ...move, movedAt: changedAt }, followUps.jobs);
        if (!moved) {
          this.deps.logger?.info({ sportEventId, seasonSlotId: slot.seasonSlotId, from: slot.status, to }, 'Skipped a slot status change because the slot had already moved on');
          continue;
        }
        followUps.queued();
        changedCount += 1;
        statuses.set(slot.seasonSlotId, to);
        if (!slot.isTestData) movedCompetitionIds.add(slot.seasonCompetitionId);
        this.deps.logger?.info({ sportEventId, seasonSlotId: slot.seasonSlotId, from: slot.status, to }, 'Moved a Season slot status');
      }
    }
    return {
      changedCount,
      movedCompetitionIds: [...movedCompetitionIds],
      events,
      followEvents: async () => {
        let moved = 0;
        for (const event of followed) {
          const eventStatuses = (slotsOf.get(event.id) ?? []).map((slot) => statuses.get(slot.seasonSlotId) ?? slot.status);
          const actor: SportEventStatusTransitionActor = adminEventIds.has(event.id) ? { type: 'ROOT_ADMIN' } : { type: 'SYSTEM' };
          // Each event moves by its own guarded write, and only one whose slots give it a new status writes at all.
          moved += (await this.followEventOf(event, actor, eventStatuses)).changedCount;
        }
        return { changedCount: moved };
      },
    };
  }

  /** Every slot of the events as it stands, with what its event has played in it. */
  private async playedSlots(sportEventIds: readonly string[]): Promise<Array<EventSlotState & EventSlotPlay>> {
    const plays = await this.deps.slotPlays.findOfEvents(sportEventIds);
    const states = new Map((await this.deps.slots.findStates(plays.map((play) => play.seasonSlotId))).map((state) => [state.seasonSlotId, state]));
    return plays.flatMap((play) => {
      const state = states.get(play.seasonSlotId);
      return state === undefined ? [] : [{ ...state, ...play }];
    });
  }

  /**
   * Cancels a Season slot as unplayed (#2030, 26.4c): a rating window's ended calendar week whose
   * read found no game, such as a week after the regular season ends, so the window names the next
   * week. CANCELLED says "not played: set from the feed". Only a real SCHEDULED slot that no event
   * plays and no contest covers moves: whether a covered slot was played is a root admin's call
   * (SLOT_HAS_NO_GAMES). Its competition follows. CANCELLED is final, so a game the feed later lists
   * in the week is not placed there; the week has ended, so that is a correction for a root admin.
   * Answers whether it moved.
   */
  async cancelUnplayedWeek(seasonSlotId: string): Promise<boolean> {
    const slot = await this.deps.slots.findUnplayedCandidate(seasonSlotId);
    if (slot === null) return false;
    return this.deps.unitOfWork.run(async () => {
      const moved = await this.deps.slots.cancelUnplayed(seasonSlotId, this.deps.now());
      if (!moved) return false;
      // No event plays the slot, so its competition's refresh is asked for here, not by an event's derivation (#3111).
      await this.deps.competitions.refreshCompetition(slot.seasonCompetitionId);
      this.deps.logger?.info({ action: 'events.slotStatus.cancelledUnplayed', data: slot }, 'Cancelled a Season slot whose feed lists no game in it');
      return true;
    });
  }

  /**
   * The event takes the status its slots give it. A draft stays a draft. The automatic lifecycle
   * switch holds back only the system: a root admin who sets a slot by hand moves the event with
   * it, since that is the manual control an event with the switch off is left to: its slots and
   * it move only by hand, one step at a time. An event its
   * slots finish before it started passes through IN_PROGRESS, as its declared transitions
   * require. A move the transitions do not declare (back to SCHEDULED once started) is not made.
   */
  private async followEventOf(event: SportEventPlay, actor: SportEventStatusTransitionActor, slotStatuses: readonly SeasonSlotStatus[]): Promise<StatusRefreshResult> {
    if (actor.type === 'SYSTEM' && !event.autoLifecycleEnabled) return { changedCount: 0 };
    const sportEventId = event.id;
    const steps = sportEventStatusStepsOfSlots(event.status, slotStatuses);
    if (steps.length === 0) return { changedCount: 0 };
    let fromStatus = event.status;
    for (const toStatus of steps) {
      const moved = await this.deps.eventLifecycle.applySportEventStatusTransition({ sportEventId, toStatus, fromStatus, actor });
      if (moved.sportEvent.status !== toStatus) return { changedCount: 0 };
      fromStatus = toStatus;
    }
    return { changedCount: 1 };
  }
}
