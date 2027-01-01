import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { LeaguePlan } from '@poolmaster/contract';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { LinkButton, Row, Text } from '@/features/shared/ui';

/** "Included with Premium.": the plan the API says unlocks what the league's plan leaves out. */
export function IncludedWithPlan({ plan }: { plan: LeaguePlan }) {
  return <>{displayString('page.leagues.settingsIncludedWith', { plan: enumLabel('LeaguePlan', plan) })}</>;
}

/**
 * The line beside a commissioner's setting the league's plan leaves out (#4123): the setting stays,
 * disabled, and this names the plan that unlocks it and links to the plans.
 */
export function PlanNote({ leagueCode, plan, testId }: { leagueCode: string; plan: LeaguePlan; testId: string }) {
  return (
    <Row testId={testId}>
      <Text variant="meta"><IncludedWithPlan plan={plan} /></Text>
      <LinkButton size="xs" to={pathTo('leaguePlan', { leagueCode })} variant="link">{displayString('page.shared.lockedSeePlans')}</LinkButton>
    </Row>
  );
}
