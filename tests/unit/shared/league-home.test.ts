import { describe, expect, it } from '@jest/globals';
import { ContestStatus, splitLeadingContests, topStandingsOf } from '@poolmaster/shared/domain';

const row = (id: string, status: ContestStatus, entriesOpen = status === ContestStatus.OPEN) => ({ id, contest: { status }, entriesOpen });
const idsOf = ({ leading, others }: ReturnType<typeof splitLeadingContests<ReturnType<typeof row>>>) => [leading.map(({ id }) => id), others.map(({ id }) => id)];
const { OPEN, ACTIVE, DRAFT } = ContestStatus;

describe('splitLeadingContests: the contests League Home leads with, and every other', () => {
  it.each([
    { when: 'a league with no current contest has neither', given: [], leading: [], others: [] },
    { when: 'three fit, so none is left for the others', given: [row('a', OPEN), row('b', OPEN), row('c', OPEN)], leading: ['a', 'b', 'c'], others: [] },
    { when: 'the fourth is one of the others', given: [row('a', OPEN), row('b', OPEN), row('c', OPEN), row('d', OPEN)], leading: ['a', 'b', 'c'], others: ['d'] },
    { when: 'all live, the first three lead in their order', given: [row('a', ACTIVE), row('b', ACTIVE), row('c', ACTIVE), row('d', ACTIVE)], leading: ['a', 'b', 'c'], others: ['d'] },
    { when: 'none live, the open ones lead', given: [row('a', OPEN), row('b', DRAFT)], leading: ['a'], others: ['b'] },
    { when: 'live ones lead before open ones listed ahead of them, and the others keep the list\'s order', given: [row('soon', OPEN), row('mid', OPEN), row('late', OPEN), row('live', ACTIVE), row('set-up', DRAFT)], leading: ['live', 'soon', 'mid'], others: ['late', 'set-up'] },
    { when: 'an open contest taking no entries does not lead', given: [row('closed', OPEN, false)], leading: [], others: ['closed'] },
  ])('$when', ({ given, leading, others }) => {
    expect(idsOf(splitLeadingContests(given))).toEqual([leading, others]);
  });
});

describe('topStandingsOf: the top of a leaderboard and the viewer\'s own below it', () => {
  const entry = (id: string, squadId: string) => ({ id, squad: { id: squadId } });
  const board = [entry('1st', 'team-a'), entry('2nd', 'team-b'), entry('3rd', 'team-c'), entry('4th', 'team-d'), entry('5th', 'team-b'), entry('6th', 'team-d')];
  const shown = (mySquadId: string | null, entries = board) => topStandingsOf(entries, mySquadId).map(({ entry: { id }, isMine }) => [id, isMine]);

  it('answers the first three rows in the board\'s order, none marked, for a viewer with no team', () => {
    expect(shown(null)).toEqual([['1st', false], ['2nd', false], ['3rd', false]]);
  });

  it('adds every one of the viewer\'s entries below the third, each marked, and no one else\'s', () => {
    expect(shown('team-d')).toEqual([['1st', false], ['2nd', false], ['3rd', false], ['4th', true], ['6th', true]]);
  });

  it('marks the viewer\'s entry among the top three in its place, without repeating it', () => {
    expect(shown('team-b')).toEqual([['1st', false], ['2nd', true], ['3rd', false], ['5th', true]]);
  });

  it('answers every row of a board of fewer than three', () => {
    expect(shown('team-a', board.slice(0, 2))).toEqual([['1st', true], ['2nd', false]]);
  });
});
