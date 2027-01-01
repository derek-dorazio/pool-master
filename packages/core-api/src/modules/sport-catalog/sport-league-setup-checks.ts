/**
 * A sport league's setup checks read (#3303): every check with where it stands, and for a failing
 * one the one action the API offers and the finding it is. The checks are judged in
 * `sportLeagueSetupChecksOf` (shared domain), by each check's one function before the league is
 * switched on and by the open findings of its home after; this service only gathers the facts, in a
 * fixed number of reads either way.
 */
import type { ProviderSyncFindingKindDefinitionReader, ProviderSyncFindingRepository } from '@poolmaster/shared/db';
import {
  ACTION_NEEDED_SYNC_FINDING_SEVERITIES,
  hasSwitchOnProvider,
  ProviderSyncKind,
  isSetupCheckFindingKind,
  sportLeagueSetupChecksOf,
  syncProviderOf,
  type SetupCheckSeason,
  type SportLeagueSyncProviders,
  type SportLeagueSeasonDetail,
  type SportLeagueSetupCheck,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { IngestionConfigService } from '../platform/ingestion-config-service';
import type { SportLeagueSyncReads } from './sport-league-sync-reader';
import type { SportLeaguePageReads } from './sport-league-page-reader';

export interface SportLeagueSetupChecksServiceDeps {
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  /** Its Seasons with their provider ids and slots, as the Structure tab reads them: read only before switch-on. */
  seasons: Pick<SportLeaguePageReads, 'readSeasons'>;
  /** Its open findings needing action of the checks' homes: read only once it is switched on. */
  findings: Pick<ProviderSyncFindingRepository, 'findOpenOfLeagueKinds'>;
  /** What each finding kind is (#4423): which ones are a setup check. */
  kindDefinitions: Pick<ProviderSyncFindingKindDefinitionReader, 'allDefinitions'>;
  /** The platform's next-Season lead, the one setting the NEXT_SEASON check and its finding read. */
  schedule: Pick<IngestionConfigService, 'getConfig'>;
  now: Clock;
}

export class SportLeagueSetupChecksService {
  constructor(private readonly deps: SportLeagueSetupChecksServiceDeps) {}

  /** The league's setup checks in check order; null when the league does not exist. */
  async listSetupChecks(sportLeagueId: string): Promise<SportLeagueSetupCheck[] | null> {
    const sportLeague = await this.deps.sportLeagues.findSyncProvidersOf(sportLeagueId);
    if (sportLeague === null) return null;
    const [seasons, openFindings, config] = await Promise.all([
      sportLeague.isActive ? [] : this.deps.seasons.readSeasons(sportLeagueId),
      sportLeague.isActive ? this.deps.findings.findOpenOfLeagueKinds(sportLeagueId, this.deps.kindDefinitions.allDefinitions().filter(isSetupCheckFindingKind).map((definition) => definition.code), ACTION_NEEDED_SYNC_FINDING_SEVERITIES) : [],
      this.deps.schedule.getConfig(),
    ]);
    return sportLeagueSetupChecksOf({
      sportLeagueId,
      isActive: sportLeague.isActive,
      hasEventsProvider: hasSwitchOnProvider(sportLeague),
      seasons: setupSeasonsOf(sportLeague, seasons ?? []),
      openFindings,
    }, this.deps.now(), config.nextSeasonLeadDays);
  }
}

/** Each Season as the checks judge it: the events provider's id for it, and its slots. */
function setupSeasonsOf(sportLeague: SportLeagueSyncProviders, seasons: readonly SportLeagueSeasonDetail[]): SetupCheckSeason[] {
  const events = syncProviderOf(sportLeague, ProviderSyncKind.EVENTS);
  return seasons.map((season) => ({
    startsAt: season.startsAt,
    endsAt: season.endsAt,
    providerSeasonId: events === null ? null : season.providerMappings.find((mapping) => mapping.sportLeagueProviderMappingId === events.id)?.providerSeasonId ?? null,
    readBySync: season.readBySync,
    slots: season.phases.flatMap((phase) => phase.competitions.flatMap((competition) => competition.slots)),
  }));
}
