import { describe, expect, it } from 'vitest';
import { gameNameLine, teamLabel, teamNamesByFieldRow, teamsOnGames } from './game-names';
import { eventFieldTeamsFixture, NFL_TEAMS } from '@/features/contests/test/pick-em-fixtures';

type Side = { team: string | null };
const game = (isNeutralSite: boolean, ...teams: (string | null)[]) => ({ isNeutralSite, sides: teams.map((team): Side => ({ team })) });
const nameOf = (side: Side) => side.team;

describe('gameNameLine', () => {
  it('names the sides in the order sent, joined by "at", or "vs" at a neutral site', () => {
    expect(gameNameLine(game(false, 'Bears', 'Packers'), nameOf)).toBe('Bears at Packers');
    expect(gameNameLine(game(true, 'Packers', 'Bears'), nameOf)).toBe('Packers vs Bears');
  });

  it('writes "@" for "at" when asked for the symbol, and keeps "vs" at a neutral site', () => {
    expect(gameNameLine(game(false, 'Chiefs', 'Eagles'), nameOf, { atSymbol: true })).toBe('Chiefs @ Eagles');
    expect(gameNameLine(game(true, 'Chiefs', 'Eagles'), nameOf, { atSymbol: true })).toBe('Chiefs vs Eagles');
  });

  it('says "To be decided" for a side with no name', () => {
    expect(gameNameLine(game(true, 'Bills', null), nameOf)).toBe('Bills vs To be decided');
  });
});

describe('teamNamesByFieldRow', () => {
  it('names the field\'s teams by field row, as the caller names a team', () => {
    const names = teamNamesByFieldRow(eventFieldTeamsFixture(), teamLabel);
    expect(names.get(NFL_TEAMS.packers.sportEventParticipantId)).toBe('GB');
  });

  it('names the teams on games\' sides by field row, leaving out a side still to be decided', () => {
    const teams = teamsOnGames([{ sides: [{ team: NFL_TEAMS.packers }, { team: null }] }]);
    expect(teamNamesByFieldRow(teams, (team) => team.name)).toEqual(new Map([[NFL_TEAMS.packers.sportEventParticipantId, NFL_TEAMS.packers.name]]));
  });
});
