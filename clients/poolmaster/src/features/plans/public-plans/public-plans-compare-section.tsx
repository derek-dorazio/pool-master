import { PlanFeatureGroup } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { SectionCard } from '@/features/shared/ui';
import type { LeaguePlanListResponse } from '@/lib/api';
import { PlanComparisonTable } from '../components';

/** Every plan side by side, the plan new leagues are gifted tinted (#1614), with the long list of emails folded to start with. */
export function PublicPlansCompareSection({ list }: { list: LeaguePlanListResponse }) {
  return (
    <SectionCard testId="public-plans-compare" title={displayString('page.plans.leaguePlanComparePlans')}>
      <PlanComparisonTable featureGroups={list.featureGroups} highlightedPlan={list.previewPlan} initiallyFolded={[PlanFeatureGroup.EMAILS]} plans={list.plans} />
    </SectionCard>
  );
}
