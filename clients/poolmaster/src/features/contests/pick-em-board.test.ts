import { describe, expect, it, vi } from 'vitest';
import { logger } from '@/lib/logger';
import { pickEmBoardGames, pickEmShownWeeks, pickEmWeekCell, pickLabel, reportMissingTeam, teamNameIn, teamNamesOf, teamNamesOfGames } from './pick-em-board';
import { NFL_TEAMS, eventFieldTeamsFixture, pickEmLeaderboardFixture, week2BoardGamesFixture } from './test/pick-em-fixtures';

const teamName = teamNameIn(teamNamesOf(eventFieldTeamsFixture()));
const kickoff = (startsAt: string) => `kicks off ${startsAt}`;

describe('pickEmBoardGames', () => {
  it('lists the week\'s games in the order the API sends them, each named by its teams\' short names, with its result once played and else its kickoff', () => {
    expect(pickEmBoardGames(week2BoardGamesFixture(), kickoff)).toEqual([
      { id: 'week2-game-1', matchup: 'BUF at KC', progress: 'KC 27–⁠20', status: 'COMPLETED' },
      { id: 'week2-game-2', matchup: 'DAL at PHI', progress: 'PHI 31–⁠17', status: 'COMPLETED' },
      { id: 'week2-game-3', matchup: 'CHI at GB', progress: 'kicks off 2099-09-22T00:15:00.000Z', status: 'SCHEDULED' },
    ]);
  });

  it('gives a tie as a tie and a game under way as playing now, and sorts and drops nothing itself', () => {
    const [first, second, third] = week2BoardGamesFixture();
    const tied = { ...second, sides: second.sides.map((side) => ({ ...side, score: 17, outcome: 'TIED' as const })) };
    const games = pickEmBoardGames([{ ...third, status: 'IN_PROGRESS' }, tied, first], kickoff);

    expect(games.map((game) => [game.id, game.progress])).toEqual([['week2-game-3', 'Playing now'], ['week2-game-2', 'Tie 17–⁠17'], ['week2-game-1', 'KC 27–⁠20']]);
  });

  it('names a settled week\'s winner, or its tie, with no score, since the API sends none for a settled week', () => {
    const [first, second] = week2BoardGamesFixture();
    const unscored = (game: typeof first, outcome?: 'TIED') => ({ ...game, sides: game.sides.map((side) => ({ ...side, score: null, ...(outcome && { outcome }) })) });

    expect(pickEmBoardGames([unscored(first), unscored(second, 'TIED')], kickoff).map((game) => game.progress)).toEqual(['KC won', 'Tie']);
  });

  it('keeps a postponed game\'s status for the Postponed chip', () => {
    const games = pickEmBoardGames(week2BoardGamesFixture({ 3: { status: 'POSTPONED' } }), kickoff);

    expect(games.at(-1)).toEqual({ id: 'week2-game-3', matchup: 'CHI at GB', progress: 'kicks off 2099-09-22T00:15:00.000Z', status: 'POSTPONED' });
  });

  it('says a neutral-site game is "vs", a game with no kickoff of its own has its time to be set, and a side not decided is to be decided', () => {
    const game = week2BoardGamesFixture()[2];
    const [shown] = pickEmBoardGames([{
      ...game,
      kickoffScheduled: false,
      sides: game.sides.map((side) => ({ ...side, homeAway: 'NONE' as const, team: side.sideNumber === 2 ? null : side.team })),
    }], kickoff);

    expect(shown).toMatchObject({ matchup: 'CHI vs To be decided', progress: 'Time to be set' });
  });
});

describe('teamNamesOfGames', () => {
  it('names each team of the week\'s games by its field row, by its short name, for the picks on them', () => {
    expect(teamNamesOfGames(week2BoardGamesFixture()).get(NFL_TEAMS.packers.sportEventParticipantId)).toBe('GB');
  });
});

describe('pickEmShownWeeks', () => {
  it('gives a column to every week under way or played and to the week the board is on, and none to a week still to come', () => {
    const board = pickEmLeaderboardFixture();
    const [week1, week2] = board.weeks;
    const weeks = [week1, { ...week2, started: false }, { ...week2, contestSeasonSlotId: 'slot-week-3', sportEventId: 'week-3', started: false }];

    expect(pickEmShownWeeks({ currentWeekId: 'slot-week-1', weeks }).map((week) => week.sportEventId)).toEqual(['week-1']);
    expect(pickEmShownWeeks({ currentWeekId: 'slot-week-2', weeks }).map((week) => week.sportEventId)).toEqual(['week-1', 'week-2']);
  });
});

describe('pickEmWeekCell', () => {
  const board = pickEmLeaderboardFixture();
  const [week1, week2] = board.weeks;
  const leader = board.entries[0];

  it('counts a week\'s picks right, with a medal for the top three and a peek with the place among the entries placed and the teams missed', () => {
    expect(pickEmWeekCell(week1, leader.weeks[0])).toEqual({
      text: '2',
      medal: '🥇',
      peek: { title: 'Week 1', facts: [{ label: 'Right', value: '2 of 3' }, { label: 'Place', value: '1st of 1' }, { label: 'Missed', value: 'BUF' }] },
    });
  });

  it('marks a shared place as tied, names the missed picks by team, says when nothing was missed, and gives no medal below third', () => {
    const cell = { ...leader.weeks[1], position: 4, displayPosition: 'T4', missedPicks: [{ teamName: 'KC' }, { teamName: 'BUF' }] };

    expect(pickEmWeekCell(week2, cell)).toMatchObject({ medal: null, peek: { facts: [{ value: '1 of 3' }, { value: 'T4 of 2' }, { value: 'KC, BUF' }] } });
    expect(pickEmWeekCell(week2, { ...cell, missedPicks: [] }).peek?.facts.at(-1)).toEqual({ label: 'Missed', value: 'None' });
  });

  it('leaves the place out of the peek of a week not placed yet', () => {
    expect(pickEmWeekCell(week2, { ...leader.weeks[1], position: null, displayPosition: null }).peek?.facts.map((fact) => fact.label)).toEqual(['Right', 'Missed']);
  });

  it('shows a dash, with no medal or peek, for a week the entry did not submit or that has not started', () => {
    const missed = board.entries[1].weeks[0];

    expect(pickEmWeekCell(week1, missed)).toEqual({ text: '—', medal: null, peek: null });
    expect(pickEmWeekCell(week1, undefined)).toEqual({ text: '—', medal: null, peek: null });
  });
});

describe('teamNameIn', () => {
  it('names a side not decided yet "To be decided", but shows a team the field does not hold as a dash and reports it', () => {
    const onMissing = vi.fn();
    const name = teamNameIn(new Map([['sep-chiefs', 'KC']]), onMissing);

    expect(name(null)).toBe('To be decided');
    expect(onMissing).not.toHaveBeenCalled();
    expect(name('sep-unknown')).toBe('—');
    expect(onMissing).toHaveBeenCalledWith('sep-unknown');
    expect(name('sep-chiefs')).toBe('KC');
  });
});

describe('reportMissingTeam', () => {
  it('logs a team missing from an event\'s field once, however many polls name it again', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    reportMissingTeam('week-9')('sep-gone');
    reportMissingTeam('week-9')('sep-gone');

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({ action: 'pickEm.team.missingFromField', data: { sportEventId: 'week-9', fieldRowId: 'sep-gone' } }, expect.any(String));
    warn.mockRestore();
  });
});

describe('pickLabel', () => {
  it('names a pick by its team\'s short name', () => {
    expect(pickLabel('sep-chiefs', teamName)).toBe('KC');
  });
});
