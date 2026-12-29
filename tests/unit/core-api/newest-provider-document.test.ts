/**
 * The last loaded document of one of a sport league's syncs (#3282): the scope it is read under
 * for an event's kind and for a Season's kind, and the code each refusal answers with. The route
 * over Postgres is proved in provider-document-syncs.integration.ts.
 */
import { expect } from '@jest/globals';
import { ProviderCode, ProviderSyncKind, ProviderSyncStart } from '@poolmaster/shared/domain';
import { NewestProviderDocumentReader } from '../../../packages/core-api/src/modules/ingestion/newest-provider-document';
import { ProviderDocumentScopes, type ProviderDocumentQuery } from '../../../packages/core-api/src/modules/ingestion/provider-document-scope';
import { buildSportEvent, buildSportLeague } from '../../factories';
import { DOCUMENT_SEASON_ID, eventsDocumentWire, fieldDocumentWire } from '../../support/provider-documents';
import { seasonForSync } from '../../support/season-for-sync';
import { syncedBy } from '../../support/selected-mapping';

const LOADED_AT = new Date('2027-03-01T12:00:00.000Z');
const MAPPING = {
  id: 'mapping-tour', providerLeagueId: 'pl-tour', providerLeagueCode: 'tour', providerLeagueName: 'Harbor Tour',
  providerCode: ProviderCode.POOLMASTER, providerName: 'PoolMaster', providerRowId: 'provider-pm', providerIsEnabled: true, providerHasPlayerStats: false, providerLeagueListsPlayers: true, providerSyncStart: ProviderSyncStart.ON_LOAD, providerLeagueStatCorrectionHours: 72,
};
const LEAGUE = buildSportLeague({ id: 'league-tour', name: 'Harbor Tour', currentSeasonId: 'season-2026', syncProviders: syncedBy(MAPPING)});
const OWN_EVENT = buildSportEvent({
  id: 'event-open', sportLeagueId: LEAGUE.id, syncProviderCode: ProviderCode.POOLMASTER,
  providerMappings: [{ providerCode: ProviderCode.POOLMASTER, providerName: 'PoolMaster', externalId: 'open-2026' }],
});
const SEASONS = [
  seasonForSync(LEAGUE.id, 'season-2025', '2025'),
  seasonForSync(LEAGUE.id, 'season-2026', DOCUMENT_SEASON_ID),
  seasonForSync(LEAGUE.id, 'season-2027', null),
];

function stored(document: { shapeVersion: number }, shapeVersion = document.shapeVersion) {
  return { id: 'doc-1', shapeVersion, document, loadedAt: LOADED_AT };
}

function readerOver(overrides: { league?: unknown; event?: unknown; feedScope?: unknown; newest?: unknown } = {}) {
  const deps = {
    sportLeagues: { findSyncProvidersOf: jest.fn().mockResolvedValue(overrides.league === undefined ? LEAGUE : overrides.league) },
    seasons: { findSeasonForSync: jest.fn((at: { sportLeagueId: string; sportLeagueSeasonId: string }, _mappingId: string) => Promise.resolve(SEASONS.find((each) => each.sportLeagueId === at.sportLeagueId && each.id === at.sportLeagueSeasonId) ?? null)) },
    sportEvents: {
      findFeedReference: jest.fn().mockResolvedValue(overrides.event === undefined ? OWN_EVENT : overrides.event),
      findFeedScope: jest.fn().mockResolvedValue(overrides.feedScope === undefined ? null : overrides.feedScope),
    },
    documents: { findNewest: jest.fn().mockResolvedValue(overrides.newest === undefined ? null : overrides.newest) },
  };
  const scopes = new ProviderDocumentScopes({ ...deps, documents: { findLoadedScopes: jest.fn() } });
  return { deps, reader: new NewestProviderDocumentReader({ scopes, documents: deps.documents }) };
}

function asked(overrides: Partial<ProviderDocumentQuery> = {}): ProviderDocumentQuery {
  return { sportLeagueId: LEAGUE.id, kind: ProviderSyncKind.EVENTS, sportEventId: null, sportLeagueSeasonId: null, ...overrides };
}

describe('NewestProviderDocumentReader.read', () => {
  it('answers a Season kind\'s document as it was loaded, read under the provider\'s id for the league\'s current Season when no Season is asked for', async () => {
    const wire = eventsDocumentWire();
    const { deps, reader } = readerOver({ newest: stored(wire) });

    await expect(reader.read(asked())).resolves.toEqual(wire);

    expect(deps.seasons.findSeasonForSync).toHaveBeenCalledWith({ sportLeagueId: LEAGUE.id, sportLeagueSeasonId: 'season-2026' }, MAPPING.id);
    expect(deps.documents.findNewest).toHaveBeenCalledWith(['pl-tour'], { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: DOCUMENT_SEASON_ID });
  });

  it('reads the Season asked for under that Season\'s provider id', async () => {
    const { deps, reader } = readerOver({ newest: stored(eventsDocumentWire()) });

    await reader.read(asked({ sportLeagueSeasonId: 'season-2025' }));

    expect(deps.documents.findNewest).toHaveBeenCalledWith(['pl-tour'], { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: '2025' });
  });

  it('reads an event kind\'s document under the provider\'s own id for the event', async () => {
    const wire = fieldDocumentWire();
    const { deps, reader } = readerOver({ newest: stored(wire) });

    await expect(reader.read(asked({ kind: ProviderSyncKind.FIELD, sportEventId: OWN_EVENT.id }))).resolves.toEqual(wire);

    expect(deps.sportEvents.findFeedScope).toHaveBeenCalledWith(OWN_EVENT.id, ProviderCode.POOLMASTER, ProviderSyncKind.FIELD);
    expect(deps.documents.findNewest).toHaveBeenCalledWith(['pl-tour'], { syncKind: ProviderSyncKind.FIELD, eventReadId: 'open-2026' });
  });

  it('reads an event the provider has no id for under its Season\'s provider id, the id its syncs ask with', async () => {
    const slate = buildSportEvent({ id: 'event-week', sportLeagueId: LEAGUE.id, syncProviderCode: ProviderCode.POOLMASTER, providerMappings: [] });
    const { deps, reader } = readerOver({ event: slate, feedScope: { providerSeasonId: DOCUMENT_SEASON_ID }, newest: stored(fieldDocumentWire()) });

    await reader.read(asked({ kind: ProviderSyncKind.FIELD, sportEventId: slate.id }));

    expect(deps.documents.findNewest).toHaveBeenCalledWith(['pl-tour'], { syncKind: ProviderSyncKind.FIELD, eventReadId: DOCUMENT_SEASON_ID });
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND for a league that does not exist and 422 SPORT_LEAGUE_NOT_SYNCED for one that syncs from no provider', async () => {
    await expect(readerOver({ league: null }).reader.read(asked())).rejects.toMatchObject({ statusCode: 404, code: 'SPORT_LEAGUE_NOT_FOUND' });
    await expect(readerOver({ league: buildSportLeague() }).reader.read(asked())).rejects.toMatchObject({ statusCode: 422, code: 'SPORT_LEAGUE_NOT_SYNCED' });
  });

  it('answers 422 PROVIDER_DOCUMENT_EVENT_REQUIRED for an event\'s kind asked with no event, and reads nothing', async () => {
    const { deps, reader } = readerOver();

    await expect(reader.read(asked({ kind: ProviderSyncKind.SCORES }))).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_DOCUMENT_EVENT_REQUIRED' });

    expect(deps.documents.findNewest).not.toHaveBeenCalled();
  });

  it('answers 404 SPORT_EVENT_NOT_FOUND for an event that does not exist and for one of another league', async () => {
    const query = asked({ kind: ProviderSyncKind.FIELD, sportEventId: 'event-x' });

    await expect(readerOver({ event: null }).reader.read(query)).rejects.toMatchObject({ statusCode: 404, code: 'SPORT_EVENT_NOT_FOUND' });
    await expect(readerOver({ event: buildSportEvent({ sportLeagueId: 'another-league' }) }).reader.read(query))
      .rejects.toMatchObject({ statusCode: 404, code: 'SPORT_EVENT_NOT_FOUND' });
  });

  it('answers 404 SPORT_LEAGUE_SEASON_NOT_FOUND for a Season that is not the league\'s', async () => {
    await expect(readerOver().reader.read(asked({ sportLeagueSeasonId: 'season-elsewhere' })))
      .rejects.toMatchObject({ statusCode: 404, code: 'SPORT_LEAGUE_SEASON_NOT_FOUND' });
  });

  it('answers 404 PROVIDER_DOCUMENT_NOT_LOADED when nothing was loaded for the scope', async () => {
    await expect(readerOver().reader.read(asked())).rejects.toMatchObject({ statusCode: 404, code: 'PROVIDER_DOCUMENT_NOT_LOADED' });
  });

  it('answers 404 PROVIDER_DOCUMENT_NOT_LOADED without reading documents for a Season or an event its provider has no id for, and for an event no provider syncs', async () => {
    const season = readerOver();
    const slate = readerOver({ event: buildSportEvent({ sportLeagueId: LEAGUE.id, syncProviderCode: ProviderCode.POOLMASTER, providerMappings: [] }) });
    const unsynced = readerOver({ event: buildSportEvent({ sportLeagueId: LEAGUE.id, syncProviderCode: undefined, providerMappings: [] }) });
    const eventQuery = asked({ kind: ProviderSyncKind.FIELD, sportEventId: 'event-any' });

    await expect(season.reader.read(asked({ sportLeagueSeasonId: 'season-2027' }))).rejects.toMatchObject({ code: 'PROVIDER_DOCUMENT_NOT_LOADED' });
    await expect(slate.reader.read(eventQuery)).rejects.toMatchObject({ code: 'PROVIDER_DOCUMENT_NOT_LOADED' });
    await expect(unsynced.reader.read(eventQuery)).rejects.toMatchObject({ code: 'PROVIDER_DOCUMENT_NOT_LOADED' });

    expect(season.deps.documents.findNewest).not.toHaveBeenCalled();
    expect(slate.deps.documents.findNewest).not.toHaveBeenCalled();
    expect(unsynced.deps.documents.findNewest).not.toHaveBeenCalled();
  });

  it('answers 404 PROVIDER_DOCUMENT_NOT_LOADED for a league with no current Season when no Season is asked for', async () => {
    const { reader } = readerOver({ league: { ...LEAGUE, currentSeasonId: null } });

    await expect(reader.read(asked())).rejects.toMatchObject({ statusCode: 404, code: 'PROVIDER_DOCUMENT_NOT_LOADED' });
  });

  it('answers 422 PROVIDER_DOCUMENT_UNREADABLE for a document stored in another shape version, and passes on an error that is not about the document', async () => {
    const failing = readerOver();
    const boom = new Error('database down');
    failing.deps.documents.findNewest.mockRejectedValue(boom);

    await expect(readerOver({ newest: stored(eventsDocumentWire(), 0) }).reader.read(asked())).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_DOCUMENT_UNREADABLE' });
    await expect(failing.reader.read(asked())).rejects.toBe(boom);
  });
});
