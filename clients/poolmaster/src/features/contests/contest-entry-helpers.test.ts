import { ContestStatus, ContestType } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import {
  getContestPhaseLabel,
  getNextIncompleteGroupId,
  rosterProgressItems,
} from './contest-entry-helpers';

describe('contest entry helpers', () => {
  it('reads an open roster contest as editable until the event starts and an open random draw as open until the draw', () => {
    expect(getContestPhaseLabel({ contestType: ContestType.TIERED, status: ContestStatus.OPEN }, true)).toBe('Editable until entries close');
    expect(getContestPhaseLabel({ contestType: ContestType.RANDOM_DRAW, status: ContestStatus.OPEN }, true)).toBe('Open until the draw');
  });

  it('reads a contest still open past its start as entries closed, and any later status by its usual label', () => {
    expect(getContestPhaseLabel({ contestType: ContestType.TIERED, status: ContestStatus.OPEN }, false)).toBe('Entries closed');
    expect(getContestPhaseLabel({ contestType: ContestType.TIERED, status: ContestStatus.ACTIVE }, false)).toBe('Live');
  });

  it('shows the picks made against the picks needed across every tier', () => {
    const group = (groupId: string, picksFromGroup: number, selectedParticipantIds: string[]) => ({ groupId, groupName: groupId, picksFromGroup, selectedParticipantIds });
    const [picked] = rosterProgressItems({
      isBudget: false, isEditable: false, lineupSummary: null,
      selectionGroups: [group('a', 2, ['p1', 'p2']), group('b', 2, ['p3']), group('c', 1, [])],
    });
    expect(picked.value).toBe('3 of 5');
  });

  it('names the first tier still short of picks, and null once every tier is full', () => {
    const full = { groupId: 'a', picksFromGroup: 1, selectedParticipantIds: ['x'] };
    const short = { groupId: 'b', picksFromGroup: 2, selectedParticipantIds: ['y'] };
    const empty = { groupId: 'c', picksFromGroup: 1, selectedParticipantIds: [] };
    expect(getNextIncompleteGroupId([full, short, empty])).toBe('b');
    expect(getNextIncompleteGroupId([full])).toBeNull();
  });
});
