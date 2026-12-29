import { describe, expect, it } from 'vitest';
import type { ContestDetailDto } from '@/lib/api';
import { slotResultOf } from './entry-slot-result';
import { pickEmContestFixture } from './test/pick-em-fixtures';

const [WEEK_1, WEEK_2] = pickEmContestFixture().sportEvents;

function resultIn(contest: ContestDetailDto, slotResult: { displayPosition: string | null; totalText: string | null } | null) {
  const [slot] = contest.coveredSlots;
  return slotResultOf(contest, slot, { slotResult });
}

describe('slotResultOf: an entry\'s place and total in the one week or event shown', () => {
  it('names a week by its slot, with the place and total earned in it', () => {
    expect(resultIn(pickEmContestFixture(), { displayPosition: 'T1', totalText: '12' })).toEqual({ slot: 'Week 1', standing: 'T1 · 12' });
  });

  it('names a lineup contest\'s event by its own name, not by its slot', () => {
    const contest = pickEmContestFixture({ contestFormat: 'ROSTER', sportEvents: [{ ...WEEK_1, name: 'The Masters' }, WEEK_2] });
    const renamed = { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, name: 'April major' })) };

    expect(resultIn(renamed, { displayPosition: '2', totalText: '-5' })).toEqual({ slot: 'The Masters', standing: '2 · -5' });
  });

  it('names a lineup contest\'s slot by the slot while no event plays it', () => {
    const contest = pickEmContestFixture({ contestFormat: 'ROSTER' });
    const unplayed = { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, name: 'April major', sportEventId: null })) };

    expect(resultIn(unplayed, { displayPosition: null, totalText: null })).toEqual({ slot: 'April major', standing: '—' });
  });

  it('shows the total alone while the entry has no place', () => {
    expect(resultIn(pickEmContestFixture(), { displayPosition: null, totalText: '0' })?.standing).toBe('0');
  });

  it('says nothing for a contest of one event, whose place and total are the contest\'s own', () => {
    expect(resultIn(pickEmContestFixture({ sportEvents: [WEEK_1] }), { displayPosition: '1', totalText: '3' })).toBeNull();
  });

  it('says nothing while the API gives the entry no result in the week', () => {
    expect(resultIn(pickEmContestFixture(), null)).toBeNull();
  });
});
