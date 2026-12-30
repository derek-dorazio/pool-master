/**
 * A root admin's move of a Season slot's status by hand (#2013), and what each move will do (#3300).
 * The move is a guarded write of the slot, kept with who set it, and then derives through
 * the one derivation, `EventDerivations.afterAdminSlotSet` (#3389), which leaves
 * the slot as the admin set it, moves the event as the admin's move, and moves the slot's
 * competition. The system's own rule for a slot's status, from its Matches, is
 * `SlotStatusService.refreshSlots`; a later derivation applies it to this slot too
 * (`ADMIN_SLOT_STATUS_MOVES`: a slot started by hand whose Matches have not started goes back to
 * SCHEDULED; COMPLETED and CANCELLED hold).
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, EventSlotState, SeasonSlotStatusState, ScopeLocks, SlotPlayReader, SlotPlayWriter, SlotStatusRepository, SportEventRepository, SportEventPlay } from '@poolmaster/shared/db';
import {
  AdminOverrideLockScope,
  adminSlotStatusMoves,
  CONTEST_GOES_LIVE_FROM,
  CONTEST_SETTLES_FROM,
  declaredStatusMove,
  isMatchDecided,
  isSeasonScheduleComplete,
  isSlotPlayComplete,
  isSlotStatusSettled,
  NO_CONTEST_REACH,
  SEASON_SLOT_STATUS_MOVES,
  SeasonSlotStatus,
  sportEventStatusStepsOfSlots,
  type AdminSlotStatusTarget,
  type SlotStatusMoveConsequence,
  onlyOne,
} from '@poolmaster/shared/domain';
import type { DomainEvents } from '../domain-events';
import { DomainEventType } from '../domain-events/domain-event';
import { SportEventError } from './errors';
import type { EventDerivations } from './event-derivations';
import type { StatusRefreshResult } from './slot-status-service';
import type { SeasonCompetitionStatusService } from './season-competition-status-service';
import { requireYearOpen, type ChampionshipYearFrozenRead } from '../championship/year-open';

export interface AdminSlotStatusServiceDeps {
  /** Whether the row's championship year takes no change any more (#4017): each root admin write here is refused then (`requireYearOpen`). */
  years: ChampionshipYearFrozenRead;
  slots: Pick<SlotStatusRepository, 'findEventSlots' | 'findSeasonSlot' | 'moveStatus'>;
  /** What the event has played in a slot, weighed before completing it by hand, and the event a slot is played by. */
  slotPlays: Pick<SlotPlayReader, 'findOfSlot' | 'findEventIdOnSlot'>;
  /** The kickoffs of a test slot's play, moved with its start (#3078). */
  slotPlayWriter: Pick<SlotPlayWriter, 'startPlayNow'>;
  sportEvents: Pick<SportEventRepository, 'findPlay'>;
  domainEvents: Pick<DomainEvents, 'collectAll'>;
  /** The contests a slot's move reaches, counted for its consequence (#3300). */
  contests: Pick<ContestRepository, 'countCoveringSeasonSlot' | 'countFinishingWithSeasonSlot'>;
  /** The one derivation of an event's facts (#3111): what the move moves, in the request's unit of work. */
  derivations: Pick<EventDerivations, 'afterAdminSlotSet'>;
  /** A slot no event plays has no event to derive through (#2644): its competition follows here, in the request's unit of work. */
  competitions: Pick<SeasonCompetitionStatusService, 'refreshCompetition'>;
  /** The event's row lock, taken before the slot is read and written: an event before its slots, as the lock refresh takes them (#3080). */
  scopeLocks: Pick<ScopeLocks, 'lock'>;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What a root admin's move of a slot did: its consequence, or null when the slot already had the status. */
export interface SlotStatusSetResult extends StatusRefreshResult {
  consequence: SlotStatusMoveConsequence | null;
}

/** One slot of an event as a root admin's move reads it: the event, its slots as they stand, and the slot. */
interface EventSlot {
  event: SportEventPlay;
  slots: readonly EventSlotState[];
  slot: EventSlotState;
}

/**
 * Whether a root admin's move of the slot is its start (#3078): a test slot still to start has no
 * feed, so starting it, or completing it before it started, moves its posted start to now.
 */
function startsTestSlotNow(slot: EventSlotState, toStatus: AdminSlotStatusTarget): boolean {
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
   * `EventDerivations.afterAdminSlotSet` in the same request (#3389): the slot stays as the admin set it,
   * the event takes the status its slots give it, its automatic lifecycle switched on or off, so the
   * answer shows where it stands, and the slot's competition follows. 404
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover; 409
   * SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED for a status the slot cannot be set to now
   * (`adminSlotStatusMoves`), or when it moved elsewhere while this ran. Setting the status it
   * already has changes nothing. 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   *
   * A test slot has no feed, so a root admin who starts it, or completes it before it started, is
   * its start (#3078): its posted start
   * and its Games' kickoffs still ahead move to now with the status, and its locks and tiebreaker
   * games are worked out again in the same request (`startsNow`), so the lock passes and its contests go live as a real slot's do at
   * its lock. A real slot's status never locks it: its lock follows the feed's starts.
   */
  async setSlotStatus(input: { sportEventId: string; seasonSlotId: string; toStatus: SeasonSlotStatus; actorUserId: string }): Promise<SlotStatusSetResult> {
    const { sportEventId, seasonSlotId, toStatus, actorUserId } = input;
    // The event's row first, then its slot's: the lock refresh (a job, or another request's
    // derivation) holds the event while it writes the slot's lock, so taking them the other way
    // round deadlocks against it.
    await this.deps.scopeLocks.lock({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
    const eventSlot = await this.eventSlot(sportEventId, seasonSlotId);
    await requireYearOpen(this.deps.years, { sportEventId });
    const { event, slots, slot } = eventSlot;
    if (slot.status === toStatus) return { changedCount: 0, consequence: null };
    const target = adminSlotStatusMoves(slot.status, { playedByEvent: true }).find((each) => each === toStatus);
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
    if (startsNow) await this.deps.slotPlayWriter.startPlayNow({ sportEventId, seasonSlotId }, setBy.at);
    // Counted once the guarded write holds the slot's row, in the request's unit of work: the
    // contests it answers are those its follow-ups, written with the move, then reach.
    const consequence = onlyOne(await this.consequencesOf(eventSlot, [target]), 'slot status consequence');
    followUps.queued();
    this.deps.logger?.info(
      { action: 'events.slotStatus.setByAdmin', userId: actorUserId, data: { sportEventId, seasonSlotId, from: slot.status, to: toStatus } },
      'A root admin set a slot\'s status',
    );
    // What the move moves, through the one derivation (#3389): a test slot started now has its own
    // locks and tiebreaker game worked out again, the slot stays as set, the event follows its
    // slots as the admin's move, and the slot's competition follows it.
    await this.deps.derivations.afterAdminSlotSet(
      { sportEventId, seasonSlotId, slots: slots.map((each) => (each.seasonSlotId === seasonSlotId ? { ...each, status: toStatus } : each)) },
      event,
      { startsNow },
    );
    return { changedCount: 1, consequence };
  }

  /**
   * The statuses a root admin may set one of the event's slots to now, each with what setting it
   * will do (#3300): the read that offers the moves `setSlotStatus` makes, worked out by the one
   * function it answers with. None for a slot that is over, or in a championship year that is closing
   * or settled (#4017). 404 EVENT_NOT_FOUND, and
   * SEASON_SLOT_NOT_FOUND for a slot the event does not cover.
   */
  async statusMoves(sportEventId: string, seasonSlotId: string): Promise<SlotStatusMoveConsequence[]> {
    const eventSlot = await this.eventSlot(sportEventId, seasonSlotId);
    if (await this.deps.years.isFrozen({ sportEventId })) return [];
    return this.consequencesOf(eventSlot, adminSlotStatusMoves(eventSlot.slot.status, { playedByEvent: true }));
  }

  /**
   * A root admin completes or cancels a real Season slot no event plays (#2644): the import made no
   * event for it (its provider event had started when the league was synced, or no template lists
   * it), so nothing else moves its status and every cup covering it would wait for good. The same
   * guarded write as `setSlotStatus`, kept with who set it, raising SEASON_SLOT_STATUS_CHANGED so the
   * cups it finishes crown; its competition follows in the request's unit of work, and its
   * SLOT_NOT_PLAYED finding resolves in the write. 404 SEASON_SLOT_NOT_FOUND for a slot not of the
   * league's Season; 409 SEASON_SLOT_HAS_EVENT for a slot an event plays (its event's route is the
   * way in); 409 SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED for a status it cannot be set to now
   * (`adminSlotStatusMoves` with no event: never IN_PROGRESS), or when it moved meanwhile. Setting
   * the status it already has changes nothing. 409 CHAMPIONSHIP_YEAR_CLOSED once its championship year is closing or settled (#4017).
   */
  async setUnplayedSlotStatus(input: { sportLeagueId: string; sportLeagueSeasonId: string; seasonSlotId: string; toStatus: SeasonSlotStatus; actorUserId: string }): Promise<SlotStatusSetResult> {
    const { seasonSlotId, toStatus, actorUserId } = input;
    const slot = await this.unplayedSlot(input);
    await requireYearOpen(this.deps.years, { seasonSlotId });
    if (slot.status === toStatus) return { changedCount: 0, consequence: null };
    const target = adminSlotStatusMoves(slot.status, { playedByEvent: false }).find((each) => each === toStatus);
    const move = target === undefined ? null : declaredStatusMove(SEASON_SLOT_STATUS_MOVES, slot.status, target);
    if (target === undefined || move === null) {
      throw new SportEventError(`Season slot ${seasonSlotId} cannot be set from ${slot.status} to ${toStatus}.`, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', 409);
    }
    const setBy = { userId: actorUserId, at: this.deps.now() };
    const followUps = await this.deps.domainEvents.collectAll([
      {
        type: DomainEventType.SEASON_SLOT_STATUS_CHANGED,
        sportEventId: null,
        sportLeagueId: slot.sportLeagueId,
        isTestSlot: slot.isTestData,
        seasonSlotId,
        seasonCompetitionId: slot.seasonCompetitionId,
        from: slot.status,
        to: toStatus,
        changedAt: setBy.at,
      },
    ]);
    const moved = await this.deps.slots.moveStatus(seasonSlotId, { ...move, movedAt: setBy.at, setBy }, followUps.jobs);
    if (!moved) {
      throw new SportEventError(`Season slot ${seasonSlotId} moved on while it was set to ${toStatus}.`, 'SEASON_SLOT_STATUS_MOVE_NOT_ALLOWED', 409);
    }
    const consequence = onlyOne(await this.unplayedConsequencesOf(slot, [target]), 'slot status consequence');
    followUps.queued();
    // No event plays the slot, so its competition's refresh is asked for here, not by an event's derivation (#3111).
    await this.deps.competitions.refreshCompetition(slot.seasonCompetitionId);
    this.deps.logger?.info(
      { action: 'events.slotStatus.setUnplayedByAdmin', userId: actorUserId, data: { seasonSlotId, from: slot.status, to: toStatus } },
      'A root admin set the status of a slot no event plays',
    );
    return { changedCount: 1, consequence };
  }

  /**
   * The statuses a root admin may set a real Season slot no event plays to now, each with what
   * setting it will do (#2644): the read that offers the moves `setUnplayedSlotStatus` makes, worked
   * out by the same function its answer is. Errors as `setUnplayedSlotStatus`.
   */
  async unplayedSlotMoves(where: { sportLeagueId: string; sportLeagueSeasonId: string; seasonSlotId: string }): Promise<SlotStatusMoveConsequence[]> {
    const slot = await this.unplayedSlot(where);
    if (await this.deps.years.isFrozen({ seasonSlotId: slot.seasonSlotId })) return [];
    return this.unplayedConsequencesOf(slot, adminSlotStatusMoves(slot.status, { playedByEvent: false }));
  }

  /**
   * A slot of the league's Season that no event plays, as a root admin's move from the Season
   * reads it. A test slot is taken too: no finding names one, but one a root admin made with no
   * event would otherwise stay scheduled for good, just as a real one would.
   */
  private async unplayedSlot(where: { sportLeagueId: string; sportLeagueSeasonId: string; seasonSlotId: string }): Promise<SeasonSlotStatusState> {
    const slot = await this.deps.slots.findSeasonSlot(where.seasonSlotId);
    if (slot === null || slot.sportLeagueId !== where.sportLeagueId || slot.sportLeagueSeasonId !== where.sportLeagueSeasonId) {
      throw new SportEventError(`Season ${where.sportLeagueSeasonId} of sport league ${where.sportLeagueId} has no slot ${where.seasonSlotId}.`, 'SEASON_SLOT_NOT_FOUND', 404);
    }
    const sportEventId = await this.deps.slotPlays.findEventIdOnSlot(where.seasonSlotId);
    if (sportEventId !== null) {
      throw new SportEventError(`Season slot ${where.seasonSlotId} is played by event ${sportEventId}: move it from its event.`, 'SEASON_SLOT_HAS_EVENT', 409);
    }
    return slot;
  }

  /**
   * What each of these moves of a slot no event plays does (#2644): no Matches and no event to
   * follow it, so only the contests its finish reaches, counted once for both finishing moves.
   */
  private async unplayedConsequencesOf(slot: SeasonSlotStatusState, targets: readonly AdminSlotStatusTarget[]): Promise<SlotStatusMoveConsequence[]> {
    const finish = targets.length === 0 ? null : await this.deps.contests.countFinishingWithSeasonSlot(slot.seasonSlotId, CONTEST_SETTLES_FROM);
    // Until its Season's schedule is stated complete, the feed may still list an event for it (#3505).
    const finishReach = { ...(finish ?? { settles: NO_CONTEST_REACH, finishes: NO_CONTEST_REACH }), eventMayStillBeMade: !isSeasonScheduleComplete(slot.seasonScheduleState) };
    const undoable = false;
    return targets.map((toStatus): SlotStatusMoveConsequence => {
      switch (toStatus) {
        case SeasonSlotStatus.IN_PROGRESS:
          throw new Error(`Season slot ${slot.seasonSlotId} is played by no event, so it is never started by hand.`);
        case SeasonSlotStatus.COMPLETED:
          return { toStatus, resultsFinal: false, matches: 0, matchesNotDecided: 0, ...finishReach, eventBecomes: null, undoable };
        case SeasonSlotStatus.CANCELLED:
          return { toStatus, ...finishReach, eventBecomes: null, undoable };
      }
    });
  }

  /** The event, its slots as they stand and the one named, as a root admin's move reads them: no Matches, which only a move that completes the slot weighs (`consequencesOf`). */
  private async eventSlot(sportEventId: string, seasonSlotId: string): Promise<EventSlot> {
    const event = await this.deps.sportEvents.findPlay(sportEventId);
    if (event === null) {
      throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    }
    const slots = await this.deps.slots.findEventSlots(sportEventId);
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
   * live only for a test slot's start, since a real slot's contests lock at the feed's starts. The
   * slot's play is read only for a move that completes it, the one that weighs it.
   */
  private async consequencesOf({ event, slots, slot }: EventSlot, targets: readonly AdminSlotStatusTarget[]): Promise<SlotStatusMoveConsequence[]> {
    const { sportEventId, seasonSlotId } = slot;
    const [finish, goesLive, play] = await Promise.all([
      targets.some(isSlotStatusSettled) ? this.deps.contests.countFinishingWithSeasonSlot(seasonSlotId, CONTEST_SETTLES_FROM) : null,
      targets.includes(SeasonSlotStatus.IN_PROGRESS) && startsTestSlotNow(slot, SeasonSlotStatus.IN_PROGRESS)
        ? this.deps.contests.countCoveringSeasonSlot(seasonSlotId, CONTEST_GOES_LIVE_FROM)
        : NO_CONTEST_REACH,
      targets.includes(SeasonSlotStatus.COMPLETED) ? this.deps.slotPlays.findOfSlot({ sportEventId, seasonSlotId }) : null,
    ]);
    const { matchStatuses, feedFinal } = play ?? { matchStatuses: [], feedFinal: false };
    // The event plays it, so no other event is made for it.
    const finishReach = { ...(finish ?? { settles: NO_CONTEST_REACH, finishes: NO_CONTEST_REACH }), eventMayStillBeMade: false };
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
            resultsFinal: isSlotPlayComplete(event.scoringFamily, { current: slot.status, matchStatuses, feedFinal }),
            matches: matchStatuses.length,
            matchesNotDecided: matchStatuses.filter((status) => !isMatchDecided(status)).length,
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
