import { Navigate, useParams } from 'react-router';
import { enumLabel, displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { LeaguePaymentsSection } from '@/features/billing/components';
import { leagueContextQueryOptions } from '@/features/leagues/use-league-context';
import { Page, refusalOf, Text, type FactByKind } from '@/features/shared/ui';
import type { LeagueDto, LeaguePlanListResponse } from '@/lib/api';
import { useLeaguePlansQuery } from '../use-league-plans-query';
import { LeaguePlanNowSection } from './league-plan-now-section';
import { LeaguePlanPlansSection } from './league-plan-plans-section';

/** The preview period in the header's line: until when it runs, or that it is over. Whether it runs, and which plan it gives, are the API's answers (#2417). */
function previewFacts({ giftEndsAt }: LeagueDto, previewPlan: LeaguePlanListResponse['previewPlan']): readonly FactByKind[] {
  if (previewPlan === null) return [];
  const plan = enumLabel('LeaguePlan', previewPlan);
  return [giftEndsAt
    ? { kind: 'labelledDate', label: displayString('page.plans.leaguePlanGiftedUntil', { plan }), value: giftEndsAt }
    : { kind: 'text', text: displayString('page.plans.leaguePlanGiftEnded', { plan }) }];
}

/**
 * League settings › Plan (#972): what the league is on and uses now, every plan's card with a
 * button to move there, the comparison, and the league's payments. Commissioners and root admins
 * only; members never see a plan named. An inactive league's page opens too, for its payments,
 * with every move held.
 */
export function LeaguePlanPage() {
  const { leagueCode = '' } = useParams<{ leagueCode: string }>();
  const previewPlan = useLeaguePlansQuery().data?.previewPlan ?? null;
  return (
    <Page
      header={({ league }) => ({
        title: displayString('page.plans.leaguePlanPlan'),
        facts: previewFacts(league, previewPlan),
        description: displayString('page.plans.leaguePlanWhatTheLeague'),
      })}
      reads={leagueContextQueryOptions(leagueCode)}
      testId="league-plan-page"
      wayBack={{ back: { label: displayString('page.leagues.contextGuardBackToWelcome'), to: pathTo('welcome') } }}
    >
      {({ changeRefusal, league }) => (
        <>
          <LeaguePlanNowSection league={league} />
          <LeaguePlanPlansSection league={league} refusal={refusalOf('LeagueChangeRefusal', changeRefusal)} />
          <Text as="p" data-testid="league-plan-lower-note" variant="caption">{displayString('page.plans.leaguePlanALowerPlan')}</Text>
          <LeaguePaymentsSection leagueCode={league.leagueCode} leagueId={league.id} />
        </>
      )}
    </Page>
  );
}

/** The old Choose a plan path (#945) now opens the Plan page. */
export function LeaguePlanEditRedirect() {
  return <Navigate replace to=".." relative="path" />;
}
