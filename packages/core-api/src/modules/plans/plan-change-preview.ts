/**
 * What moving a league to another plan would do (#972, #3134), worked out here so the Plan page
 * reads it rather than working it out itself: which open contests hold more entries than the plan
 * takes, which open championship year uses more sports leagues than it allows, which features it
 * would lock, and whether this viewer may pick it. A lower plan only stops new things (the #581
 * plan, *Moving to a lower plan*), so these are warnings, never removals.
 *
 * This folder is the one place plans are compared (`poolmaster/no-plan-branching`).
 */
import { LeaguePlanOrder, PlanCap, PlanFeature, type LeaguePlan } from '@poolmaster/shared/domain';
import type { PlanEntitlements } from './plan-entitlements-service';

/**
 * Whether an actor may move a league to a plan (#3134): a root admin any plan, a commissioner only
 * one offered now. The one answer the Plan page's preview shows and `changePlan` enforces.
 */
export function mayPickPlan(actor: { isRootAdmin: boolean }, target: Pick<PlanEntitlements, 'commissionerSelectable'>): boolean {
  return actor.isRootAdmin || target.commissionerSelectable;
}

/** One contest still taking entries, with its entries as the entry cap counts them. */
export interface OpenContestUsage {
  contestId: string;
  name: string;
  entryCount: number;
}

/** One open championship year's different sports leagues. */
export interface YearSportLeagueUsage {
  championshipYear: number;
  sportLeagueIds: string[];
}

/** What a league uses of its plan's caps now. */
export interface LeaguePlanUsage {
  years: YearSportLeagueUsage[];
  openContests: OpenContestUsage[];
}

/** What moving to one plan would do. */
export interface PlanChangePreview {
  plan: LeaguePlan;
  /** Whether this viewer may move the league to it: a root admin any plan, a commissioner one offered now. */
  selectable: boolean;
  /** Whether it is above the plan the league is on. */
  isUpgrade: boolean;
  /** The plan's entries per contest, when some open contest is over it; else null. */
  entriesLimit: number | null;
  /** Open contests holding more entries than the plan takes, fullest first. */
  contestsOverEntries: OpenContestUsage[];
  /** The open championship year using the most sports leagues, when it uses more than the plan allows. */
  sportLeaguesOver: { championshipYear: number; sportLeagueIds: string[]; limit: number } | null;
  /** Features the league has now and the plan lacks: locked, never deleted, on that plan. */
  hiddenFeatures: PlanFeature[];
}

/** Who is looking: a root admin may set a plan not offered yet. */
export interface PlanChangeViewer {
  isRootAdmin: boolean;
}

/** The open contest with the most entries, the earlier listed on a tie; null when none is open. */
export function fullestOpenContest(usage: LeaguePlanUsage): OpenContestUsage | null {
  return usage.openContests.reduce<OpenContestUsage | null>(
    (most, contest) => (most === null || contest.entryCount > most.entryCount ? contest : most),
    null,
  );
}

/** The most the league uses of each cap now: its fullest open contest, and its busiest open year's sports leagues. */
export function capUsage(usage: LeaguePlanUsage): Record<PlanCap, number> {
  return {
    [PlanCap.ENTRIES_PER_CONTEST]: fullestOpenContest(usage)?.entryCount ?? 0,
    [PlanCap.SPORTS_LEAGUES_PER_YEAR]: busiestYear(usage)?.sportLeagueIds.length ?? 0,
  };
}

/** Whether what a league uses is more than a cap allows; one exactly at its cap is not over, and no cap is never over. */
function isOverCap(used: number, cap: number | null): boolean {
  return cap !== null && used > cap;
}

/**
 * For each cap, the plans whose limit is under what the league uses now (#4293), in the order given:
 * the comparison's "you use" line. The league's own plan is among them when it is one.
 */
export function plansBelowUse(plans: readonly PlanEntitlements[], usage: LeaguePlanUsage): Record<PlanCap, LeaguePlan[]> {
  const used = capUsage(usage);
  const below = (cap: PlanCap) => plans.filter((plan) => isOverCap(used[cap], plan.caps[cap])).map((plan) => plan.plan);
  return {
    [PlanCap.ENTRIES_PER_CONTEST]: below(PlanCap.ENTRIES_PER_CONTEST),
    [PlanCap.SPORTS_LEAGUES_PER_YEAR]: below(PlanCap.SPORTS_LEAGUES_PER_YEAR),
  };
}

/**
 * What moving from `current` (the league's entitlements, its switches applied) to each of `plans`
 * other than its own would do, lowest plan first.
 */
export function planChangePreviews(
  current: PlanEntitlements,
  plans: readonly PlanEntitlements[],
  usage: LeaguePlanUsage,
  viewer: PlanChangeViewer,
): PlanChangePreview[] {
  return plans
    .filter((target) => target.plan !== current.plan)
    .map((target) => planChangePreview(current, target, usage, viewer));
}

function planChangePreview(
  current: PlanEntitlements,
  target: PlanEntitlements,
  usage: LeaguePlanUsage,
  viewer: PlanChangeViewer,
): PlanChangePreview {
  const entriesCap = target.caps[PlanCap.ENTRIES_PER_CONTEST];
  const contestsOverEntries = usage.openContests
    .filter((contest) => isOverCap(contest.entryCount, entriesCap))
    .sort((left, right) => right.entryCount - left.entryCount);
  const sportLeaguesCap = target.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
  const busiest = busiestYear(usage);
  return {
    plan: target.plan,
    selectable: mayPickPlan(viewer, target),
    isUpgrade: LeaguePlanOrder.orderIndex[target.plan] > LeaguePlanOrder.orderIndex[current.plan],
    entriesLimit: contestsOverEntries.length ? entriesCap : null,
    contestsOverEntries,
    sportLeaguesOver: busiest !== null && sportLeaguesCap !== null && isOverCap(busiest.sportLeagueIds.length, sportLeaguesCap)
      ? { championshipYear: busiest.championshipYear, sportLeagueIds: busiest.sportLeagueIds, limit: sportLeaguesCap }
      : null,
    hiddenFeatures: Object.values(PlanFeature)
      .filter((feature) => current.features.has(feature) && !target.features.has(feature)),
  };
}

/**
 * The plan a refusal for want of room sells (#3960): the lowest plan above the league's that this
 * viewer may move it to now, from `planChangePreviews` (lowest first), or null when there is none
 * (the top plan, or no higher plan offered to this viewer). The one answer the web shows.
 */
export function upgradeTo(previews: readonly PlanChangePreview[]): LeaguePlan | null {
  return previews.find((preview) => preview.isUpgrade && preview.selectable)?.plan ?? null;
}

/** The open championship year whose contests use the most sports leagues; the earlier on a tie. */
function busiestYear(usage: LeaguePlanUsage): YearSportLeagueUsage | null {
  return usage.years.reduce<YearSportLeagueUsage | null>(
    (busiest, year) => (busiest === null || year.sportLeagueIds.length > busiest.sportLeagueIds.length ? year : busiest),
    null,
  );
}
