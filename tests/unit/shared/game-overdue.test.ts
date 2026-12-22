/**
 * When a Game's result is overdue (#2013): still scheduled or in progress more than 4 hours after
 * its start plus its provider league's typical game length. The sync tick raises GAME_OVERDUE on it.
 */
import { expect } from '@jest/globals';
import { gameOverdueExpectedEnd, gamePostponedWaitStart, gameStartSpan, MatchStatus, StartPrecision, OVERDUE_AFTER_MS, overdueStartCutoff, POSTPONED_NO_DATE_AFTER_MS, slotSettleDueSince } from '@poolmaster/shared/domain';

const NOW = new Date('2026-11-28T12:00:00.000Z');
const MINUTE = 60 * 1000;
const TYPICAL_MINUTES = 180;
/** When a Game was placed long before it was due: its wait runs from its expected end. */
const PLACED_EARLY = new Date('2026-10-01T00:00:00.000Z');
/** A start that puts the Game's expected end `endedAgoMs` before NOW. */
const startEnding = (endedAgoMs: number) => new Date(NOW.getTime() - endedAgoMs - TYPICAL_MINUTES * MINUTE);

describe('gameOverdueExpectedEnd', () => {
  it('answers the start plus the typical length once that is more than the wait behind now, for a scheduled or in-progress Game', () => {
    const start = startEnding(OVERDUE_AFTER_MS + MINUTE);
    const expectedEnd = new Date(start.getTime() + TYPICAL_MINUTES * MINUTE);

    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: start, placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW)).toEqual(expectedEnd);
    expect(gameOverdueExpectedEnd({ status: MatchStatus.IN_PROGRESS, latestStart: start, placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW)).toEqual(expectedEnd);
  });

  it('is not overdue until the wait has fully passed, nor at exactly the wait', () => {
    expect(gameOverdueExpectedEnd({ status: MatchStatus.IN_PROGRESS, latestStart: startEnding(OVERDUE_AFTER_MS - MINUTE), placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW)).toBeNull();
    expect(gameOverdueExpectedEnd({ status: MatchStatus.IN_PROGRESS, latestStart: startEnding(OVERDUE_AFTER_MS), placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW)).toBeNull();
  });

  it('never calls a completed, cancelled or postponed Game overdue, nor one with no scheduled start', () => {
    const start = startEnding(2 * OVERDUE_AFTER_MS);
    for (const status of [MatchStatus.COMPLETED, MatchStatus.CANCELLED, MatchStatus.POSTPONED]) {
      expect(gameOverdueExpectedEnd({ status, latestStart: start, placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW)).toBeNull();
    }
    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: null, placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW)).toBeNull();
  });

  it('takes the league\'s own typical length: a long game is not yet overdue when a short one would be', () => {
    const start = new Date(NOW.getTime() - OVERDUE_AFTER_MS - 200 * MINUTE);

    expect(gameOverdueExpectedEnd({ status: MatchStatus.IN_PROGRESS, latestStart: start, placedAt: PLACED_EARLY }, 180, NOW)).not.toBeNull();
    expect(gameOverdueExpectedEnd({ status: MatchStatus.IN_PROGRESS, latestStart: start, placedAt: PLACED_EARLY }, 300, NOW)).toBeNull();
  });
});

describe('gameOverdueExpectedEnd for a Game placed after it was played (#3278)', () => {
  const start = startEnding(10 * 24 * 60 * MINUTE);

  it('waits the whole wait from when the Game was placed, when that is after its expected end', () => {
    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: start, placedAt: new Date(NOW.getTime() - OVERDUE_AFTER_MS + MINUTE) }, TYPICAL_MINUTES, NOW)).toBeNull();
    const placedAt = new Date(NOW.getTime() - OVERDUE_AFTER_MS - MINUTE);
    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: start, placedAt }, TYPICAL_MINUTES, NOW)).toEqual(placedAt);
  });

  it('waits from the expected end as before when the Game was placed ahead of it, on each side of the wait', () => {
    const placedAt = new Date(start.getTime() - MINUTE);
    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: startEnding(OVERDUE_AFTER_MS - MINUTE), placedAt }, TYPICAL_MINUTES, NOW)).toBeNull();
    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: startEnding(OVERDUE_AFTER_MS + MINUTE), placedAt: PLACED_EARLY }, TYPICAL_MINUTES, NOW))
      .toEqual(new Date(NOW.getTime() - OVERDUE_AFTER_MS - MINUTE));
  });
});

describe('gameStartSpan (#3098)', () => {
  it('spans a timed kickoff as that one instant', () => {
    const at = new Date('2027-01-14T19:00:00Z');
    expect(gameStartSpan({ at, precision: StartPrecision.DATE_TIME }, 'America/New_York')).toEqual({ earliest: at, latest: at });
  });

  it("spans a day-only kickoff as its whole day in the league's time zone, from local midnight to the next", () => {
    expect(gameStartSpan({ at: new Date('2027-01-14T00:00:00Z'), precision: StartPrecision.DATE }, 'America/New_York'))
      .toEqual({ earliest: new Date('2027-01-14T05:00:00Z'), latest: new Date('2027-01-15T05:00:00Z') });
  });

  it("makes a day-only Game stuck scheduled or in progress overdue from its day's end plus its typical length, once the wait has passed", () => {
    const { latest } = gameStartSpan({ at: new Date('2026-11-27T00:00:00Z'), precision: StartPrecision.DATE }, 'America/New_York');
    // New York's 27 November ends at 05:00 UTC on the 28th: with 180 minutes it should have ended by 08:00, and is overdue after 12:00.
    expect(gameOverdueExpectedEnd({ status: MatchStatus.IN_PROGRESS, latestStart: latest, placedAt: PLACED_EARLY }, TYPICAL_MINUTES, new Date('2026-11-28T12:01:00Z'))).toEqual(new Date('2026-11-28T08:00:00Z'));
    expect(gameOverdueExpectedEnd({ status: MatchStatus.SCHEDULED, latestStart: latest, placedAt: PLACED_EARLY }, TYPICAL_MINUTES, new Date('2026-11-28T11:59:00Z'))).toBeNull();
  });
});

describe('overdueStartCutoff', () => {
  it('is the wait before now: no Game starting later can be overdue, whatever its typical length', () => {
    expect(overdueStartCutoff(NOW)).toEqual(new Date(NOW.getTime() - OVERDUE_AFTER_MS));
  });
});

describe('gamePostponedWaitStart', () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  it('answers a postponed Game\'s start once it is more than the postponed wait behind now, the Game still having no new date', () => {
    const start = ago(POSTPONED_NO_DATE_AFTER_MS + MINUTE);

    expect(gamePostponedWaitStart({ status: MatchStatus.POSTPONED, latestStart: start, placedAt: PLACED_EARLY }, NOW)).toEqual(start);
  });

  it('waits the whole postponed wait, so a Game postponed this afternoon raises nothing yet', () => {
    expect(gamePostponedWaitStart({ status: MatchStatus.POSTPONED, latestStart: ago(POSTPONED_NO_DATE_AFTER_MS), placedAt: PLACED_EARLY }, NOW)).toBeNull();
    expect(gamePostponedWaitStart({ status: MatchStatus.POSTPONED, latestStart: ago(OVERDUE_AFTER_MS + MINUTE), placedAt: PLACED_EARLY }, NOW)).toBeNull();
  });

  it('never answers for a Game the feed has not postponed, nor for one with no start', () => {
    for (const status of [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS, MatchStatus.COMPLETED, MatchStatus.CANCELLED]) {
      expect(gamePostponedWaitStart({ status, latestStart: ago(2 * POSTPONED_NO_DATE_AFTER_MS), placedAt: PLACED_EARLY }, NOW)).toBeNull();
    }
    expect(gamePostponedWaitStart({ status: MatchStatus.POSTPONED, latestStart: null, placedAt: PLACED_EARLY }, NOW)).toBeNull();
  });
});

describe('slotSettleDueSince (#3301)', () => {
  const typicalMs = TYPICAL_MINUTES * MINUTE;
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  it('is due a typical game length after the last Match\'s expected end, and not a minute before', () => {
    const lastKickoff = ago(2 * typicalMs);
    expect(slotSettleDueSince({ matchKickoffs: [ago(3 * typicalMs), lastKickoff], feedFinalAt: null, endsAt: null }, TYPICAL_MINUTES, NOW)).toEqual(NOW);
    expect(slotSettleDueSince({ matchKickoffs: [ago(2 * typicalMs - MINUTE)], feedFinalAt: null, endsAt: null }, TYPICAL_MINUTES, NOW)).toBeNull();
  });

  it('runs the wait from the feed\'s final when that is later than the games\' expected end', () => {
    expect(slotSettleDueSince({ matchKickoffs: [ago(10 * typicalMs)], feedFinalAt: ago(typicalMs - MINUTE), endsAt: null }, TYPICAL_MINUTES, NOW)).toBeNull();
    expect(slotSettleDueSince({ matchKickoffs: [ago(10 * typicalMs)], feedFinalAt: ago(typicalMs + MINUTE), endsAt: null }, TYPICAL_MINUTES, NOW)).toEqual(ago(MINUTE));
  });

  it('falls back to the slot\'s posted end with no kickoff and no final, and is never due with none of them or no typical length', () => {
    expect(slotSettleDueSince({ matchKickoffs: [null], feedFinalAt: null, endsAt: ago(typicalMs + MINUTE) }, TYPICAL_MINUTES, NOW)).toEqual(ago(MINUTE));
    expect(slotSettleDueSince({ matchKickoffs: [], feedFinalAt: null, endsAt: null }, TYPICAL_MINUTES, NOW)).toBeNull();
    expect(slotSettleDueSince({ matchKickoffs: [ago(10 * typicalMs)], feedFinalAt: null, endsAt: null }, undefined, NOW)).toBeNull();
  });
});
