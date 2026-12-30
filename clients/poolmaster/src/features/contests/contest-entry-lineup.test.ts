import { ContestType, SportEventParticipantStatus } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import type { SelectionPickResponse, SelectionStateResponse } from '@/lib/api';

type PickHistoryDto = SelectionPickResponse['picks'][number];
import { LINEUP_RULES, lineupRulesFor, mergePickChange } from './contest-entry-lineup';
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

const budget = lineupRulesFor(ContestType.BUDGET_PICK);

describe('budget lineup rules on the entry page', () => {
  it('adds a golfer at once but keeps the server\'s spend and completeness until the room is read again', () => {
    const room = budgetRoom(['a']);
    const next = budget.applySelection(room, 'b', 'entry-1');

    expect(next.selectionGroups?.[0]?.selectedParticipantIds).toEqual(['a', 'b']);
    // Two picks fill the roster, but the room's completeness is the server's until it is read again.
    expect(next.isComplete).toBe(false);
    expect(next.lineupSummary).toEqual(room.lineupSummary);
  });

  it('removes a held golfer when tapped again, leaving the spend to the server', () => {
    const room = budgetRoom(['a', 'b']);
    const next = budget.applySelection(room, 'a', 'entry-1');

    expect(next.selectionGroups?.[0]?.selectedParticipantIds).toEqual(['b']);
    expect(next.lineupSummary).toEqual(room.lineupSummary);
  });

  it('changes nothing for a new golfer on a full roster, since the server refuses that pick', () => {
    const next = budget.applySelection(budgetRoom(['a', 'b']), 'c', 'entry-1');

    expect(next.selectionGroups?.[0]?.selectedParticipantIds).toEqual(['a', 'b']);
  });

  it('blocks submitting only while the lineup costs more than the cap, naming both amounts', () => {
    const fits = budgetRoom(['a', 'b']);
    expect(budget.submitBlockedReason(fits)).toBeNull();
    const summary = fits.lineupSummary ?? null;
    expect(summary).not.toBeNull();
    expect(budget.submitBlockedReason({ ...fits, lineupSummary: summary && { ...summary, spent: 120, isOverBudget: true } }))
      .toBe('Your picks cost $120, over the $100 salary cap. Remove one to get under it, then submit.');
  });

});

describe('random-draw lineup rules on the entry page', () => {
  const draw = lineupRulesFor(ContestType.RANDOM_DRAW);

  it('leaves the room unchanged on a tap, since the draw deals every golfer and nobody picks', () => {
    const room = { ...budgetRoom(['a']), contestType: ContestType.RANDOM_DRAW, lineupSummary: undefined };

    expect(draw.applySelection(room, 'b', 'entry-1')).toBe(room);
  });

  it('always blocks submitting by hand, saying the commissioner\'s draw deals the golfers', () => {
    const room = { ...budgetRoom(['a', 'b']), contestType: ContestType.RANDOM_DRAW, lineupSummary: undefined };

    expect(draw.submitBlockedReason(room)).toBe(
      'Picks in this contest are dealt by the commissioner’s draw, so there is nothing to submit.',
    );
  });
});

describe('lineup rules by contest type', () => {
  it('reads the lineup rules of each roster type the room\'s answer can name', () => {
    expect(lineupRulesFor(ContestType.TIERED)).toBe(LINEUP_RULES[ContestType.TIERED]);
    expect(lineupRulesFor(ContestType.BUDGET_PICK)).toBe(LINEUP_RULES[ContestType.BUDGET_PICK]);
    expect(lineupRulesFor(ContestType.RANDOM_DRAW)).toBe(LINEUP_RULES[ContestType.RANDOM_DRAW]);
    expect(lineupRulesFor(ContestType.CLUTCH_CARD)).toBe(LINEUP_RULES[ContestType.CLUTCH_CARD]);
  });

  it('refuses to compile a key outside the roster types: a pick\'em has no lineup', () => {
    // @ts-expect-error a pick'em is not a roster type, so the room's answer never names it
    expect(lineupRulesFor(ContestType.PICK_EM)).toBeUndefined();
  });
});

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
      picks: picked.map((id) => pick('entry-1', id, '2026-04-15T11:00:00.000Z')),
      lineupSummary: summary ? { ...summary, cheapestFill: 40.01 } : null,
      ...overrides,
    };
  }

  /**
   * What the room read answers once entry-1 holds `selected`: its picks and summary are the ones
   * the pick's answer carries, and the other entry is still a pick short, so the room is not complete.
   */
  function roomAsRead(selected: string[], status: 'DRAFT' | 'SUBMITTED'): SelectionStateResponse {
    const after = answer(selected);
    const room = viewedRoom(selected);
    return {
      ...room,
      isComplete: false,
      entries: room.entries.map((entry) => (entry.id === 'entry-1' ? { ...entry, status } : entry)),
      pickHistories: [pick('entry-2', 'c', '2026-04-15T09:00:00.000Z'), ...after.picks],
      lineupSummary: after.lineupSummary,
    };
  }

  // The room is not read again after a pick, so what the merge leaves cached has to be the room
  // a read would answer. Each case is one kind of change a pick's answer can carry.
  it.each([
    { change: 'a pick added', held: ['a'], kept: ['a', 'b'], before: 'DRAFT', after: 'DRAFT' },
    { change: 'a pick replaced by another', held: ['a', 'b'], kept: ['a', 'c'], before: 'DRAFT', after: 'DRAFT' },
    { change: 'a pick removed', held: ['a', 'b'], kept: ['a'], before: 'DRAFT', after: 'DRAFT' },
    { change: 'a pick removed that sends the submitted entry back to draft', held: ['a', 'b'], kept: ['a'], before: 'SUBMITTED', after: 'DRAFT' },
  ] as const)('leaves the cached room equal to the room a read would answer after $change', ({ held, kept, before, after }) => {
    const cached = roomAsRead([...held], before);
    const merged = mergePickChange(cached, answer([...kept], { entryStatus: after, returnedToDraft: before !== after }));

    expect(merged).toEqual(roomAsRead([...kept], after));
  });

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
    expect(merged.lineupSummary).toMatchObject({ spent: 40.01, openSlots: 1, cheapestFill: 40.01 });
  });

  it('replaces only the changed entry\'s pick history, leaving another entry\'s picks and status alone', () => {
    const merged = mergePickChange(viewedRoom(['a']), answer(['a', 'b']));

    expect(merged.pickHistories.filter((row) => row.entryId === 'entry-2').map((row) => row.participantId)).toEqual(['c']);
    expect(merged.pickHistories.filter((row) => row.entryId === 'entry-1').map((row) => row.participantId)).toEqual(['a', 'b']);
    expect(merged.entries.find((entry) => entry.id === 'entry-2')?.status).toBe('SUBMITTED');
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
