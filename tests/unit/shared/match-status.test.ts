/** The groups of Match and Game statuses that answer a question (#4438): decided, still without a result, begun, and no weekly pick can stand on. */
import { describe, expect, it } from '@jest/globals';
import { DECIDED_MATCH_STATUSES, isMatchStarted, MatchStatus, NO_LOCK_WAIT_MATCH_STATUSES, UNDECIDED_MATCH_STATUSES } from '@poolmaster/shared/domain';

const ALL = Object.values(MatchStatus);

describe('match status sets', () => {
  it('counts a scheduled, postponed or under-way match as undecided, so it takes a live status and one with its result in or cancelled does not', () => {
    expect([...UNDECIDED_MATCH_STATUSES].sort()).toEqual(['IN_PROGRESS', 'POSTPONED', 'SCHEDULED']);
    expect([...UNDECIDED_MATCH_STATUSES, ...DECIDED_MATCH_STATUSES].sort()).toEqual([...ALL].sort());
  });

  it('counts only a match under way or completed as started, so a cancelled or postponed one holds no score', () => {
    expect(ALL.filter(isMatchStarted).sort()).toEqual(['COMPLETED', 'IN_PROGRESS']);
  });

  it('waits for no lock of a cancelled or postponed match, so either leaves its slot free to lock with the rest', () => {
    expect([...NO_LOCK_WAIT_MATCH_STATUSES].sort()).toEqual(['CANCELLED', 'POSTPONED']);
  });
});
