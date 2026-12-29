/**
 * Which provider each of a sport league's syncs reads (#3288). The league and the mapping each kind
 * reads are the sport catalog's; the provider league a mapping names, and its provider, are the
 * provider data's. This joins them.
 */

import type {
  EventSyncedLeague,
  LeagueMappingDefinitions,
  LeaguesOfProvider,
  ProviderSettingsRepository,
  SportLeagueFeedSource,
  SportLeagueRepository,
  SportLeagueSyncRows,
  SyncMappingRef,
} from '@poolmaster/shared/db';
import { mappedProviderLeagueOf, ProviderSyncKind, type MappedProviderLeague, type ProviderCode, type SportLeagueProviderMapping, type SportLeagueSyncKindProvider, type SportLeagueSyncProviders } from '@poolmaster/shared/domain';

/** What the syncs, the provider pages and a root admin's league settings read. */
export type SportLeagueSyncReads = Pick<
  SportLeagueSyncReader,
  | 'findSyncProviders' | 'findSyncProvidersOf' | 'findOurKeysProviderIds' | 'findEventSynced' | 'findScoredFromProviderLeague'
  | 'countSyncedByProvider' | 'findEventsProviderCodes' | 'findMappingDefinitions' | 'findFeedSource'
>;

export interface SportLeagueSyncReaderDeps {
  sportLeagues: Pick<
    SportLeagueRepository,
    'findSyncRows' | 'findSyncedRows' | 'findSyncedReading' | 'findSyncedEventsProviderLeagueIds' | 'findSyncedProviderLeagueIds' | 'findFeedLeague' | 'findDefinitions'
  >;
  providers: Pick<ProviderSettingsRepository, 'findMappedLeagues' | 'findPacedLeagues' | 'findLeaguesToCall' | 'findProvidersOfLeagues' | 'findLeagueRef'>;
}

/** The provider league a mapping names: its foreign key says there is one. */
function leagueOf<League>(leagues: ReadonlyMap<string, League>, { id, providerLeagueId }: SyncMappingRef): League {
  return leagueNamedBy(leagues, providerLeagueId, `mapping ${id}`);
}

function leagueNamedBy<League>(leagues: ReadonlyMap<string, League>, providerLeagueId: string, namedBy: string): League {
  const league = leagues.get(providerLeagueId);
  if (league === undefined) throw new Error(`No provider league ${providerLeagueId}, which ${namedBy} names`);
  return league;
}

const providerLeagueIdsOf = (rows: ReadonlyArray<Pick<SportLeagueSyncRows, 'syncs'>>) => rows.flatMap((row) => row.syncs.map(({ mapping }) => mapping.providerLeagueId));

/** Each synced kind's mapping with the provider league it names. */
function syncProvidersOf(syncs: SportLeagueSyncRows['syncs'], leagues: ReadonlyMap<string, MappedProviderLeague>): SportLeagueSyncKindProvider[] {
  return syncs.map(({ syncKind, mapping }) => ({ syncKind, mapping: { id: mapping.id, ...leagueOf(leagues, mapping) } }));
}

export class SportLeagueSyncReader {
  constructor(private readonly deps: SportLeagueSyncReaderDeps) {}

  /**
   * The provider mapping each of these sport leagues' syncs read, by kind (#3981), in no particular
   * order; an unknown id is left out.
   * Called by: `SportLeagueService`, for the public list of sport leagues.
   * Don't use for: a league's name (`SportLeagueRepository.findNames`); the leagues the sync tick
   * runs (`findEventSynced`); calling the provider (`findFeedSource`).
   */
  async findSyncProviders(ids: readonly string[]): Promise<SportLeagueSyncProviders[]> {
    return this.withProviders(await this.deps.sportLeagues.findSyncRows(ids));
  }

  /**
   * These rows, already read with the mapping each of their syncs reads, with the provider league
   * and provider each mapping names in place of it, in the same order. One read however many.
   * Called by: `SportLeagueOverviewReader`.
   * Don't use for: leagues held by id only (`findSyncProviders`).
   */
  async withProviders<Row extends Pick<SportLeagueSyncRows, 'syncs'>>(rows: readonly Row[]): Promise<Array<Omit<Row, 'syncs'> & Pick<SportLeagueSyncProviders, 'syncProviders'>>> {
    const leagues = await this.deps.providers.findMappedLeagues(providerLeagueIdsOf(rows));
    return rows.map(({ syncs, ...row }) => ({ ...row, syncProviders: syncProvidersOf(syncs, leagues) }));
  }

  /**
   * One sport league's, as `findSyncProviders` reads several; null for an unknown league.
   * Called by: the events, roster and box score syncs, the provider documents, the provider re-map,
   * the rating box score backfill, the setup checks, the Overrides facts a feed gives back, and a
   * root admin's change of provider.
   */
  async findSyncProvidersOf(id: string): Promise<SportLeagueSyncProviders | null> {
    return (await this.findSyncProviders([id])).at(0) ?? null;
  }

  /**
   * The Provider rows some sync of the league reads that name a participant by our own id
   * (#3288, `Provider.namesOurKeys`), each once: where a participant the league gains gets its own
   * id too.
   * Called by: the writers of a feed's new participants (`IngestionPersistence`, `LeagueRosterSync`).
   * Don't use for: which provider a kind of sync reads (`findSyncProvidersOf`).
   */
  async findOurKeysProviderIds(sportLeagueId: string): Promise<string[]> {
    const providers = await this.deps.providers.findProvidersOfLeagues(await this.deps.sportLeagues.findSyncedProviderLeagueIds(sportLeagueId));
    return [...new Set([...providers.values()].filter((provider) => provider.namesOurKeys).map((provider) => provider.id))];
  }

  /**
   * The active sport leagues whose events a provider's sync creates (domain-model-concepts §1 *The
   * sync owns events*, #1725), by name, each with its events sync's provider league's own settings as
   * its row is now (#3384, #3288), so a provider league another task added paces its league like one a
   * migration added.
   * Called by: the sync tick, for the work each league's syncs are due; the provider findings check,
   * for the leagues of one provider; and, at start and on repeated rate limits, the findings raised
   * on each league a provider syncs.
   * Don't use for: a count of synced leagues (`countSyncedByProvider`), which provider a named
   * league's events come from (`findEventsProviderCodes`), or the leagues one provider league sends
   * scores for (`findScoredFromProviderLeague`).
   */
  async findEventSynced(): Promise<EventSyncedLeague[]> {
    const rows = await this.deps.sportLeagues.findSyncedRows();
    const paced = await this.deps.providers.findPacedLeagues(providerLeagueIdsOf(rows));
    const mapped = new Map([...paced].map(([id, league]) => [id, league.mapped]));
    return rows.flatMap(({ syncs, ...league }) => {
      const events = syncs.find(({ syncKind }) => syncKind === ProviderSyncKind.EVENTS)?.mapping;
      // A synced league has an events sync; the check narrows the type.
      if (events === undefined) return [];
      const eventsMapping: SportLeagueProviderMapping = { id: events.id, ...leagueOf(mapped, events) };
      return [{ ...league, syncProviders: syncProvidersOf(syncs, mapped), eventsMapping, providerLeaguePace: leagueOf(paced, events).pace }];
    });
  }

  /**
   * The synced sport leagues whose scores sync reads this provider's league, named by its provider
   * and its code there, with the Provider row it belongs to; null when no league's does. A league
   * whose events sync is off, or that is inactive, is not synced.
   * Called by: `ProviderNotificationService`, for a game's notification that names no known Game.
   * Don't use for: the leagues of another sync kind (`SportLeagueRepository.findMappingIdsSyncing`),
   * or every synced league (`findEventSynced`).
   */
  async findScoredFromProviderLeague(providerCode: ProviderCode, providerLeagueCode: string): Promise<LeaguesOfProvider | null> {
    const providerLeague = await this.deps.providers.findLeagueRef(providerCode, providerLeagueCode);
    if (providerLeague === null) return null;
    const sportLeagueIds = await this.deps.sportLeagues.findSyncedReading(providerLeague.id, ProviderSyncKind.SCORES);
    return sportLeagueIds.length === 0 ? null : { provider: { id: providerLeague.providerId, code: providerCode }, sportLeagueIds };
  }

  /**
   * How many synced sport leagues each provider syncs, by provider code; a provider that syncs none
   * is left out. A league counts once for each provider any of its sync kinds reads (#3288): twice
   * where two kinds read two providers, once where they read the same one. This is the one place
   * that rule is stated. Called by: the Providers page's list (`IngestionService.listProviders`).
   * Don't use for: which leagues they are (`findEventSynced`).
   */
  async countSyncedByProvider(): Promise<ReadonlyMap<ProviderCode, number>> {
    const rows = await this.deps.sportLeagues.findSyncedRows();
    const providers = await this.deps.providers.findProvidersOfLeagues(providerLeagueIdsOf(rows));
    const counts = new Map<ProviderCode, number>();
    for (const { syncs } of rows) {
      for (const code of new Set(syncs.map(({ mapping }) => leagueOf(providers, mapping).code))) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * The provider each of these sport leagues' events sync reads, by league id; an unsynced league
   * and an unknown id are left out, and no ids answer none. Called by: the Providers page's list
   * (`IngestionService.listProviders`), to file a league's rate-limited jobs under a provider.
   * Don't use for: the provider of another sync kind (`findSyncProviders`), or every synced league
   * (`findEventSynced`).
   */
  async findEventsProviderCodes(ids: readonly string[]): Promise<ReadonlyMap<string, ProviderCode>> {
    const providerLeagueIds = await this.deps.sportLeagues.findSyncedEventsProviderLeagueIds(ids);
    const providers = await this.deps.providers.findProvidersOfLeagues([...providerLeagueIds.values()]);
    return new Map([...providerLeagueIds].map(([sportLeagueId, providerLeagueId]) => [sportLeagueId, leagueNamedBy(providers, providerLeagueId, `the events sync of sport league ${sportLeagueId}`).code]));
  }

  /**
   * The league's definitions of each kind a provider's values are mapped to, its Seasons' ids, and
   * the mappings its syncs read, each with its provider (#3282); null for no such league.
   * Called by: `ProviderIdentityMappingService`, which asks the events' and participants' owners
   * for the league's events, Games and participants.
   * Don't use for: the league's settings (`SportLeagueRepository.findSettings`) or the feed a sync
   * calls (`findFeedSource`).
   */
  async findMappingDefinitions(sportLeagueId: string): Promise<LeagueMappingDefinitions | null> {
    const definitions = await this.deps.sportLeagues.findDefinitions(sportLeagueId);
    if (definitions === null) return null;
    const providers = await this.deps.providers.findProvidersOfLeagues(definitions.syncMappings.map((mapping) => mapping.providerLeagueId));
    return { ...definitions, syncMappings: definitions.syncMappings.map((mapping) => ({ ...mapping, provider: leagueOf(providers, mapping) })) };
  }

  /**
   * What a sync reads a provider by for the league (#2073): its name, its sport, the kind of
   * participant it holds and its provider mappings, each with its provider league and provider whole,
   * which the provider's calls work for (#3383). Null when no such sport league exists.
   * Called by: `ProviderSeasonScheduleReader`.
   * Don't use for: a sync that calls no provider (`findSyncProvidersOf`).
   */
  async findFeedSource(id: string): Promise<SportLeagueFeedSource | null> {
    const row = await this.deps.sportLeagues.findFeedLeague(id);
    if (row === null) return null;
    const { syncs, ...league } = row;
    const leagues = await this.deps.providers.findLeaguesToCall(providerLeagueIdsOf([row]));
    return {
      ...league,
      syncProviders: syncs.map(({ syncKind, mapping }) => {
        const providerLeague = leagueOf(leagues, mapping);
        return { syncKind, mapping: { id: mapping.id, ...mappedProviderLeagueOf(providerLeague), providerLeague } };
      }),
    };
  }
}
