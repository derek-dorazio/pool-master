/**
 * The root admin consequence mapper (#3300): what a slot's move will do reaches the confirm as the
 * service worked it out, each status its own shape.
 */
import { expect } from '@jest/globals';
import { LockSource, SeasonSlotStatus, SportEventStatus, type SlotStatusMoveConsequence } from '@poolmaster/shared/domain';
import { toAdminLockOptionsResponse, toLockMoveResponse, toSlotStatusMoveConsequenceDto, toSlotStatusMovesResponse } from '../../../packages/core-api/src/mappers/admin-consequence.mapper';

const SETTLES = { contests: 14, leagues: 9 };
const FINISHES = { contests: 9, leagues: 6 };
const START: SlotStatusMoveConsequence = { toStatus: SeasonSlotStatus.IN_PROGRESS, startsNow: true, goesLive: { contests: 3, leagues: 2 }, eventBecomes: SportEventStatus.IN_PROGRESS, undoable: false };
const COMPLETE: SlotStatusMoveConsequence = { toStatus: SeasonSlotStatus.COMPLETED, resultsFinal: false, matches: 16, matchesNotDecided: 3, settles: SETTLES, finishes: FINISHES, eventMayStillBeMade: false, eventBecomes: SportEventStatus.COMPLETED, undoable: false };
const CANCEL: SlotStatusMoveConsequence = { toStatus: SeasonSlotStatus.CANCELLED, settles: SETTLES, finishes: FINISHES, eventMayStillBeMade: false, eventBecomes: null, undoable: false };

describe('toSlotStatusMoveConsequenceDto', () => {
  it.each([START, COMPLETE, CANCEL])('maps the move to $toStatus field for field', (consequence) => {
    expect(toSlotStatusMoveConsequenceDto(consequence)).toEqual(consequence);
  });

  it('copies a reach rather than handing the service\'s own object on', () => {
    const dto = toSlotStatusMoveConsequenceDto(CANCEL);
    expect(dto).toMatchObject({ settles: SETTLES });
    expect('settles' in dto && dto.settles).not.toBe(SETTLES);
  });

  it('lists a slot\'s moves in the order the service offered them', () => {
    expect(toSlotStatusMovesResponse('slot-1', [START, COMPLETE, CANCEL])).toEqual({ seasonSlotId: 'slot-1', moves: [START, COMPLETE, CANCEL] });
  });
});

describe('the lock options and lock move answers (#3080)', () => {
  const LOCKS_AT = new Date('2099-10-04T16:55:00.000Z');
  const TOLD = { contests: 2, leagues: 1 };

  it('answers a hand-set lock with its time, the latest a set may take, and the clear\'s consequence as the service worked them out', () => {
    expect(toAdminLockOptionsResponse({ lock: { locksAt: LOCKS_AT, lockSource: LockSource.ADMIN }, adjustRefusal: null, latestLocksAt: LOCKS_AT, clear: { refusal: null, consequence: { toldOfMove: TOLD } } })).toEqual({
      lock: { locksAt: LOCKS_AT.toISOString(), lockSource: LockSource.ADMIN },
      adjustRefusal: null,
      latestLocksAt: LOCKS_AT.toISOString(),
      clear: { refusal: null, consequence: { toldOfMove: TOLD } },
    });
  });

  it('answers a row with no lock and no fed start as nulls, with the refusals the service gave and no clear consequence', () => {
    expect(toAdminLockOptionsResponse({ lock: null, adjustRefusal: 'LOCK_NOT_TAKEN', latestLocksAt: null, clear: { refusal: 'LOCK_NOT_SET_BY_ADMIN', consequence: null } })).toEqual({
      lock: { locksAt: null, lockSource: null },
      adjustRefusal: 'LOCK_NOT_TAKEN',
      latestLocksAt: null,
      clear: { refusal: 'LOCK_NOT_SET_BY_ADMIN', consequence: null },
    });
  });

  it('answers a move with its event and whom its lock-moved email tells, copied rather than handed on', () => {
    const answer = toLockMoveResponse('event-1', { toldOfMove: TOLD });
    expect(answer).toEqual({ sportEventId: 'event-1', consequence: { toldOfMove: TOLD } });
    expect(answer.consequence.toldOfMove).not.toBe(TOLD);
  });
});
