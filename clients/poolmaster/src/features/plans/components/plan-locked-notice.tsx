import type { PlanFeature } from '@poolmaster/contract';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import type { LeagueDto } from '@/lib/api';
import { EmptyState, LinkButton } from '@/features/shared/ui';

/**
 * What a view the league lacks shows instead (#948): its name and a short note. When the league's
 * commissioners switched it off (#2667, the API lists it in `planEntitlements.switchedOff`), it
 * says so and a commissioner gets the Championship settings page, where the switch is; otherwise it is the
 * plan, and only a commissioner learns that and where to change it. A member never sees a plan
 * named. Nothing behind it is deleted, so turning it on or a higher plan shows it again as it stands.
 */
export function PlanLockedNotice({
  feature,
  league,
  managesLeague,
  leagueCode,
  title = enumLabel('PlanFeature', feature),
}: {
  feature: PlanFeature;
  /** The league as its page read it: its entitlements say whether its commissioners switched the feature off. */
  league: Pick<LeagueDto, 'planEntitlements'> | undefined;
  managesLeague: boolean;
  leagueCode: string;
  /** The page's own name, when it stands for more than its feature. */
  title?: string;
}) {
  if (league?.planEntitlements.switchedOff.includes(feature)) {
    return (
      <EmptyState
        action={managesLeague ? (
          <LinkButton data-testid={`plan-locked-${feature}-settings`} size="sm" to={pathTo('championshipSettings', { leagueCode })} variant="secondary">
            {displayString('page.plans.switchedOffNoticeSettings')}
          </LinkButton>
        ) : undefined}
        body={managesLeague
          ? displayString('page.plans.switchedOffNoticeCommissioner')
          : displayString('page.plans.switchedOffNoticeMember')}
        testId={`plan-locked-${feature}`}
        title={title}
      />
    );
  }
  return (
    <EmptyState
      action={managesLeague ? (
        <LinkButton data-testid={`plan-locked-${feature}-change`} size="sm" to={pathTo('leaguePlan', { leagueCode })} variant="secondary">
          {displayString('page.plans.planLockedNoticeChangePlan')}
        </LinkButton>
      ) : undefined}
      body={managesLeague
        ? displayString('page.plans.planLockedNoticeYourLeagueS')
        : displayString('page.plans.planLockedNoticeThisIsnT')}
      testId={`plan-locked-${feature}`}
      title={title}
    />
  );
}
