import { describe, expect, it } from 'vitest';
import {
  confidenceOptions,
  pickGameName,
  isPlayoffSurvivor,
  teamPick,
  survivorPickTeam,
  tiebreakerGame,
  tiebreakerLabel,
  teamSpread,
} from './pick-em-week';
import { NFL_TEAMS, pickEmWeekFixture, playoffSurvivorFixture, survivorWeekFixture, week1Games, weekPick } from './test/pick-em-fixtures';
import { awayAtHomeSides, neutralSides } from './test/game-pick-sides';

const id = (team: { sportEventParticipantId: string }) => team.sportEventParticipantId;

describe('pick\'em week helpers', () => {
  it('names a game by the teams the entry\'s own picks put on each side, and "To be decided" for a side with none', () => {
    const sides = neutralSides(null, null, { predictedOne: NFL_TEAMS.bills, predictedTwo: null });
    expect(pickGameName({ isNeutralSite: true, sides })).toBe('Bills vs To be decided');
  });

  it('gives the side carrying the spread its own number and the other team the opposite, only against the spread', () => {
    const game = { sides: awayAtHomeSides(NFL_TEAMS.bills, NFL_TEAMS.chiefs, { spread: 3.5 }) };
    expect(teamSpread({ againstTheSpread: true }, game, NFL_TEAMS.bills)).toBe('+3.5');
    expect(teamSpread({ againstTheSpread: true }, game, NFL_TEAMS.chiefs)).toBe('-3.5');
    expect(teamSpread({ againstTheSpread: false }, game, NFL_TEAMS.bills)).toBeNull();
    expect(teamSpread({ againstTheSpread: true }, { sides: awayAtHomeSides(NFL_TEAMS.bills, NFL_TEAMS.chiefs) }, NFL_TEAMS.bills)).toBeNull();
  });


  it('finds the tiebreaker game the server names, and none when it names none', () => {
    expect(tiebreakerGame(pickEmWeekFixture())?.sportEventRoundMatchId).toBe('match-1');
    expect(tiebreakerGame(pickEmWeekFixture({ tiebreakerMatchId: null }))).toBeNull();
  });

  it.each([
    ['SINGLE_GAME', 'Tiebreaker · total points, Bears at Packers'],
    ['BEST_OF', 'Tiebreaker · total points in the last game, Bears at Packers'],
    ['AGGREGATE', 'Tiebreaker · total points over every leg, Bears at Packers'],
  ] as const)('labels the tiebreaker of a match won as %s "%s"', (tiebreakerSeriesFormat, label) => {
    expect(tiebreakerLabel(pickEmWeekFixture({ tiebreakerSeriesFormat }), 'FOOTBALL')).toBe(label);
  });

  it('labels no tiebreaker in a week whose games name none', () => {
    expect(tiebreakerLabel(pickEmWeekFixture({ tiebreakerMatchId: null, tiebreakerSeriesFormat: null }), 'FOOTBALL')).toBeNull();
  });

  it('names no confidence value in a pick of a team, so the API keeps the one the game\'s pick holds', () => {
    const [monday] = week1Games({ 1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 3 }) } });
    expect(teamPick(monday, { kind: 'TEAM', sportEventParticipantId: id(NFL_TEAMS.bears) })).toEqual({ sportEventRoundMatchId: 'match-1', holder: { kind: 'TEAM', sportEventParticipantId: id(NFL_TEAMS.bears) } });
  });

  it('offers the confidence values the API answers in its order, saying of one another pick holds which team it swaps with', () => {
    const games = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 1 }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: 2 }) },
    });
    const week = pickEmWeekFixture({ mode: 'CONFIDENCE', games });
    expect(confidenceOptions(week, games[0])).toEqual([{ value: 3 }, { value: 2, note: 'swaps with PHI' }, { value: 1 }]);
    expect(confidenceOptions({ ...week, confidenceValues: [5, 4] }, games[0])).toEqual([{ value: 5 }, { value: 4 }]);
    expect(confidenceOptions(pickEmWeekFixture(), games[0])).toEqual([]);
  });
});

describe('survivor week helpers', () => {
  it('names the week\'s one pick, and none while it has none', () => {
    const week = survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) });
    expect(survivorPickTeam(week)).toEqual(NFL_TEAMS.eagles);
    expect(survivorPickTeam(survivorWeekFixture())).toBeNull();
  });
});

describe('playoff survivor helpers', () => {
  it('reads a survivor event whose weeks the API flags as rounds as a playoff, and a regular week as a week', () => {
    expect(isPlayoffSurvivor(playoffSurvivorFixture())).toBe(true);
    expect(isPlayoffSurvivor(survivorWeekFixture())).toBe(false);
  });

  it('reads the week on screen by the covered slot the picks were read on, and no playoff round outside a survivor pool', () => {
    const playoff = playoffSurvivorFixture();
    expect(isPlayoffSurvivor({ ...playoff, contestSeasonSlotId: 'a-slot-the-season-does-not-list' })).toBe(false);
    expect(isPlayoffSurvivor(pickEmWeekFixture())).toBe(false);
  });

  it('reads a round as a week of its own: only its games', () => {
    const round2 = playoffSurvivorFixture();
    expect(round2.games.map((game) => game.sportEventRoundMatchId)).toEqual(['match-2', 'match-3']);
  });
});
