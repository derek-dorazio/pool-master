import { Link } from 'react-router';
import { PlanCap, type RefusalOffer } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { LeagueDto } from '@/lib/api';
import { buildRefusalOfferPath } from '@/features/leagues/league-routing';
import { useLeaguePlanUsageQuery } from '@/features/plans/use-league-plan-usage-query';
import { FormPageRefusal, Notice } from '@/features/shared/ui';

/**
 * Create refused because the league's plan has no room for another sports league this year
 * (409 PLAN_SPORTS_LEAGUE_LIMIT_REACHED, #947, #3960): every league sees every event, and this is
 * where the plan is sold. The cap and plan are the league's own (`planEntitlements`); the plan to
 * move to is the API's (`LeaguePlanUsageResponse.upgradeTo`). The sentence waits for that read:
 * with a plan named it offers the upgrade, with none (the top plan) it stops at the cap, and if the
 * read fails, or the plan has no cap to name, it says the plan is full without a number. Each
 * sentence links to the step the refusal offers (`offer`, #4312), and to nothing when it offers none.
 * The page compares no caps and picks no plan: the API refused,
 * and names the plan.
 */
export function PlanRefusalNotice({ league, offer }: { league: Pick<LeagueDto, 'id' | 'leagueCode' | 'planEntitlements'>; offer: RefusalOffer | undefined }) {
  const usageQuery = useLeaguePlanUsageQuery(league.id);
  if (usageQuery.isPending) return null;
  const count = league.planEntitlements.caps[PlanCap.SPORTS_LEAGUES_PER_YEAR];
  const plan = enumLabel('LeaguePlan', league.planEntitlements.plan);
  const upgrade = usageQuery.data?.upgradeTo ?? null;
  const sentence = usageQuery.isError || count === null
    ? displayString('page.contests.createPlanRefusedUnread', { plan })
    : upgrade === null
      ? displayString('page.contests.createPlanRefusedTop', { count, plan })
      : displayString('page.contests.createPlanRefused', { count, plan, upgrade: enumLabel('LeaguePlan', upgrade) });
  return (
    <FormPageRefusal>
      <Notice data-testid="create-contest-plan-refused" tone="warning">
        {sentence}
        {offer === undefined ? null : (
          <>
            {' '}
            <Link className="underline" data-testid="create-contest-plan-link" to={buildRefusalOfferPath(offer, league.leagueCode)}>
              {upgrade === null || usageQuery.isError
                ? displayString('page.contests.createPlanSee')
                : displayString('page.contests.createPlanUpgrade', { plan: enumLabel('LeaguePlan', upgrade) })}
            </Link>
          </>
        )}
      </Notice>
    </FormPageRefusal>
  );
}
