import type { ReactNode } from 'react';
import type { LeaguePlan } from '@poolmaster/contract';
import { enumLabel, enumLine, displayString } from '@poolmaster/contract/display-strings';
import type { LeaguePlanListResponse, PlanFeatureGroupDto } from '@/lib/api';
import { describeExpansionPrices } from '@/features/billing/billing-format';
import { Heading, Tile, useDisplayPreferences } from '@/features/shared/ui';
import { FeatureList } from './feature-list';
import type { ComparedPlan } from './plan-comparison';
import { buildPlanHighlights } from './plan-highlights';

interface PlanCardsProps {
  plans: readonly ComparedPlan[];
  /** Which group each feature is in, from the plans API: how each card groups and counts its features. */
  featureGroups: readonly PlanFeatureGroupDto[];
  /** The button or note at the foot of each card's price, which differs by page. */
  renderAction: (plan: LeaguePlan) => ReactNode;
  /** Each plan's contest expansion prices, shown under its price when given (#973). */
  expansion?: Pick<LeaguePlanListResponse, 'expansionPrices' | 'paymentsEnabled'>;
}

/**
 * One card per plan, lowest first (#971): name, who it is for, price, the page's action, then
 * what the plan adds to the one below. Every card has the same rows in the same order, so they
 * line up side by side; on a phone they stack.
 *
 * There are no plan prices yet: the lowest plan is $0 and every other plan is free for now. Yearly
 * prices come with payments (#931). A contest expansion's price is shown when given.
 */
export function PlanCards({ expansion, featureGroups, plans, renderAction }: PlanCardsProps) {
  const { locale } = useDisplayPreferences();
  const highlights = buildPlanHighlights(plans, featureGroups, locale);
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="plan-cards">
      {highlights.map((card, index) => (
        <Tile data-testid={`plan-card-${card.plan}`} key={card.plan} padding="md">
          <div className="flex flex-col gap-4">
            <div className="space-y-1">
              <Heading level={3} variant="card" size="2xl">{enumLabel('LeaguePlan', card.plan)}</Heading>
              <p className="min-h-10 text-sm text-muted-foreground">{enumLine('LeaguePlan', card.plan)}</p>
            </div>
            <p className="flex items-baseline gap-1.5" data-testid={`plan-card-${card.plan}-price`}>
              <span className="font-display text-3xl font-bold text-foreground">{index === 0 ? '$0' : displayString('page.plans.planCardsFree')}</span>
              {index === 0 ? null : <span className="text-sm text-muted-foreground">{displayString('page.plans.planCardsForNow')}</span>}
            </p>
            {renderAction(card.plan)}
            {expansion && expansion.expansionPrices[card.plan].length > 0 ? (
              <div className="space-y-1 text-sm" data-testid={`plan-card-${card.plan}-expansion`}>
                <p className="text-foreground">{displayString('page.plans.planCardsBiggerContests', { prices: describeExpansionPrices(expansion.expansionPrices[card.plan], locale) })}</p>
                {expansion.paymentsEnabled ? null : <p className="text-muted-foreground">{displayString('page.plans.planCardsExpandingIsFree')}</p>}
              </div>
            ) : null}
            <div className="border-t border-border pt-4">
              <FeatureList
                features={card.lines}
                label={card.adds === null ? displayString('page.plans.planCardsIncluded') : displayString('page.plans.planCardsEverythingIn', { plan: enumLabel('LeaguePlan', card.adds) })}
                testId={`plan-card-${card.plan}-highlights`}
              />
            </div>
          </div>
        </Tile>
      ))}
    </div>
  );
}
