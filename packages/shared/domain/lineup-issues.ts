import { PicksSubmitRefusal } from '@poolmaster/contract';

/** The kinds of thing that stop a lineup being submitted. */
export const LineupIssueKind = {
  /** The lineup does not hold exactly the roster's picks, or the roster has no places. */
  ROSTER_SHORT: 'ROSTER_SHORT',
  /** Tiers still owed picks (tiered). */
  TIER_SHORT: 'TIER_SHORT',
  /** The picks cost more than the salary cap (budget, #93). */
  OVER_BUDGET: 'OVER_BUDGET',
} as const;
export type LineupIssueKind = (typeof LineupIssueKind)[keyof typeof LineupIssueKind];

/** One thing that stops a lineup being submitted. Money is in dollars, summed in cents. */
export type LineupIssue =
  | { kind: typeof LineupIssueKind.ROSTER_SHORT; pickCount: number; rosterSize: number }
  | { kind: typeof LineupIssueKind.TIER_SHORT; tierNames: string[] }
  | { kind: typeof LineupIssueKind.OVER_BUDGET; spent: number; salaryCap: number };

/**
 * The lineup issue to fix first, or null when nothing stops the lineup being submitted: an
 * incomplete lineup comes ahead of the budget, and the tiers short of picks ahead of the count.
 */
export function firstLineupIssue(issues: readonly LineupIssue[]): LineupIssue | null {
  const ofKind = (kind: LineupIssueKind) => issues.find((issue) => issue.kind === kind);
  return ofKind(LineupIssueKind.TIER_SHORT) ?? ofKind(LineupIssueKind.ROSTER_SHORT) ?? ofKind(LineupIssueKind.OVER_BUDGET) ?? null;
}

const SUBMIT_REFUSAL_OF_LINEUP_ISSUE: Record<LineupIssueKind, PicksSubmitRefusal> = {
  [LineupIssueKind.TIER_SHORT]: PicksSubmitRefusal.PICKS_INCOMPLETE,
  [LineupIssueKind.ROSTER_SHORT]: PicksSubmitRefusal.PICKS_INCOMPLETE,
  [LineupIssueKind.OVER_BUDGET]: PicksSubmitRefusal.OVER_BUDGET,
};

/**
 * Why a roster entry's picks cannot be submitted now, by the rules `SelectionService.submitEntry`
 * refuses by, for the pick page (#4364); null when they can. ALREADY_SUBMITTED is the page's
 * alone: a second submit is not refused, and saves only the name and tiebreaker it carries. It
 * says nothing of a missing tiebreaker, which the submit itself can carry.
 *
 * Don't use for: a game-picked entry (`PredictionService`).
 */
export function rosterSubmitRefusal(entry: {
  /** Whether the entry takes pick changes from the viewer (`rosterPicksRefusal`). */
  takesChanges: boolean;
  submitted: boolean;
  /** What stops its lineup (`lineupIssues`). */
  issues: readonly LineupIssue[];
}): PicksSubmitRefusal | null {
  if (!entry.takesChanges) return PicksSubmitRefusal.PICKS_CLOSED;
  if (entry.submitted) return PicksSubmitRefusal.ALREADY_SUBMITTED;
  const issue = firstLineupIssue(entry.issues);
  return issue === null ? null : SUBMIT_REFUSAL_OF_LINEUP_ISSUE[issue.kind];
}
