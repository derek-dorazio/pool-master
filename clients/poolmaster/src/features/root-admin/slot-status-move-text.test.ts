import { describe, expect, it } from 'vitest';
import { slotStatusMoveText, SLOT_STATUS_MOVE_WORDS } from './slot-status-move-text';

// The words for what a slot's status move will do (#3300): every number and fact in the sentence
// is the API's, so each test words one answer and expects exactly that.

const NONE = { contests: 0, leagues: 0 };

describe('slotStatusMoveText', () => {
  it('says starting a real slot takes no contest live and what the event becomes', () => {
    expect(slotStatusMoveText({ toStatus: 'IN_PROGRESS', startsNow: false, goesLive: NONE, eventBecomes: 'IN_PROGRESS', undoable: false }))
      .toBe('Starting takes no contest live. The event becomes In progress. This cannot be undone.');
  });

  it('says a test slot\'s start moves its locks to now and counts the contests it takes live', () => {
    expect(slotStatusMoveText({ toStatus: 'IN_PROGRESS', startsNow: true, goesLive: { contests: 2, leagues: 1 }, eventBecomes: null, undoable: false }))
      .toBe('The test slot\'s start and locks move to now. Starting locks 2 contests in 1 league and takes them live, and their leagues are emailed. This cannot be undone.');
  });

  it('says a complete on final results settles and finishes the contests the API counted', () => {
    expect(slotStatusMoveText({
      toStatus: 'COMPLETED', resultsFinal: true, matches: 4, matchesNotDecided: 0,
      settles: { contests: 9, leagues: 6 }, finishes: { contests: 9, leagues: 6 }, eventMayStillBeMade: false, eventBecomes: 'COMPLETED', undoable: false,
    })).toBe('The slot\'s results are final. Completing settles 9 contests in 6 leagues. 9 contests in 6 leagues go Final with it, and their leagues are emailed the results. The event becomes Completed. This cannot be undone.');
  });

  it('says how many results are not decided when a complete comes before they are final, and that no contest settles when none is covered', () => {
    expect(slotStatusMoveText({
      toStatus: 'COMPLETED', resultsFinal: false, matches: 16, matchesNotDecided: 2,
      settles: NONE, finishes: NONE, eventMayStillBeMade: false, eventBecomes: null, undoable: false,
    })).toBe('The slot\'s results are not final: 2 of 16 not decided. Contests are scored on the results as they stand. Completing settles no contest. This cannot be undone.');
  });

  it('says a cancel settles its contests with no results emails while none goes Final, and says so when the API calls a move undoable', () => {
    expect(slotStatusMoveText({ toStatus: 'CANCELLED', settles: { contests: 1, leagues: 1 }, finishes: NONE, eventMayStillBeMade: false, eventBecomes: 'CANCELLED', undoable: true }))
      .toBe('Cancelling settles 1 contest in 1 league. None of them goes Final yet, so no results emails go out. The event becomes Cancelled. This can be undone.');
  });
});

describe('SLOT_STATUS_MOVE_WORDS', () => {
  it('never names the cancel move or its confirm a bare "Cancel", and dismisses its confirm with "Keep the slot"', () => {
    expect(SLOT_STATUS_MOVE_WORDS.CANCELLED).toMatchObject({ name: 'Cancel slot', open: 'Cancel slot…', confirm: 'Cancel slot and settle', dismiss: 'Keep the slot' });
    expect(SLOT_STATUS_MOVE_WORDS.CANCELLED.title('Week 18')).toBe('Cancel Week 18?');
    expect(SLOT_STATUS_MOVE_WORDS.COMPLETED.confirm).toBe('Complete and settle');
  });
});
