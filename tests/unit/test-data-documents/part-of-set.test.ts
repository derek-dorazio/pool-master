import { join } from 'node:path';
import { oneEventOfSet, setForLeague } from '@poolmaster/test-data-documents/part-of-set';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';

const NFL_WEEKS = readDocumentSet(join(__dirname, '../../../packages/test-data-documents/sets/american-football-2025-nfl-weeks/nfl'));

describe('one event of a document set', () => {
  it('keeps the event alone in the EVENTS document, and only that event\'s field and scores documents', () => {
    const week = oneEventOfSet(NFL_WEEKS, 'nfl-2025-week-2');
    const [events, ...rest] = week.documents.map(({ document }) => document);
    expect(events.kind === 'EVENTS' ? events.events.map((event) => event.externalId) : null).toEqual(['nfl-2025-week-2']);
    expect(rest.length).toBeGreaterThan(1);
    expect([...new Set(rest.map((document) => ('eventReadId' in document ? document.eventReadId : null)))]).toEqual(['nfl-2025-week-2']);
    expect(week.manifest.documents.map(({ file }) => file)).toEqual(week.documents.map(({ file }) => file));
  });

  it('leaves each kept document as the set states it', () => {
    const week = oneEventOfSet(NFL_WEEKS, 'nfl-2025-week-2');
    const stated = new Map(NFL_WEEKS.documents.map((each) => [each.file, each]));
    expect(week.documents.filter(({ document }) => document.kind !== 'EVENTS').every((each) => JSON.stringify(each) === JSON.stringify(stated.get(each.file)))).toBe(true);
  });

  it('refuses an event the set does not state', () => {
    expect(() => oneEventOfSet(NFL_WEEKS, 'nfl-2025-week-99')).toThrow('The set states no event "nfl-2025-week-99"');
  });
});

describe('a document set addressed to another league', () => {
  it('names the other league and provider league in the manifest and in every document, and changes nothing else', () => {
    const moved = setForLeague(NFL_WEEKS, { sportLeagueUrlSegment: 'a-copy', providerLeagueCode: 'test-copy' });
    expect([moved.manifest.sportLeagueUrlSegment, moved.manifest.providerLeague.code]).toEqual(['a-copy', 'test-copy']);
    expect([...new Set(moved.documents.map(({ document }) => document.providerLeagueCode))]).toEqual(['test-copy']);
    const back = moved.documents.map((each) => ({ ...each, document: { ...each.document, providerLeagueCode: 'test-nfl' } }));
    expect(JSON.stringify(back)).toBe(JSON.stringify(NFL_WEEKS.documents));
    expect(moved.seats).toEqual(NFL_WEEKS.seats);
  });
});
