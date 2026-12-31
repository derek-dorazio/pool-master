/**
 * A match's completion time and neutral site, read from its Games (#2047): the match keeps neither,
 * so the API's mappers, the round progress and the pick'em boards all read them here. So is the
 * order a schedule names two sides in, and whether a "vs" joins them (#4406).
 */
import { expect } from '@jest/globals';
import { gameScheduleNaming, HomeAway, matchScheduleNaming, MatchStatus, matchCompletedAt, matchIsNeutralSite, type SportEventRoundMatchGame } from '@poolmaster/shared/domain';

const T0 = new Date('2027-01-01T00:00:00.000Z');

function game(gameNumber: number, overrides: Partial<SportEventRoundMatchGame> = {}): SportEventRoundMatchGame {
  return {
    id: `game-${String(gameNumber)}`,
    sportEventId: 'event',
    sportEventRoundMatchId: 'match-1',
    sportEventSlotId: 'slot',
    gameNumber,
    scheduledDate: null,
    scheduledDatePrecision: null,
    locksAt: null,
    isNeutralSite: false,
    status: MatchStatus.SCHEDULED,
    completedAt: null,
    movedToGameId: null,
    lastProviderNotificationAt: null,
    sides: [],
    createdAt: T0,
    updatedAt: T0,
    sideResults: [],
    ...overrides,
  };
}

const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe('matchCompletedAt', () => {
  it('reads a completed series as finished when its last game was, the latest of its Games', () => {
    const games = [game(1, { status: MatchStatus.COMPLETED, completedAt: at(10) }), game(2, { status: MatchStatus.COMPLETED, completedAt: at(30) }), game(3, { status: MatchStatus.COMPLETED, completedAt: at(20) })];

    expect(matchCompletedAt({ status: MatchStatus.COMPLETED, games })).toEqual(at(30));
  });

  it('gives a match not yet completed no completion time, though one of its games is over', () => {
    const games = [game(1, { status: MatchStatus.COMPLETED, completedAt: at(10) }), game(2)];

    expect(matchCompletedAt({ status: MatchStatus.IN_PROGRESS, games })).toBeNull();
  });

  it('gives a completed match whose Games hold no time no completion time', () => {
    expect(matchCompletedAt({ status: MatchStatus.COMPLETED, games: [game(1)] })).toBeNull();
  });
});

describe('matchIsNeutralSite', () => {
  it('reads a match as at a neutral site when every one of its Games is', () => {
    expect(matchIsNeutralSite({ games: [game(1, { isNeutralSite: true }), game(2, { isNeutralSite: true })] })).toBe(true);
  });

  it('reads a series as at home once any of its Games is played at a team\'s home', () => {
    expect(matchIsNeutralSite({ games: [game(1, { isNeutralSite: true }), game(2)] })).toBe(false);
  });
});

describe('the order a schedule names two sides in', () => {
  const SIDES = [{ sideNumber: 1, team: 'one' }, { sideNumber: 2, team: 'two' }];
  const hostedBy = (sideNumber: number) => [1, 2].map((each) => ({ sideNumber: each, homeAway: each === sideNumber ? HomeAway.HOME : HomeAway.AWAY }));
  const NEITHER = [1, 2].map((sideNumber) => ({ sideNumber, homeAway: HomeAway.NONE }));
  const named = ({ isNeutralSite, sides }: ReturnType<typeof matchScheduleNaming<(typeof SIDES)[number]>>) => ({ isNeutralSite, teams: sides.map((side) => side.team) });

  it('names the side playing away first, whichever side number it is and however the sides arrive', () => {
    expect(named(matchScheduleNaming({ games: [game(1, { sides: hostedBy(2) })], sides: SIDES }))).toEqual({ isNeutralSite: false, teams: ['one', 'two'] });
    expect(named(matchScheduleNaming({ games: [game(1, { sides: hostedBy(1) })], sides: SIDES }))).toEqual({ isNeutralSite: false, teams: ['two', 'one'] });
    expect(named(matchScheduleNaming({ games: [game(1, { sides: hostedBy(2) })], sides: [...SIDES].reverse() }))).toEqual({ isNeutralSite: false, teams: ['one', 'two'] });
  });

  it('names side 1 first at a neutral site, and says it is neutral', () => {
    expect(named(matchScheduleNaming({ games: [game(1, { sides: NEITHER, isNeutralSite: true })], sides: [...SIDES].reverse() }))).toEqual({ isNeutralSite: true, teams: ['one', 'two'] });
  });

  it('names a series as its game 1 is named, found by its number, and each of its games by its own host', () => {
    const opener = game(1, { sides: hostedBy(1) });
    const second = game(2, { sides: hostedBy(2) });

    expect(named(matchScheduleNaming({ games: [second, opener], sides: SIDES }))).toEqual({ isNeutralSite: false, teams: ['two', 'one'] });
    expect([opener, second].map((each) => named(gameScheduleNaming(each, SIDES)).teams)).toEqual([['two', 'one'], ['one', 'two']]);
  });

  it('keeps an undecided side in its place, away first', () => {
    const undecided = [{ sideNumber: 1, team: 'one' }, { sideNumber: 2, team: null }];

    expect(matchScheduleNaming({ games: [game(1, { sides: hostedBy(1) })], sides: undecided }).sides.map((side) => side.team)).toEqual([null, 'one']);
  });
});
