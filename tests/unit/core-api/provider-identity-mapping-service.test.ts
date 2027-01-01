import type { LeagueMappingDefinitions, GameProviderIdRow, ParticipantProviderIdRow, ProviderDefinitionMappingRepository, SeasonProviderIdRow, SportEventProviderIdRow } from '@poolmaster/shared/db';
import { ParticipantType, ProviderSyncFindingKind, SlotProviderMatchType, type ProviderRowRef, type ProviderSettings } from '@poolmaster/shared/domain';
import { ProviderIdentityMappingService } from '../../../packages/core-api/src/modules/ingestion/provider-identity-mapping-service';
import { balldontlieTestProvider, poolmasterTestProvider } from '../../support/balldontlie-provider-rows';
import { fakeLogger } from '../../support/fake-logger';
import { syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

const LEAGUE_ID = 'league-1';
const MAPPING_ID = 'mapping-1';
const KEYED = poolmasterTestProvider();
const LICENSED = balldontlieTestProvider();
const KEYED_ROW: ProviderRowRef = { id: KEYED.id, code: KEYED.code };

function mappingAt(provider: ProviderSettings, id = MAPPING_ID) {
  return { id, providerLeagueId: `provider-league-of-${id}`, provider: { id: provider.id, code: provider.code, name: provider.name, namesOurKeys: provider.namesOurKeys } };
}

function definitions(overrides: Partial<LeagueMappingDefinitions> = {}): LeagueMappingDefinitions {
  return {
    sportLeagueId: LEAGUE_ID,
    sportLeagueName: 'The Tour',
    syncMappings: [mappingAt(KEYED)],
    seasonIds: ['season-a'],
    slots: [{ id: 'slot-a', key: 'major-one' }, { id: 'slot-b', key: 'major-two' }],
    positions: [{ id: 'position-a', code: 'G' }],
    conferences: [{ id: 'conference-a', code: 'EAST' }],
    divisions: [{ id: 'division-a', conferenceId: 'conference-a', code: 'NORTH' }],
    seedGroups: [{ id: 'group-a', sportLeagueCompetitionId: 'competition-a', code: 'A' }],
    ...overrides,
  };
}

/** Each owner's mapping rows in memory: a row is missing until its value was written once. */
function setup({ league = () => definitions() }: { league?: () => LeagueMappingDefinitions | null } = {}) {
  const held = new Set<string>();
  const addOnce = (kind: string, values: readonly string[]) => {
    const missing = values.map((value) => `${kind}:${value}`).filter((key) => !held.has(key));
    for (const key of missing) held.add(key);
    return missing.length;
  };
  const addMissing = jest.fn<ReturnType<ProviderDefinitionMappingRepository['addMissing']>, Parameters<ProviderDefinitionMappingRepository['addMissing']>>((_sportLeagueId, _mappingIds, rows) => Promise.resolve({
    slots: addOnce('slot', rows.slots.map((row) => row.slotDefinitionId)),
    positions: addOnce('position', rows.positions.map((row) => row.providerCode)),
    conferences: addOnce('conference', rows.conferences.map((row) => row.providerCode)),
    divisions: addOnce('division', rows.divisions.map((row) => row.providerCode)),
    seedGroups: addOnce('seedGroup', rows.seedGroups.map((row) => row.seedGroupId)),
  }));
  const addEventIds = jest.fn((rows: readonly SportEventProviderIdRow[]) => Promise.resolve(addOnce('event', rows.map((row) => `${row.sportEventId}@${row.providerId}`))));
  const addParticipantIds = jest.fn((_sportLeagueId: string, rows: readonly ParticipantProviderIdRow[]) => Promise.resolve(addOnce('participant', rows.map((row) => `${row.participantId}@${row.providerId}`))));
  const addGameIds = jest.fn((_sportLeagueId: string, rows: readonly GameProviderIdRow[]) => Promise.resolve(addOnce('game', rows.map((row) => `${row.sportEventRoundMatchGameId}@${row.sportLeagueProviderMappingId}`))));
  const addSeasonIds = jest.fn((_sportLeagueId: string, rows: readonly SeasonProviderIdRow[]) => Promise.resolve(addOnce('season', rows.map((row) => `${row.sportLeagueSeasonId}@${row.sportLeagueProviderMappingId}`))));
  const resolveValuesOfProviders = jest.fn((_providers: readonly ProviderRowRef[], input: { kind: ProviderSyncFindingKind; sportLeagueId: string; providerValues: readonly string[] }) => Promise.resolve(input.providerValues.length));
  const resolveCompetitionValuesOfProviders = jest.fn((_providers: readonly ProviderRowRef[], input: { kind: ProviderSyncFindingKind; sportLeagueId: string; competitionValues: readonly { sportLeagueCompetitionId: string; providerValue: string }[] }) => Promise.resolve(input.competitionValues.length));
  const logger = fakeLogger();
  const service = new ProviderIdentityMappingService({
    kindDefinitions: syncFindingKindDefinitions,
    mappings: { addMissing },
    sportLeagues: { findMappingDefinitions: () => Promise.resolve(league()) },
    seasons: { addMissingProviderIds: addSeasonIds },
    sportEvents: { findIdsNamedByEventsProvider: () => Promise.resolve(['event-a']), addMissingProviderIds: addEventIds },
    games: { findIdsOfSportLeague: () => Promise.resolve(['game-a']), addMissingProviderIds: addGameIds },
    // One player the licensed provider fed, and one a document of the provider naming our keys made, which holds an id there.
    participants: {
      findWithoutIdAtProviders: (_sportLeagueId, providerIds) => Promise.resolve([
        { participantId: 'player-a', participantType: ParticipantType.INDIVIDUAL, providerId: KEYED.id },
        { participantId: 'player-b', participantType: ParticipantType.INDIVIDUAL, providerId: LICENSED.id },
      ].filter((row) => providerIds.includes(row.providerId))),
      addMissingProviderIds: addParticipantIds,
    },
    findings: { resolveValuesOfProviders, resolveCompetitionValuesOfProviders },
    logger,
  });
  return { service, addMissing, addEventIds, addParticipantIds, addGameIds, addSeasonIds, resolveValuesOfProviders, resolveCompetitionValuesOfProviders, logger };
}

describe('ProviderIdentityMappingService (#3282)', () => {
  it('writes one row per definition of each of the five kinds, one per event, one per participant holding no id there yet, one per Game and one per Season, at the mapping the league syncs from, each valued with the definition\'s own key or code or the event\'s, participant\'s, Game\'s or Season\'s own id', async () => {
    const { service, addMissing, addEventIds, addParticipantIds, addGameIds, addSeasonIds } = setup();

    const added = await service.apply(LEAGUE_ID);

    expect(added).toEqual({ slots: 2, positions: 1, conferences: 1, divisions: 1, seedGroups: 1, events: 1, participants: 1, games: 1, seasons: 1 });
    expect(addMissing).toHaveBeenCalledWith(LEAGUE_ID, [MAPPING_ID], {
      slots: [
        { slotDefinitionId: 'slot-a', place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: 'major-one' } },
        { slotDefinitionId: 'slot-b', place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: 'major-two' } },
      ],
      positions: [{ positionId: 'position-a', providerCode: 'G' }],
      conferences: [{ conferenceId: 'conference-a', providerCode: 'EAST' }],
      divisions: [{ conferenceId: 'conference-a', divisionId: 'division-a', providerCode: 'NORTH' }],
      seedGroups: [{ sportLeagueCompetitionId: 'competition-a', seedGroupId: 'group-a', providerValue: 'A' }],
    });
    expect(addEventIds.mock.calls).toEqual([[[{ sportEventId: 'event-a', providerId: KEYED.id, sportLeagueProviderMappingId: MAPPING_ID, externalId: 'event-a' }]]]);
    expect(addParticipantIds.mock.calls).toEqual([[LEAGUE_ID, [{ participantId: 'player-a', participantType: ParticipantType.INDIVIDUAL, providerId: KEYED.id, externalId: 'player-a' }]]]);
    expect(addGameIds.mock.calls).toEqual([[LEAGUE_ID, [{ sportEventRoundMatchGameId: 'game-a', sportLeagueProviderMappingId: MAPPING_ID, externalId: 'game-a' }]]]);
    expect(addSeasonIds.mock.calls).toEqual([[LEAGUE_ID, [{ sportLeagueSeasonId: 'season-a', sportLeagueProviderMappingId: MAPPING_ID, providerSeasonId: 'season-a' }]]]);
  });

  it('writes the same rows at the one mapping a provider switch\'s re-map names, though no sync reads it yet, and answers zeros for a league no longer there', async () => {
    const target = { sportLeagueProviderMappingId: 'mapping-to', providerRowId: KEYED.id, providerCode: KEYED.code };
    const { service, addMissing, addSeasonIds } = setup({ league: () => definitions({ syncMappings: [mappingAt(LICENSED)] }) });

    const added = await service.applyAt(LEAGUE_ID, target);

    expect(added).toEqual({ slots: 2, positions: 1, conferences: 1, divisions: 1, seedGroups: 1, events: 1, participants: 1, games: 1, seasons: 1 });
    expect(addMissing).toHaveBeenCalledWith(LEAGUE_ID, ['mapping-to'], expect.anything());
    expect(addSeasonIds).toHaveBeenCalledWith(LEAGUE_ID, [{ sportLeagueSeasonId: 'season-a', sportLeagueProviderMappingId: 'mapping-to', providerSeasonId: 'season-a' }]);
    const gone = setup({ league: () => null });
    expect(await gone.service.applyAt(LEAGUE_ID, target)).toEqual({ slots: 0, positions: 0, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 });
    expect(gone.addMissing).not.toHaveBeenCalled();
  });

  it('[run-twice] adds nothing the second time, and only the definition added since when run again later', async () => {
    let league = definitions();
    const { service } = setup({ league: () => league });
    await service.apply(LEAGUE_ID);

    expect(await service.apply(LEAGUE_ID)).toEqual({ slots: 0, positions: 0, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 });
    league = definitions({ slots: [...league.slots, { id: 'slot-c', key: 'major-three' }] });

    expect(await service.apply(LEAGUE_ID)).toEqual({ slots: 1, positions: 0, conferences: 0, divisions: 0, seedGroups: 0, events: 0, participants: 0, games: 0, seasons: 0 });
  });

  it('resolves the open unmapped-value findings of the values it mapped, under the provider\'s row and the league, for slot values, conferences, divisions and position codes, and a seed group\'s only within the competition whose group it mapped', async () => {
    const { service, resolveValuesOfProviders, resolveCompetitionValuesOfProviders } = setup({
      league: () => definitions({ seedGroups: [{ id: 'group-a', sportLeagueCompetitionId: 'competition-a', code: 'A' }, { id: 'group-b', sportLeagueCompetitionId: 'competition-b', code: 'B' }] }),
    });

    await service.apply(LEAGUE_ID);

    expect(resolveValuesOfProviders.mock.calls).toEqual([
      [[KEYED_ROW], { kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, sportLeagueId: LEAGUE_ID, providerValues: ['major-one', 'major-two'] }],
      [[KEYED_ROW], { kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED, sportLeagueId: LEAGUE_ID, providerValues: ['EAST'] }],
      [[KEYED_ROW], { kind: ProviderSyncFindingKind.DIVISION_UNMAPPED, sportLeagueId: LEAGUE_ID, providerValues: ['NORTH'] }],
      [[KEYED_ROW], { kind: ProviderSyncFindingKind.POSITION_UNMAPPED, sportLeagueId: LEAGUE_ID, providerValues: ['G'] }],
    ]);
    expect(resolveCompetitionValuesOfProviders.mock.calls).toEqual([
      [[KEYED_ROW], {
        kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
        sportLeagueId: LEAGUE_ID,
        competitionValues: [{ sportLeagueCompetitionId: 'competition-a', providerValue: 'A' }, { sportLeagueCompetitionId: 'competition-b', providerValue: 'B' }],
      }],
    ]);
  });

  it('asks for no finding of a kind the league has no definition of, and logs what it added and resolved', async () => {
    const { service, resolveValuesOfProviders, resolveCompetitionValuesOfProviders, logger } = setup({ league: () => definitions({ positions: [], conferences: [], divisions: [], seedGroups: [] }) });

    await service.apply(LEAGUE_ID);

    expect(resolveValuesOfProviders.mock.calls.map(([, input]) => input.kind)).toEqual([ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED]);
    expect(resolveCompetitionValuesOfProviders).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ingestion.identityMappings.applied', sportLeagueId: LEAGUE_ID, sportLeagueProviderMappingIds: [MAPPING_ID], findingsResolved: 2 }),
      expect.any(String),
    );
  });

  it('writes at the provider naming our keys that a sync other than events reads, and not at the licensed events provider, so its documents can name the league\'s events (#3288)', async () => {
    const { service, addMissing, resolveValuesOfProviders } = setup({ league: () => definitions({ syncMappings: [mappingAt(LICENSED, 'mapping-events'), mappingAt(KEYED, 'mapping-scores')] }) });

    expect(await service.apply(LEAGUE_ID)).toEqual({ slots: 2, positions: 1, conferences: 1, divisions: 1, seedGroups: 1, events: 1, participants: 1, games: 1, seasons: 1 });
    expect(addMissing.mock.calls.map(([, mappingIds]) => mappingIds)).toEqual([['mapping-scores']]);
    expect(new Set(resolveValuesOfProviders.mock.calls.map(([providers]) => providers))).toEqual(new Set([[KEYED_ROW]]));
  });

  it('refuses with 422 PROVIDER_NAMES_ITS_OWN_VALUES a league none of whose syncs reads a provider naming our keys, naming the league and provider, and writes nothing', async () => {
    const { service, addMissing, resolveValuesOfProviders } = setup({ league: () => definitions({ syncMappings: [mappingAt(LICENSED)] }) });

    const refusal = service.apply(LEAGUE_ID);

    await expect(refusal).rejects.toMatchObject({ code: 'PROVIDER_NAMES_ITS_OWN_VALUES', statusCode: 422 });
    await expect(refusal).rejects.toThrow('The Tour syncs from BALLDONTLIE');
    expect(addMissing).not.toHaveBeenCalled();
    expect(resolveValuesOfProviders).not.toHaveBeenCalled();
  });

  it('refuses with 422 SPORT_LEAGUE_NOT_SYNCED a league that syncs from no provider, and writes nothing', async () => {
    const { service, addMissing } = setup({ league: () => definitions({ syncMappings: [] }) });

    const refusal = service.apply(LEAGUE_ID);

    await expect(refusal).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
    await expect(refusal).rejects.toThrow('The Tour syncs from no provider');
    expect(addMissing).not.toHaveBeenCalled();
  });

  it('answers 404 SPORT_LEAGUE_NOT_FOUND for a league that does not exist', async () => {
    const { service } = setup({ league: () => null });

    await expect(service.apply(LEAGUE_ID)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});
