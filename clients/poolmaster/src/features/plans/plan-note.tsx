import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { PlanFeature } from '@poolmaster/contract';
import { buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { LinkButton, loadingText, Text } from '@/features/shared/ui';
import { lowestPlanIncluding } from './plan-features';
import { useLeaguePlansQuery } from './use-league-plans-query';

/**
 * "Included with Premium.": the lowest plan with any of `features`, for what the league's plan
 * leaves out. Drawn only beside something locked, so the plans are read only then. A loading line
 * holds its place until they arrive, so it never changes its mind; if they can't be read, or no
 * plan has it, it says only that this plan leaves it out.
 */
export function IncludedWithPlan({ features }: { features: readonly PlanFeature[] }) {
  const plansQuery = useLeaguePlansQuery();
  if (plansQuery.isPending) {
    return <>{loadingText()}</>;
  }
  const plan = plansQuery.data ? lowestPlanIncluding(plansQuery.data.plans, features) : null;
  return <>{plan ? displayString('page.leagues.settingsIncludedWith', { plan: enumLabel('LeaguePlan', plan) }) : displayString('page.leagues.settingsNotIncluded')}</>;
}

/**
 * The line beside a commissioner's setting the league's plan leaves out (#4123): the setting stays,
 * disabled, and this names the lowest plan with it and links to the plans.
 */
export function PlanNote({ features, leagueCode, testId }: { features: readonly PlanFeature[]; leagueCode: string; testId: string }) {
  return (
    <Text as="div" className="flex flex-wrap items-center gap-x-2" data-testid={testId} variant="meta">
      <span><IncludedWithPlan features={features} /></span>
      <LinkButton size="xs" to={buildLeagueAdminPlanPath(leagueCode)} variant="link">{displayString('page.shared.lockedSeePlans')}</LinkButton>
    </Text>
  );
}
