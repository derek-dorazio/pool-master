import { describe, expect, it } from 'vitest';
import { PicksSubmitRefusal } from '@poolmaster/contract';
import {
  confidenceOptions,
  describeMatchup,
  isPlayoffSurvivor,
  teamPick,
  shownSeasonWeek,
  survivorPickTeam,
  tiebreakerGame,
  teamSpread,
  weekSubmitRefusalHint,
} from './pick-em-week';
import { NFL_TEAMS, pickEmWeekFixture, playoffSurvivorFixture, survivorWeekFixture, week1Games, weekPick } from './test/pick-em-fixtures';
import { awayAtHomeSides, neutralSides } from './test/game-pick-sides';

const id = (team: { sportEventParticipantId: string }) => team.sportEventParticipantId;

describe('pick\'em week helpers', () => {
  it('names a game away team first, "at" the home team, or "vs" at a neutral site', () => {
    const [monday] = week1Games({ 1: {} });
    expect(describeMatchup(monday)).toBe('Bears at Packers');
    expect(describeMatchup({ ...monday, sides: neutralSides(NFL_TEAMS.bears, NFL_TEAMS.packers) })).toBe('Bears vs Packers');
  });

  it('names the away team first whichever side it is on, and side 1 first at a neutral site', () => {
    const homeOnSideOne = [...awayAtHomeSides(NFL_TEAMS.bears, NFL_TEAMS.packers)].map((side) => ({
      ...side, sideNumber: side.sideNumber === 1 ? 2 : 1,
    }));
    expect(describeMatchup({ sides: homeOnSideOne })).toBe('Bears at Packers');
    expect(describeMatchup({ sides: neutralSides(NFL_TEAMS.packers, NFL_TEAMS.bears) })).toBe('Packers vs Bears');
  });

  it('bills the teams the entry\'s own picks put on each side, and "To be decided" for a side with none', () => {
    const sides = neutralSides(null, null, { predictedOne: NFL_TEAMS.bills, predictedTwo: null });
    expect(describeMatchup({ sides })).toBe('Bills vs To be decided');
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

  it('names no confidence value in a pick of a team, so the API keeps the one the game\'s pick holds', () => {
    const [monday] = week1Games({ 1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 3 }) } });
    expect(teamPick(monday, NFL_TEAMS.bears)).toEqual({ sportEventRoundMatchId: 'match-1', sportEventParticipantId: id(NFL_TEAMS.bears) });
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

  it('says how many games are still to pick when the API refuses the submit for an unpicked game', () => {
    expect(weekSubmitRefusalHint(pickEmWeekFixture(), PicksSubmitRefusal.PICKS_INCOMPLETE)).toBe('Pick every game to submit: 3 still to pick.');
  });

  it('says how many picks are still to rank, or that a value is used twice, when the API refuses the confidence values', () => {
    const ranked = (confidence: [number | null, number | null, number | null]) => pickEmWeekFixture({ mode: 'CONFIDENCE', games: week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: confidence[0] }) },
      2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: confidence[1] }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: confidence[2] }) },
    }) });
    expect(weekSubmitRefusalHint(ranked([1, null, null]), PicksSubmitRefusal.CONFIDENCE_INVALID)).toBe('Rank every pick from 1 to 3: 2 still to rank.');
    expect(weekSubmitRefusalHint(ranked([1, 1, 2]), PicksSubmitRefusal.CONFIDENCE_INVALID)).toBe('Use each value from 1 to 3 once: a value is on more than one pick.');
  });

  it('names the range the API answers when a voided game keeps its place, not the count of games left to pick', () => {
    const games = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 4 }) },
      2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: null }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: null }) },
    });
    expect(weekSubmitRefusalHint(pickEmWeekFixture({ mode: 'CONFIDENCE', games, confidenceCount: 4 }), PicksSubmitRefusal.CONFIDENCE_INVALID))
      .toBe('Rank every pick from 1 to 4: 2 still to rank.');
  });

  it('says a ranked week waits for its poll, rather than asking for picks it has no games for', () => {
    expect(weekSubmitRefusalHint(pickEmWeekFixture(), PicksSubmitRefusal.SLATE_NOT_SET)).toBe('This week’s games are set once its poll is out.');
  });
});

describe('survivor week helpers', () => {
  it('names the week\'s one pick, and none while it has none', () => {
    const week = survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) });
    expect(survivorPickTeam(week)).toEqual(NFL_TEAMS.eagles);
    expect(survivorPickTeam(survivorWeekFixture())).toBeNull();
  });

  it('asks for the week\'s one pick when the API refuses the submit for want of it, and says a used team must change', () => {
    expect(weekSubmitRefusalHint(survivorWeekFixture(), PicksSubmitRefusal.ONE_PICK_REQUIRED)).toBe('Pick one team to submit.');
    expect(weekSubmitRefusalHint(survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) }), PicksSubmitRefusal.TEAM_ALREADY_USED))
      .toBe('Your pick was used in another week or round. Pick another before you submit.');
  });

});

describe('playoff survivor helpers', () => {
  it('reads a survivor event whose weeks the API flags as rounds as a playoff, and a regular week as a week', () => {
    expect(isPlayoffSurvivor(playoffSurvivorFixture())).toBe(true);
    expect(isPlayoffSurvivor(survivorWeekFixture())).toBe(false);
  });

  it('reads the week on screen by the covered slot the picks were read on', () => {
    expect(shownSeasonWeek(playoffSurvivorFixture())?.name).toBe('Super Bowl');
    expect(shownSeasonWeek(playoffSurvivorFixture({}, 1))?.name).toBe('Conference Championship');
    expect(shownSeasonWeek(pickEmWeekFixture())).toBeNull();
  });

  it('reads a round as a week of its own: only its games', () => {
    const round2 = playoffSurvivorFixture();
    expect(round2.games.map((game) => game.sportEventRoundMatchId)).toEqual(['match-2', 'match-3']);
  });
});
