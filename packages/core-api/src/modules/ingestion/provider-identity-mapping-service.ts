/**
 * The identity mapping action (#3282): for a league that syncs from a provider naming our own keys
 * (`Provider.namesOurKeys`), writes the provider mapping row of each of the league's slot
 * definitions, positions, conferences, divisions and seed groups, whose provider value is the
 * definition's own key or code. A licensed feed's rows carry the feed's values and are set another
 * way; this is the mapping tables' first caller, and supplies only the values.
 *
 * Calling it again adds only what is missing, so a definition added to the league later is mapped
 * by running it again, from the unmapped-value finding it raised.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderDefinitionMappingCounts, ProviderDefinitionMappingRepository } from '@poolmaster/shared/db';
import { IDENTITY_MAPPED_VALUE_KINDS, ProviderSyncFindingKind, providerSourceIdOf, SlotProviderMatchType, type IdentityMappedValueKind } from '@poolmaster/shared/domain';
import type { ProviderSyncFindingService } from './findings/provider-sync-finding-service';

type ProviderIdentityMappingErrorCode = 'SPORT_LEAGUE_NOT_FOUND' | 'SPORT_LEAGUE_NOT_SYNCED' | 'PROVIDER_NAMES_ITS_OWN_VALUES';

const STATUS_BY_CODE: Record<ProviderIdentityMappingErrorCode, number> = {
  SPORT_LEAGUE_NOT_FOUND: 404,
  SPORT_LEAGUE_NOT_SYNCED: 422,
  PROVIDER_NAMES_ITS_OWN_VALUES: 422,
};

class ProviderIdentityMappingError extends Error {
  readonly statusCode: number;

  constructor(message: string, readonly code: ProviderIdentityMappingErrorCode) {
    super(message);
    this.name = 'ProviderIdentityMappingError';
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export interface ProviderIdentityMappingServiceDeps {
  mappings: ProviderDefinitionMappingRepository;
  findings: Pick<ProviderSyncFindingService, 'resolveValuesOfSource' | 'resolveCompetitionValuesOfSource'>;
  logger?: FastifyBaseLogger;
}

export class ProviderIdentityMappingService {
  constructor(private readonly deps: ProviderIdentityMappingServiceDeps) {}

  /**
   * Writes the league's missing identity mapping rows at the provider mapping it syncs from, and
   * resolves the open unmapped-value findings about the values now mapped, in the caller's unit of
   * work. Answers how many rows of each kind it added; a second call answers zeros.
   *
   * 404 SPORT_LEAGUE_NOT_FOUND; 422 SPORT_LEAGUE_NOT_SYNCED for a league that syncs from no
   * provider; 422 PROVIDER_NAMES_ITS_OWN_VALUES for a league syncing from a provider that does not
   * name our keys, whose values are its own. A refusal writes nothing.
   */
  async apply(sportLeagueId: string): Promise<ProviderDefinitionMappingCounts> {
    const league = await this.deps.mappings.findDefinitions(sportLeagueId);
    if (league === null) throw new ProviderIdentityMappingError(`Sport league ${sportLeagueId} was not found.`, 'SPORT_LEAGUE_NOT_FOUND');
    const mapping = league.selectedProviderMapping;
    if (mapping === null) {
      throw new ProviderIdentityMappingError(`${league.sportLeagueName} syncs from no provider, so there is nothing to map its definitions to.`, 'SPORT_LEAGUE_NOT_SYNCED');
    }
    // The provider is read with the league, so a provider another task made seconds ago is judged as its row reads.
    const { provider } = mapping;
    if (!provider.namesOurKeys) {
      throw new ProviderIdentityMappingError(
        `${league.sportLeagueName} syncs from ${provider.name} whose slot, position, conference, division and seed group values are its own, so they cannot be written from the league's definitions.`,
        'PROVIDER_NAMES_ITS_OWN_VALUES',
      );
    }
    const added = await this.deps.mappings.addMissing({ sportLeagueId, sportLeagueProviderMappingId: mapping.id }, {
      slots: league.slots.map((slot) => ({ slotDefinitionId: slot.id, place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: slot.key } })),
      positions: league.positions.map((position) => ({ positionId: position.id, providerCode: position.code })),
      conferences: league.conferences.map((conference) => ({ conferenceId: conference.id, providerCode: conference.code })),
      divisions: league.divisions.map((division) => ({ conferenceId: division.conferenceId, divisionId: division.id, providerCode: division.code })),
      seedGroups: league.seedGroups.map((group) => ({ sportLeagueCompetitionId: group.sportLeagueCompetitionId, seedGroupId: group.id, providerValue: group.code })),
    });
    // The values the provider can now be read with: a finding about one of them has its row. A
    // SEED_GROUP_UNMAPPED finding names its competition (#3398), and resolves only where that
    // competition has a group with that code, which now has its own row.
    const source = providerSourceIdOf(provider.code);
    const mapped: Record<Exclude<IdentityMappedValueKind, typeof ProviderSyncFindingKind.SEED_GROUP_UNMAPPED>, readonly string[]> = {
      [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED]: league.slots.map((slot) => slot.key),
      [ProviderSyncFindingKind.CONFERENCE_UNMAPPED]: league.conferences.map((conference) => conference.code),
      [ProviderSyncFindingKind.DIVISION_UNMAPPED]: league.divisions.map((division) => division.code),
    };
    let resolved = 0;
    for (const kind of IDENTITY_MAPPED_VALUE_KINDS) {
      if (kind === ProviderSyncFindingKind.SEED_GROUP_UNMAPPED) {
        const competitionValues = league.seedGroups.map((group) => ({ sportLeagueCompetitionId: group.sportLeagueCompetitionId, providerValue: group.code }));
        if (competitionValues.length > 0) resolved += await this.deps.findings.resolveCompetitionValuesOfSource(source, { kind, sportLeagueId, competitionValues });
        continue;
      }
      const providerValues = mapped[kind];
      if (providerValues.length > 0) resolved += await this.deps.findings.resolveValuesOfSource(source, { kind, sportLeagueId, providerValues });
    }
    this.deps.logger?.info(
      { action: 'ingestion.identityMappings.applied', sportLeagueId, sportLeagueProviderMappingId: mapping.id, providerCode: provider.code, added, findingsResolved: resolved },
      'Wrote a league\'s identity mapping rows',
    );
    return added;
  }
}
