import { describe, expect, it } from 'vitest';
import { rosterPicks, standingPick, type RosterPick } from '../../test/entry-standing-fixtures';
import { buildEntryLineupView, type EntryLineup } from './entry-lineup';

const context = { roundName: (roundNumber: number) => `Round ${String(roundNumber)}`, formatStart: (startsAt: string) => startsAt };
const view = (lineup: EntryLineup, sport: Parameters<typeof buildEntryLineupView>[2] = 'GOLF') => buildEntryLineupView('entry-2', lineup, sport, context);
const cells = (lineup: EntryLineup, sport?: Parameters<typeof buildEntryLineupView>[2]) => view(lineup, sport).rows.map((row) => row.detailCells.map((cell) => cell.text));

describe('An entry\'s lineup read alone', () => {
  it('gives a golfer their tier, place and total, holes through the round they are playing, and a column for each round', () => {
    const shown = view(rosterPicks());

    expect(shown.columns.map((column) => column.label)).toEqual(['Thr', 'R1', 'R2']);
    expect(shown.rows[0]).toMatchObject({ participantName: 'Scottie Scheffler', position: 'T2', total: '-7', statLine: 'Tier 1' });
    expect(cells(rosterPicks())).toEqual([['9', '68', '-3']]);
    expect(shown.footnote).toBeNull();
  });

  it('says what a round nobody played counts as, only where a pick has one', () => {
    const missedCut = standingPick({ standingStatus: 'ELIMINATED', golf: { unplayedRoundNumbers: [2], currentRoundNumber: 1, rounds: [{ roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, scoreText: '78' }] } });

    expect(view(rosterPicks({ picks: [missedCut] })).footnote?.text).toContain('count as +8 against par');
  });

  it('shows a budget pick\'s price in place of a tier', () => {
    expect(view(rosterPicks({ picks: [standingPick({ tierNumber: null, price: 9500 })] })).rows[0]?.statLine).toBe('$9,500');
  });

  it('calls a race\'s places provisional until its result is official', () => {
    const runner = (isOfficial: boolean) => rosterPicks({
      roundNumbers: [], unplayedRoundToParText: null,
      picks: [standingPick({ golf: null, eventDisplayPosition: '1', race: { finishPosition: 1, resultStatus: 'FINISHED', isOfficial } })],
    });

    expect(view(runner(false), 'HORSE_RACING').columns.map((column) => column.label)).toEqual(['Finish']);
    expect(view(runner(false), 'HORSE_RACING').footnote?.text).toContain('provisional');
    expect(view(runner(true), 'HORSE_RACING').footnote).toBeNull();
  });

  it('shows a knockout team\'s wins and who it plays next, naming the opponent the read gives it', () => {
    const team = standingPick({
      golf: null, participantName: 'Duke', eventDisplayPosition: null, totalText: '3', tierNumber: null,
      knockout: {
        wins: 1, upsetBonusPoints: 0, standing: 'IN', outInRoundNumber: null,
        games: [{ roundNumber: 1, opponent: { name: 'Vermont', shortName: 'UVM' }, outcome: 'WON' }],
        nextGame: { roundNumber: 2, opponent: { name: 'Texas', shortName: 'TEX' }, startsAt: '2099-03-21T16:00:00.000Z', inProgress: false },
      },
    });
    const row = view(rosterPicks({ roundNumbers: [], unplayedRoundToParText: null, picks: [team] }), 'BASKETBALL').rows[0];

    expect(JSON.stringify(row)).toContain('TEX');
    expect(row).toMatchObject({ total: '3' });
  });

  it('gives a season\'s teams not in the event the standing the API sends in the Status column, even where no pick is in the event', () => {
    const lineup = rosterPicks({ picks: [], picksOutsideField: [
      { pickId: 'pick-8', participantId: 'participant-8', participantName: 'Morocco', standing: 'IN' },
      { pickId: 'pick-9', participantId: 'participant-9', participantName: 'Qatar', standing: 'OUT' },
    ] });
    const { columns, rows } = view(lineup, 'SOCCER');

    expect(columns.map((column) => column.label)).toEqual(['Wins', 'Status']);
    expect(rows.map((row) => [row.participantName, row.total, row.detailCells.map((cell) => cell.standing?.value ?? cell.text)])).toEqual([
      ['Morocco', null, [null, 'IN']], ['Qatar', null, [null, 'OUT']],
    ]);
  });

  it('strikes nothing itself but says which picks are out of the total, in the API\'s order', () => {
    const picks = [standingPick(), standingPick({ pickId: 'pick-2', participantName: 'Rory McIlroy', isDropped: true, totalText: '+4' })];

    expect(view(rosterPicks({ picks })).rows.map((row) => [row.participantName, row.isDropped])).toEqual([['Scottie Scheffler', false], ['Rory McIlroy', true]]);
  });
});

describe('A golfer\'s row', () => {
  type Golfer = Pick<RosterPick, 'standingStatus'> & { round?: { status: 'FINISHED' | 'DID_NOT_FINISH' | null; periodsCompleted: number | null } };
  const thruOf = ({ round, standingStatus }: Golfer, sport?: Parameters<typeof view>[1]) => cells(rosterPicks({
    picks: [standingPick({ standingStatus, golf: { unplayedRoundNumbers: [], currentRoundNumber: round ? 2 : 1, rounds: [
      { roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, scoreText: '68' },
      ...(round ? [{ roundNumber: 2, scoreText: 'E', ...round }] : []),
    ] } })],
  }), sport)[0]?.[0];

  it.each<[string, Golfer, string | null]>([
    ['the holes played of a round still under way', { standingStatus: 'IN_PROGRESS', round: { status: null, periodsCompleted: 12 } }, '12'],
    ['F once the round is finished', { standingStatus: 'IN_PROGRESS', round: { status: 'FINISHED', periodsCompleted: 18 } }, 'F'],
    ['how a round ended short', { standingStatus: 'IN_PROGRESS', round: { status: 'DID_NOT_FINISH', periodsCompleted: 9 } }, 'DNF'],
    ['F once the golfer\'s event is complete', { standingStatus: 'COMPLETE', round: { status: 'FINISHED', periodsCompleted: 18 } }, 'F'],
    ['CUT once the golfer is out, though the last round is finished', { standingStatus: 'ELIMINATED' }, 'CUT'],
    ['WD once the golfer withdrew, even mid-round', { standingStatus: 'WITHDRAWN', round: { status: null, periodsCompleted: 7 } }, 'WD'],
    ['nothing before the first hole of the round is played', { standingStatus: 'ACTIVE', round: { status: null, periodsCompleted: 0 } }, null],
    ['nothing before the golfer has a standing', { standingStatus: null, round: { status: null, periodsCompleted: 5 } }, null],
  ])('says under Thr %s', (_, golfer, thru) => {
    expect(thruOf(golfer)).toBe(thru);
  });

  it('gives a round nobody played what it counts as, named for a screen reader, and a dash where a round has no score yet', () => {
    const missedCut = standingPick({ standingStatus: 'ELIMINATED', golf: { unplayedRoundNumbers: [2], currentRoundNumber: 1, rounds: [{ roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, scoreText: '78' }] } });
    const [, , second, third] = view(rosterPicks({ roundNumbers: [1, 2, 3], picks: [missedCut] })).rows[0]?.detailCells ?? [];

    expect(second).toMatchObject({ text: '+8', unplayed: { ariaLabel: 'Round 2 not played, counts as +8 against par' } });
    expect(third.text).toBeNull();
  });
});

describe('A runner\'s row', () => {
  type Race = NonNullable<RosterPick['race']>;
  const finishOf = (race: Race, overrides: Partial<RosterPick> = {}) => cells(rosterPicks({
    roundNumbers: [], unplayedRoundToParText: null, picks: [standingPick({ golf: null, eventDisplayPosition: null, race, ...overrides })],
  }), 'HORSE_RACING')[0]?.[0];
  const finished: Race = { finishPosition: 2, resultStatus: 'FINISHED', isOfficial: true };

  it.each<[string, Race, Partial<RosterPick>, string | null]>([
    ['its place', finished, {}, '2'],
    ['the "T" of a dead heat', finished, { eventDisplayPosition: 'T2' }, 'T2'],
    ['DNF for one that did not finish', { ...finished, finishPosition: null, resultStatus: 'DID_NOT_FINISH' }, {}, 'DNF'],
    ['DQ for one disqualified', { ...finished, finishPosition: null, resultStatus: 'DISQUALIFIED' }, {}, 'DQ'],
    ['nothing for a finisher not placed yet', { ...finished, finishPosition: null, isOfficial: false }, {}, null],
    ['nothing before a result', { ...finished, finishPosition: null, resultStatus: null }, {}, null],
    ['the sport\'s word for one withdrawn before the start', { ...finished, finishPosition: null, resultStatus: null }, { fieldStatus: 'WITHDRAWN' }, 'Scratched'],
  ])('says under Finish %s', (_, race, overrides, finish) => {
    expect(finishOf(race, overrides)).toBe(finish);
  });
});

describe('A knockout team\'s row', () => {
  type Knockout = NonNullable<RosterPick['knockout']>;
  const ROUND_NAMES = ['First Round', 'Round of 32', 'Sweet 16'];
  const rounds = { roundName: (roundNumber: number) => ROUND_NAMES[roundNumber - 1] ?? '', formatStart: (startsAt: string) => `start ${startsAt}` };
  const gonzaga = { name: 'Gonzaga Bulldogs', shortName: 'Gonzaga' };
  const arizona = { name: 'Arizona', shortName: null };
  /** Vermont beat Gonzaga in the first round, then lost to Arizona. */
  const games: Knockout['games'] = [{ roundNumber: 1, opponent: gonzaga, outcome: 'WON' }, { roundNumber: 2, opponent: arizona, outcome: 'LOST' }];
  const teamRow = (knockout: Partial<Knockout>, { upsetBonus = false, ...overrides }: Partial<RosterPick> & { upsetBonus?: boolean } = {}) => {
    const { columns, rows } = buildEntryLineupView('entry-2', rosterPicks({
      roundNumbers: [], unplayedRoundToParText: null, upsetBonus,
      picks: [standingPick({
        golf: null, participantName: 'Vermont', tierNumber: null, eventDisplayPosition: null, totalText: '1', ...overrides,
        knockout: { wins: 1, upsetBonusPoints: 0, standing: 'IN', outInRoundNumber: null, games: [], nextGame: null, ...knockout },
      })],
    }), 'BASKETBALL', rounds);
    return { labels: columns.map((column) => column.label), row: rows[0], cell: (key: string) => rows[0].detailCells.find((cell) => cell.key === key) };
  };

  it('has an Upset column only in a contest with the bonus on, "+5" where the team earned one and a dash where it did not', () => {
    expect(teamRow({}).labels).toEqual(['Wins', 'Status']);
    expect(teamRow({}, { upsetBonus: true }).labels).toEqual(['Wins', 'Upset', 'Status']);
    expect(teamRow({ upsetBonusPoints: 5 }, { upsetBonus: true }).cell('upset-bonus')?.text).toBe('+5');
    expect(teamRow({}, { upsetBonus: true }).cell('upset-bonus')?.text).toBeNull();
  });

  it('shows no wins before the bracket has a result', () => {
    expect(teamRow({ wins: 0 }, { totalText: null }).cell('wins')?.text).toBeNull();
  });

  it('puts the team\'s latest game under its name and opens Wins to every game, each opponent by its short name where it has one', () => {
    const { cell, row } = teamRow({ games, standing: 'OUT', outInRoundNumber: 2 });

    expect(row.statLine).toBe('Round of 32: lost to Arizona');
    expect(cell('wins')?.peek).toEqual({ title: 'Vermont', facts: [
      { label: 'First Round', value: 'beat Gonzaga' }, { label: 'Round of 32', value: 'lost to Arizona' },
    ] });
  });

  it('says a tied game was drawn, never lost', () => {
    expect(teamRow({ games: [{ roundNumber: 1, opponent: gonzaga, outcome: 'TIED' }] }).row.statLine).toBe('First Round: drew with Gonzaga');
  });

  it.each<[string, NonNullable<Knockout['nextGame']>, string]>([
    ['when it starts', { roundNumber: 2, opponent: arizona, startsAt: '2026-03-28T22:09:00.000Z', inProgress: false }, 'vs Arizona · start 2026-03-28T22:09:00.000Z'],
    ['that it is on now, against an opponent still to be decided', { roundNumber: 2, opponent: null, startsAt: '2026-03-28T22:09:00.000Z', inProgress: true }, 'vs TBD · playing now'],
  ])('ends the games of a team still in with its next one, saying %s', (_, nextGame, value) => {
    expect(teamRow({ nextGame }).cell('wins')?.peek?.facts.at(-1)).toEqual({ label: 'Round of 32', value });
  });

  it('opens nothing for a team with no game played or to come', () => {
    expect(teamRow({}).cell('wins')?.peek).toBeUndefined();
  });

  it.each<[string, Partial<Knockout>, string | undefined]>([
    ['a team still in, with no round', { standing: 'IN' }, undefined],
    ['a team out, with the round it went out in', { standing: 'OUT', outInRoundNumber: 3 }, 'Sweet 16'],
    ['a team a group stage left out, with no round, since it lost no knockout game', { standing: 'OUT' }, undefined],
    ['the champion, with no round', { standing: 'CHAMPION' }, undefined],
    ['a team withdrawn, with no round even after it lost a game', { standing: 'WITHDRAWN', outInRoundNumber: 3 }, undefined],
  ])('gives Status the standing the API sent: %s', (_, knockout, detail) => {
    expect(teamRow(knockout).cell('status')?.standing).toEqual({ value: knockout.standing, sport: 'BASKETBALL', detail });
  });
});

describe('A Clutch Card player\'s row', () => {
  const player = (composite: NonNullable<RosterPick['composite']>, totalText: string | null) => view(rosterPicks({
    roundNumbers: [], unplayedRoundToParText: null, picks: [standingPick({ golf: null, tierNumber: null, eventDisplayPosition: null, participantName: 'Jalen Hurts', totalText, composite })],
  }), 'FOOTBALL');

  it('counts the games that have scored the player and lists each stat in the API\'s order with its points to a tenth', () => {
    const { columns, rows } = player({ gameCount: 1, stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2, points: 12 }, { stat: 'PASSING_YARDS', value: 290, points: 11.6000001 }] }, '23');

    expect(columns.map((column) => column.label)).toEqual(['Games']);
    expect(rows[0]).toMatchObject({ total: '23', statLine: '2 passing touchdowns (12) · 290 passing yards (11.6)', detailCells: [{ text: '1' }] });
  });

  it('shows no total and no stat line before a covered game is played', () => {
    const [row] = player({ gameCount: 0, stats: [] }, null).rows;

    expect(row).toMatchObject({ total: null, detailCells: [{ text: '0' }] });
    expect(row.statLine).toBeUndefined();
  });
});
