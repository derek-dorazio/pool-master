import { join } from 'node:path';
import { playedThrough } from '@poolmaster/test-data-documents/play';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';

const SETS = join(__dirname, '../../../packages/test-data-documents/sets');
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const nflPlayoffs = () => readDocumentSet(join(SETS, 'american-football-2026-nfl-playoffs', 'nfl'));

/** Every start the set states for the game, in FIELD and SCORES documents alike. */
function startsOf(set: ReturnType<typeof nflPlayoffs>, gameId: string): string[] {
  return set.documents.flatMap(({ document }) => {
    if (document.kind === 'FIELD') return (document.event.games ?? []).filter((match) => match.games.some((game) => game.providerGameId === gameId)).flatMap((match) => (match.scheduledAt ? [match.scheduledAt.at] : []));
    if (document.kind === 'SCORES' && document.scores.category === 'GAME') return document.scores.games.filter((game) => game.providerGameId === gameId).flatMap((game) => (game.scheduledAt ? [game.scheduledAt] : []));
    return [];
  });
}

describe('playedThrough restates a game\'s start as just past', () => {
  const firstGame = 'nfl-playoffs-2025-season-r1-m6-g1'; // kicks off 2026-01-10T21:30Z, the set's first
  const laterGame = 'nfl-playoffs-2025-season-r2-m1-g1';
  const startedAt = new Date('2027-01-01T12:00:00.000Z');
  const offset = { weeks: 51 };

  it('moves every start of a game that kicks off by the moment, in its FIELD and SCORES documents, to the instant the offset lands at the start', () => {
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-10T21:30:00.000Z', offset, startedAt });
    const starts = startsOf(played, firstGame);
    expect(starts.length).toBeGreaterThan(1);
    for (const start of starts) expect(Date.parse(start) + offset.weeks * WEEK_MS).toBe(startedAt.getTime());
  });

  it('leaves a game that kicks off after the moment where the feed stated it', () => {
    const committed = startsOf(nflPlayoffs(), laterGame);
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-10T21:30:00.000Z', offset, startedAt });
    expect(startsOf(played, laterGame)).toEqual(committed);
  });

  it('changes nothing in a set with no games: a golf tour\'s documents stay as committed', () => {
    const golf = readDocumentSet(join(SETS, 'golf-2026', 'pga'));
    const played = playedThrough(golf, { through: '2027-12-31T00:00:00.000Z', offset, startedAt });
    expect(played.documents.map(({ document }) => document)).toEqual(golf.documents.map(({ document }) => document));
  });

  it('refuses a moment that is not an instant', () => {
    expect(() => playedThrough(nflPlayoffs(), { through: 'kickoff', offset, startedAt })).toThrow('"kickoff" is not an instant');
  });
});
