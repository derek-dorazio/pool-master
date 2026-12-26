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
 * move to is the API's (`LeaguePlanUsageResponse.upgradeTo`). With none (the top plan) the sentence
 * stops at the cap. The page compares no caps and picks no plan: the API refused, and names the plan.
 */
export function PlanRefusalNotice({ league }: { league: Pick<LeagueDto, 'id' | 'leagueCode' | 'planEntitlements'> }) {
  const usageQuery = useLeaguePlanUsageQuery(league.id);
  const count = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR] ?? 0;
  const plan = enumLabel('LeaguePlan', league.planEntitlements.plan);
  const upgrade = usageQuery.data?.upgradeTo ?? null;
  return (
    <Notice data-testid="create-contest-plan-refused" tone="warning">
      {upgrade === null
        ? displayString('page.contests.createPlanRefusedTop', { count, plan })
        : displayString('page.contests.createPlanRefused', { count, plan, upgrade: enumLabel('LeaguePlan', upgrade) })}
      {upgrade === null ? null : (
        <>
          {' '}
          <Link className="underline" data-testid="create-contest-plan-upgrade" to={buildLeagueAdminPlanPath(league.leagueCode)}>
            {displayString('page.contests.createPlanUpgrade', { plan: enumLabel('LeaguePlan', upgrade) })}
          </Link>
        </>
      )}
    </Notice>
  );
}
