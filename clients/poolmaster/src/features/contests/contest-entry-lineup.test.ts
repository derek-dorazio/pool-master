import { ContestType, PicksSubmitRefusal, SportEventParticipantStatus } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import type { SelectionPickResponse, SelectionStateResponse } from '@/lib/api';

type PickHistoryDto = SelectionPickResponse['picks'][number];
import { getNextBudgetSelectedParticipantIds, getNextSelectedParticipantIds, mergePickChange } from './contest-entry-lineup';
import { buildSelectionState } from './test/contest-admin-fixtures';

function golfer(id: string, price: number, isSelected: boolean) {
  return {
    sportEventParticipantId: id,
    participantId: `participant-${id}`,
    participantName: id,
    status: SportEventParticipantStatus.ACTIVE,
    price,
    seedNumber: null,
    isAvailable: true,
    pickRefusal: null,
    isSelected,
  };
}

/** A two-golfer budget room under a $100 cap: a $50, b $40.01, c $10. */
function budgetRoom(selected: string[]): SelectionStateResponse {
  const prices: Record<string, number> = { a: 50, b: 40.01, c: 10 };
  const spent = selected.reduce((sum, id) => sum + (prices[id] ?? 0), 0);
  return buildSelectionState({
    contestType: ContestType.BUDGET_PICK,
    selectionGroups: [{
      groupId: 'field',
      groupName: 'Field',
      groupNumber: 1,
      picksFromGroup: 2,
      selectedParticipantIds: selected,
      participants: Object.entries(prices).map(([id, price]) => golfer(id, price, selected.includes(id))),
    }],
    isComplete: selected.length >= 2,
    lineupSummary: {
      contestType: ContestType.BUDGET_PICK,
      salaryCap: 100,
      spent,
      remaining: 100 - spent,
      isOverBudget: spent > 100,
      openSlots: 2 - selected.length,
      cheapestFill: 10,
    },
  });
}

describe('merging one pick change\'s answer into the room', () => {
  function pick(entryId: string, participantId: string, pickedAt: string): PickHistoryDto {
    return {
      pickNumber: 1,
      round: 1,
      pickInRound: 1,
      entryId,
      entryName: entryId,
      participantId,
      participantName: participantId,
      autoPicked: false,
      pickedAt,
    };
  }

  /** The budget room above, viewed for entry-1 in event-1, beside another entry with a pick of its own. */
  function viewedRoom(selected: string[]): SelectionStateResponse {
    return {
      ...budgetRoom(selected),
      sportEventId: 'event-1',
      selectedEntryId: 'entry-1',
      entries: [
        { id: 'entry-1', userId: 'user-1', name: 'Mine', status: 'SUBMITTED' },
        { id: 'entry-2', userId: 'user-2', name: 'Theirs', status: 'SUBMITTED' },
      ],
      pickHistories: [
        ...selected.map((id) => pick('entry-1', id, '2026-04-15T10:00:00.000Z')),
        pick('entry-2', 'c', '2026-04-15T09:00:00.000Z'),
      ],
    };
  }

  function answer(picked: string[], overrides: Partial<SelectionPickResponse> = {}): SelectionPickResponse {
    const summary = budgetRoom(picked).lineupSummary;
    return {
      contestId: 'contest-1',
      entryId: 'entry-1',
      sportEventId: 'event-1',
      entryStatus: 'DRAFT',
      returnedToDraft: false,
      submitRefusal: PicksSubmitRefusal.PICKS_INCOMPLETE,
      picks: picked.map((id) => pick('entry-1', id, '2026-04-15T11:00:00.000Z')),
      lineupSummary: summary ? { ...summary, cheapestFill: 40.01 } : null,
      ...overrides,
    };
  }

  it('marks the entry\'s picks as the server kept them, with its status and its summary, and recounts no completeness of its own', () => {
    const room = viewedRoom(['a', 'b']);
    const merged = mergePickChange(room, answer(['b']));

    const field = merged.selectionGroups?.[0];
    expect(field?.selectedParticipantIds).toEqual(['b']);
    expect(field?.participants.filter((participant) => participant.isSelected).map((participant) => participant.sportEventParticipantId))
      .toEqual(['b']);
    // One pick left, but the room's completeness stays as the server last sent it.
    expect(merged.isComplete).toBe(true);
    expect(merged.entries.find((entry) => entry.id === 'entry-1')?.status).toBe('DRAFT');
    expect(merged.submitRefusal).toBe(PicksSubmitRefusal.PICKS_INCOMPLETE);
    expect(merged.lineupSummary).toMatchObject({ spent: 40.01, openSlots: 1, cheapestFill: 40.01 });
  });

  it('replaces only the changed entry\'s pick history, leaving another entry\'s picks and status alone', () => {
    const merged = mergePickChange(viewedRoom(['a']), answer(['a', 'b']));

    expect(merged.pickHistories.filter((row) => row.entryId === 'entry-2').map((row) => row.participantId)).toEqual(['c']);
    expect(merged.pickHistories.filter((row) => row.entryId === 'entry-1').map((row) => row.participantId)).toEqual(['a', 'b']);
    expect(merged.entries.find((entry) => entry.id === 'entry-2')?.status).toBe('SUBMITTED');
  });

  it('holds no one for a pick the answer names no participant for', () => {
    const merged = mergePickChange(viewedRoom(['a']), answer(['a'], { picks: [{ ...pick('entry-1', 'a', '2026-04-15T11:00:00.000Z'), participantId: null }] }));

    expect(merged.selectionGroups?.[0]?.selectedParticipantIds).toEqual([]);
  });

  it('leaves the room as it is for an answer about another event than the one shown', () => {
    const room = viewedRoom(['a']);

    expect(mergePickChange(room, answer(['a', 'b'], { sportEventId: 'event-2' }))).toBe(room);
  });

  it('keeps the viewed lineup when the answer is about an entry the room is not showing', () => {
    const merged = mergePickChange(viewedRoom(['a']), answer([], { entryId: 'entry-2' }));

    expect(merged.selectionGroups?.[0]?.selectedParticipantIds).toEqual(['a']);
    expect(merged.pickHistories.some((row) => row.entryId === 'entry-2')).toBe(false);
    expect(merged.entries.find((entry) => entry.id === 'entry-2')?.status).toBe('DRAFT');
  });
});

describe('a preview\'s trial picks after a tap', () => {
  const groupHolding = (selected: string[]) => {
    const group = budgetRoom(selected).selectionGroups?.[0];
    if (!group) throw new Error('the room has no group');
    return group;
  };

  it('gives back a golfer a tier holds, and adds one while the tier has room', () => {
    expect(getNextSelectedParticipantIds(groupHolding(['a']), 'a', new Map())).toEqual([]);
    expect(getNextSelectedParticipantIds(groupHolding(['a']), 'b', new Map())).toEqual(['a', 'b']);
  });

  it('swaps out the newest pick of a full tier, treating a pick with no time as the oldest', () => {
    const pickedAt = new Map([['a', '2026-04-01T10:00:00.000Z'], ['b', '2026-04-01T11:00:00.000Z']]);
    expect(getNextSelectedParticipantIds(groupHolding(['a', 'b']), 'c', pickedAt)).toEqual(['a', 'c']);
    expect(getNextSelectedParticipantIds(groupHolding(['a', 'b']), 'c', new Map([['a', '2026-04-01T10:00:00.000Z']]))).toEqual(['b', 'c']);
  });

  it('gives back a golfer a budget roster holds, adds one while it has room, and takes no one new once full', () => {
    expect(getNextBudgetSelectedParticipantIds(groupHolding(['a']), 'a')).toEqual([]);
    expect(getNextBudgetSelectedParticipantIds(groupHolding(['a']), 'c')).toEqual(['a', 'c']);
    expect(getNextBudgetSelectedParticipantIds(groupHolding(['a', 'b']), 'c')).toEqual(['a', 'b']);
  });
});
