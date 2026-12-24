/** Root admin consequence mapper (#3300): what an action will do, or did, to its DTO, one function per action family. */
import { SeasonSlotStatus, type AdminLockConsequence, type LockProfileChangeConsequence, type ContestReach, type LockTime, type EventReleaseConsequence, type FieldRowStatusConsequence, type SlotResettleConsequence, type SlotStatusMoveConsequence } from '@poolmaster/shared/domain';
import type { AdminLockConsequenceDto, LockProfileChangeConsequenceDto, AdminLockOptionsResponse, ConsequenceContestReachDto, LockMoveResponse, EventReleaseConsequenceDto, FieldRowStatusConsequenceDto, SlotResettleConsequenceDto, SlotStatusMoveConsequenceDto, SlotStatusMovesResponse } from '@poolmaster/shared/dto';

/** Shared part: the contests an action reaches and the leagues they are in. */
export function toContestReachDto(reach: ContestReach): ConsequenceContestReachDto {
  return { contests: reach.contests, leagues: reach.leagues };
}
import type { AdminLockOptions } from '../modules/events/lock-time-service';

/** What a root admin's lock move does (#3080). */
function toAdminLockConsequenceDto(consequence: AdminLockConsequence): AdminLockConsequenceDto {
  return { toldOfMove: toContestReachDto(consequence.toldOfMove) };
}

/** What a root admin may do with a lock now, and what each would do (#3080). */
export function toAdminLockOptionsResponse(options: AdminLockOptions): AdminLockOptionsResponse {
  return {
    lock: toLockDto(options.lock),
    adjustRefusal: options.adjustRefusal,
    latestLocksAt: options.latestLocksAt?.toISOString() ?? null,
    clear: { refusal: options.clear.refusal, consequence: options.clear.consequence === null ? null : toAdminLockConsequenceDto(options.clear.consequence) },
  };
}

/** What a sport league's new lock profile moves (#3080). */
export function toLockProfileChangeConsequenceDto(consequence: LockProfileChangeConsequence): LockProfileChangeConsequenceDto {
  return { events: consequence.events, adminLocksMovedEarlier: consequence.adminLocksMovedEarlier };
}

/** What a root admin's lock move did (#3080). */
export function toLockMoveResponse(sportEventId: string, consequence: AdminLockConsequence): LockMoveResponse {
  return { sportEventId, consequence: toAdminLockConsequenceDto(consequence) };
}

function toLockDto(lock: LockTime | null): AdminLockOptionsResponse['lock'] {
  return lock === null ? { locksAt: null, lockSource: null } : { locksAt: lock.locksAt.toISOString(), lockSource: lock.lockSource };
}

/** What setting a slot to a status by hand does. */
export function toSlotStatusMoveConsequenceDto(consequence: SlotStatusMoveConsequence): SlotStatusMoveConsequenceDto {
  const { eventBecomes, undoable } = consequence;
  switch (consequence.toStatus) {
    case SeasonSlotStatus.IN_PROGRESS:
      return { toStatus: consequence.toStatus, startsNow: consequence.startsNow, goesLive: toContestReachDto(consequence.goesLive), eventBecomes, undoable };
    case SeasonSlotStatus.COMPLETED:
      return {
        toStatus: consequence.toStatus,
        resultsFinal: consequence.resultsFinal,
        matches: consequence.matches,
        matchesNotDecided: consequence.matchesNotDecided,
        settles: toContestReachDto(consequence.settles),
        finishes: toContestReachDto(consequence.finishes),
        eventMayStillBeMade: consequence.eventMayStillBeMade,
        eventBecomes,
        undoable,
      };
    case SeasonSlotStatus.CANCELLED:
      return { toStatus: consequence.toStatus, settles: toContestReachDto(consequence.settles), finishes: toContestReachDto(consequence.finishes), eventMayStillBeMade: consequence.eventMayStillBeMade, eventBecomes, undoable };
  }
}

/** The moves a root admin may make of a slot, each with what it will do. */
export function toSlotStatusMovesResponse(seasonSlotId: string, moves: readonly SlotStatusMoveConsequence[]): SlotStatusMovesResponse {
  return { seasonSlotId, moves: moves.map(toSlotStatusMoveConsequenceDto) };
}

/** What a Re-settle of a slot does. */
export function toSlotResettleConsequenceDto(consequence: SlotResettleConsequence): SlotResettleConsequenceDto {
  return { resettles: toContestReachDto(consequence.resettles), standsYearClosed: toContestReachDto(consequence.standsYearClosed), undoable: consequence.undoable };
}

/** What a root admin's release of a draft event does. */
export function toEventReleaseConsequenceDto(consequence: EventReleaseConsequence): EventReleaseConsequenceDto {
  const { eventBecomes, slotsToStart, slotsStarted, locksTiers, locksSeeds, undoable } = consequence;
  return { eventBecomes, slotsToStart, slotsStarted, locksTiers, locksSeeds, undoable };
}

/** What moving a field row to a status by hand does. */
export function toFieldRowStatusConsequenceDto(consequence: FieldRowStatusConsequence): FieldRowStatusConsequenceDto {
  return { toStatus: consequence.toStatus, boardsShowingIt: toContestReachDto(consequence.boardsShowingIt), undoable: consequence.undoable };
}
