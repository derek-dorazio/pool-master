/**
 * Status bubbling (#2013): a Match's status is written by its result writer with its Games, and the
 * writer's event derivations (`EventDerivations`, #3111) recompute the event's Season slots here,
 * then the event's status from its slots, moved through `EventLifecycleService`, the one writer of
 * an event's status, all in the writer's own unit of work. A slot that moves still raises
 * SEASON_SLOT_STATUS_CHANGED for the actions that follow it (settling, rating, crowning cups).
 *
 * Every write is guarded by the status it was read in, so two jobs on one event cannot both move
 * it. A COMPLETED slot is final: nothing here moves it again. A Match change that would take it out
 * of COMPLETED raises SLOT_CHANGED_AFTER_COMPLETED for a root admin instead.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, SlotStatusRepository, SlotStatusState, SportEventRepository, UnitOfWork } from '@poolmaster/shared/db';
import {
  adminSlotStatusMoves,
  CONTEST_GOES_LIVE_FROM,
  CONTEST_SETTLES_FROM,
  declaredStatusMove,
  isMatchDecided,
  isSlotPlayComplete,
  isSlotStatusSettled,
  NO_CONTEST_REACH,
  SEASON_SLOT_STATUS_MOVES,
  isSlotChangedAfterCompleted,
  ProviderSyncFindingKind,
  SeasonSlotStatus,
  ProviderSyncFindingSeverity,
  seasonSlotStatusOf,
  sportEventStatusStepsOfSlots,
  type AdminSlotStatusTarget,
  type SlotStatusMoveConsequence,
  type SportEvent,
} from '@poolmaster/shared/domain';
import type { DomainEvents } from '../domain-events';
import { DomainEventType } from '../domain-events/domain-event';
import { SportEventError } from './errors';
import type { EventLifecycleService, SportEventStatusTransitionActor } from './event-lifecycle-service';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { LockTimeService } from './lock-time-service';
import type { SlotTiebreakerService } from './slot-tiebreaker-service';
import type { SeasonCompetitionStatusService } from './season-competition-status-service';

export interface SlotStatusServiceDeps {
  slots: SlotStatusRepository;
  sportEvents: Pick<SportEventRepository, 'findById' | 'findByIds'>;
  eventLifecycle: Pick<EventLifecycleService, 'applySportEventStatusTransition'>;
  domainEvents: Pick<DomainEvents, 'collect' | 'collectAll'>;
  /** A completed slot changed after it completed (#2013): the finding a root admin sees. */
  findings: Pick<ProviderSyncFindingService, 'raise'>;
  /** The contests a slot's move reaches, counted for its consequence (#3300). */
  contests: Pick<ContestRepository, 'countCoveringSeasonSlot' | 'countFinishingWithSeasonSlot'>;
  /** The one writer of lock times (#3077): a test slot started by hand locks in the same request (#3078). */
  locks: Pick<LockTimeService, 'refreshEventLocks'>;
  /** The one writer of slot tiebreaker games (#2048): a test slot started by hand may start its chosen game. */
  tiebreakers: Pick<SlotTiebreakerService, 'refresh'>;
  /** The one writer of Season competition status (#2158): a slot a root admin moves moves its competition in the same request (#3111). */
  competitions: Pick<SeasonCompetitionStatusService, 'refreshOfEvents' | 'refreshCompetition'>;
  /** The unplayed week's cancel and its competition's move, one unit of work: the events sync commits each write (#3111). */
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
  events: SportEvent[];
  /**
   * Moves each event to the status its slots now give it (`refreshEvent`), from the events and slots
   * this refresh already read, so a derivation reads each event once (#3111).
   */
  followEvents(): Promise<StatusRefreshResult>;
}

/** What a root admin's move of a slot did: its consequence, or null when the slot already had the status. */
export interface SlotStatusSetResult extends StatusRefreshResult {
  consequence: SlotStatusMoveConsequence | null;
}

/** One slot of an event as a root admin's move reads it: the event, its slots as they stand, and the slot. */
interface EventSlot {
  event: SportEvent;
  slots: readonly SlotStatusState[];
  slot: SlotStatusState;
}

/**
 * Whether a root admin's move of the slot is its start (#3078): a test slot still to start has no
 * feed, so starting it, or completing it before it started, moves its posted start to now.
 */
function startsTestSlotNow(slot: SlotStatusState, toStatus: AdminSlotStatusTarget): boolean {
  return slot.isTestData && slot.status === SeasonSlotStatus.SCHEDULED
    && (toStatus === SeasonSlotStatus.IN_PROGRESS || toStatus === SeasonSlotStatus.COMPLETED);
}

/**
 * The one writer of Season slot status (`seasonSlotStatusOf`); moves an event's status through
 * `EventLifecycleService`.
 */
export class SlotStatusService {
  constructor(private readonly deps: SlotStatusServiceDeps) {}

  /**
   * Recomputes each Season slot of the events from its Matches, and writes each one that moved: one
   * read of the events and one of all their slots, however many events. A COMPLETED slot whose
   * Matches no longer complete it stays COMPLETED and raises its own SLOT_CHANGED_AFTER_COMPLETED
   * finding, one per slot (#2347), with its event, all in one write. An event whose automatic
   * lifecycle is off holds its slots too: a root admin moves them by hand, and no
   * SLOT_CHANGED_AFTER_COMPLETED is raised for it, since the admin is in charge of its slots. An
   * event the caller holds as its write left it (`held`) is not read again.
   */
  async refreshSlots(sportEventIds: readonly string[], held: readonly SportEvent[] = []): Promise<SlotRefreshResult> {
    const heldById = new Map(held.filter((event) => sportEventIds.includes(event.id)).map((event) => [event.id, event]));
    const missing = sportEventIds.filter((sportEventId) => !heldById.has(sportEventId));
    const read = missing.length === 0 ? [] : await this.deps.sportEvents.findByIds(missing);
    const events = [...heldById.values(), ...read].sort((a, b) => sportEventIds.indexOf(a.id) - sportEventIds.indexOf(b.id));
    const auto = events.filter((event) => event.autoLifecycleEnabled);
    const slots = await this.deps.slots.findBySportEvents(auto.map((event) => event.id));
    const slotsOf = new Map(auto.map((event) => [event.id, slots.filter((slot) => slot.sportEventId === event.id)]));
    const changedAfterCompleted = auto.flatMap((event) => (slotsOf.get(event.id) ?? []).filter((slot) => (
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
    const movedCompetitionIds = new Set<string>();
    const statuses = new Map(slots.map((slot) => [slot.seasonSlotId, slot.status]));
    const changedAt = this.deps.now();
    for (const event of auto) {
      const sportEventId = event.id;
      for (const slot of slotsOf.get(sportEventId) ?? []) {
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
        for (const event of auto) {
          const eventStatuses = (slotsOf.get(event.id) ?? []).map((slot) => statuses.get(slot.seasonSlotId) ?? slot.status);
          // Each event moves by its own guarded write, and only one whose slots give it a new status writes at all.
          moved += (await this.followEventOf(event, { type: 'SYSTEM' }, eventStatuses)).changedCount;
        }
        return { changedCount: moved };
      },
    };
  }

  /**
   * A root admin sets one of the event's slots to a status by hand (#2013): starts it, completes it,
   * or cancels it, on a synced or a test event alike. The write is guarded and carries the slot's
   * follow-ups as the refresh's does, and keeps who set it. The event then takes the status its
   * slots give it in the same request, its automatic lifecycle switched on or off, so the answer
   * shows where it stands. 404
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover; 409
   * SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED for a status the slot cannot be set to now
   * (`adminSlotStatusMoves`), or when it moved elsewhere while this ran. Setting the status it
   * already has changes nothing.
   *
   * A test slot has no feed, so a root admin who starts it, or completes it before it started, is
   * its start (#3078): its posted start
   * and its Games' kickoffs still ahead move to now with the status, and its locks are worked out
   * again in the same request, so the lock passes and its contests go live as a real slot's do at
   * its lock. A real slot's status never locks it: its lock follows the feed's starts.
   */
  async setSlotStatus(input: { sportEventId: string; seasonSlotId: string; toStatus: SeasonSlotStatus; actorUserId: string }): Promise<SlotStatusSetResult> {
    const { sportEventId, seasonSlotId, toStatus, actorUserId } = input;
    const eventSlot = await this.eventSlot(sportEventId, seasonSlotId);
    const { event, slots, slot } = eventSlot;
    if (slot.status === toStatus) return { changedCount: 0, consequence: null };
    const target = adminSlotStatusMoves(slot.status).find((each) => each === toStatus);
    const move = target === undefined ? null : declaredStatusMove(SEASON_SLOT_STATUS_MOVES, slot.status, target);
    if (target === undefined || move === null) {
      throw new SportEventError(`Season slot ${seasonSlotId} cannot be set from ${slot.status} to ${toStatus}.`, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', 409);
    }
    const setBy = { userId: actorUserId, at: this.deps.now() };
    const startsNow = startsTestSlotNow(slot, target);
    const followUps = await this.deps.domainEvents.collectAll([
      {
        type: DomainEventType.SEASON_SLOT_STATUS_CHANGED,
        sportEventId,
        sportLeagueId: slot.sportLeagueId,
        isTestSlot: slot.isTestData,
        seasonSlotId,
        seasonCompetitionId: slot.seasonCompetitionId,
        from: slot.status,
        to: toStatus,
        changedAt: setBy.at,
      },
      ...(startsNow ? [{ type: DomainEventType.SEASON_SLOTS_RESCHEDULED, events: [{ sportEventId }] } as const] : []),
    ]);
    const moved = await this.deps.slots.moveStatus(seasonSlotId, { ...move, movedAt: setBy.at, setBy, ...(startsNow && { startsNow: setBy.at }) }, followUps.jobs);
    if (!moved) {
      throw new SportEventError(`Season slot ${seasonSlotId} moved on while it was set to ${toStatus}.`, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', 409);
    }
    // Counted once the guarded write holds the slot's row, in the request's unit of work: the
    // contests it answers are those its follow-ups, written with the move, then reach.
    const [consequence] = await this.consequencesOf(eventSlot, [target]);
    if (startsNow) {
      // What a reschedule moves (`EventWrite.SLOTS_RESCHEDULED`): not through `EventDerivations`,
      // whose system refresh of the slots from their Matches would move back the slot the admin set.
      await this.deps.locks.refreshEventLocks([sportEventId]);
      await this.deps.tiebreakers.refresh([sportEventId]);
    }
    followUps.queued();
    this.deps.logger?.info(
      { action: 'events.slotStatus.setByAdmin', userId: actorUserId, data: { sportEventId, seasonSlotId, from: slot.status, to: toStatus } },
      'A root admin set a slot\'s status',
    );
    // The event follows the slots as this request left them, read once, and the slot's competition
    // follows it; a test slot is never one a competition's rule reads.
    await this.followSlots(sportEventId, { type: 'ROOT_ADMIN' }, slots.map((each) => (each.seasonSlotId === seasonSlotId ? toStatus : each.status)));
    await this.deps.competitions.refreshOfEvents([event], slot.isTestData ? [] : [slot.seasonCompetitionId]);
    return { changedCount: 1, consequence };
  }

  /**
   * The statuses a root admin may set one of the event's slots to now, each with what setting it
   * will do (#3300): the read that offers the moves `setSlotStatus` makes, worked out by the one
   * function it answers with. None for a slot that is over. 404 EVENT_NOT_FOUND, and
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover.
   */
  async statusMoves(sportEventId: string, seasonSlotId: string): Promise<SlotStatusMoveConsequence[]> {
    const eventSlot = await this.eventSlot(sportEventId, seasonSlotId);
    return this.consequencesOf(eventSlot, adminSlotStatusMoves(eventSlot.slot.status));
  }

  /** The event, its slots and the one named, as a root admin's move reads them. */
  private async eventSlot(sportEventId: string, seasonSlotId: string): Promise<EventSlot> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (event === null) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    const slots = await this.deps.slots.findBySportEvents([sportEventId]);
    const slot = slots.find((each) => each.seasonSlotId === seasonSlotId);
    if (slot === undefined) {
      throw new SportEventError(`Sport event ${sportEventId} covers no Season slot ${seasonSlotId}.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    return { event, slots, slot };
  }

  /**
   * What each of these moves of the slot does (#3300), from the slot as it was read: the one
   * function behind the read that offers the moves and the answer of the move itself. The
   * contests a finish reaches are counted once for both finishing moves, and those a start takes
   * live only for a test slot's start, since a real slot's contests lock at the feed's starts.
   */
  private async consequencesOf({ event, slots, slot }: EventSlot, targets: readonly AdminSlotStatusTarget[]): Promise<SlotStatusMoveConsequence[]> {
    const { seasonSlotId } = slot;
    const [finish, goesLive] = await Promise.all([
      targets.some(isSlotStatusSettled) ? this.deps.contests.countFinishingWithSeasonSlot(slot, CONTEST_SETTLES_FROM) : null,
      targets.includes(SeasonSlotStatus.IN_PROGRESS) && startsTestSlotNow(slot, SeasonSlotStatus.IN_PROGRESS)
        ? this.deps.contests.countCoveringSeasonSlot(slot, CONTEST_GOES_LIVE_FROM)
        : NO_CONTEST_REACH,
    ]);
    const finishReach = finish ?? { settles: NO_CONTEST_REACH, finishes: NO_CONTEST_REACH };
    const eventBecomes = (toStatus: AdminSlotStatusTarget) =>
      sportEventStatusStepsOfSlots(event.status, slots.map((each) => (each.seasonSlotId === seasonSlotId ? toStatus : each.status))).at(-1) ?? null;
    // A slot a root admin moved is never moved back by one: COMPLETED and CANCELLED are final, and
    // only its Matches take a slot started by hand back to SCHEDULED.
    const undoable = false;
    return targets.map((toStatus): SlotStatusMoveConsequence => {
      switch (toStatus) {
        case SeasonSlotStatus.IN_PROGRESS:
          return { toStatus, startsNow: startsTestSlotNow(slot, toStatus), goesLive, eventBecomes: eventBecomes(toStatus), undoable };
        case SeasonSlotStatus.COMPLETED:
          return {
            toStatus,
            resultsFinal: isSlotPlayComplete(event.scoringFamily, { current: slot.status, matchStatuses: slot.matchStatuses, feedFinal: slot.feedFinal }),
            matches: slot.matchStatuses.length,
            matchesNotDecided: slot.matchStatuses.filter((status) => !isMatchDecided(status)).length,
            ...finishReach,
            eventBecomes: eventBecomes(toStatus),
            undoable,
          };
        case SeasonSlotStatus.CANCELLED:
          return { toStatus, ...finishReach, eventBecomes: eventBecomes(toStatus), undoable };
      }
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
      const followUps = await this.deps.domainEvents.collect({ type: DomainEventType.SEASON_SLOT_FOUND_UNPLAYED, ...slot });
      const moved = await this.deps.slots.cancelUnplayed(seasonSlotId, followUps.jobs, this.deps.now());
      if (!moved) return false;
      followUps.queued();
      // No event plays the slot, so its competition moves here, not by an event's derivation (#3111).
      await this.deps.competitions.refreshCompetition(slot.seasonCompetitionId);
      this.deps.logger?.info({ action: 'events.slotStatus.cancelledUnplayed', data: slot }, 'Cancelled a Season slot whose feed lists no game in it');
      return true;
    });
  }

  /**
   * Moves the event to the status its slots give it, as `refreshSlots` left them (`EventDerivations`
   * runs both). A draft stays a draft (only release moves it), and an event whose automatic
   * lifecycle is switched off keeps its status until a root admin sets one of its slots by hand.
   */
  async refreshEvent(sportEventId: string): Promise<StatusRefreshResult> {
    return this.followSlots(sportEventId, { type: 'SYSTEM' });
  }

  /**
   * The event takes the status its slots give it. A draft stays a draft. The automatic lifecycle
   * switch holds back only the system: a root admin who sets a slot by hand moves the event with
   * it, since that is the manual control an event with the switch off is left to: its slots and
   * it move only by hand, one step at a time. An event its
   * slots finish before it started passes through IN_PROGRESS, as its declared transitions
   * require. A move the transitions do not declare (back to SCHEDULED once started) is not made.
   */
  private async followSlots(sportEventId: string, actor: SportEventStatusTransitionActor, slotStatuses?: readonly SeasonSlotStatus[]): Promise<StatusRefreshResult> {
    return this.followEventOf(await this.deps.sportEvents.findById(sportEventId), actor, slotStatuses);
  }

  /** `followSlots` for an event already read; its slots' statuses are read when not given. */
  private async followEventOf(event: SportEvent | null, actor: SportEventStatusTransitionActor, slotStatuses?: readonly SeasonSlotStatus[]): Promise<StatusRefreshResult> {
    if (!event || (actor.type === 'SYSTEM' && !event.autoLifecycleEnabled)) return { changedCount: 0 };
    const sportEventId = event.id;
    const steps = sportEventStatusStepsOfSlots(event.status, slotStatuses ?? (await this.deps.slots.findBySportEvents([sportEventId])).map((slot) => slot.status));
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
