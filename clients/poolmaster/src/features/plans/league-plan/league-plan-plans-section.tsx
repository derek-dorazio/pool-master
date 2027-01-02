import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { QueryState, type StatedRefusal } from '@/features/shared/ui';
import type { LeagueDto, PlanChangeDto } from '@/lib/api';
import { PlanCards, type PlanCardAction } from '../components';
import { useLeaguePlanUsageQuery } from '../use-league-plan-usage-query';
import { useLeaguePlansQuery } from '../use-league-plans-query';
import { LeaguePlanCompareSection } from './league-plan-compare-section';
import { movePlanWrite } from './move-plan-write';

/** What the card of a plan the league is not on offers: the move, or "Coming soon" where the API says this viewer may not make it. */
function moveOf({ isUpgrade, plan, selectable }: PlanChangeDto, leagueId: string, refusal: StatedRefusal | null): PlanCardAction {
  if (!selectable) {
    return { kind: 'mark', words: displayString('page.plans.leaguePlanComingSoon'), testId: `league-plan-card-${plan}-coming-soon` };
  }
  const name = enumLabel('LeaguePlan', plan);
  return {
    kind: 'moves',
    label: isUpgrade ? displayString('page.plans.leaguePlanMoveUpTo', { plan: name }) : displayString('page.plans.leaguePlanMoveTo', { plan: name }),
    action: { write: movePlanWrite, request: { path: { id: leagueId }, body: { plan } } },
    isMain: isUpgrade,
    refusal,
    testId: `league-plan-card-${plan}-move`,
  };
}

/** Every plan's card with its move, then the comparison, with the league's own plan marked in both. */
export function LeaguePlanPlansSection({ league, refusal }: { league: LeagueDto; refusal: StatedRefusal | null }) {
  const plansQuery = useLeaguePlansQuery();
  // Until the league's usage loads no move is offered: what it would do is not known yet.
  const usage = useLeaguePlanUsageQuery(league.id).data;
  const { plan: ownPlan } = league.planEntitlements;
  const actions = new Map<LeaguePlan, PlanCardAction>([
    ...(usage?.planChanges ?? []).map((change) => [change.plan, moveOf(change, league.id, refusal)] as const),
    // Last, so it stands over a move to the same plan while the usage is read again after one.
    [ownPlan, { kind: 'mark', words: displayString('page.plans.leaguePlanYourPlan'), isCurrent: true, testId: `league-plan-card-${ownPlan}-current` }],
  ]);

  return (
    <QueryState
      error={displayString('page.plans.leaguePlanWeCouldnT2')}
      loading={displayString('page.plans.leaguePlanLoadingThePlans')}
      query={plansQuery}
      size="tile"
      testId="league-plan-plans"
    >
      {(list) => (
        <>
          <PlanCards cards={list.plans.map((plan) => ({ plan, action: actions.get(plan.plan) ?? null }))} featureGroups={list.featureGroups} />
          <LeaguePlanCompareSection list={list} ownPlan={ownPlan} usage={usage} />
        </>
      )}
    </QueryState>
  );
}
