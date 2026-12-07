import { describe, expect, it } from 'vitest';
import {
  confidenceOptions,
  confidencePicks,
  describeMatchup,
  firstKickoff,
  isPlayoffSurvivor,
  teamUsedInWeek,
  shownSeasonWeek,
  survivorPickTeam,
  tiebreakerGame,
  teamSpread,
  weekSubmitHint,
} from './pick-em-week';
import { NFL_TEAMS, WEEK_1_START, pickEmWeekFixture, playoffSurvivorFixture, survivorWeekFixture, week1Games, weekPick } from './test/pick-em-fixtures';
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

  it('finds the week\'s first kickoff whatever order the games come in, and none for a week with no games', () => {
    expect(firstKickoff(week1Games())).toBe(WEEK_1_START);
    expect(firstKickoff([])).toBeNull();
  });

  it('finds the tiebreaker game the server names, and none when it names none', () => {
    expect(tiebreakerGame(pickEmWeekFixture())?.sportEventRoundMatchId).toBe('match-1');
    expect(tiebreakerGame(pickEmWeekFixture({ tiebreakerMatchId: null }))).toBeNull();
  });

  it('swaps a confidence value with the open game holding it, giving that game the old value or none', () => {
    const games = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 3 }) },
      2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: null }) },
    });
    expect(confidencePicks(games, games[1], 3)).toEqual([
      { sportEventRoundMatchId: 'match-2', sportEventParticipantId: id(NFL_TEAMS.chiefs), confidence: 3 },
      { sportEventRoundMatchId: 'match-1', sportEventParticipantId: id(NFL_TEAMS.packers), confidence: null },
    ]);
  });

  it('leaves a locked game\'s confidence value alone and saves the repeat, and saves nothing for a game with no pick', () => {
    const games = week1Games({
      2: { locked: true, pick: weekPick(NFL_TEAMS.chiefs, { confidence: 2 }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: 1 }) },
    });
    expect(confidencePicks(games, games[2], 2)).toEqual([
      { sportEventRoundMatchId: 'match-3', sportEventParticipantId: id(NFL_TEAMS.eagles), confidence: 2 },
    ]);
    expect(confidencePicks(games, games[0], 1)).toEqual([]);
  });

  it('offers every confidence value largest first, leaving out the values on games that have kicked off', () => {
    const games = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 1 }) },
      2: { locked: true, pick: weekPick(NFL_TEAMS.chiefs, { confidence: 3 }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: 2 }) },
    });
    const week = pickEmWeekFixture({ mode: 'CONFIDENCE', games });
    expect(confidenceOptions(week, games[0])).toEqual([2, 1]);
    expect(confidenceOptions(pickEmWeekFixture({ mode: 'CONFIDENCE' }), week1Games()[0])).toEqual([3, 2, 1]);
  });

  it('offers the confidence values the API answers, holding no range of its own: none in a straight-up week', () => {
    expect(confidenceOptions(pickEmWeekFixture({ mode: 'CONFIDENCE', confidenceValues: [5, 4] }), week1Games()[0])).toEqual([5, 4]);
    expect(confidenceOptions(pickEmWeekFixture(), week1Games()[0])).toEqual([]);
  });

  it('says what is left before a week can submit in the order to fix it: picks, then confidence values, then the tiebreaker', () => {
    expect(weekSubmitHint(pickEmWeekFixture())).toBe('Pick every game to submit: 3 still to pick.');
    const allPicked = (confidence: [number | null, number | null, number | null]) => week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: confidence[0] }) },
      2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: confidence[1] }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: confidence[2] }) },
    });
    expect(weekSubmitHint(pickEmWeekFixture({ mode: 'CONFIDENCE', games: allPicked([1, null, null]) })))
      .toBe('Rank every pick from 1 to 3: 2 still to rank.');
    expect(weekSubmitHint(pickEmWeekFixture({ mode: 'CONFIDENCE', games: allPicked([1, 1, 2]) })))
      .toBe('Use each value from 1 to 3 once: a value is on more than one pick.');
    expect(weekSubmitHint(pickEmWeekFixture({ mode: 'CONFIDENCE', games: allPicked([1, 2, 3]) }))).toBe('Enter your tiebreaker to submit.');
    expect(weekSubmitHint(pickEmWeekFixture({ games: allPicked([null, null, null]), tiebreakerValue: 41 }))).toBeNull();
  });

  it('names the range the API answers when a voided game keeps its place, not the count of games left to pick', () => {
    const games = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers, { confidence: 4 }) },
      2: { pick: weekPick(NFL_TEAMS.chiefs, { confidence: null }) },
      3: { pick: weekPick(NFL_TEAMS.eagles, { confidence: null }) },
    });
    expect(weekSubmitHint(pickEmWeekFixture({ mode: 'CONFIDENCE', games, confidenceCount: 4 })))
      .toBe('Rank every pick from 1 to 4: 2 still to rank.');
  });

  it('asks for no tiebreaker once its game has started, since there is no field left to enter it in', () => {
    const games = week1Games({
      1: { pick: weekPick(NFL_TEAMS.packers) },
      2: { pick: weekPick(NFL_TEAMS.chiefs) },
      3: { pick: weekPick(NFL_TEAMS.eagles) },
    });
    expect(weekSubmitHint(pickEmWeekFixture({ games }), { tiebreakerOpen: false })).toBeNull();
    expect(weekSubmitHint(pickEmWeekFixture({ games }), { tiebreakerOpen: true })).toBe('Enter your tiebreaker to submit.');
  });
});

describe('survivor week helpers', () => {
  it('knows the teams used in another week and the named week each was used in, and names the week\'s one pick', () => {
    const week = survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) });
    expect(teamUsedInWeek(week, NFL_TEAMS.bills)?.name).toBe('Week 5');
    expect(teamUsedInWeek(week, NFL_TEAMS.chiefs)).toBeNull();
    expect(survivorPickTeam(week)).toEqual(NFL_TEAMS.eagles);
    expect(survivorPickTeam(survivorWeekFixture())).toBeNull();
  });

  it('asks for one pick to submit, and nothing more once the week has it', () => {
    expect(weekSubmitHint(survivorWeekFixture())).toBe('Pick one team to submit.');
    expect(weekSubmitHint(survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) }))).toBeNull();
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

  it('reads a round as a week of its own: only its games, and a team picked in another round as used', () => {
    const round2 = playoffSurvivorFixture();
    expect(round2.games.map((game) => game.sportEventRoundMatchId)).toEqual(['match-2', 'match-3']);
    expect(teamUsedInWeek(round2, NFL_TEAMS.bills)?.name).toBe('Conference Championship');
    expect(teamUsedInWeek(round2, NFL_TEAMS.bears)).toBeNull();
    expect(teamUsedInWeek(playoffSurvivorFixture({}, 1), NFL_TEAMS.bills)).toBeNull();
  });
});
