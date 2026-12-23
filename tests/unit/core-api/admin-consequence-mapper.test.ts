/**
 * The root admin consequence mapper (#3300): what a slot's move will do reaches the confirm as the
 * service worked it out, each status its own shape.
 */
import { expect } from '@jest/globals';
import { SeasonSlotStatus, SportEventStatus, type SlotStatusMoveConsequence } from '@poolmaster/shared/domain';
import { toSlotStatusMoveConsequenceDto, toSlotStatusMovesResponse } from '../../../packages/core-api/src/mappers/admin-consequence.mapper';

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
