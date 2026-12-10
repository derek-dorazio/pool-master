import { describe, expect, it } from 'vitest';
import { bracketTeamOf, buildBracketRounds, describeBracketClose, describeOpenSide, pickedHolderId } from './bracket-layout';
import { TEAMS, emptyBracketGames, secondChanceBracketGames } from './test/bracket-fixtures';

describe('bracket layout from a later starting round', () => {
  it('names a second-chance bracket\'s rounds for where they fall in the whole bracket, its first round being the Elite Eight', () => {
    const rounds = buildBracketRounds(secondChanceBracketGames());
    expect(rounds.map((round) => [round.roundNumber, round.label])).toEqual([
      [4, 'Elite Eight'],
      [5, 'Final Four'],
      [6, 'National Championship'],
    ]);
    expect(rounds[0]?.regions.map((region) => region.seedGroupName)).toEqual(['East', 'West']);
  });

  it('closes a bracket at the first game of the round the API names, and at the event\'s start when it names none', () => {
    expect(describeBracketClose(buildBracketRounds(secondChanceBracketGames()), 4, 'opening tip-off'))
      .toBe('the first game of the Elite Eight');
    expect(describeBracketClose(buildBracketRounds(emptyBracketGames()), null, 'opening tip-off'))
      .toBe('the opening tip-off');
    expect(describeBracketClose([], null, 'opening tip-off')).toBe('the opening tip-off');
  });

  it('has a second-chance bracket\'s first round wait on no earlier round, and its later rounds wait on the round before', () => {
    const rounds = buildBracketRounds(secondChanceBracketGames());
    expect(describeOpenSide({ roundNumber: 4 }, rounds)).toBe('To be decided');
    expect(describeOpenSide({ roundNumber: 5 }, rounds)).toBe('Elite Eight winner');
  });
});

describe('a bracket line a play-in feeds', () => {
  const seat = { seasonSeatId: 'seat-16', seedNumber: 16, candidates: [TEAMS.vermont, TEAMS.akron] };

  it('reads as its play-in teams with the seat\'s seed, and a tap on it picks the seat, while the play-in is unplayed', () => {
    expect(bracketTeamOf({ predictedTeam: null, predictedFedSeat: seat })).toEqual({
      holderId: 'seat-16',
      sportEventParticipantId: null,
      write: { fedSeasonSeatId: 'seat-16' },
      name: 'Vermont / Akron',
      seedNumber: 16,
    });
  });

  it('reads as the team that came through once the play-in is final, and a tap on it still picks the seat', () => {
    expect(bracketTeamOf({ predictedTeam: TEAMS.akron, predictedFedSeat: seat })).toEqual({
      holderId: 'seat-16',
      sportEventParticipantId: TEAMS.akron.sportEventParticipantId,
      write: { fedSeasonSeatId: 'seat-16' },
      name: 'Akron',
      seedNumber: TEAMS.akron.seedNumber,
    });
  });

  it('names a seat pick by its seat and a team pick by its team, so the picked line is found either way', () => {
    expect(pickedHolderId({ sportEventParticipantId: null, fedSeasonSeatId: 'seat-16' })).toBe('seat-16');
    expect(pickedHolderId({ sportEventParticipantId: TEAMS.duke.sportEventParticipantId, fedSeasonSeatId: null })).toBe(TEAMS.duke.sportEventParticipantId);
    expect(pickedHolderId(null)).toBeNull();
  });
});
