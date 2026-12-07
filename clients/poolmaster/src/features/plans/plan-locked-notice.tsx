import type { PlanFeature } from '@poolmaster/shared/domain';
import { enumLabel, displayString } from '@poolmaster/shared/display-strings';
import { buildLeagueAdminPath, buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { EmptyState, LinkButton } from '@/features/shared/ui';

/**
 * What a view the league lacks shows instead (#948): its name and a short note. When the league's
 * commissioners switched it off (#2667, the API lists it in `planEntitlements.switchedOff`), it
 * says so and a commissioner gets League settings, where the switch is; otherwise it is the
 * plan, and only a commissioner learns that and where to change it. A member never sees a plan
 * named. Nothing behind it is deleted, so turning it on or a higher plan shows it again as it stands.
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
  const { league } = useLeagueContext(leagueCode);
  if (league?.planEntitlements.switchedOff.includes(feature)) {
    return (
      <EmptyState
        action={isCommissioner ? (
          <LinkButton data-testid={`plan-locked-${feature}-settings`} size="sm" to={buildLeagueAdminPath(leagueCode)} variant="secondary">
            {displayString('page.plans.switchedOffNoticeSettings')}
          </LinkButton>
        ) : undefined}
        body={isCommissioner
          ? displayString('page.plans.switchedOffNoticeCommissioner')
          : displayString('page.plans.switchedOffNoticeMember')}
        testId={`plan-locked-${feature}`}
        title={title}
      />
    );
  }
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
