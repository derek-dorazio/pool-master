import { displayString } from '@poolmaster/contract/display-strings';
import { describe, expect, it } from 'vitest';
import {
  formatClaimedCount,
  formatGridTaken,
  formatSquaresGameTeams,
  squaresBoardGame,
  squaresMomentRows,
  squaresMomentTag,
  squaresPositions,
  squaresPeriodNames,
  winningPeriodsByPlace,
} from './squares-board';
import { squaresGameFixture } from './test/squares-fixtures';

describe('squares board helpers', () => {
  it('tags a quarters game\'s winning boxes Q1, Q2, Q3 and Final, a halves game\'s H1 and Final, and a hockey game\'s P1, P2 and Final', () => {
    expect([1, 2, 3, 4].map((period) => squaresMomentTag(period, { unit: 'QUARTER', count: 4 }))).toEqual(['Q1', 'Q2', 'Q3', 'Final']);
    expect([1, 2].map((period) => squaresMomentTag(period, { unit: 'HALF', count: 2 }))).toEqual(['H1', 'Final']);
    expect([1, 2, 3].map((period) => squaresMomentTag(period, { unit: 'PERIOD', count: 3 }))).toEqual(['P1', 'P2', 'Final']);
  });

  it('reads every period tag from the display strings\' short forms, and the last period\'s from its name unless asked for its short form', () => {
    const short = { form: 'short' } as const;
    expect([1, 2, 3, 4].map((period) => squaresMomentTag(period, { unit: 'QUARTER', count: 4 }))).toEqual([
      displayString('word.quarterNumber', { n: 1 }, undefined, short),
      displayString('word.quarterNumber', { n: 2 }, undefined, short),
      displayString('word.quarterNumber', { n: 3 }, undefined, short),
      displayString('word.finalPeriod'),
    ]);
    expect(squaresMomentTag(1, { unit: 'HALF', count: 2 })).toBe(displayString('word.halfNumber', { n: 1 }, undefined, short));
    expect(squaresMomentTag(2, { unit: 'PERIOD', count: 3 })).toBe(displayString('word.periodNumber', { n: 2 }, undefined, short));
    expect(squaresMomentTag(4, { unit: 'QUARTER', count: 4 }, 'short')).toBe(displayString('word.finalPeriod', undefined, undefined, short));
    expect(squaresMomentTag(4, { unit: 'QUARTER', count: 4 }, 'short')).toBe('F');
    expect(squaresMomentTag(2, { unit: 'QUARTER', count: 4 }, 'short')).toBe('Q2');
  });

  it('lists every scoring moment in order with its winner once scored and none before', () => {
    const winner = { periodNumber: 2, isFinal: false, columnScore: 10, rowScore: 3, rowIndex: 3, columnIndex: 0, contestEntryId: null, entryName: null };
    const rows = squaresMomentRows({ winners: [winner], periods: { unit: 'QUARTER', count: 4 } });
    expect(rows.map((row) => [row.tag, row.winner])).toEqual([['Q1', null], ['Q2', winner], ['Q3', null], ['Final', null]]);
  });

  it('keeps every moment a box won when one box wins more than one', () => {
    const won = winningPeriodsByPlace([
      { periodNumber: 1, isFinal: false, columnScore: 0, rowScore: 0, rowIndex: 2, columnIndex: 5, contestEntryId: 'entry-1', entryName: 'A' },
      { periodNumber: 4, isFinal: true, columnScore: 20, rowScore: 10, rowIndex: 2, columnIndex: 5, contestEntryId: 'entry-1', entryName: 'A' },
    ]);
    expect(won.get('2:5')).toEqual([1, 4]);
  });

  it('counts an entry\'s claimed boxes against its limit in words', () => {
    expect(formatClaimedCount(4, 10)).toBe('4 of 10 boxes');
    expect(formatClaimedCount(0, 1)).toBe('0 of 1 box');
  });

  it('draws and counts the grid at the size the API sends, so a 10-by-10 grid has 10 positions a side and 100 boxes', () => {
    expect(squaresPositions(10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(formatGridTaken(37, 10)).toBe('37 of 100 boxes taken');
  });

  it('names a game away team first, "vs" at a neutral site, and a side still to be decided as such', () => {
    const names = new Map([['field-chiefs', 'Chiefs']]);
    const choice = (away: 'AWAY' | 'NONE', home: 'HOME' | 'NONE') => ({ sides: [
      { sideNumber: 1, sportEventParticipantId: 'field-chiefs', homeAway: away },
      { sideNumber: 2, sportEventParticipantId: 'field-eagles', homeAway: home },
    ] });
    expect(formatSquaresGameTeams(choice('NONE', 'NONE'), names)).toBe('Chiefs vs To be decided');
    expect(formatSquaresGameTeams(choice('AWAY', 'HOME'), names)).toBe('Chiefs @ To be decided');
  });

  it('names each period of the score table by its short name, first to last', () => {
    expect(squaresPeriodNames({ unit: 'QUARTER', count: 4 })).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
    expect(squaresPeriodNames({ unit: 'HALF', count: 2 })).toEqual(['H1', 'H2']);
  });

  it('finds the board\'s Game in its match by the id the board names, not by its place in the series', () => {
    const match = squaresGameFixture();
    const gameOne = match.games[0];
    const gameThree = { ...gameOne, id: 'game-1-g3', gameNumber: 3, status: 'COMPLETED' as const, isFinal: true };
    const series = { ...match, games: [gameOne, gameThree] };

    expect(squaresBoardGame({ game: series, sportEventRoundMatchGameId: 'game-1-g3' })).toBe(gameThree);
    expect(squaresBoardGame({ game: series, sportEventRoundMatchGameId: 'game-1-g1' })).toBe(gameOne);
    expect(squaresBoardGame({ game: series, sportEventRoundMatchGameId: 'another-game' })).toBeUndefined();
  });
});
