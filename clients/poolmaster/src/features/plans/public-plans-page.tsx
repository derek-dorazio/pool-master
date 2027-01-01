import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect, useMemo } from 'react';
import { PlanFeatureGroup, type LeaguePlan } from '@poolmaster/contract';
import type { ComparedPlanDto, LeaguePlanListResponse } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-context';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { useLeaguesQuery } from '@/features/leagues/use-leagues-query';
import { LandingSection } from '@/features/event-pages/components';
import { ErrorState, FaqList, LinkButton, LoadingState, PageHeader, SectionCard, useDisplayPreferences } from '@/features/shared/ui';
import { getLogger } from '@/lib/logger';
import { PlanCards, PlanComparisonTable, type PlanCard, type PlanCardAction } from './components';
import { describeExpansionPrices } from '@/features/billing/billing-format';
import { previewOffer } from './preview-offer';
import { useLeaguePlansQuery } from './use-league-plans-query';

/** The questions under the comparison: who picks a plan, and what a plan does and doesn't limit. */
function planQuestions(): { question: string; answer: string }[] {
  return [
    { question: displayString('page.plans.publicPlansWhoChoosesQuestion'), answer: displayString('page.plans.publicPlansWhoChoosesAnswer') },
    { question: displayString('page.plans.publicPlansLowerPlanQuestion'), answer: displayString('page.plans.publicPlansLowerPlanAnswer') },
    { question: displayString('page.plans.publicPlansMemberLimitQuestion'), answer: displayString('page.plans.publicPlansMemberLimitAnswer') },
    { question: displayString('page.plans.publicPlansSportsLeagueQuestion'), answer: displayString('page.plans.publicPlansSportsLeagueAnswer') },
  ];
}

/** What a bigger contest costs on a plan (#973), and that it is free while payments are off; a plan with no prices has no such line. */
function biggerContestsOf({ expansionPrices, paymentsEnabled }: LeaguePlanListResponse, plan: LeaguePlan, locale: string): PlanCard['biggerContests'] {
  const prices = expansionPrices[plan];
  return prices.length === 0 ? undefined : {
    words: displayString('page.plans.planCardsBiggerContests', { prices: describeExpansionPrices(prices, locale) }),
    note: paymentsEnabled ? undefined : displayString('page.plans.planCardsExpandingIsFree'),
  };
}

/** Where a signed-in visitor chooses a plan: the plan page of the one league they run, else their leagues. */
function useChoosePlanPath(isAuthenticated: boolean): string {
  const { commissionedLeagues } = useLeaguesQuery({ enabled: isAuthenticated });
  const commissioned = commissionedLeagues ?? [];
  return commissioned.length === 1 ? buildLeagueAdminPlanPath(commissioned[0].leagueCode) : pathTo('welcome');
}

/**
 * Plans (#973): open to every visitor. Each plan's card and the full comparison, built from the
 * plan settings through the public plan list, so a change on the root admin Plans page shows
 * here at once. There are no plan prices yet, so every plan is free and every button starts free;
 * each card lists its contest expansion prices, and a plan not offered yet says Coming soon.
 * Start free leads the header (#1614). While the plan list offers a preview, the gifted plan's
 * offer leads the fact line and its column is tinted in the comparison; without one, neither shows.
 */
export function PublicPlansPage() {
  const logger = useMemo(() => getLogger().child({ feature: 'public-plans-page' }), []);
  const auth = useAuth();
  const plansQuery = useLeaguePlansQuery();
  const { locale } = useDisplayPreferences();
  const choosePlanPath = useChoosePlanPath(auth.isAuthenticated);

  useEffect(() => {
    if (plansQuery.isError) {
      logger.warn({ action: 'publicPlans.list.failed', err: plansQuery.error }, 'Plans page failed to load the plans');
    }
  }, [logger, plansQuery.error, plansQuery.isError]);

  const start = auth.isAuthenticated
    ? { label: displayString('page.plans.publicPlansChooseForA'), to: choosePlanPath }
    : { label: displayString('page.plans.publicPlansStartFree'), state: { authMode: 'register' }, to: '/' };
  const startButton = (testId: string) => <LinkButton data-testid={testId} state={start.state} to={start.to}>{start.label}</LinkButton>;

  const actionFor = ({ commissionerSelectable, plan }: ComparedPlanDto): PlanCardAction => (commissionerSelectable
    ? { ...start, kind: 'goes', testId: `public-plans-card-${plan}-start` }
    : { kind: 'mark', words: displayString('page.plans.leaguePlanComingSoon'), testId: `public-plans-card-${plan}-coming-soon` });

  const offer = plansQuery.data ? previewOffer(plansQuery.data, locale) : null;
  // What every plan has, as the header's fact line.
  const everyPlan = displayString('page.plans.publicPlansEveryPlan');

  return (
    <section className="space-y-8" data-testid="public-plans-page">
      <PageHeader
        actions={startButton('public-plans-start')}
        meta={offer ? `${offer} · ${everyPlan}` : everyPlan}
        testId="public-plans-header"
        title={displayString('page.plans.publicPlansPlans')}
      />

      {plansQuery.isLoading ? (
        <LoadingState body={displayString('page.plans.leaguePlanLoadingThePlans')} />
      ) : plansQuery.isError || !plansQuery.data ? (
        <ErrorState body={displayString('page.plans.leaguePlanWeCouldnT2')} onRetry={() => void plansQuery.refetch()} />
      ) : (
        <>
          <PlanCards
            cards={plansQuery.data.plans.map((compared) => ({
              plan: compared,
              action: actionFor(compared),
              biggerContests: biggerContestsOf(plansQuery.data, compared.plan, locale),
            }))}
            featureGroups={plansQuery.data.featureGroups}
          />
          <SectionCard testId="public-plans-compare" title={displayString('page.plans.leaguePlanComparePlans')}>
            <PlanComparisonTable featureGroups={plansQuery.data.featureGroups} highlightedPlan={plansQuery.data.previewPlan} initiallyFolded={[PlanFeatureGroup.EMAILS]} plans={plansQuery.data.plans} />
          </SectionCard>
        </>
      )}

      <SectionCard testId="public-plans-questions" title={displayString('page.plans.publicPlansQuestions')}>
        <FaqList items={planQuestions()} testId="public-plans-question" />
      </SectionCard>

      {auth.isAuthenticated ? null : (
        <LandingSection testId="public-plans-cta" title={displayString('page.plans.publicPlansStartYourLeague')}>
          {startButton('public-plans-start-footer')}
        </LandingSection>
      )}
    </section>
  );
}
