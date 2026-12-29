import { describe, expect, it } from '@jest/globals';
import { narrowedEntries } from '../../../packages/core-api/src/modules/contests/leaderboard-narrowing';

/** A board's entries best first: Eagle Eye (team A), Birdie Kings (team B, the viewer's), Bogey Club (team C). */
const board = [
  { entryId: 'e1', position: 1, squadId: 'team-a', entryName: 'Eagle Eye', squadName: 'Hawks' },
  { entryId: 'e2', position: 2, squadId: 'team-b', entryName: 'Birdie Kings', squadName: 'Owls' },
  { entryId: 'e3', position: 3, squadId: 'team-c', entryName: 'Bogey Club', squadName: 'Wrens' },
];
const ids = (entries: readonly { entryId: string }[]) => entries.map((entry) => entry.entryId);

describe('narrowedEntries: the leaderboard narrowed to My entries and a search (#3173)', () => {
  it('answers the whole board in board order when neither is asked, and when the search is blank', () => {
    expect(ids(narrowedEntries(board, {}))).toEqual(['e1', 'e2', 'e3']);
    expect(ids(narrowedEntries(board, { search: '   ' }))).toEqual(['e1', 'e2', 'e3']);
  });

  it('keeps only the viewer\'s team\'s entries for My entries, keeping each entry as the board placed it', () => {
    expect(narrowedEntries(board, { mineOf: 'team-b' })).toEqual([board[1]]);
  });

  it('keeps the whole board for My entries when the viewer holds no team or no entry on the board', () => {
    expect(ids(narrowedEntries(board, { mineOf: null }))).toEqual(['e1', 'e2', 'e3']);
    expect(ids(narrowedEntries(board, { mineOf: 'team-z' }))).toEqual(['e1', 'e2', 'e3']);
  });

  it('matches the search on the entry or the team name, ignoring case and outer spaces', () => {
    expect(ids(narrowedEntries(board, { search: ' eY ' }))).toEqual(['e1', 'e3']);
    expect(ids(narrowedEntries(board, { search: 'OWL' }))).toEqual(['e2']);
    expect(narrowedEntries(board, { search: 'albatross' })).toEqual([]);
  });

  it('narrows a board of summary rows by their team and their entry and team names the same way (#4097)', () => {
    const rows = board.map(({ entryId, entryName, squadId, squadName }) => ({ id: entryId, name: entryName, squad: { id: squadId, name: squadName } }));

    expect(narrowedEntries(rows, { mineOf: 'team-b' })).toEqual([rows[1]]);
    expect(narrowedEntries(rows, { search: 'eY' })).toEqual([rows[0], rows[2]]);
    expect(narrowedEntries(rows, { search: 'OWL' })).toEqual([rows[1]]);
  });

  it('searches only within the viewer\'s entries when both are asked', () => {
    expect(ids(narrowedEntries(board, { mineOf: 'team-b', search: 'b' }))).toEqual(['e2']);
    expect(narrowedEntries(board, { mineOf: 'team-b', search: 'eagle' })).toEqual([]);
  });
});
