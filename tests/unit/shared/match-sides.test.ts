/**
 * The shared readers of a match's sides and its Games' side results (#2046): every reader of a
 * side (pick'em, brackets, squares, the API's mappers) goes through them, so each case below is
 * what all of those see.
 */
import { expect } from '@jest/globals';
import {
  HomeAway,
  MatchSideOutcome,
  MatchStatus,
  sidesSetAt,
  PeriodKind,
  SeriesFormat,
  SlotKind,
  seriesGameStateOf,
  matchHomeAwayOf,
  matchScoreOf,
  isDecidedTiebreakerSeries,
  isGameInTiebreakerTotal,
  movesTiebreakerTotal,
  tiebreakerTotalOf,
  leadingParticipantId,
  winnerOfSides,
  opposingSideOf,
  sideOf,
  sideSpread,
  type SportEventRoundMatchGame,
  type SportEventRoundMatchGameSideResult,
} from '@poolmaster/shared/domain';
import { roundSlot } from '../../support/round-slots';

function sideResult(sideNumber: number, score: number | null, shootout?: number): SportEventRoundMatchGameSideResult {
  return {
    sportEventRoundMatchSideId: `side-${String(sideNumber)}`,
    sideNumber,
    score,
    position: null,
    startPosition: null,
    scoreToPar: null,
    periodsCompleted: null,
    status: null,
    periodScores: shootout === undefined ? [] : [{ kind: PeriodKind.SHOOTOUT, periodNumber: 1, score: shootout }],
  };
}

const AT = new Date('2027-06-01T00:00:00.000Z');

function game(gameNumber: number, status: MatchStatus, sideResults: readonly SportEventRoundMatchGameSideResult[], sides: SportEventRoundMatchGame['sides'] = []): SportEventRoundMatchGame {
  return {
    id: `game-${String(gameNumber)}`,
    sportEventId: 'event',
    sportEventRoundMatchId: 'match-1',
    sportEventSlotId: 'slot',
    gameNumber,
    scheduledDate: null, scheduledDatePrecision: null,
    locksAt: null,
    isNeutralSite: false,
    status,
    completedAt: null,
    movedToGameId: null,
    lastProviderNotificationAt: null,
    sides,
    sideResults,
    createdAt: AT,
    updatedAt: AT,
  };
}

const lonelyMatch = {
  id: 'match-1',
  sides: [{ id: 'side-1', sideNumber: 1, sportEventParticipantId: null, spread: null, outcome: MatchSideOutcome.PENDING, teamSetAt: null }],
};

describe('a match\'s sides', () => {
  it('refuses a side number the match does not have, naming the match and the number', () => {
    expect(() => sideOf(lonelyMatch, 2)).toThrow('Match match-1 has no side 2');
  });

  it('refuses the opposing side of a match that has only the one side', () => {
    expect(() => opposingSideOf(lonelyMatch, 1)).toThrow('Match match-1 has no side opposing side 1');
  });
});

describe('where a side is billed for its match', () => {
  const placed = (sideNumber: number, homeAway: HomeAway) => ({ sideNumber, homeAway });

  it('is where the side played Game 1, whatever a later Game of a series says', () => {
    const games = [
      game(2, MatchStatus.SCHEDULED, [], [placed(1, HomeAway.HOME), placed(2, HomeAway.AWAY)]),
      game(1, MatchStatus.SCHEDULED, [], [placed(1, HomeAway.AWAY), placed(2, HomeAway.HOME)]),
    ];
    expect([matchHomeAwayOf({ games }, 1), matchHomeAwayOf({ games }, 2)]).toEqual([HomeAway.AWAY, HomeAway.HOME]);
  });

  it('is NONE at a neutral site, for a match with no Game 1 yet, and for a side Game 1 does not have written', () => {
    expect(matchHomeAwayOf({ games: [game(1, MatchStatus.SCHEDULED, [], [placed(1, HomeAway.NONE)])] }, 1)).toBe(HomeAway.NONE);
    expect(matchHomeAwayOf({ games: [] }, 1)).toBe(HomeAway.NONE);
    expect(matchHomeAwayOf({ games: [game(1, MatchStatus.SCHEDULED, [], [placed(1, HomeAway.AWAY)])] }, 2)).toBe(HomeAway.NONE);
  });
});

describe('the side that won a Game', () => {
  it('has no winner while the Game is not completed, whatever its scores', () => {
    expect(seriesGameStateOf(game(1, MatchStatus.IN_PROGRESS, [sideResult(1, 3), sideResult(2, 1)])).winnerSideNumber).toBeNull();
  });

  it('has no winner when the completed Game lacks a side\'s result or a side\'s score', () => {
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 3)])).winnerSideNumber).toBeNull();
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 3), sideResult(2, null)])).winnerSideNumber).toBeNull();
  });

  it('gives the higher score the win, side 2 as readily as side 1, whatever order the results are held in', () => {
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(2, 1), sideResult(1, 3)])).winnerSideNumber).toBe(1);
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 1), sideResult(2, 3)])).winnerSideNumber).toBe(2);
  });

  it('settles a level score by the higher shoot-out, and leaves it undecided with no shoot-out or a level one', () => {
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 1, 4), sideResult(2, 1, 5)])).winnerSideNumber).toBe(2);
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 1, 5), sideResult(2, 1, 3)])).winnerSideNumber).toBe(1);
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 2), sideResult(2, 2)])).winnerSideNumber).toBeNull();
    expect(seriesGameStateOf(game(1, MatchStatus.COMPLETED, [sideResult(1, 2, 4), sideResult(2, 2, 4)])).winnerSideNumber).toBeNull();
  });
});

describe('the side its scores name the winner', () => {
  const side = (sideNumber: number, score: number | null, shootoutScore: number | null = null) => ({ sideNumber, score, shootoutScore });

  it('names the higher score, a level score\'s higher shoot-out, and no one when level with no shoot-out, a score missing or a side missing', () => {
    expect(winnerOfSides([side(1, 20), side(2, 24)])).toBe(2);
    expect(winnerOfSides([side(1, 1, 5), side(2, 1, 4)])).toBe(1);
    expect(winnerOfSides([side(1, 1, 4), side(2, 1, 4)])).toBeNull();
    expect(winnerOfSides([side(1, 17), side(2, 17)])).toBeNull();
    expect(winnerOfSides([side(1, null), side(2, 3)])).toBeNull();
    expect(winnerOfSides([side(1, 3)])).toBeNull();
  });
});

describe('sideSpread', () => {
  const lines = (stored: readonly (number | null)[]) => {
    const match = { id: 'match-1', sides: stored.map((spread, index) => ({ sideNumber: index + 1, sportEventParticipantId: null, id: `side-${String(index + 1)}`, spread, outcome: MatchSideOutcome.PENDING, teamSetAt: null })) };
    return [sideSpread(match, 1), sideSpread(match, 2)];
  };

  it.each([
    { line: 'side 1 favoured', stored: [-3.5, null], own: [-3.5, 3.5] },
    { line: 'side 2 favoured', stored: [7, null], own: [7, -7] },
    { line: 'an even line', stored: [0, null], own: [0, 0] },
    { line: 'no spread set', stored: [null, null], own: [null, null] },
  ])('gives each side its own line from the one stored spread: $line', ({ stored, own }) => {
    expect(lines(stored)).toEqual(own);
  });
});

describe('the team ahead in a match as its scores stand', () => {
  const single = roundSlot(SlotKind.FINAL);
  const series = { ...roundSlot(SlotKind.FINAL), seriesGames: 7, seriesFormat: SeriesFormat.BEST_OF };
  const sides = [1, 2].map((sideNumber) => ({ sideNumber, sportEventParticipantId: `team-${String(sideNumber)}`, id: `side-${String(sideNumber)}`, spread: null, outcome: MatchSideOutcome.PENDING, teamSetAt: null }));
  const ahead = (slot: typeof single, games: readonly SportEventRoundMatchGame[]) => leadingParticipantId({ slot, sides, games });

  it('is the higher score, a level score\'s higher shoot-out, and no one while it is level or not under way', () => {
    expect(ahead(single, [game(1, MatchStatus.IN_PROGRESS, [sideResult(1, 7), sideResult(2, 14)])])).toBe('team-2');
    expect(ahead(single, [game(1, MatchStatus.IN_PROGRESS, [sideResult(1, 1, 3), sideResult(2, 1, 2)])])).toBe('team-1');
    expect(ahead(single, [game(1, MatchStatus.IN_PROGRESS, [sideResult(1, 7), sideResult(2, 7)])])).toBeNull();
    expect(ahead(single, [])).toBeNull();
  });

  it('is the team ahead on Games won in a series, whatever the Game being played stands at', () => {
    const wonByOne = game(1, MatchStatus.COMPLETED, [sideResult(1, 3), sideResult(2, 1)]);
    expect(ahead(series, [wonByOne, game(2, MatchStatus.IN_PROGRESS, [sideResult(1, 0), sideResult(2, 5)])])).toBe('team-1');
  });
});

describe('a side\'s score in the match', () => {
  const single = roundSlot(SlotKind.FINAL);
  const series = { ...roundSlot(SlotKind.FINAL), seriesGames: 7, seriesFormat: SeriesFormat.BEST_OF };
  const twoLegs = { ...roundSlot(SlotKind.FINAL), seriesGames: 2, seriesFormat: SeriesFormat.AGGREGATE };
  const sides = [{ sideNumber: 1 }, { sideNumber: 2 }];

  it('is its Game 1 score in a single-game match, and null while the match has no Game 1', () => {
    expect(matchScoreOf({ slot: single, sides, games: [] }, 1)).toBeNull();
  });

  it('is the Games won in a series, and null while no Game of it is decided', () => {
    const games = [
      game(1, MatchStatus.COMPLETED, [sideResult(1, 3), sideResult(2, 1)]),
      game(2, MatchStatus.COMPLETED, [sideResult(1, 0), sideResult(2, 2)]),
      game(3, MatchStatus.COMPLETED, [sideResult(1, 4), sideResult(2, 2)]),
      game(4, MatchStatus.SCHEDULED, [sideResult(1, null), sideResult(2, null)]),
    ];
    expect([matchScoreOf({ slot: series, sides, games }, 1), matchScoreOf({ slot: series, sides, games }, 2)]).toEqual([2, 1]);
    expect(matchScoreOf({ slot: series, sides, games: games.slice(3) }, 1)).toBeNull();
  });

  it('is the goals over the completed legs of a tie, never adding a shoot-out, and null while no leg is final', () => {
    const legs = [
      game(1, MatchStatus.COMPLETED, [sideResult(1, 2), sideResult(2, 5)]),
      game(2, MatchStatus.COMPLETED, [sideResult(1, 3, 4), sideResult(2, 0, 2)]),
    ];
    expect([matchScoreOf({ slot: twoLegs, sides, games: legs }, 1), matchScoreOf({ slot: twoLegs, sides, games: legs }, 2)]).toEqual([5, 5]);
    expect(matchScoreOf({ slot: twoLegs, sides, games: [game(1, MatchStatus.IN_PROGRESS, [sideResult(1, 1), sideResult(2, 0)])] }, 1)).toBeNull();
  });
});

/** A match of sides 1 and 2, its slot won by `seriesFormat`, with Games by score, side 1's first; a Game with none is still to play. */
function tiebreakerMatch(seriesFormat: SeriesFormat, scores: ReadonlyArray<readonly [number | null, number | null] | null>, status: MatchStatus = MatchStatus.COMPLETED) {
  const games = scores.map((score, index) => (score === null
    ? game(index + 1, MatchStatus.SCHEDULED, [])
    : game(index + 1, MatchStatus.COMPLETED, [sideResult(1, score[0]), sideResult(2, score[1])])));
  const seriesGames = seriesFormat === SeriesFormat.SINGLE_GAME ? 1 : Math.max(2, scores.length);
  return {
    id: 'match-1',
    status,
    slot: roundSlot(SlotKind.FINAL, { seriesFormat, seriesGames, tiebreakerMatchId: 'match-1' }),
    sides: [1, 2].map((sideNumber) => ({ id: `side-${String(sideNumber)}`, sideNumber, sportEventParticipantId: `team-${String(sideNumber)}`, spread: null, outcome: MatchSideOutcome.PENDING, teamSetAt: null })),
    games,
  };
}

describe('what a tiebreaker is measured against (#4622)', () => {
  it.each([
    ['a single game: both teams\' points', SeriesFormat.SINGLE_GAME, [[24, 17]], 41],
    ['a best-of series: the last game played, never the games won or an earlier game', SeriesFormat.BEST_OF, [[101, 90], [95, 99], [120, 111], [88, 97], [104, 92], [108, 104]], 212],
    ['a series its winner ended early: the last game played, not the scheduled one after it', SeriesFormat.BEST_OF, [[101, 90], [102, 99], null], 201],
    ['a tie over two legs: every leg together', SeriesFormat.AGGREGATE, [[2, 1], [0, 3]], 6],
  ] as const)('is, for %s', (_name, format, scores, total) => {
    expect(tiebreakerTotalOf(tiebreakerMatch(format, scores))).toBe(total);
  });

  it('is nothing while the match is not complete, or when the game it is read from lacks a team\'s score', () => {
    expect(tiebreakerTotalOf(tiebreakerMatch(SeriesFormat.BEST_OF, [[101, 90]], MatchStatus.IN_PROGRESS))).toBeNull();
    expect(tiebreakerTotalOf(tiebreakerMatch(SeriesFormat.SINGLE_GAME, [[21, null]]))).toBeNull();
    expect(tiebreakerTotalOf(tiebreakerMatch(SeriesFormat.BEST_OF, [null, null]))).toBeNull();
    expect(tiebreakerTotalOf({ ...tiebreakerMatch(SeriesFormat.SINGLE_GAME, [[24, 17]]), sides: [] })).toBeNull();
  });

  it('moves with the last game\'s score in a decided series, whoever won it, and not with an earlier game\'s', () => {
    const match = tiebreakerMatch(SeriesFormat.BEST_OF, [[101, 90], [102, 99]]);
    const before = match.games.map(seriesGameStateOf);
    const withGame = (gameNumber: number, score: number) => before.map((each) => (each.gameNumber === gameNumber
      ? { ...each, sides: each.sides.map((side) => (side.sideNumber === 1 ? { ...side, score } : side)) } : each));

    expect(movesTiebreakerTotal(match, before, withGame(2, 110))).toBe(true);
    expect(movesTiebreakerTotal(match, before, withGame(1, 110))).toBe(false);
    expect([isGameInTiebreakerTotal(match, before, 'game-2'), isGameInTiebreakerTotal(match, before, 'game-1')]).toEqual([true, false]);
  });

  it('moves with no game of a series still being played, or one its slot does not name as its tiebreaker, or of a single game', () => {
    const playing = tiebreakerMatch(SeriesFormat.BEST_OF, [[101, 90], [102, 99]], MatchStatus.IN_PROGRESS);
    const decided = tiebreakerMatch(SeriesFormat.BEST_OF, [[101, 90], [102, 99]]);
    const another = { ...decided, slot: { ...decided.slot, tiebreakerMatchId: 'match-2' } };
    const single = tiebreakerMatch(SeriesFormat.SINGLE_GAME, [[24, 17]]);

    for (const match of [playing, another, single]) {
      const games = match.games.map(seriesGameStateOf);
      expect(isDecidedTiebreakerSeries(match)).toBe(false);
      expect(movesTiebreakerTotal(match, games, [])).toBe(false);
      expect(games.some((each) => isGameInTiebreakerTotal(match, games, each.id))).toBe(false);
    }
    expect(isDecidedTiebreakerSeries(decided)).toBe(true);
  });
});

describe('when both of a match\'s teams were set', () => {
  const side = (sideNumber: number, sportEventParticipantId: string | null, teamSetAt: Date | null) => ({ id: `side-${String(sideNumber)}`, sideNumber, sportEventParticipantId, spread: null, outcome: MatchSideOutcome.PENDING, teamSetAt });
  const [earlier, later] = [new Date('2025-12-07T17:00:00Z'), new Date('2025-12-21T17:00:00Z')];

  it('is the later of the two sides\' times', () => {
    expect(sidesSetAt({ sides: [side(1, 'a', later), side(2, 'b', earlier)] })).toEqual(later);
  });

  it('is not known while a side holds no team, or a side\'s time is not known', () => {
    expect(sidesSetAt({ sides: [side(1, 'a', earlier), side(2, null, null)] })).toBeNull();
    expect(sidesSetAt({ sides: [side(1, 'a', earlier), side(2, 'b', null)] })).toBeNull();
  });

});
