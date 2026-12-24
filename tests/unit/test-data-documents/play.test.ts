import { join } from 'node:path';
import { playedThrough } from '@poolmaster/test-data-documents/play';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';

const SETS = join(__dirname, '../../../packages/test-data-documents/sets');
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type DocumentSetRead = ReturnType<typeof readDocumentSet>;
const nflPlayoffs = () => readDocumentSet(join(SETS, 'american-football-2026-nfl-playoffs', 'nfl'));

/** Every start the set states for the game, in FIELD and SCORES documents alike. */
function startsOf(set: DocumentSetRead, gameId: string): string[] {
  return set.documents.flatMap(({ document }) => {
    // A match's first game starts at the match's start; a series states each later game's own.
    if (document.kind === 'FIELD') {
      return (document.event.games ?? []).flatMap((match) => match.games.filter((game) => game.providerGameId === gameId).flatMap((game) => {
        const start = game.startsAt ?? (game.gameNumber === 1 ? match.scheduledAt : undefined);
        return start ? [start.at] : [];
      }));
    }
    if (document.kind === 'SCORES' && document.scores.category === 'GAME') return document.scores.games.filter((game) => game.providerGameId === gameId).flatMap((game) => (game.scheduledAt ? [game.scheduledAt] : []));
    return [];
  });
}

describe('playedThrough restates a game\'s start as just past', () => {
  const firstGame = 'nfl-playoffs-2025-season-r1-m6-g1'; // kicks off 2026-01-10T21:30Z, the set's first
  const laterGame = 'nfl-playoffs-2025-season-r2-m1-g1';
  const startedAt = new Date('2027-01-01T12:00:00.000Z');
  const loadedAt = new Date('2027-01-01T11:00:00.000Z');
  const offset = { weeks: 51 };

  it('never restates a start earlier than the load it follows, which can have set the game\'s teams: an earlier start is taken as the load\'s end (#3734)', () => {
    const afterIt = new Date(startedAt.getTime() + 30_000);
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-10T21:30:00.000Z', offset, startedAt, loadedAt: afterIt });
    for (const start of startsOf(played, firstGame)) expect(Date.parse(start) + offset.weeks * WEEK_MS).toBe(afterIt.getTime());
  });

  it('moves every start of a game that kicks off by the moment, in its FIELD and SCORES documents, to the instant the offset lands at the start', () => {
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-10T21:30:00.000Z', offset, startedAt, loadedAt });
    const starts = startsOf(played, firstGame);
    expect(starts.length).toBeGreaterThan(1);
    for (const start of starts) expect(Date.parse(start) + offset.weeks * WEEK_MS).toBe(startedAt.getTime());
  });

  it('leaves a game that kicks off after the moment where the feed stated it', () => {
    const committed = startsOf(nflPlayoffs(), laterGame);
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-10T21:30:00.000Z', offset, startedAt, loadedAt });
    expect(startsOf(played, laterGame)).toEqual(committed);
  });

  it('moves the starts of a series\' games that start by the moment, Game 1 and the later games alike, in FIELD and SCORES documents, and leaves a later game of the series where the feed stated it', () => {
    const nbaPlayoffs = readDocumentSet(join(SETS, 'basketball-2026-nba-playoffs', 'nba'));
    const through = '2026-04-25T19:30:00.000Z'; // the first series' Game 3; its Game 4 is 2026-04-28
    const played = playedThrough(nbaPlayoffs, { through, offset, startedAt, loadedAt });
    const restated = new Date(startedAt.getTime() - offset.weeks * WEEK_MS).toISOString();
    const fieldStartsOf = (set: DocumentSetRead, gameId: string) => startsOf({ ...set, documents: set.documents.filter(({ document }) => document.kind === 'FIELD') }, gameId);
    for (const gameId of ['nba-playoffs-2026-r1-m1-g1', 'nba-playoffs-2026-r1-m1-g3']) {
      expect(fieldStartsOf(played, gameId).length).toBeGreaterThan(0);
      expect(startsOf(played, gameId).length).toBeGreaterThan(fieldStartsOf(played, gameId).length);
      expect(new Set(startsOf(played, gameId))).toEqual(new Set([restated]));
    }
    const later = 'nba-playoffs-2026-r1-m1-g4';
    expect(fieldStartsOf(nbaPlayoffs, later).length).toBeGreaterThan(0);
    expect(startsOf(played, later)).toEqual(startsOf(nbaPlayoffs, later));
  });

  it('moves the start of a tournament that starts by the moment, its contests\' lock, in the EVENTS and FIELD documents, and leaves the next tournament\'s start alone', () => {
    const golf = readDocumentSet(join(SETS, 'golf-2026', 'pga'));
    const slotStartsOf = (set: typeof golf, eventId: string) => set.documents.flatMap(({ document }) => {
      if (document.kind === 'EVENTS') return document.events.filter((event) => event.externalId === eventId).flatMap((event) => event.providerSlots.map((slot) => slot.startsAt));
      if (document.kind === 'FIELD' && document.eventReadId === eventId) return document.event.providerSlots.map((slot) => slot.startsAt);
      return [];
    });
    const first = 'pga-tour-2026-biltmore-championship-asheville'; // starts 2026-09-17, the set's first
    const next = 'pga-tour-2026-bank-of-utah-championship';
    const played = playedThrough(golf, { through: '2026-09-18T00:00:00.000Z', offset, startedAt, loadedAt });
    const restated = new Date(startedAt.getTime() - offset.weeks * WEEK_MS).toISOString();
    expect(slotStartsOf(golf, first).length).toBeGreaterThan(0);
    expect(new Set(slotStartsOf(played, first))).toEqual(new Set([restated]));
    expect(slotStartsOf(played, next)).toEqual(slotStartsOf(golf, next));
  });

  it('states a restated start to the time, as a feed reports a start that has happened, though the committed start was the day alone (#3290)', () => {
    const golf = readDocumentSet(join(SETS, 'golf-2026', 'pga'));
    const first = 'pga-tour-2026-biltmore-championship-asheville'; // stated 2026-09-17, the day alone
    const precisionsOf = (set: typeof golf) => set.documents.flatMap(({ document }) => {
      if (document.kind === 'EVENTS') return document.events.filter((event) => event.externalId === first).flatMap((event) => event.providerSlots.map((slot) => slot.startsAtPrecision));
      if (document.kind === 'FIELD' && document.eventReadId === first) return document.event.providerSlots.map((slot) => slot.startsAtPrecision);
      return [];
    });
    expect(precisionsOf(golf)).toContain('DATE');
    const played = playedThrough(golf, { through: '2026-09-18T00:00:00.000Z', offset, startedAt, loadedAt });
    expect(new Set(precisionsOf(played))).toEqual(new Set(['DATE_TIME']));
  });

  it('moves the start of a race session reported by the moment, in its SCORES document, and leaves a later race\'s session alone', () => {
    const f1 = readDocumentSet(join(SETS, 'auto-racing-2026', 'f1'));
    const sessionStartsOf = (set: typeof f1, eventId: string) => set.documents.flatMap(({ document }) => (
      document.kind === 'SCORES' && document.scores.category === 'RACE' && document.eventReadId === eventId ? document.scores.sessions.map((session) => session.startsAt) : []
    ));
    const first = 'barcelona-catalunya-grand-prix'; // raced 2026-06-14, the set's first
    const next = 'austrian-grand-prix';
    const played = playedThrough(f1, { through: '2026-06-15T00:00:00.000Z', offset, startedAt, loadedAt });
    const restated = new Date(startedAt.getTime() - offset.weeks * WEEK_MS).toISOString();
    expect(sessionStartsOf(f1, first).length).toBeGreaterThan(0);
    expect(new Set(sessionStartsOf(played, first))).toEqual(new Set([restated]));
    expect(sessionStartsOf(played, next)).toEqual(sessionStartsOf(f1, next));
  });

  it('moves a round\'s end with its start once the round has ended by the moment, in the EVENTS and FIELD documents, so the round ends where its restated games do', () => {
    // The Wild Card round ends with its last game's kickoff, 2026-01-13T01:15Z: once that has passed,
    // every game of the round starts at the restated instant, and the round's own span is that instant.
    const wildCardOf = (set: DocumentSetRead) => set.documents.flatMap(({ document }) => {
      const slots = document.kind === 'EVENTS' ? document.events.flatMap((event) => event.providerSlots) : document.kind === 'FIELD' ? document.event.providerSlots : [];
      return slots.filter((slot) => slot.place?.matchType === 'PROVIDER_CODE' && slot.place.code === 'ROUND_OF_16').map((slot) => ({ startsAt: slot.startsAt, endsAt: slot.endsAt, endsAtPrecision: slot.endsAtPrecision }));
    });
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-13T01:15:00.000Z', offset, startedAt, loadedAt });
    const restated = new Date(startedAt.getTime() - offset.weeks * WEEK_MS).toISOString();
    expect(wildCardOf(played).length).toBeGreaterThan(1);
    expect(new Set(wildCardOf(played).map((slot) => JSON.stringify(slot)))).toEqual(new Set([JSON.stringify({ startsAt: restated, endsAt: restated, endsAtPrecision: 'DATE_TIME' })]));
  });

  it('keeps a round\'s end where the feed stated it while the round is still being played at the moment', () => {
    const endsOf = (set: DocumentSetRead) => set.documents.flatMap(({ document }) => (document.kind === 'EVENTS' ? document.events.flatMap((event) => event.providerSlots) : [])
      .filter((slot) => slot.place?.matchType === 'PROVIDER_CODE' && slot.place.code === 'ROUND_OF_16').map((slot) => slot.endsAt));
    const played = playedThrough(nflPlayoffs(), { through: '2026-01-11T21:30:00.000Z', offset, startedAt, loadedAt });
    expect(endsOf(played)).toEqual(endsOf(nflPlayoffs()));
  });

  it('refuses a moment that is not an instant', () => {
    expect(() => playedThrough(nflPlayoffs(), { through: 'kickoff', offset, startedAt, loadedAt })).toThrow('"kickoff" is not an instant');
  });
});
