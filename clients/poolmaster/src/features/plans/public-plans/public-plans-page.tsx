import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { useAuth } from '@/features/auth/auth-context';
import { describeExpansionPrices } from '@/features/billing/billing-format';
import { LandingSection } from '@/features/event-pages/components';
import { oneLeaguePath } from '@/features/leagues/one-league-path';
import { useLeaguesQuery } from '@/features/leagues/use-leagues-query';
import { actionOf, LinkButton, Page, QueryState, useDisplayPreferences } from '@/features/shared/ui';
import type { ComparedPlanDto, LeaguePlanListResponse } from '@/lib/api';
import { PlanCards, type PlanCard, type PlanCardAction } from '../components';
import { previewOffer } from '../preview-offer';
import { useLeaguePlansQuery } from '../use-league-plans-query';
import { PublicPlansCompareSection } from './public-plans-compare-section';
import { PublicPlansQuestionsSection } from './public-plans-questions-section';

/** Where every Start button leads, and its words: sign-up for a visitor, and for a member the plan page of the one league they run, else their leagues. */
function useStart() {
  const { isAuthenticated } = useAuth();
  const { commissionedLeagues = [] } = useLeaguesQuery({ enabled: isAuthenticated });
  if (!isAuthenticated) return { label: displayString('page.plans.publicPlansStartFree'), state: { authMode: 'register' }, to: pathTo('landing') };
  return {
    label: displayString('page.plans.publicPlansChooseForA'),
    to: oneLeaguePath(commissionedLeagues, { one: ({ leagueCode }) => pathTo('leaguePlan', { leagueCode }), otherwise: pathTo('welcome') }),
  };
}

/** What a bigger contest costs on a plan (#973), and that it is free while payments are off; a plan with no prices has no such line. */
function biggerContestsOf({ expansionPrices, paymentsEnabled }: LeaguePlanListResponse, { plan }: ComparedPlanDto, locale: string): PlanCard['biggerContests'] {
  const prices = expansionPrices[plan];
  return prices.length === 0 ? undefined : {
    words: displayString('page.plans.planCardsBiggerContests', { prices: describeExpansionPrices(prices, locale) }),
    note: paymentsEnabled ? undefined : displayString('page.plans.planCardsExpandingIsFree'),
  };
}

/**
 * Plans (#973): open to every visitor. Each plan's card and the full comparison, built from the
 * plan settings through the public plan list, so a change on the root admin Plans page shows here
 * at once. Its title, Start button and questions need no read, so they stay while the plans load.
 * While the plan list offers a preview, the gifted plan's offer leads the fact line (#1614).
 */
export function PublicPlansPage() {
  const { isAuthenticated } = useAuth();
  const start = useStart();
  const plansQuery = useLeaguePlansQuery();
  const { locale } = useDisplayPreferences();
  const offer = plansQuery.data ? previewOffer(plansQuery.data, locale) : null;
  const headerStart = { ...start, testId: 'public-plans-start' };

  const actionFor = ({ commissionerSelectable, plan }: ComparedPlanDto): PlanCardAction => (commissionerSelectable
    ? { ...start, kind: 'goes', testId: `public-plans-card-${plan}-start` }
    : { kind: 'mark', words: displayString('page.plans.leaguePlanComingSoon'), testId: `public-plans-card-${plan}-coming-soon` });

  return (
    <Page
      header={{
        title: displayString('page.plans.publicPlansPlans'),
        facts: [
          ...(offer === null ? [] : [{ kind: 'text' as const, text: offer }]),
          { kind: 'text', text: displayString('page.plans.publicPlansEveryPlan') },
        ],
        // A visitor starts an account here; a member leaves for a league's own plan page.
        actions: isAuthenticated ? actionOf.goes(headerStart) : actionOf.create(headerStart),
      }}
      testId="public-plans-page"
    >
      <QueryState
        error={displayString('page.plans.leaguePlanWeCouldnT2')}
        loading={displayString('page.plans.leaguePlanLoadingThePlans')}
        query={plansQuery}
        size="tile"
        testId="public-plans-list"
      >
        {(list) => (
          <>
            <PlanCards
              cards={list.plans.map((plan) => ({ plan, action: actionFor(plan), biggerContests: biggerContestsOf(list, plan, locale) }))}
              featureGroups={list.featureGroups}
            />
            <PublicPlansCompareSection list={list} />
          </>
        )}
      </QueryState>

      <PublicPlansQuestionsSection />

      {isAuthenticated ? null : (
        <LandingSection testId="public-plans-cta" title={displayString('page.plans.publicPlansStartYourLeague')}>
          <LinkButton data-testid="public-plans-start-footer" state={start.state} to={start.to}>{start.label}</LinkButton>
        </LandingSection>
      )}
    </Page>
  );
}
