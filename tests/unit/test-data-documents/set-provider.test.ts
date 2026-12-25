import { documentSetOf, SetProvider } from '@poolmaster/test-data-documents/document-set';
import { readCommittedSet } from '@poolmaster/test-data-documents/read-set';

// A set's documents all name one push provider (`DocumentSet.provider`): the test data provider,
// whose sets the sender moves and puts on test slots, or the PoolMaster provider, whose real
// events as played load with their own dates on the Season's real slots.

const manifest = (files: readonly string[]) => ({
  provenance: 'Made up for a test.',
  sportLeagueUrlSegment: 'example-league',
  providerLeague: { code: 'example-league', name: 'Example', quietAfterMinutes: 60, typicalGameMinutes: 120, statCorrectionHours: 1 },
  documents: files.map((file) => ({ file })),
});
const events = (providerCode: string) => ({
  kind: 'EVENTS',
  shapeVersion: 4,
  providerCode,
  providerLeagueCode: 'example-league',
  providerSeasonId: 'example-season',
  events: [],
});

describe('the provider of a document set', () => {
  it('is the PoolMaster provider for the committed real College Football Playoff set, and the test data provider for last season\'s', () => {
    expect([readCommittedSet('american-football-2026-cfp/ncaamf').provider, readCommittedSet('american-football-2025-cfp/ncaamf').provider]).toEqual([SetProvider.POOLMASTER, SetProvider.TEST_DATA]);
  });

  it('refuses a set whose documents name two providers, naming both', () => {
    expect(() => documentSetOf(manifest(['1.json', '2.json']), new Map([['1.json', events('TEST_DATA')], ['2.json', events('POOLMASTER')]]))).toThrow('A set\'s documents name one provider; these name TEST_DATA and POOLMASTER');
  });

  it('refuses a set naming a provider whose data comes from its own feed rather than loaded documents', () => {
    expect(() => documentSetOf(manifest(['1.json']), new Map([['1.json', events('BALLDONTLIE')]]))).toThrow('A set\'s documents name the test data provider or the PoolMaster provider, not BALLDONTLIE');
  });
});
