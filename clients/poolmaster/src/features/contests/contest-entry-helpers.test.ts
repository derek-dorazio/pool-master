import { ContestStatus } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { getContestPhaseLabel } from './contest-entry-helpers';

describe('contest entry helpers', () => {
  it('reads an open roster contest as editable until the event starts and an open random draw as open until the draw', () => {
    expect(getContestPhaseLabel({ membersPick: true, status: ContestStatus.OPEN }, true)).toBe('Editable until entries close');
    expect(getContestPhaseLabel({ membersPick: false, status: ContestStatus.OPEN }, true)).toBe('Open until the draw');
  });

  it('reads a contest still open past its start as entries closed, and any later status by its usual label', () => {
    expect(getContestPhaseLabel({ membersPick: true, status: ContestStatus.OPEN }, false)).toBe('Entries closed');
    expect(getContestPhaseLabel({ membersPick: true, status: ContestStatus.ACTIVE }, false)).toBe('Live');
  });

});
