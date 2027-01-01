/**
 * A sample document for one of a sport league's syncs (#3283), and the downloads a Syncs row
 * offers: the example of the kind with its header filled from the scope asked for, the refusals
 * where no sample can name a scope, and the last loaded document offered once one is loaded.
 */
import { expect } from '@jest/globals';
import { ProviderCode, ProviderDocumentDownload, ProviderSyncKind, ProviderSyncStart } from '@poolmaster/shared/domain';
import { ProviderDocumentSchema, providerDocumentExampleOf } from '@poolmaster/shared/dto';
import { ProviderDocumentScopes, type ProviderDocumentQuery } from '../../../packages/core-api/src/modules/ingestion/provider-document-scope';
import { SampleProviderDocumentReader } from '../../../packages/core-api/src/modules/ingestion/sample-provider-document';
import { buildSportEvent, buildSportLeague } from '../../factories';
import { seasonForSync } from '../../support/season-for-sync';
import { syncedBy } from '../../support/selected-mapping';

const MAPPING = {
  id: 'mapping-tour', providerLeagueId: 'pl-tour', providerLeagueCode: 'tour', providerLeagueName: 'Harbor Tour',
  providerCode: ProviderCode.POOLMASTER, providerName: 'PoolMaster', providerRowId: 'provider-pm', providerIsEnabled: true, providerHasPlayerStats: false, providerLeagueListsPlayers: true, providerSyncStart: ProviderSyncStart.ON_LOAD, providerLeagueStatCorrectionHours: 72, providerId: 'poolmaster',
};
const SCHEDULED = { ...MAPPING, id: 'mapping-feed', providerLeagueId: 'pl-feed', providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', providerSyncStart: ProviderSyncStart.SCHEDULED, providerId: 'balldontlie' };
const LEAGUE = buildSportLeague({ id: 'league-tour', name: 'Harbor Tour', currentSeasonId: 'season-2026', syncProviders: syncedBy(MAPPING) });
const EVENT = buildSportEvent({
  id: 'event-open', sportLeagueId: LEAGUE.id, syncProviderCode: ProviderCode.POOLMASTER,
  providerMappings: [{ providerCode: ProviderCode.POOLMASTER, providerName: 'PoolMaster', externalId: 'open-2026' }],
});
const SEASONS = [
  seasonForSync(LEAGUE.id, 'season-2026', 'tour-2026'),
  seasonForSync(LEAGUE.id, 'season-2027', null),
];

function scopesOver(overrides: { league?: unknown; event?: unknown; loaded?: unknown[] } = {}) {
  const deps = {
    sportLeagues: { findSyncProvidersOf: jest.fn().mockResolvedValue(overrides.league === undefined ? LEAGUE : overrides.league) },
    seasons: { findSeasonForSync: jest.fn((at: { sportLeagueId: string; sportLeagueSeasonId: string }, _mappingId: string) => Promise.resolve(SEASONS.find((each) => each.sportLeagueId === at.sportLeagueId && each.id === at.sportLeagueSeasonId) ?? null)) },
    sportEvents: { findFeedReference: jest.fn().mockResolvedValue(overrides.event === undefined ? EVENT : overrides.event), findFeedScope: jest.fn().mockResolvedValue(null) },
    documents: { findLoadedScopes: jest.fn().mockResolvedValue(overrides.loaded ?? []) },
  };
  return { deps, scopes: new ProviderDocumentScopes(deps) };
}

function asked(overrides: Partial<ProviderDocumentQuery> = {}): ProviderDocumentQuery {
  return { sportLeagueId: LEAGUE.id, kind: ProviderSyncKind.EVENTS, sportEventId: null, sportLeagueSeasonId: null, ...overrides };
}

describe('the example documents of the provider document schema', () => {
  it.each(Object.values(ProviderSyncKind))('give a %s example that validates as its kind, in its current shape, with values that read as examples', (kind) => {
    const example = providerDocumentExampleOf(kind);

    expect(ProviderDocumentSchema.parse(example).kind).toBe(kind);
    expect(JSON.stringify(example)).toMatch(/[Ee]xample/);
  });

  it('hands each caller its own copy, so editing one changes no other', () => {
    const first = providerDocumentExampleOf(ProviderSyncKind.ROSTER);
    first.players.length = 0;

    expect(providerDocumentExampleOf(ProviderSyncKind.ROSTER).players).not.toHaveLength(0);
  });
});

describe('SampleProviderDocumentReader.read', () => {
  const sampleOf = (query: ProviderDocumentQuery, overrides: Parameters<typeof scopesOver>[0] = {}) =>
    new SampleProviderDocumentReader({ scopes: scopesOver(overrides).scopes }).read(query);

  it.each([ProviderSyncKind.EVENTS, ProviderSyncKind.ROSTER])('answers the %s example with the header of the league\'s current Season at the kind\'s provider league', async (kind) => {
    const sample = await sampleOf(asked({ kind }));

    expect(sample).toEqual({ ...providerDocumentExampleOf(kind), providerCode: ProviderCode.POOLMASTER, providerLeagueCode: 'tour', providerSeasonId: 'tour-2026' });
    expect(ProviderDocumentSchema.safeParse(sample)).toMatchObject({ success: true });
  });

  it.each([ProviderSyncKind.FIELD, ProviderSyncKind.SCORES, ProviderSyncKind.BOX_SCORES])('answers the %s example with the header of the id the event is read by', async (kind) => {
    const sample = await sampleOf(asked({ kind, sportEventId: EVENT.id }));

    expect(sample).toEqual({ ...providerDocumentExampleOf(kind), providerCode: ProviderCode.POOLMASTER, providerLeagueCode: 'tour', eventReadId: 'open-2026' });
    expect(ProviderDocumentSchema.safeParse(sample)).toMatchObject({ success: true });
  });

  it('refuses 422 PROVIDER_TAKES_NO_DOCUMENTS where the kind\'s provider syncs on the schedule', async () => {
    const league = buildSportLeague({ id: LEAGUE.id, currentSeasonId: 'season-2026', syncProviders: syncedBy(SCHEDULED) });

    await expect(sampleOf(asked(), { league })).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_TAKES_NO_DOCUMENTS' });
  });

  it('refuses 409 PROVIDER_DOCUMENT_SCOPE_NOT_NAMED for a Season or an event the provider has no id for yet', async () => {
    const unnamed = buildSportEvent({ sportLeagueId: LEAGUE.id, syncProviderCode: ProviderCode.POOLMASTER, providerMappings: [] });

    await expect(sampleOf(asked({ sportLeagueSeasonId: 'season-2027' }))).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_DOCUMENT_SCOPE_NOT_NAMED' });
    await expect(sampleOf(asked({ kind: ProviderSyncKind.FIELD, sportEventId: unnamed.id }), { event: unnamed })).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_DOCUMENT_SCOPE_NOT_NAMED' });
  });

  it('refuses as the last loaded download does for a league, Season or event that is not there', async () => {
    await expect(sampleOf(asked(), { league: null })).rejects.toMatchObject({ statusCode: 404, code: 'SPORT_LEAGUE_NOT_FOUND' });
    await expect(sampleOf(asked({ kind: ProviderSyncKind.SCORES }))).rejects.toMatchObject({ statusCode: 422, code: 'PROVIDER_DOCUMENT_EVENT_REQUIRED' });
    await expect(sampleOf(asked({ sportLeagueSeasonId: 'season-elsewhere' }))).rejects.toMatchObject({ statusCode: 404, code: 'SPORT_LEAGUE_SEASON_NOT_FOUND' });
  });
});

describe('ProviderDocumentScopes.downloadsOf', () => {
  it('offers a sample where nothing is loaded for the row\'s scope, and the last loaded document once one is, in one read of what is loaded', async () => {
    const none = scopesOver();
    const loaded = scopesOver({ loaded: [{ providerLeagueId: 'pl-tour', scope: { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: 'tour-2026' } }] });
    const row = { sportLeagueId: LEAGUE.id, sportEventId: null, kinds: [ProviderSyncKind.EVENTS, ProviderSyncKind.ROSTER] };

    const before = await none.scopes.downloadsOf(row);
    const after = await loaded.scopes.downloadsOf(row);

    expect(Object.fromEntries(before)).toEqual({ EVENTS: [ProviderDocumentDownload.SAMPLE], ROSTER: [ProviderDocumentDownload.SAMPLE] });
    expect(Object.fromEntries(after)).toEqual({ EVENTS: [ProviderDocumentDownload.LAST_LOADED], ROSTER: [ProviderDocumentDownload.SAMPLE] });
    expect(loaded.deps.documents.findLoadedScopes).toHaveBeenCalledTimes(1);
    expect(loaded.deps.documents.findLoadedScopes).toHaveBeenCalledWith([
      { kind: ProviderSyncKind.EVENTS, providerLeagueId: 'pl-tour', scope: { syncKind: ProviderSyncKind.EVENTS, providerSeasonId: 'tour-2026' } },
      { kind: ProviderSyncKind.ROSTER, providerLeagueId: 'pl-tour', scope: { syncKind: ProviderSyncKind.ROSTER, providerSeasonId: 'tour-2026' } },
    ]);
  });

  it('offers an event\'s kinds under the id the event is read by', async () => {
    const { scopes } = scopesOver({ loaded: [{ providerLeagueId: 'pl-tour', scope: { syncKind: ProviderSyncKind.SCORES, eventReadId: 'open-2026' } }] });

    const downloads = await scopes.downloadsOf({ sportLeagueId: LEAGUE.id, sportEventId: EVENT.id, kinds: [ProviderSyncKind.FIELD, ProviderSyncKind.SCORES] });

    expect(Object.fromEntries(downloads)).toEqual({ FIELD: [ProviderDocumentDownload.SAMPLE], SCORES: [ProviderDocumentDownload.LAST_LOADED] });
  });

  it('offers nothing for a kind read from a provider that syncs on the schedule, nor for a scope with no id at its provider', async () => {
    const scheduled = scopesOver({ league: buildSportLeague({ id: LEAGUE.id, currentSeasonId: 'season-2026', syncProviders: syncedBy(SCHEDULED) }) });
    const unnamed = scopesOver({ league: { ...LEAGUE, currentSeasonId: 'season-2027' } });
    const row = { sportLeagueId: LEAGUE.id, sportEventId: null, kinds: [ProviderSyncKind.EVENTS] };

    expect((await scheduled.scopes.downloadsOf(row)).size).toBe(0);
    expect((await unnamed.scopes.downloadsOf(row)).size).toBe(0);
    expect(scheduled.deps.seasons.findSeasonForSync).not.toHaveBeenCalled();
  });

  it('reads nothing for a row with no kind to offer', async () => {
    const { deps, scopes } = scopesOver();

    expect((await scopes.downloadsOf({ sportLeagueId: LEAGUE.id, sportEventId: null, kinds: [] })).size).toBe(0);
    expect(deps.sportLeagues.findSyncProvidersOf).not.toHaveBeenCalled();
    expect(deps.documents.findLoadedScopes).not.toHaveBeenCalled();
  });
});
