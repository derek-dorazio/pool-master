import { describe, expect, it } from 'vitest';
import { rosterPicks, standingPick } from '../test/entry-standing-fixtures';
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
        wins: 1, upsetBonusPoints: 0, isAlive: true, outInRoundNumber: null,
        games: [{ roundNumber: 1, opponent: { name: 'Vermont', shortName: 'UVM' }, outcome: 'WON' }],
        nextGame: { roundNumber: 2, opponent: { name: 'Texas', shortName: 'TEX' }, startsAt: '2099-03-21T16:00:00.000Z', inProgress: false },
      },
    });
    const row = view(rosterPicks({ roundNumbers: [], unplayedRoundToParText: null, picks: [team] }), 'BASKETBALL').rows[0];

    expect(JSON.stringify(row)).toContain('TEX');
    expect(row).toMatchObject({ total: '3' });
  });

  it('lists a season\'s teams not in the event after the picks, a cell for every column, and says Out once they are', () => {
    const lineup = rosterPicks({ picksOutsideField: [
      { pickId: 'pick-8', participantId: 'participant-8', participantName: 'Rory McIlroy', isAlive: true },
      { pickId: 'pick-9', participantId: 'participant-9', participantName: 'Jon Rahm', isAlive: false },
    ] });

    expect(view(lineup).rows.map((row) => [row.participantName, row.total, row.statLine])).toEqual([
      ['Scottie Scheffler', '-7', 'Tier 1'], ['Rory McIlroy', null, undefined], ['Jon Rahm', null, 'Out'],
    ]);
    expect(cells(lineup)[1]).toEqual([null, null, null]);
  });
});
