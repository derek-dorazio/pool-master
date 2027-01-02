/**
 * The root admin's Sports page (#1847): one row per sport league with what is healthy, what needs
 * attention and when it plays. Read whole, never paged.
 */
import type { AutoReleaseCheckOutcome, EventNameFields, ProviderCode, ProviderSyncFindingSeverity, ProviderSyncKind, ReleaseCheckKey, Sport, SportLeagueIssueTargetType, SportLeagueIssueType, SportLeagueSyncHealth, StartPrecision } from '@poolmaster/contract';

/**
 * A sport event's latest automatic release check (#1847): when the release job judged it, whether
 * it released or held it, and the checks that held it (empty when released).
 */
export interface AutoReleaseCheck {
  checkedAt: Date;
  outcome: AutoReleaseCheckOutcome;
  failedChecks: ReleaseCheckKey[];
}

/** What an issue item opens. */
export interface SportLeagueIssueTarget {
  type: SportLeagueIssueTargetType;
  id: string;
}

/** What every issue item carries: when it happened and what to open. */
interface SportLeagueIssueItemBase {
  occurredAt: Date;
  target: SportLeagueIssueTarget;
}

/** A sync whose latest finished run failed: the run's error, when it has one, and the run. */
export interface SportLeagueSyncIssueItem extends SportLeagueIssueItemBase {
  label: string;
  syncKind: ProviderSyncKind;
}

/** A draft event its latest automatic release check held: its name (#2314), when it was checked, the checks that failed. */
export interface SportLeagueReleaseIssueItem extends SportLeagueIssueItemBase, EventNameFields {
  failedChecks: ReleaseCheckKey[];
}

/** How many OPEN sync findings of one severity the league has (#1999); the Findings list shows them. */
export interface SportLeagueFindingsIssueItem {
  severity: ProviderSyncFindingSeverity;
  count: number;
}

export type SportLeagueIssue =
  | { type: typeof SportLeagueIssueType.FINDINGS; count: number; items: SportLeagueFindingsIssueItem[] }
  | { type: typeof SportLeagueIssueType.SYNC; count: number; items: SportLeagueSyncIssueItem[] }
  | { type: typeof SportLeagueIssueType.RELEASE; count: number; items: SportLeagueReleaseIssueItem[] };

/** The first to last day of a season's events. */
export interface SeasonSpan {
  start: Date;
  end: Date;
}

/** One of a sport league's syncs and the provider it reads (#3478). */
export interface SportLeagueKindProvider {
  kind: ProviderSyncKind;
  providerCode: ProviderCode;
  providerName: string;
}

/** Every sport league's overview, with what the Sports page's header counts of them (#4402). */
export interface SportLeagueOverviewList {
  sportLeagues: SportLeagueOverview[];
  /** How many different sports they play. */
  sportCount: number;
  /** How many of them are on. */
  activeSportLeagueCount: number;
}

export interface SportLeagueOverview {
  id: string;
  sport: Sport;
  /** Its sport's URL segment (#2042): a link to the league's Manage page names the sport by it. */
  sportUrlSegment: string;
  /** Its sport's display order (#2042): the Sports grid sorts its sport column by it. */
  sportDisplayOrder: number;
  name: string;
  /** The provider that syncs its events. Null when none does. */
  providerCode: ProviderCode | null;
  /** That provider's name (#1999). Null when none does. */
  providerName: string | null;
  /**
   * Each sync the league has a provider for, in the order its Syncs card lists them, with that
   * provider (#3478): `syncProviderOf`, the one lookup the Syncs rows use. Empty when none does.
   */
  syncProviders: SportLeagueKindProvider[];
  /** Whether every sync in `syncProviders` reads the same provider: the Sports grid then shows its one name. False when there are none. */
  hasOneSyncProvider: boolean;
  isActive: boolean;
  syncHealth: SportLeagueSyncHealth;
  /** Only the types with something to do, in their fixed order. */
  issues: SportLeagueIssue[];
  /**
   * Its OPEN findings that need an action (#3303), from the one read the Findings menu's count
   * also reads (ProviderSyncFindingService.countNeedingAction, GET /ingestion/sync-findings/counts): the Sports page's Issues number. 0 when none.
   */
  issueCount: number;
  season: SeasonSpan | null;
  nextEventStartsAt: Date | null;
  /** How precise `nextEventStartsAt` is (#3599): DATE for a day only, stored at its 00:00 UTC; null exactly when it is. */
  nextEventStartsAtPrecision: StartPrecision | null;
  eventCount: number;
}
