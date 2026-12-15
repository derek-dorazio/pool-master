/**
 * #3140 — a week's games as a screen shows them: the team on each side, which field rows the games
 * seat, and when a game kicks off, read the same by the pick screen and the pick'em board.
 */
import { expect } from '@jest/globals';
import {
  gamePickTeamOf,
  teamByFieldRow,
  weekGameFieldRowIds,
  weekGameKickoff,
} from '../../../packages/core-api/src/modules/selections/week-games';
import { bracketMatches } from '../../support/bracket-fixtures';

describe('week games (#3140)', () => {
  it('names a field row\'s team from its participant, with its short name and seed', () => {
    expect(gamePickTeamOf({ id: 'row-kc', participantId: 'kc', seedNumber: 1 }, { name: 'Kansas City Chiefs', shortName: 'KC' })).toEqual({
      sportEventParticipantId: 'row-kc',
      participantId: 'kc',
      name: 'Kansas City Chiefs',
      shortName: 'KC',
      seedNumber: 1,
    });
  });

  it('gives a field row whose participant was not read an empty name and no short name, and an unseeded row no seed', () => {
    expect(gamePickTeamOf({ id: 'row-x', participantId: 'x', seedNumber: undefined }, undefined)).toEqual({
      sportEventParticipantId: 'row-x',
      participantId: 'x',
      name: '',
      shortName: null,
      seedNumber: null,
    });
  });

  it('lists each field row the games seat once, and none for a side still to be decided', () => {
    const matches = bracketMatches('event-1', [
      { matchNumber: 1, round: 1, home: 'row-a', away: 'row-b' },
      { matchNumber: 2, round: 1, home: 'row-a', away: null },
    ]);

    expect(weekGameFieldRowIds(matches).sort()).toEqual(['row-a', 'row-b']);
  });

  it('finds a side\'s team by its field row, and no team for a side still to be decided or a row it was not given', () => {
    const team = gamePickTeamOf({ id: 'row-a', participantId: 'a', seedNumber: undefined }, { name: 'A', shortName: undefined });
    const teamOf = teamByFieldRow(new Map([['row-a', team]]));

    expect(teamOf('row-a')).toBe(team);
    expect(teamOf(null)).toBeNull();
    expect(teamOf('row-unknown')).toBeNull();
  });

  it('kicks a game off at its scheduled time, else at its event\'s start with the time still to be set', () => {
    const eventStart = new Date('2026-09-10T00:00:00.000Z');
    const scheduled = new Date('2026-09-11T17:00:00.000Z');

    expect(weekGameKickoff({ scheduledDate: scheduled }, eventStart)).toEqual({ kickoff: scheduled, kickoffScheduled: true });
    expect(weekGameKickoff({ scheduledDate: null }, eventStart)).toEqual({ kickoff: eventStart, kickoffScheduled: false });
  });
});
