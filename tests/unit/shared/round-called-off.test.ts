import { describe, expect, it } from '@jest/globals';
import { MatchStatus, isRoundOfMatchesCalledOff } from '@poolmaster/shared/domain';

describe('isRoundOfMatchesCalledOff (#3679)', () => {
  it('calls a round off once it holds Matches and every one is cancelled', () => {
    expect(isRoundOfMatchesCalledOff([MatchStatus.CANCELLED])).toBe(true);
    expect(isRoundOfMatchesCalledOff([MatchStatus.CANCELLED, MatchStatus.CANCELLED])).toBe(true);
  });

  it('keeps a round with any Match still to play or played, or with no Match yet, as one that counts', () => {
    expect(isRoundOfMatchesCalledOff([MatchStatus.CANCELLED, MatchStatus.SCHEDULED])).toBe(false);
    expect(isRoundOfMatchesCalledOff([MatchStatus.COMPLETED])).toBe(false);
    expect(isRoundOfMatchesCalledOff([])).toBe(false);
  });
});
