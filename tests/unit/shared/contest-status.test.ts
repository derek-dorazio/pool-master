/** What a contest's status says of it: each group and predicate over every status. */
import { describe, expect, it } from '@jest/globals';
import {
  BEGUN_CONTEST_STATUSES,
  ContestEntryStatus,
  ContestStatus,
  doesBoardStandLevel,
  doesContestTakePicks,
  hasContestBegun,
  isContestInSetUp,
  isContestVisibleToMembers,
  isEntrySubmittedOn,
  NOT_BEGUN_CONTEST_STATUSES,
} from '@poolmaster/shared/domain';

const ALL = Object.values(ContestStatus);
const statusesWhere = (holds: (contest: { status: ContestStatus }) => boolean) => ALL.filter((status) => holds({ status })).sort();

describe('contest status predicates', () => {
  it('takes picks only while a contest is open or live, so a draft and a final contest refuse them', () => {
    expect(ALL.filter(doesContestTakePicks).sort()).toEqual(['ACTIVE', 'OPEN']);
  });

  it('counts a live or final contest as begun and every other status as not begun, with none in both or neither', () => {
    expect(statusesWhere(hasContestBegun)).toEqual(['ACTIVE', 'COMPLETED']);
    expect([...NOT_BEGUN_CONTEST_STATUSES].sort()).toEqual(['DRAFT', 'OPEN']);
    expect([...BEGUN_CONTEST_STATUSES, ...NOT_BEGUN_CONTEST_STATUSES].sort()).toEqual([...ALL].sort());
  });

  it('counts only a draft as in Set up, so nothing else can be set up again, opened or deleted', () => {
    expect(statusesWhere(isContestInSetUp)).toEqual(['DRAFT']);
  });

  it('shows members every contest but a draft, which is its commissioners\' alone', () => {
    expect(statusesWhere(isContestVisibleToMembers)).toEqual(['ACTIVE', 'COMPLETED', 'OPEN']);
  });
});

describe('doesBoardStandLevel', () => {
  const scored = (points: number) => points > 0;

  it('stands level only on a live contest, so a final board with nothing scored crowns nobody', () => {
    expect(ALL.filter((status) => doesBoardStandLevel({ status }, [0, 0], scored))).toEqual(['ACTIVE']);
  });

  it('stops standing level once one entry has scored, and is never level with no entry on it', () => {
    expect(doesBoardStandLevel({ status: ContestStatus.ACTIVE }, [0, 3], scored)).toBe(false);
    expect(doesBoardStandLevel({ status: ContestStatus.ACTIVE }, [], scored)).toBe(false);
  });
});

describe('isEntrySubmittedOn', () => {
  const entry = { slots: [
    { contestSeasonSlotId: 'week-1', status: ContestEntryStatus.SUBMITTED },
    { contestSeasonSlotId: 'week-2', status: ContestEntryStatus.DRAFT },
  ] };

  it('holds only for the slot the entry is submitted for, not one left in draft or one it has no row for', () => {
    expect(['week-1', 'week-2', 'week-3', null].filter((slot) => isEntrySubmittedOn(entry, slot))).toEqual(['week-1']);
  });
});
