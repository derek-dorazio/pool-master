import { headToHeadDocuments } from '@poolmaster/test-data-documents/writer';

const written = headToHeadDocuments({
  source: { providerCode: 'TEST_DATA', providerLeagueCode: 'test-cup' },
  providerSeasonId: '2024',
  gameMinutes: 120,
  teams: [{ externalId: 't-1', name: 'Northland' }, { externalId: 't-2', name: 'Southland' }],
  events: [{
    externalId: 'cup', name: 'The Cup', slotKeys: ['FINAL'], startDay: '2024-07-14', endDay: '2024-07-14',
    field: [{ externalId: 't-1', seed: 1 }, { externalId: 't-2', seed: 2 }],
    matches: [{
      slotKey: 'FINAL',
      games: [{ externalId: 'g-1', gameNumber: 1, startsAt: '2024-07-14T19:00:00.000Z', homeTeam: 't-1', awayTeam: 't-2', final: { homeScore: 1, awayScore: 1, periods: [{ home: 1, away: 0 }, { home: 0, away: 1 }], shootout: { home: 4, away: 2 } } }],
    }],
  }],
});

describe('a head-to-head game settled by a shoot-out, as documents', () => {
  it('states each team\'s shoot-out score beside the level score and its periods, as a game feed states it', () => {
    const scores = written.find(({ document }) => document.kind === 'SCORES')?.document;
    if (scores?.kind !== 'SCORES' || scores.scores.category !== 'GAME') throw new Error('No game SCORES document');
    expect(scores.scores.games).toEqual([expect.objectContaining({
      providerGameId: 'g-1', homeScore: 1, awayScore: 1, homeShootoutScore: 4, awayShootoutScore: 2,
      periodScores: [{ kind: 'REGULAR', periodNumber: 1, home: 1, away: 0 }, { kind: 'REGULAR', periodNumber: 2, home: 0, away: 1 }],
    })]);
  });
});
