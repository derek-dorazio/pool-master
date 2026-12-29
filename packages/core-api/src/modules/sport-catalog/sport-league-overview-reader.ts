/**
 * What the root admin's sport league overview (#1847, #1865) is computed from. The leagues and
 * their Seasons are the sport catalog's, the events and test slots the events', the syncs' runs,
 * findings and provider names the provider data's, and the templates the contests'. This joins
 * them, in a fixed number of grouped reads however many leagues, events and runs there are.
 */
import type {
  ContestConfigTemplateRepository,
  ProviderDefinitionMappingRepository,
  ProviderSyncFindingRepository,
  SlotPlayReader,
  SportEventRepository,
  SportLeagueOverviewFacts,
  SportLeagueOverviewRow,
  SportLeagueRepository,
  SportLeagueSeasonRepository,
  SportLeagueSlotStart,
} from '@poolmaster/shared/db';
import { ProviderSyncKind, slotsDueFirstByLeague, StartPrecision, syncProviderOf, type StartWithPrecision } from '@poolmaster/shared/domain';
import type { SportLeagueSyncReader } from './sport-league-sync-reader';

export interface SportLeagueOverviewReaderDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findOverviewRows' | 'findIdsWithSyncRuns'>;
  sportLeagueSyncs: Pick<SportLeagueSyncReader, 'withProviders'>;
  seasons: Pick<SportLeagueSeasonRepository, 'findNextSlotStarts'>;
  slotPlays: Pick<SlotPlayReader, 'findTestSlotsToStart'>;
  sportEvents: Pick<SportEventRepository, 'countBySportLeagues' | 'findHeldDrafts'>;
  findings: Pick<ProviderSyncFindingRepository, 'findFailedSyncs' | 'countOpenByLeagueAndSeverity'>;
  definitionMappings: Pick<ProviderDefinitionMappingRepository, 'findLeaguesSyncingRoster'>;
  templates: Pick<ContestConfigTemplateRepository, 'findPlayerPickLeagueIds'>;
}

/**
 * Each league's next start, from the earliest start of each precision: the slot due first in the
 * league's time zone (`slotsDueFirstByLeague`, #3537). When a timed and a day-only slot are due at
 * the same moment, the timed start is the one shown, since it names the time: the day-only winners
 * are set first and a timed winner then replaces its league's.
 */
function nextStartsOf(starts: readonly SportLeagueSlotStart[], leagues: readonly SportLeagueOverviewRow[]): Map<string, StartWithPrecision> {
  const timeZones = new Map(leagues.map((league) => [league.id, league.timeZone]));
  const firsts = starts.flatMap((start) => {
    const timeZone = timeZones.get(start.sportLeagueId);
    return timeZone === undefined ? [] : [{ ...start, timeZone }];
  });
  const winners = slotsDueFirstByLeague(firsts, (slot) => slot.timeZone);
  const next = new Map<string, StartWithPrecision>();
  // Each with its precision (#3599), so a day-only start's 00:00 UTC is never read as a time.
  for (const winner of winners.filter((slot) => slot.startsAtPrecision === StartPrecision.DATE)) next.set(winner.sportLeagueId, { at: winner.startsAt, precision: winner.startsAtPrecision });
  for (const winner of winners.filter((slot) => slot.startsAtPrecision !== StartPrecision.DATE)) next.set(winner.sportLeagueId, { at: winner.startsAt, precision: winner.startsAtPrecision });
  return next;
}

export class SportLeagueOverviewReader {
  constructor(private readonly deps: SportLeagueOverviewReaderDeps) {}

  /**
   * Every sport league's facts, as of `now`. Called by: `SportLeagueOverviewService`.
   * Don't use for: one league's page (`SportLeaguePageService`).
   * Due: the next start of each league's Season, for its overview.
   */
  async readFacts(now: Date): Promise<SportLeagueOverviewFacts> {
    const [rows, leaguesWithRuns, failedSyncs, openFindings, heldEvents, testSlotIds, syncsRoster, readsBoxScores] = await Promise.all([
      this.deps.sportLeagues.findOverviewRows(),
      this.deps.sportLeagues.findIdsWithSyncRuns(),
      this.deps.findings.findFailedSyncs(),
      this.deps.findings.countOpenByLeagueAndSeverity(),
      this.deps.sportEvents.findHeldDrafts(),
      this.deps.slotPlays.findTestSlotsToStart(now),
      this.deps.definitionMappings.findLeaguesSyncingRoster(),
      this.deps.templates.findPlayerPickLeagueIds(),
    ]);
    const [leagues, starts, eventCounts] = await Promise.all([
      this.deps.sportLeagueSyncs.withProviders(rows),
      this.deps.seasons.findNextSlotStarts(now, testSlotIds),
      this.deps.sportEvents.countBySportLeagues(rows.map((row) => row.id)),
    ]);
    return {
      leagues: leagues.map((league) => {
        const events = syncProviderOf(league, ProviderSyncKind.EVENTS);
        return {
          id: league.id,
          name: league.name,
          isActive: league.isActive,
          sport: league.sport,
          sportUrlSegment: league.sportUrlSegment,
          sportDisplayOrder: league.sportDisplayOrder,
          syncProviderCode: events?.providerCode ?? null,
          syncProviderName: events?.providerName ?? null,
          syncProviders: league.syncProviders,
          syncsRoster: syncsRoster.has(league.id),
          readsBoxScores: readsBoxScores.has(league.id),
        };
      }),
      leaguesWithSyncRuns: leaguesWithRuns,
      failedSyncs,
      heldEvents,
      eventCounts,
      currentSeasonSpans: new Map(rows.flatMap((row) => (row.currentSeasonSpan === null ? [] : [[row.id, row.currentSeasonSpan] as const]))),
      nextEventStarts: nextStartsOf(starts, rows),
      openFindings,
    };
  }
}
