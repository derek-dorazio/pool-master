import { strokePlayDocuments } from '@poolmaster/test-data-documents/writer';

const written = strokePlayDocuments({
  source: { providerCode: 'TEST_DATA', providerLeagueCode: 'test-tour' },
  providerSeasonId: '2025',
  events: [{
    externalId: 'open', name: 'The Open', slotKey: 'THE_OPEN', startDay: '2025-07-17', endDay: '2025-07-20', rounds: 4, par: 71, holesPerRound: 18,
    field: [
      { externalId: 'g-1', name: 'Ada Stone', ranking: 1, oddsToWin: 6.5, rounds: [68, 69, 70, 71] },
      { externalId: 'g-2', name: 'Bea Lake', rounds: [75, 76], finish: { kind: 'MISSED_CUT' } },
      { externalId: 'g-3', name: 'Cy Reed', rounds: [72, 40], finish: { kind: 'WITHDREW', thru: 9 } },
      { externalId: 'g-4', name: 'Di Moss', rounds: [72, 70, 70, 70] },
    ],
  }],
});

describe('a stroke-play Season as documents', () => {
  it('writes the EVENTS document, then the event\'s FIELD document, then one SCORES document per round, each due once its round\'s day is over', () => {
    expect(written.map(({ document, dueAt }) => [document.kind, dueAt])).toEqual([
      ['EVENTS', null], ['FIELD', null],
      ['SCORES', '2025-07-18T00:00:00.000Z'], ['SCORES', '2025-07-19T00:00:00.000Z'], ['SCORES', '2025-07-20T00:00:00.000Z'], ['SCORES', '2025-07-21T00:00:00.000Z'],
    ]);
  });

  it('states each golfer\'s ranking and odds to win in the field, the odds for that event', () => {
    const field = (written[1] as (typeof written)[number] | undefined)?.document;
    if (field?.kind !== 'FIELD') throw new Error('The second document is the FIELD one');
    expect(field.event.participants[0]).toEqual({ externalId: 'g-1', name: 'Ada Stone', ranking: 1, odds: { toWin: 6.5, eventExternalId: 'open' } });
  });

  it('states every round so far in each SCORES document, a missed cut on the golfer\'s last round and a withdrawal by the holes played, and calls the last one final', () => {
    const roundsOf = (index: number) => {
      const scores = (written[index] as (typeof written)[number] | undefined)?.document;
      if (scores?.kind !== 'SCORES' || scores.scores.category !== 'GOLF') throw new Error('Not a golf SCORES document');
      return scores.scores;
    };
    expect(roundsOf(2).rounds.map((round) => [round.participantExternalId, round.round])).toEqual([['g-1', 1], ['g-2', 1], ['g-3', 1], ['g-4', 1]]);
    expect(roundsOf(2).final).toBeUndefined();
    const last = roundsOf(5);
    expect(last.final).toBe(true);
    expect(last.rounds.filter((round) => round.participantExternalId === 'g-1').map((round) => [round.strokes, round.scoreToPar])).toEqual([[68, -3], [69, -2], [70, -1], [71, 0]]);
    expect(last.rounds.filter((round) => round.participantExternalId === 'g-2')).toEqual([
      { participantExternalId: 'g-2', round: 1, strokes: 75, scoreToPar: 4, thru: 18, status: 'FINISHED' },
      { participantExternalId: 'g-2', round: 2, strokes: 76, scoreToPar: 5, thru: 18, status: 'FINISHED', missedCut: true },
    ]);
    expect(last.rounds.find((round) => round.participantExternalId === 'g-3' && round.round === 2)).toMatchObject({ thru: 9, status: 'DID_NOT_FINISH' });
  });

  it('states each golfer\'s leaderboard place after the rounds so far, as the feed does: a shared total shown as tied, and no place for a golfer out at the cut or withdrawn', () => {
    const placesOf = (index: number) => {
      const scores = (written[index] as (typeof written)[number] | undefined)?.document;
      if (scores?.kind !== 'SCORES' || scores.scores.category !== 'GOLF') throw new Error('Not a golf SCORES document');
      const rounds = scores.scores.rounds;
      return Object.fromEntries([...new Set(rounds.map((round) => round.participantExternalId))].map((id) => [id, rounds.filter((round) => round.participantExternalId === id).map((round) => round.place ?? null)]));
    };
    expect(placesOf(2)).toEqual({
      'g-1': [{ position: 1, tied: false }],
      'g-2': [{ position: 4, tied: false }],
      'g-3': [{ position: 2, tied: true }],
      'g-4': [{ position: 2, tied: true }],
    });
    expect(placesOf(3)).toEqual({
      'g-1': [{ position: 1, tied: false }, { position: 1, tied: false }],
      'g-2': [null, null],
      'g-3': [null, null],
      'g-4': [{ position: 2, tied: false }, { position: 2, tied: false }],
    });
  });

  it('states a finished round as played through the holes the description gives a round', () => {
    const scores = (written[5] as (typeof written)[number] | undefined)?.document;
    if (scores?.kind !== 'SCORES' || scores.scores.category !== 'GOLF') throw new Error('Not a golf SCORES document');
    expect(scores.scores.rounds.filter((round) => round.participantExternalId === 'g-1').map((round) => round.thru)).toEqual([18, 18, 18, 18]);
  });
});
