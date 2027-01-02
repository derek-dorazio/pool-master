/**
 * The root admin's sport league overview (#1847): one row per sport league for the Sports page,
 * with its sync health, what needs attention, its current Season's span (#2003) and its next event. The reader gathers
 * every league's facts in a fixed number of grouped reads; everything here is computed from them.
 */
import { type ProviderCode,
  compareByEnumOrder,
  ProviderSyncFindingSeverityOrder,
  ProviderSyncKindOrder,
  SportLeagueIssueTargetType,
  SportLeagueIssueType,
  SportLeagueSyncHealth,
  SportLeagueSyncOffReason,
  ProviderSyncKind,
  type SportLeagueKindProvider,
  syncProviderOf,
  type SportLeagueFindingsIssueItem,
  type SportLeagueIssue,
  type SportLeagueOverview,
  type SportLeagueOverviewList,
  type SportLeagueSyncIssueItem,
  compareEventNames } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { FindingsService } from '../ingestion/findings/findings-service';
import type { SportLeagueOverviewReader } from './sport-league-overview-reader';
import type {
  ProviderSyncFindingLeagueCount,
  ProviderSyncFindingOpenCount,
  SportLeagueFailedSync,
  SportLeagueOverviewFacts,
  SportLeagueOverviewLeague,
} from '@poolmaster/shared/db';

export class SportLeagueOverviewService {
  constructor(private readonly deps: {
    reader: Pick<SportLeagueOverviewReader, 'readFacts'>;
    /** The one count of findings needing action (#3303): a league's Issues number is its entry there, never counted here. */
    findings: Pick<FindingsService, 'countNeedingAction'>;
    now: Clock;
  }) {}

  /**
   * How every sport league is doing: sync health, what needs attention, current Season and next
   * event, for the root admin's Sports page.
   * Don't use for: choosing or naming a sport league. Use `SportLeagueService.listSportLeagues`.
   */
  async listOverviews(): Promise<SportLeagueOverviewList> {
    const now = this.deps.now();
    const [facts, needingAction] = await Promise.all([this.deps.reader.readFacts(now), this.deps.findings.countNeedingAction()]);
    const sportLeagues = buildSportLeagueOverviews(facts, needingAction.sportLeagues);
    return {
      sportLeagues,
      sportCount: new Set(sportLeagues.map((league) => league.sport)).size,
      activeSportLeagueCount: sportLeagues.filter((league) => league.isActive).length,
    };
  }
}

/** Every sport league's overview, in the order the reader reads them: the platform's sport league order (#3222). */
export function buildSportLeagueOverviews(facts: SportLeagueOverviewFacts, needingAction: readonly ProviderSyncFindingLeagueCount[]): SportLeagueOverview[] {
  const needingActionByLeague = new Map(needingAction.map((entry) => [entry.sportLeagueId, entry.count]));
  const failedByLeague = groupBy(facts.failedSyncs, (sync) => sync.sportLeagueId);
  const heldByLeague = groupBy(facts.heldEvents, (event) => event.sportLeagueId);
  const findingsByLeague = groupBy(facts.openFindings, (count) => count.sportLeagueId);

  const overviews = facts.leagues.map((league): SportLeagueOverview => {
    const providerCode = league.syncProviderCode;
    const syncProviders = kindProvidersOf(league);
    const failed = failedByLeague.get(league.id) ?? [];
    return {
      id: league.id,
      sport: league.sport,
      sportUrlSegment: league.sportUrlSegment,
      sportDisplayOrder: league.sportDisplayOrder,
      name: league.name,
      providerCode,
      providerName: league.syncProviderName,
      syncProviders,
      hasOneSyncProvider: syncProviders.length > 0 && syncProviders.every((each) => each.providerCode === syncProviders[0]?.providerCode),
      isActive: league.isActive,
      syncHealth: syncHealthOf({
        isActive: league.isActive,
        providerCode,
        runCount: facts.leaguesWithSyncRuns.has(league.id) ? 1 : 0,
        failedRunCount: failed.length,
      }),
      issues: [
        ...findingsIssuesOf(findingsByLeague.get(league.id) ?? []),
        ...issuesOf(failedSyncItemsOf(failed), heldByLeague.get(league.id) ?? []),
      ],
      issueCount: needingActionByLeague.get(league.id) ?? 0,
      season: facts.currentSeasonSpans.get(league.id) ?? null,
      nextEventStartsAt: facts.nextEventStarts.get(league.id)?.at ?? null,
      nextEventStartsAtPrecision: facts.nextEventStarts.get(league.id)?.precision ?? null,
      eventCount: facts.eventCounts.get(league.id) ?? 0,
    };
  });
  return overviews;
}

/**
 * OFF while the league is off or no provider syncs it; else ERROR when any of its syncs failed and
 * has not completed since, NOT_RUN_YET before any sync has run, and OK otherwise. A run still under
 * way counts as not failed: it is the sync trying again.
 */
export function syncHealthOf(input: { isActive: boolean; providerCode: ProviderCode | null; runCount: number; failedRunCount: number }): SportLeagueSyncHealth {
  if (syncOffReasonOf(input) !== null) return SportLeagueSyncHealth.OFF;
  if (input.failedRunCount > 0) return SportLeagueSyncHealth.ERROR;
  if (input.runCount === 0) return SportLeagueSyncHealth.NOT_RUN_YET;
  return SportLeagueSyncHealth.OK;
}

/** Why the league's syncs are off: the league is off, else no provider syncs it; null while they run. */
export function syncOffReasonOf(input: { isActive: boolean; providerCode: ProviderCode | null }): SportLeagueSyncOffReason | null {
  if (!input.isActive) return SportLeagueSyncOffReason.LEAGUE_OFF;
  if (input.providerCode === null) return SportLeagueSyncOffReason.NO_PROVIDER;
  return null;
}

/**
 * The league's FINDINGS issue (#1999): its OPEN sync findings counted by severity, most serious
 * first. None when it has none. Only the Sports page has it; an event's issues never do.
 */
export function findingsIssuesOf(counts: readonly Pick<ProviderSyncFindingOpenCount, 'severity' | 'count'>[]): SportLeagueIssue[] {
  const items = counts
    .filter((entry) => entry.count > 0)
    .map((entry): SportLeagueFindingsIssueItem => ({ severity: entry.severity, count: entry.count }))
    .sort((left, right) => compareByEnumOrder(ProviderSyncFindingSeverityOrder)(left.severity, right.severity));
  if (items.length === 0) return [];
  return [{ type: SportLeagueIssueType.FINDINGS, count: items.reduce((total, entry) => total + entry.count, 0), items }];
}

/** A failed run's Sync item: the run's error, when it has one, the run and its sync. */
export interface FailedSyncRun {
  id: string;
  kind: ProviderSyncKind;
  createdAt: Date;
  errorMessage: string | null;
}

/** The Sync items of an event's failed latest runs (the League and event pages): one per run, by sync kind. */
export function failedRunItemsOf(failedRuns: readonly FailedSyncRun[]): SportLeagueSyncIssueItem[] {
  return [...failedRuns]
    .sort((left, right) => compareByEnumOrder(ProviderSyncKindOrder)(left.kind, right.kind))
    .map(failedRunItem);
}

function failedRunItem(run: FailedSyncRun): SportLeagueSyncIssueItem {
  return {
    label: run.errorMessage ?? run.kind,
    occurredAt: run.createdAt,
    target: { type: SportLeagueIssueTargetType.SYNC_RUN, id: run.id },
    syncKind: run.kind,
  };
}

/**
 * The Sports page's Sync items (#2092): a league's failed syncs whose latest failed run is kept,
 * by sync kind, then most recent first. One whose run is cleared is counted with the Findings.
 */
function failedSyncItemsOf(failedSyncs: readonly Omit<SportLeagueFailedSync, 'sportLeagueId'>[]): SportLeagueSyncIssueItem[] {
  return failedSyncs
    .flatMap((sync) => (sync.run === null ? [] : [{ id: sync.run.id, kind: sync.syncKind, createdAt: sync.lastFailedAt, errorMessage: sync.run.errorMessage }]))
    .sort((left, right) => compareByEnumOrder(ProviderSyncKindOrder)(left.kind, right.kind) || right.createdAt.getTime() - left.createdAt.getTime())
    .map(failedRunItem);
}

/**
 * The issue types with something to do, in their fixed order: SYNC, RELEASE. The League page's
 * events read gives each event its own, from that event's runs and hold. A Game whose result is
 * overdue is a GAME_OVERDUE finding (#2013), counted with the findings.
 */
export function issuesOf(
  syncItems: readonly SportLeagueSyncIssueItem[],
  heldEvents: readonly Omit<SportLeagueOverviewFacts['heldEvents'][number], 'sportLeagueId'>[],
): SportLeagueIssue[] {
  const issues: SportLeagueIssue[] = [];
  if (syncItems.length > 0) {
    issues.push({ type: SportLeagueIssueType.SYNC, count: syncItems.length, items: [...syncItems] });
  }
  if (heldEvents.length > 0) {
    const items = [...heldEvents]
      .sort(compareEventNames)
      .map((event) => ({
        name: event.name,
        weekName: event.weekName,
        occurredAt: event.checkedAt,
        target: { type: SportLeagueIssueTargetType.SPORT_EVENT, id: event.id },
        failedChecks: event.failedChecks,
      }));
    issues.push({ type: SportLeagueIssueType.RELEASE, count: items.length, items });
  }
  return issues;
}

/**
 * The syncs a league runs, in the order its Syncs card lists them (`ProviderSyncKindOrder`): every
 * kind but the roster sync where it does not sync a roster and the box score sync where it reads
 * no box scores. The one answer the Syncs card and the Sports overview row both ask (#3478).
 */
export function syncKindsRun(league: { syncsRoster: boolean; readsBoxScores: boolean }): ProviderSyncKind[] {
  return Object.values(ProviderSyncKind)
    .filter((kind) => kind !== ProviderSyncKind.ROSTER || league.syncsRoster)
    .filter((kind) => kind !== ProviderSyncKind.BOX_SCORES || league.readsBoxScores)
    .sort(compareByEnumOrder(ProviderSyncKindOrder));
}

/**
 * Each sync the league runs and has a provider for, in its Syncs card's order, with that provider
 * (#3478): the kinds of `syncKindsRun`, each asked of `syncProviderOf`, as the league's Syncs rows
 * ask them, so the two never disagree.
 */
function kindProvidersOf(league: Pick<SportLeagueOverviewLeague, 'syncProviders' | 'syncsRoster' | 'readsBoxScores'>): SportLeagueKindProvider[] {
  return syncKindsRun(league)
    .flatMap((kind) => {
      const mapping = syncProviderOf(league, kind);
      return mapping === null ? [] : [{ kind, providerCode: mapping.providerCode, providerName: mapping.providerName }];
    });
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [item]);
    else group.push(item);
  }
  return groups;
}
