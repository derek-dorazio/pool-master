/**
 * Every table that holds a Provider's key for one of our rows, and how a provider switch re-maps it
 * (#2032, slice 28). A table's class follows the schema's `Source:` tag on its provider-key column:
 * a key set by migration is data the migration adding the provider supplies, a key read from a feed
 * is matched again at the new provider, and a key a root admin confirmed is found again and
 * confirmed by the system. A reference test holds this list to the schema.
 */
enum ProviderRemapClass {
  /** Supplied by the migration that adds the provider; the re-map checks each exists. */
  DATA = 'DATA',
  /** Read from the feed; the re-map matches it at the new provider. */
  FED = 'FED',
  /** Confirmed by a root admin; the re-map finds it again and confirms it as the system. */
  ADMIN_CONFIRMED = 'ADMIN_CONFIRMED',
}

interface ProviderRemapTable {
  /** The Prisma model. */
  model: string;
  /** Its column holding the Provider's key, whose `Source:` tag sets the class. */
  keyColumn: string;
  remapClass: ProviderRemapClass;
}

/** The provider-keyed tables a switch re-maps, the selected mapping first. */
// poolmaster-allow-test-export: the re-map's table list, which the schema reference test checks against every provider-keyed model (#2032) (waits on #3125)
export const PROVIDER_REMAP_TABLES: readonly ProviderRemapTable[] = [
  { model: 'SportLeagueProviderMapping', keyColumn: 'providerLeagueId', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueProviderSessionTypeMapping', keyColumn: 'providerSessionType', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueProviderMappingScoredFormat', keyColumn: 'format', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeaguePositionProviderMapping', keyColumn: 'providerCode', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueConferenceProviderMapping', keyColumn: 'providerCode', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueConferenceDivisionProviderMapping', keyColumn: 'providerCode', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueSeasonProviderMapping', keyColumn: 'providerSeasonId', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueCompetitionSlotProviderMapping', keyColumn: 'providerValue', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueCompetitionSeedGroupProviderMapping', keyColumn: 'providerValue', remapClass: ProviderRemapClass.DATA },
  { model: 'SportLeagueSeasonCompetitionSlotProviderMapping', keyColumn: 'providerValue', remapClass: ProviderRemapClass.FED },
  { model: 'SportEventProviderMapping', keyColumn: 'externalId', remapClass: ProviderRemapClass.FED },
  { model: 'SportEventRoundMatchGameProviderMapping', keyColumn: 'externalId', remapClass: ProviderRemapClass.FED },
  { model: 'ParticipantProviderMapping', keyColumn: 'externalId', remapClass: ProviderRemapClass.FED },
  { model: 'SportLeagueSeasonCompetitionSlotGameProviderMapping', keyColumn: 'sportLeagueSeasonCompetitionSlotId', remapClass: ProviderRemapClass.ADMIN_CONFIRMED },
];

/** Tables that name a Provider but hold no key for one of our rows, so a switch leaves them. */
// poolmaster-allow-test-export: the provider-keyed models the re-map leaves, which the schema reference test checks (#2032) (waits on #3125)
export const PROVIDER_TABLES_NOT_REMAPPED: readonly { model: string; reason: string }[] = [
  { model: 'ProviderLeague', reason: 'the provider\'s own league catalog, which a mapping points at' },
  { model: 'ProviderSyncRun', reason: 'the history of a provider\'s sync runs' },
  { model: 'ProviderSyncFinding', reason: 'findings, which the switch closes or the gate counts' },
  { model: 'BackgroundJob', reason: 'queued work, which names the provider it runs against' },
];
