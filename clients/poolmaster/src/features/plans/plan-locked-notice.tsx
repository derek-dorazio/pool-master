import type { PlanFeature } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { EmptyState, LinkButton } from '@/features/shared/ui';

/**
 * What a view the league's plan lacks shows instead (#948): its name and a short note. Only a
 * commissioner learns it is the plan and where to change it; a member never sees a plan named.
 * Nothing behind it is deleted, so a higher plan shows it again as it stands.
 */
export function PlanLockedNotice({
  feature,
  isCommissioner,
  leagueCode,
  title = enumLabel('PlanFeature', feature),
}: {
  feature: PlanFeature;
  isCommissioner: boolean;
  leagueCode: string;
  /** The page's own name, when it stands for more than its feature. */
  title?: string;
}) {
  return (
    <EmptyState
      action={isCommissioner ? (
        <LinkButton data-testid={`plan-locked-${feature}-change`} size="sm" to={buildLeagueAdminPlanPath(leagueCode)} variant="secondary">
          {displayString('page.plans.planLockedNoticeChangePlan')}
        </LinkButton>
      ) : undefined}
      body={isCommissioner
        ? displayString('page.plans.planLockedNoticeYourLeagueS')
        : displayString('page.plans.planLockedNoticeThisIsnT')}
      testId={`plan-locked-${feature}`}
      title={title}
    />
  );
}
