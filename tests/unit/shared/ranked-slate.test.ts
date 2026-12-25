import { isPollOverdue, pollRankOf, pollsBySeasonSlot, rankedSlate, type SeasonSlotPoll, type SlateGame } from '@poolmaster/shared/domain';

const WEEK_3 = 'slot-week-3';
const WEEK_4 = 'slot-week-4';

function game(id: string, seasonSlotId: string, ...teams: (string | null)[]): SlateGame {
  return { id, slot: { seasonSlotId }, sides: teams.map((sportEventParticipantId) => ({ sportEventParticipantId })) };
}

function poll(seasonSlotId: string, setAt: string, ranks: Record<string, number>): SeasonSlotPoll {
  return { seasonSlotId, setAt: new Date(setAt), ranks: new Map(Object.entries(ranks)) };
}

const topTen = game('g-top', WEEK_3, 'alabama', 'auburn');
const twentyFour = game('g-24', WEEK_3, 'navy', 'tulane');
const unranked = game('g-none', WEEK_3, 'kent', 'akron');
const tbd = game('g-tbd', WEEK_3, null, null);

describe('ranked pick\'em slate', () => {
  const polls = pollsBySeasonSlot([poll(WEEK_3, '2026-09-13T16:00:00Z', { alabama: 4, tulane: 24 })]);

  it('takes every game, set from no poll, when the contest has no top N', () => {
    expect(rankedSlate([topTen, unranked], new Map(), null)).toEqual({ games: [topTen, unranked], waiting: false, setAt: null });
  });

  it('takes only games with a side ranked N or better, set when the poll arrived', () => {
    expect(rankedSlate([topTen, twentyFour, unranked, tbd], polls, 25)).toEqual({ games: [topTen, twentyFour], waiting: false, setAt: new Date('2026-09-13T16:00:00Z') });
  });

  it('leaves out a game whose best side is ranked just below N', () => {
    expect(rankedSlate([topTen, twentyFour], polls, 10).games).toEqual([topTen]);
  });

  it('waits with no games while any game\'s week has no poll yet', () => {
    expect(rankedSlate([topTen, game('g-next', WEEK_4, 'alabama', 'kent')], polls, 25)).toEqual({ games: [], waiting: true, setAt: null });
  });

  it('is set from the latest poll when the games span weeks', () => {
    const twoWeeks = pollsBySeasonSlot([poll(WEEK_3, '2026-09-13T16:00:00Z', { alabama: 4 }), poll(WEEK_4, '2026-09-20T16:00:00Z', { kent: 20 })]);
    expect(rankedSlate([topTen, game('g-next', WEEK_4, 'kent', 'akron')], twoWeeks, 25).setAt).toEqual(new Date('2026-09-20T16:00:00Z'));
  });

  it('is set from the latest poll whichever week\'s game is listed first', () => {
    const twoWeeks = pollsBySeasonSlot([poll(WEEK_3, '2026-09-13T16:00:00Z', { alabama: 4 }), poll(WEEK_4, '2026-09-20T16:00:00Z', { kent: 20 })]);
    expect(rankedSlate([game('g-next', WEEK_4, 'kent', 'akron'), topTen], twoWeeks, 25).setAt).toEqual(new Date('2026-09-20T16:00:00Z'));
  });

  it('takes a game whose best side is ranked exactly N', () => {
    expect(rankedSlate([twentyFour], polls, 24).games).toEqual([twentyFour]);
  });

  it('reads a side\'s rank from its own week\'s poll, and null for an unranked, unknown or open side', () => {
    expect(pollRankOf(polls, topTen, 'alabama')).toBe(4);
    expect(pollRankOf(polls, topTen, 'auburn')).toBeNull();
    expect(pollRankOf(polls, tbd, null)).toBeNull();
    expect(pollRankOf(polls, game('g-next', WEEK_4, 'alabama'), 'alabama')).toBeNull();
  });
});

describe('whether a polled week\'s poll is overdue', () => {
  const firstGame = new Date('2027-09-18T16:00:00.000Z');
  const hour = 60 * 60 * 1000;

  it('is overdue from exactly a day before the week\'s first game, and after it', () => {
    expect(isPollOverdue(firstGame, new Date(firstGame.getTime() - 24 * hour))).toBe(true);
    expect(isPollOverdue(firstGame, new Date(firstGame.getTime() - hour))).toBe(true);
    expect(isPollOverdue(firstGame, new Date(firstGame.getTime() + hour))).toBe(true);
  });

  it('is not overdue more than a day before the first game, or for a week with no start yet', () => {
    expect(isPollOverdue(firstGame, new Date(firstGame.getTime() - 24 * hour - 1))).toBe(false);
    expect(isPollOverdue(null, firstGame)).toBe(false);
  });
});
