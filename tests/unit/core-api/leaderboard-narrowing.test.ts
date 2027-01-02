import { describe, expect, it } from '@jest/globals';
import { bestPlacedEntryId, narrowedEntries } from '../../../packages/core-api/src/modules/contests/leaderboard-narrowing';

/** A board's entries best first: Eagle Eye (team A), Birdie Kings (team B, the viewer's), Bogey Club (team C). */
const board = [
  { id: 'e1', name: 'Eagle Eye', squad: { id: 'team-a', name: 'Hawks' } },
  { id: 'e2', name: 'Birdie Kings', squad: { id: 'team-b', name: 'Owls' } },
  { id: 'e3', name: 'Bogey Club', squad: { id: 'team-c', name: 'Wrens' } },
];
const ids = (entries: readonly { id: string }[]) => entries.map((entry) => entry.id);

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

  it('searches only within the viewer\'s entries when both are asked', () => {
    expect(ids(narrowedEntries(board, { mineOf: 'team-b', search: 'b' }))).toEqual(['e2']);
    expect(narrowedEntries(board, { mineOf: 'team-b', search: 'eagle' })).toEqual([]);
  });
});

describe('bestPlacedEntryId: the team\'s entry placed highest (#4270)', () => {
  const placed = board.map((entry, index) => ({ ...entry, squad: { id: index === 0 ? 'team-a' : 'team-b', name: 'A team' }, position: [1, null, 2][index] ?? null }));

  it('names the first of the team\'s with a place, passing one with none', () => {
    expect(bestPlacedEntryId(placed, 'team-b')).toBe('e3');
  });

  it('names none for a team with no placed entry, and for a viewer with no team', () => {
    expect(bestPlacedEntryId(placed.slice(0, 2), 'team-b')).toBeNull();
    expect(bestPlacedEntryId(placed, null)).toBeNull();
  });
});
