import { Link } from 'react-router';
import { PlanCap } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { LeagueDto } from '@/lib/api';
import { buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { useLeaguePlanUsageQuery } from '@/features/plans/use-league-plan-usage-query';
import { Notice } from '@/features/shared/ui';

/**
 * Create refused because the league's plan has no room for another sports league this year
 * (409 PLAN_SPORTS_LEAGUE_LIMIT_REACHED, #947, #3960): every league sees every event, and this is
 * where the plan is sold. The cap and plan are the league's own (`planEntitlements`); the plan to
 * move to is the first upgrade the viewer may choose, as the Plan page reads it
 * (`LeaguePlanUsageResponse.planChanges`, lowest first). On the top plan the sentence stops at the
 * cap. The page compares no caps: the API refused, and says which plans are above.
 */
export function PlanRefusalNotice({ league }: { league: Pick<LeagueDto, 'id' | 'leagueCode' | 'planEntitlements'> }) {
  const usageQuery = useLeaguePlanUsageQuery(league.id);
  const count = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR] ?? 0;
  const plan = enumLabel('LeaguePlan', league.planEntitlements.plan);
  const upgrade = usageQuery.data?.planChanges.find((change) => change.isUpgrade && change.selectable) ?? null;
  return (
    <Notice data-testid="create-contest-plan-refused" tone="warning">
      {upgrade === null
        ? displayString('page.contests.createPlanRefusedTop', { count, plan })
        : displayString('page.contests.createPlanRefused', { count, plan, upgrade: enumLabel('LeaguePlan', upgrade.plan) })}
      {upgrade === null ? null : (
        <>
          {' '}
          <Link className="underline" data-testid="create-contest-plan-upgrade" to={buildLeagueAdminPlanPath(league.leagueCode)}>
            {displayString('page.contests.createPlanUpgrade', { plan: enumLabel('LeaguePlan', upgrade.plan) })}
          </Link>
        </>
      )}
    </Notice>
  );
}
