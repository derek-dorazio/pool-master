import { PlanFeatureGroup, type LeaguePlan } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { SectionCard } from '@/features/shared/ui';
import type { LeaguePlanListResponse, LeaguePlanUsageResponse } from '@/lib/api';
import { PlanComparisonTable } from '../components';

/** Every plan side by side, the league's own tinted, saying what the league uses under each limit the API says it is over. */
export function LeaguePlanCompareSection({ list, ownPlan, usage }: { list: LeaguePlanListResponse; ownPlan: LeaguePlan; usage: LeaguePlanUsageResponse | undefined }) {
  return (
    <SectionCard bare help={displayString('page.plans.leaguePlanYourPlanIs')} testId="league-plan-compare" title={displayString('page.plans.leaguePlanComparePlans')}>
      <PlanComparisonTable featureGroups={list.featureGroups} highlightedPlan={ownPlan} initiallyFolded={[PlanFeatureGroup.EMAILS]} plans={list.plans} usage={usage} />
    </SectionCard>
  );
}
