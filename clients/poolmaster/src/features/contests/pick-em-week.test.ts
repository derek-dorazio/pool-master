import { describe, expect, it } from 'vitest';
import {
  canChangeWeek,
  confidenceOptions,
  confidencePicks,
  currentEventWeek,
  describeMatchup,
  eventWeeks,
  firstKickoff,
  isPlayoffSurvivor,
  teamUsedInWeek,
  missedWeek,
  slotWeek,
  survivorPickTeam,
  tiebreakerGame,
  teamSpread,
  weekSubmitHint,
} from './pick-em-week';
import { NFL_TEAMS, WEEK_1_START, pickEmWeekFixture, playoffSurvivorContestFixture, playoffSurvivorFixture, survivorWeekFixture, week1Games, weekPick } from './test/pick-em-fixtures';
import { awayAtHomeSides, neutralSides } from './test/game-pick-sides';
import { PLAYOFF_ROUND_SLOTS } from './test/round-slots';

const id = (team: { sportEventParticipantId: string }) => team.sportEventParticipantId;

function expectWeek<Week>(week: Week | undefined): Week {
  if (week === undefined) throw new Error('expected the week');
  return week;
}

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

  it('lets an own draft week change until its first kickoff, a submitted week until its last, and another entry never', () => {
    const firstGameStarted = week1Games({ 2: { locked: true } });
    expect(canChangeWeek(pickEmWeekFixture())).toBe(true);
    expect(canChangeWeek(pickEmWeekFixture({ games: firstGameStarted }))).toBe(false);
    expect(missedWeek(pickEmWeekFixture({ games: firstGameStarted }))).toBe(true);
    expect(canChangeWeek(pickEmWeekFixture({ games: firstGameStarted, status: 'SUBMITTED' }))).toBe(true);
    expect(missedWeek(pickEmWeekFixture({ games: firstGameStarted, status: 'SUBMITTED' }))).toBe(false);
    expect(canChangeWeek(pickEmWeekFixture({ games: week1Games({ 1: { locked: true }, 2: { locked: true }, 3: { locked: true } }), status: 'SUBMITTED' }))).toBe(false);
    expect(canChangeWeek(pickEmWeekFixture({ ownEntry: false }))).toBe(false);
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
  it('knows the teams used in another week and the week each was used in, and names the week\'s one pick', () => {
    const week = survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) });
    expect(teamUsedInWeek(week, NFL_TEAMS.bills)).toBe(1);
    expect(teamUsedInWeek(week, NFL_TEAMS.chiefs)).toBeNull();
    expect(survivorPickTeam(week)).toEqual(NFL_TEAMS.eagles);
    expect(survivorPickTeam(survivorWeekFixture())).toBeNull();
  });

  it('asks for one pick to submit, and nothing more once the week has it', () => {
    expect(weekSubmitHint(survivorWeekFixture())).toBe('Pick one team to submit.');
    expect(weekSubmitHint(survivorWeekFixture({ games: week1Games({ 3: { pick: weekPick(NFL_TEAMS.eagles) } }) }))).toBeNull();
  });

  it('lets an entry that is out change nothing, and keeps a pick whose game has kicked off as the week\'s', () => {
    expect(canChangeWeek(survivorWeekFixture({ survivor: { eliminatedInWeek: 1, usedTeams: [], slotWeeks: [{ contestSeasonSlotId: 'slot-round-1', weekNumber: 1, name: 'Conference Championship', roundOfEvent: true }] } }))).toBe(false);
    const kickedOff = week1Games({ 2: { locked: true, pick: weekPick(NFL_TEAMS.chiefs) } });
    expect(canChangeWeek(survivorWeekFixture({ status: 'SUBMITTED', games: kickedOff }))).toBe(false);
    expect(canChangeWeek(pickEmWeekFixture({ status: 'SUBMITTED', games: kickedOff }))).toBe(true);
  });
});

describe('playoff survivor helpers', () => {
  it('reads a survivor event whose weeks the API flags as rounds as a playoff, and a regular week as a week', () => {
    expect(isPlayoffSurvivor(playoffSurvivorFixture())).toBe(true);
    expect(isPlayoffSurvivor(survivorWeekFixture())).toBe(false);
  });

  it('reads each covered slot of the event as a week, in the order and by the names the API gives, with the Season slot its games are played in', () => {
    const weeks = eventWeeks(playoffSurvivorContestFixture(), playoffSurvivorFixture());
    expect(weeks.map((week) => [week.contestSeasonSlotId, week.weekNumber, week.name, week.seasonSlotId])).toEqual([
      ['slot-round-1', 1, 'Conference Championship', PLAYOFF_ROUND_SLOTS[0].seasonSlotId],
      ['slot-round-2', 2, 'Super Bowl', PLAYOFF_ROUND_SLOTS[1].seasonSlotId],
    ]);
    expect(eventWeeks(playoffSurvivorContestFixture(), pickEmWeekFixture())).toEqual([]);
  });

  it('opens on the first round with a game still to kick off, and on the last round once every game has', () => {
    const playoff = playoffSurvivorFixture();
    const weeks = eventWeeks(playoffSurvivorContestFixture(), playoff);
    expect(currentEventWeek(playoff, weeks)?.contestSeasonSlotId).toBe('slot-round-2');
    expect(currentEventWeek({ games: playoff.games.map((game) => ({ ...game, locked: true })) }, weeks)?.contestSeasonSlotId).toBe('slot-round-2');
    expect(currentEventWeek({ games: playoff.games.map((game) => ({ ...game, locked: false })) }, weeks)?.contestSeasonSlotId).toBe('slot-round-1');
    expect(currentEventWeek(playoff, [])).toBeNull();
  });

  it('shows one round as its own week, counting its picks and marking teams picked in other rounds as used in that round\'s week', () => {
    const playoff = playoffSurvivorFixture();
    const weeks = eventWeeks(playoffSurvivorContestFixture(), playoff);
    const round2 = slotWeek(playoff, expectWeek(weeks[1]), weeks);
    expect(round2.games.map((game) => game.sportEventRoundMatchId)).toEqual(['match-2', 'match-3']);
    expect(round2.gameCount).toBe(2);
    expect(round2.pickedCount).toBe(0);
    expect(teamUsedInWeek(round2, NFL_TEAMS.bills)).not.toBeNull();
    expect(teamUsedInWeek(round2, NFL_TEAMS.bears)).toBeNull();
    expect(round2.survivor?.usedTeams).toEqual([{ participantId: NFL_TEAMS.bills.participantId, weekNumber: 1 }]);

    const round1 = slotWeek(playoff, expectWeek(weeks[0]), weeks);
    expect(round1.pickedCount).toBe(1);
    expect(teamUsedInWeek(round1, NFL_TEAMS.bills)).toBeNull();
  });
});
