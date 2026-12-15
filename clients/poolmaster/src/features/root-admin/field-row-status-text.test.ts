import { describe, expect, it } from 'vitest';
import { SportEventParticipantStatus } from '@poolmaster/contract';
import { FIELD_ROW_STATUS_WORDS, fieldRowStatusText } from './field-row-status-text';

describe('the words for a field row\'s status move', () => {
  it('says the row leaves the field and which contests\' leaderboards are rebuilt, and that it can be undone', () => {
    expect(fieldRowStatusText({ toStatus: SportEventParticipantStatus.DISQUALIFIED, rebuildsBoards: { contests: 1, leagues: 1 }, undoable: true }))
      .toBe('It is marked disqualified and leaves the field. The leaderboards of 1 contest in 1 league are rebuilt. This can be undone.');
  });

  it('says no leaderboard is rebuilt when no contest has one, and that a move the API marks final cannot be undone', () => {
    expect(fieldRowStatusText({ toStatus: SportEventParticipantStatus.ELIMINATED, rebuildsBoards: { contests: 0, leagues: 0 }, undoable: false }))
      .toBe('It is marked eliminated and leaves the field. No contest has a leaderboard to rebuild. This cannot be undone.');
  });

  it('names each move\'s button and confirm title for the participant', () => {
    expect(Object.values(FIELD_ROW_STATUS_WORDS).map((words) => [words.open, words.title('Rory'), words.confirm])).toEqual([
      ['Return to field…', 'Return Rory to the field?', 'Return to field'],
      ['Withdraw…', 'Withdraw Rory?', 'Withdraw'],
      ['Eliminate…', 'Eliminate Rory?', 'Eliminate'],
      ['Disqualify…', 'Disqualify Rory?', 'Disqualify'],
    ]);
  });
});
