import { SportStat } from '@poolmaster/contract';
import { zProviderDocument } from '@poolmaster/contract/sdk/schemas';
import { headToHeadDocuments, type HeadToHeadSeason } from '@poolmaster/test-data-documents/writer';

// A four-team bracket: two semifinals on one day, the second a best-of-two pair of games, and the
// final two days later between the semifinals' winners. Each game takes 150 minutes.
const season: HeadToHeadSeason = {
  source: { providerCode: 'TEST_DATA', providerLeagueCode: 'test-league' },
  providerSeasonId: '2025',
  gameMinutes: 150,
  teams: [
    { externalId: 't-1', name: 'Owls', abbreviation: 'OWL', conferenceCode: 'EAST' },
    { externalId: 't-2', name: 'Hawks', conferenceCode: 'WEST' },
    { externalId: 't-3', name: 'Crows', conferenceCode: 'WEST' },
    { externalId: 't-4', name: 'Doves', conferenceCode: 'EAST' },
  ],
  events: [{
    externalId: 'playoffs',
    name: 'Playoffs',
    slotKeys: ['SEMIFINAL', 'FINAL'],
    startDay: '2025-05-01',
    endDay: '2025-05-03',
    field: [{ externalId: 't-1', ranking: 1 }, { externalId: 't-2' }, { externalId: 't-3' }, { externalId: 't-4' }],
    matches: [
      { slotKey: 'SEMIFINAL', games: [{ externalId: 'sf1', gameNumber: 1, start: { at: '2025-05-01T17:00:00.000Z' }, homeTeam: 't-1', awayTeam: 't-4', final: { homeScore: 30, awayScore: 20, periods: [{ home: 14, away: 10 }, { home: 16, away: 10 }] } }] },
      {
        slotKey: 'SEMIFINAL',
        games: [
          { externalId: 'sf2-g1', gameNumber: 1, start: { at: '2025-05-01T20:00:00.000Z' }, homeTeam: 't-2', awayTeam: 't-3', final: { homeScore: 21, awayScore: 24 } },
          { externalId: 'sf2-g2', gameNumber: 2, start: { at: '2025-05-02T20:00:00.000Z' }, homeTeam: 't-3', awayTeam: 't-2', final: { homeScore: 10, awayScore: 3 } },
        ],
      },
      { slotKey: 'FINAL', games: [{ externalId: 'f', gameNumber: 1, start: { at: '2025-05-03T19:00:00.000Z' }, homeTeam: 't-1', awayTeam: 't-3' }] },
    ],
  }],
  roster: [{ externalId: 'p-1', name: 'Ada Stone', teamExternalId: 't-1', positionCode: 'G' }],
  boxScores: [{ gameExternalId: 'sf1', playerExternalId: 'p-1', playerName: 'Ada Stone', teamExternalId: 't-1', stats: [{ stat: SportStat.POINTS, value: 12 }] }],
};

const written = headToHeadDocuments(season);
const documentOf = <K extends (typeof written)[number]['document']['kind']>(index: number, kind: K) => {
  const document = written.at(index)?.document;
  if (document?.kind !== kind) throw new Error(`Document ${String(index)} is not a ${kind} document`);
  return document as Extract<(typeof written)[number]['document'], { kind: K }>;
};

describe('a head-to-head Season as documents', () => {
  it('writes the Season\'s EVENTS and ROSTER documents first, the field as soon as its first games\' teams are known, each game\'s scores (and its box scores) once it ends, and the field again when the final\'s teams are decided, after the scores that decide them (#3715)', () => {
    // A feed names a round's winners only once their games are final: at one moment, the SCORES that
    // decide a round come before the FIELD that names its winners.
    expect(written.map(({ document, dueAt }) => [document.kind, dueAt])).toEqual([
      ['EVENTS', null], ['ROSTER', null], ['FIELD', null],
      ['SCORES', '2025-05-01T19:30:00.000Z'], ['BOX_SCORES', '2025-05-01T19:30:00.000Z'],
      ['SCORES', '2025-05-01T22:30:00.000Z'],
      ['SCORES', '2025-05-02T22:30:00.000Z'], ['FIELD', '2025-05-02T22:30:00.000Z'],
    ]);
  });

  it('states each team with its conference, and each round as a place named by its slot key from its first game\'s start to its last', () => {
    const events = documentOf(0, 'EVENTS');
    expect(events.leagueParticipants?.[0]).toEqual({ externalId: 't-1', name: 'Owls', abbreviation: 'OWL', conference: { providerCode: 'EAST' } });
    expect(events.events[0]?.providerSlots).toEqual([
      { place: { matchType: 'PROVIDER_CODE', code: 'SEMIFINAL' }, startsAt: '2025-05-01T17:00:00.000Z', startsAtPrecision: 'DATE_TIME', endsAt: '2025-05-02T20:00:00.000Z', endsAtPrecision: 'DATE_TIME' },
      { place: { matchType: 'PROVIDER_CODE', code: 'FINAL' }, startsAt: '2025-05-03T19:00:00.000Z', startsAtPrecision: 'DATE_TIME', endsAt: '2025-05-03T19:00:00.000Z', endsAtPrecision: 'DATE_TIME' },
    ]);
  });

  it('states no odds for any team in any field, since no feed of ours sends them', () => {
    expect(written.flatMap(({ document }) => (document.kind === 'FIELD' ? document.event.participants : [])).filter((team) => 'odds' in team)).toEqual([]);
  });

  it('lists in the first field only the matches whose teams are known, each team\'s ranking but no seed (a game feed sends none; the seats carry it), and a series\' later games with their own start', () => {
    const field = documentOf(2, 'FIELD');
    expect(field.event.participants.at(0)).toEqual({ externalId: 't-1', name: 'Owls', abbreviation: 'OWL', ranking: 1 });
    expect(field.event.participants.at(3)).toEqual({ externalId: 't-4', name: 'Doves' });
    expect(written.filter(({ document }) => document.kind === 'FIELD').flatMap(({ document }) => (document.kind === 'FIELD' ? document.event.participants : [])).filter((team) => 'seed' in team)).toEqual([]);
    expect(field.event.games?.map((match) => [match.slotPlace, match.teams, match.games])).toEqual([
      [{ matchType: 'PROVIDER_CODE', code: 'SEMIFINAL' }, { homeExternalId: 't-1', awayExternalId: 't-4' }, [{ providerGameId: 'sf1', gameNumber: 1 }]],
      [{ matchType: 'PROVIDER_CODE', code: 'SEMIFINAL' }, { homeExternalId: 't-2', awayExternalId: 't-3' }, [
        { providerGameId: 'sf2-g1', gameNumber: 1 },
        { providerGameId: 'sf2-g2', gameNumber: 2, startsAt: { at: '2025-05-02T20:00:00.000Z', precision: 'DATE_TIME' } },
      ]],
    ]);
    expect(documentOf(7, 'FIELD').event.games?.map((match) => match.teams)).toEqual([
      { homeExternalId: 't-1', awayExternalId: 't-4' }, { homeExternalId: 't-2', awayExternalId: 't-3' }, { homeExternalId: 't-1', awayExternalId: 't-3' },
    ]);
  });

  it('restates every game played so far in each SCORES document as final, with each regular period\'s points where the game has them', () => {
    const scores = documentOf(6, 'SCORES').scores;
    if (scores.category !== 'GAME') throw new Error('Not a game SCORES document');
    expect(scores.games.map((game) => [game.providerGameId, game.homeScore, game.awayScore, game.state])).toEqual([
      ['sf1', 30, 20, 'FINAL'], ['sf2-g1', 21, 24, 'FINAL'], ['sf2-g2', 10, 3, 'FINAL'],
    ]);
    expect(scores.games[0]?.periodScores).toEqual([{ kind: 'REGULAR', periodNumber: 1, home: 14, away: 10 }, { kind: 'REGULAR', periodNumber: 2, home: 16, away: 10 }]);
    // The periods sum to the final, as the game score writer requires of a feed's periods.
    const first = scores.games.at(0);
    expect([first?.periodScores?.reduce((sum, period) => sum + period.home, 0), first?.periodScores?.reduce((sum, period) => sum + period.away, 0)]).toEqual([first?.homeScore, first?.awayScore]);
    expect(scores.games[2]).toMatchObject({ gameNumber: 2, homeTeamExternalId: 't-3', awayTeamExternalId: 't-2' });
  });
});

describe('a head-to-head week with a game called off', () => {
  const week = headToHeadDocuments({
    ...season,
    roster: [],
    boxScores: [],
    events: [{
      externalId: 'week-1', name: 'Week 1', slotKeys: ['WEEK_1'], startDay: '2025-09-06', endDay: '2025-09-06',
      field: [{ externalId: 't-1' }, { externalId: 't-2' }, { externalId: 't-3' }, { externalId: 't-4' }],
      matches: [
        { slotKey: 'WEEK_1', games: [{ externalId: 'w1', gameNumber: 1, start: { at: '2025-09-06T12:00:00.000Z' }, homeTeam: 't-1', awayTeam: 't-2', cancelled: true }] },
        { slotKey: 'WEEK_1', games: [{ externalId: 'w2', gameNumber: 1, start: { at: '2025-09-06T15:00:00.000Z' }, homeTeam: 't-3', awayTeam: 't-4', final: { homeScore: 2, awayScore: 1 } }] },
      ],
    }],
  });

  it('states the called-off game CANCELLED with no score from its start on, as the feed does, and keeps stating it beside the games played after it', () => {
    expect(week.map(({ document, dueAt }) => [document.kind, dueAt])).toEqual([['EVENTS', null], ['FIELD', null], ['SCORES', '2025-09-06T12:00:00.000Z'], ['SCORES', '2025-09-06T17:30:00.000Z']]);
    const last = week.at(-1)?.document;
    if (last?.kind !== 'SCORES' || last.scores.category !== 'GAME') throw new Error('Not a game SCORES document');
    expect(last.scores.games.map((game) => [game.providerGameId, game.state, game.homeScore, game.awayScore])).toEqual([['w1', 'CANCELLED', null, null], ['w2', 'FINAL', 2, 1]]);
    expect(week.filter(({ document }) => !zProviderDocument.safeParse(document).success)).toEqual([]);
  });
});

describe('a head-to-head final whose source publishes its day and no time', () => {
  const final = headToHeadDocuments({
    ...season,
    roster: [],
    boxScores: [],
    events: [{
      externalId: 'cup', name: 'Cup', slotKeys: ['FINAL'], startDay: '2025-11-23', endDay: '2025-11-23',
      field: [{ externalId: 't-1' }, { externalId: 't-2' }],
      matches: [{ slotKey: 'FINAL', games: [{ externalId: 'f', gameNumber: 1, start: { day: '2025-11-23' }, homeTeam: 't-1', awayTeam: 't-2', final: { homeScore: 2, awayScore: 1 } }] }],
    }],
  });

  it('states the game and its slot as starting on that day with precision DATE, never at an invented time, and settles it once the day is over', () => {
    const events = final.find(({ document }) => document.kind === 'EVENTS')?.document;
    if (events?.kind !== 'EVENTS') throw new Error('No EVENTS document');
    expect(events.events.at(0)?.providerSlots.map((slot) => [slot.startsAt, slot.startsAtPrecision, slot.endsAtPrecision])).toEqual([['2025-11-23T00:00:00.000Z', 'DATE', 'DATE']]);
    const field = final.find(({ document }) => document.kind === 'FIELD')?.document;
    if (field?.kind !== 'FIELD') throw new Error('No FIELD document');
    expect(field.event.games?.map((match) => match.scheduledAt)).toEqual([{ at: '2025-11-23T00:00:00.000Z', precision: 'DATE' }]);
    expect(final.filter(({ document }) => document.kind === 'SCORES').map(({ dueAt }) => dueAt)).toEqual(['2025-11-24T00:00:00.000Z']);
    expect(final.filter(({ document }) => !zProviderDocument.safeParse(document).success)).toEqual([]);
  });
});

describe('a head-to-head Season with a week\'s poll', () => {
  const ranked = headToHeadDocuments({ ...season, weekPolls: [{ slotKey: 'SEMIFINAL', ranks: [{ teamExternalId: 't-3', rank: 1 }, { teamExternalId: 't-1', rank: 2 }] }] });
  const events = ranked.at(0)?.document;

  it('states the poll in the EVENTS document, its week named by the slot key its games are placed by, and writes a valid document (#2165)', () => {
    if (events?.kind !== 'EVENTS') throw new Error('The first document is not the EVENTS document');
    expect(events.weekPolls).toEqual([{ place: { matchType: 'PROVIDER_CODE', code: 'SEMIFINAL' }, ranks: [{ teamExternalId: 't-3', rank: 1 }, { teamExternalId: 't-1', rank: 2 }] }]);
    expect(zProviderDocument.safeParse(events).success).toBe(true);
  });

  it('states no poll for a Season that names none', () => {
    expect(documentOf(0, 'EVENTS').weekPolls).toBeUndefined();
  });
});
