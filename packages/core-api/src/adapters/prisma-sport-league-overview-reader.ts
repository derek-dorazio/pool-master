/**
 * Prisma adapter for the root admin's sport league overview (#1847, #1865): every sport league's facts
 * in a fixed number of grouped reads, however many leagues, events and runs there are. An event
 * carries its sport league (by the composite key with its Season), so events group by league directly.
 */
import type {
  SportLeagueFailedSync,
  SportLeagueOverviewFacts,
  SportLeagueOverviewReader,
} from '@poolmaster/shared/db';
import { AutoReleaseCheckOutcome, ProviderSyncFindingKind, ProviderSyncKind, ProviderSyncFindingStatus, SportEventStatus } from '@poolmaster/shared/domain';
import { SYNC_PROVIDER_SELECT, syncProviderCodeOf, syncProviderNameOf, toSyncProviders } from './prisma-sync-provider';
import { BOX_SCORES_SYNC_RUNS_WHERE, ROSTER_SYNC_RUNS_WHERE } from './prisma-sync-kinds-run';
import { eventNameIn, eventNamesOf } from './event-names';
import { dayOnlySlotsDueInBand, seasonSlotNotDueWhere } from './prisma-season-slot-started';
import type { RepositoryClient } from '../core/repository-client';
import { SPORT_LEAGUE_ORDER } from './sport-league-order';

export class PrismaSportLeagueOverviewReader implements SportLeagueOverviewReader {
  constructor(private readonly prisma: RepositoryClient) {}

  async readFacts(now: Date): Promise<SportLeagueOverviewFacts> {
    const notCancelled = { not: SportEventStatus.CANCELLED };
    const dueInBand = await dayOnlySlotsDueInBand(this.prisma, now);
    const [leagues, leaguesWithRuns, failedSyncs, heldEvents, countGroups, nextGroups, findingGroups, rosterLeagues, boxScoreLeagues] = await Promise.all([
      this.prisma.sportLeague.findMany({
        select: {
          id: true,
          name: true,
          ...SYNC_PROVIDER_SELECT,
          isActive: true,
          sport: { select: { sport: true, urlSegment: true, displayOrder: true } },
          currentSeason: { select: { startsAt: true, endsAt: true } },
        },
        // The platform's sport league order (#3222), so the overview lists them as read.
        orderBy: SPORT_LEAGUE_ORDER,
      }),
      // The leagues with any run, on the (sport league, kind, created at) index.
      this.prisma.sportLeague.findMany({ where: { syncRuns: { some: {} } }, select: { id: true } }),
      this.failedSyncs(),
      this.prisma.sportEvent.findMany({
        // The check constraint sets the time with the outcome, so a HELD event always has it.
        where: { status: SportEventStatus.DRAFT, autoReleaseOutcome: AutoReleaseCheckOutcome.HELD, autoReleaseCheckedAt: { not: null } },
        select: { id: true, name: true, sportLeagueId: true, autoReleaseCheckedAt: true, autoReleaseFailedChecks: true },
      }),
      this.prisma.sportEvent.groupBy({
        by: ['sportLeagueId'],
        _count: { _all: true },
      }),
      // Each league's next start is its earliest Season slot still to come (#2977), read from the
      // slots, never an event's computed start: a synced slot not cancelled and not yet due, its posted
      // start after now (Derek 12-10, #3010) or a day-only start whose day has not begun (#3097), so a
      // slot left open in a past Season never pins it; a test slot, which the sync never moves,
      // by its event, still to start. A league whose only such slots have no start yet has none:
      // only dated slots are read, so every group's earliest start is a date.
      this.prisma.sportLeagueSeasonCompetitionSlot.groupBy({
        by: ['sportLeagueId'],
        where: {
          startsAt: { not: null },
          OR: [
            { isTestData: false, ...seasonSlotNotDueWhere(now, dueInBand) },
            { isTestData: true, eventSlot: { sportEvent: { status: notCancelled, startDate: { gt: now } } } },
          ],
        },
        _min: { startsAt: true },
      }),
      // Each league's OPEN sync findings by severity (#1999), on the (league, status, severity) index.
      // A failed sync whose run is kept is counted by the Sync chip instead (#2092).
      this.prisma.providerSyncFinding.groupBy({
        by: ['sportLeagueId', 'severity'],
        where: { status: ProviderSyncFindingStatus.OPEN, NOT: { kind: ProviderSyncFindingKind.SYNC_FAILED, syncRunId: { not: null } } },
        _count: { _all: true },
      }),
      // The leagues whose roster and box score syncs run, by the conditions their Syncs card reads (#3478).
      this.prisma.sportLeaguePositionProviderMapping.groupBy({ by: ['sportLeagueId'], where: ROSTER_SYNC_RUNS_WHERE }),
      this.prisma.contestConfigTemplate.groupBy({ by: ['sportLeagueId'], where: BOX_SCORES_SYNC_RUNS_WHERE }),
    ]);
    const syncsRoster = new Set(rosterLeagues.map((row) => row.sportLeagueId));
    const readsBoxScores = new Set(boxScoreLeagues.map((row) => row.sportLeagueId));
    const names = await eventNamesOf(this.prisma, heldEvents);
    return {
      leagues: leagues.map((league) => ({
        id: league.id,
        name: league.name,
        isActive: league.isActive,
        sport: league.sport.sport,
        sportUrlSegment: league.sport.urlSegment,
        sportDisplayOrder: league.sport.displayOrder,
        syncProviderCode: syncProviderCodeOf(league, ProviderSyncKind.EVENTS),
        syncProviderName: syncProviderNameOf(league, ProviderSyncKind.EVENTS),
        syncProviders: toSyncProviders(league),
        syncsRoster: syncsRoster.has(league.id),
        readsBoxScores: readsBoxScores.has(league.id),
      })),
      leaguesWithSyncRuns: new Set(leaguesWithRuns.map((league) => league.id)),
      failedSyncs,
      heldEvents: heldEvents
        .filter((event): event is typeof event & { autoReleaseCheckedAt: Date } => event.autoReleaseCheckedAt !== null)
        .map((event) => ({ id: event.id, sportLeagueId: event.sportLeagueId, ...eventNameIn(names, event.id), checkedAt: event.autoReleaseCheckedAt, failedChecks: event.autoReleaseFailedChecks })),
      eventCounts: new Map(countGroups.map((group) => [group.sportLeagueId, group._count._all])),
      currentSeasonSpans: new Map(leagues.flatMap((league) => (league.currentSeason === null
        ? []
        : [[league.id, { start: league.currentSeason.startsAt, end: league.currentSeason.endsAt }] as const]))),
      nextEventStarts: new Map(nextGroups.map((group) => [group.sportLeagueId, group._min.startsAt]).filter((entry): entry is [string, Date] => entry[1] !== null)),
      openFindings: findingGroups.map((group) => ({ sportLeagueId: group.sportLeagueId, severity: group.severity, count: group._count._all })),
    };
  }

  /** Every OPEN SYNC_FAILED finding (#2092), with its latest failed run while it is kept. */
  private async failedSyncs(): Promise<SportLeagueFailedSync[]> {
    const rows = await this.prisma.providerSyncFinding.findMany({
      where: { kind: ProviderSyncFindingKind.SYNC_FAILED, status: ProviderSyncFindingStatus.OPEN },
      select: { sportLeagueId: true, syncKind: true, lastSeenAt: true, syncRun: { select: { id: true, errorMessage: true } } },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => {
      // The migration's check gives every SYNC_FAILED finding its sync kind.
      if (row.syncKind === null) throw new Error(`A SYNC_FAILED finding of sport league ${row.sportLeagueId} has no sync kind`);
      return {
        sportLeagueId: row.sportLeagueId,
        syncKind: row.syncKind,
        lastFailedAt: row.lastSeenAt,
        run: row.syncRun === null ? null : { id: row.syncRun.id, errorMessage: row.syncRun.errorMessage },
      };
    });
  }
}
