/**
 * A root admin's move of a Season slot's status by hand (#2013), and what each move will do (#3300).
 * The move is a guarded write of the slot, kept with who set it, and then derives through
 * `EventDerivations.afterWrite` like every other writer of an event (#3389): the derivation leaves
 * the slot as the admin set it, moves the event as the admin's move, and moves the slot's
 * competition. The system's own rule for a slot's status, from its Matches, is
 * `SlotStatusService.refreshSlots`; a later derivation applies it to this slot too
 * (`ADMIN_SLOT_STATUS_MOVES`: a slot started by hand whose Matches have not started goes back to
 * SCHEDULED; COMPLETED and CANCELLED hold).
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, SlotStatusRepository, SlotStatusState, SportEventRepository } from '@poolmaster/shared/db';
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
  SeasonSlotStatus,
  sportEventStatusStepsOfSlots,
  type AdminSlotStatusTarget,
  type SlotStatusMoveConsequence,
  type SportEvent,
} from '@poolmaster/shared/domain';
import type { DomainEvents } from '../domain-events';
import { DomainEventType } from '../domain-events/domain-event';
import { SportEventError } from './errors';
import { EventWrite, type EventDerivations } from './event-derivations';
import type { StatusRefreshResult } from './slot-status-service';

export interface AdminSlotStatusServiceDeps {
  slots: Pick<SlotStatusRepository, 'findBySportEvents' | 'moveStatus'>;
  sportEvents: Pick<SportEventRepository, 'findById'>;
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  /** The contests a slot's move reaches, counted for its consequence (#3300). */
  contests: Pick<ContestRepository, 'countCoveringSeasonSlot' | 'countFinishingWithSeasonSlot'>;
  /** The one derivation of an event's facts (#3111): what the move moves, in the request's unit of work. */
  derivations: Pick<EventDerivations, 'afterWrite'>;
  logger?: FastifyBaseLogger;
  now: Clock;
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

/** A root admin's slot status moves, and the read that offers them. */
export class AdminSlotStatusService {
  constructor(private readonly deps: AdminSlotStatusServiceDeps) {}

  /**
   * A root admin sets one of the event's slots to a status by hand (#2013): starts it, completes it,
   * or cancels it, on a synced or a test event alike. The write is guarded and carries the slot's
   * follow-ups as the refresh's does, and keeps who set it. The move then derives through
   * `EventDerivations.afterWrite` in the same request (#3389): the slot stays as the admin set it,
   * the event takes the status its slots give it, its automatic lifecycle switched on or off, so the
   * answer shows where it stands, and the slot's competition follows. 404
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover; 409
   * SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED for a status the slot cannot be set to now
   * (`adminSlotStatusMoves`), or when it moved elsewhere while this ran. Setting the status it
   * already has changes nothing.
   *
   * A test slot has no feed, so a root admin who starts it, or completes it before it started, is
   * its start (#3078): its posted start
   * and its Games' kickoffs still ahead move to now with the status, and its locks and tiebreaker
   * games are worked out again in the same request (`EventWrite.SLOTS_RESCHEDULED`), so the lock passes and its contests go live as a real slot's do at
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
    ]);
    const moved = await this.deps.slots.moveStatus(seasonSlotId, { ...move, movedAt: setBy.at, setBy, ...(startsNow && { startsNow: setBy.at }) }, followUps.jobs);
    if (!moved) {
      throw new SportEventError(`Season slot ${seasonSlotId} moved on while it was set to ${toStatus}.`, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', 409);
    }
    // Counted once the guarded write holds the slot's row, in the request's unit of work: the
    // contests it answers are those its follow-ups, written with the move, then reach.
    const [consequence] = await this.consequencesOf(eventSlot, [target]);
    followUps.queued();
    this.deps.logger?.info(
      { action: 'events.slotStatus.setByAdmin', userId: actorUserId, data: { sportEventId, seasonSlotId, from: slot.status, to: toStatus } },
      'A root admin set a slot\'s status',
    );
    // What the move moves, through the one derivation (#3389): a test slot started now is a
    // reschedule (its locks and tiebreaker games), the slot stays as set, the event follows its
    // slots as the admin's move, and the slot's competition follows it.
    await this.deps.derivations.afterWrite(
      [sportEventId],
      startsNow ? [EventWrite.SLOT_STATUS_SET, EventWrite.SLOTS_RESCHEDULED] : [EventWrite.SLOT_STATUS_SET],
      [event],
      [{ sportEventId, seasonSlotId, slots: slots.map((each) => (each.seasonSlotId === seasonSlotId ? { ...each, status: toStatus } : each)) }],
    );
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
}
