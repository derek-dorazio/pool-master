import type { LinkProps } from 'react-router';
import { LeaguePlanPricing } from '@poolmaster/contract';
import { displayString, enumLabel, enumLine } from '@poolmaster/contract/display-strings';
import type { ComparedPlanDto, Options, PlanFeatureGroupDto, UpdateLeaguePlanData, UpdateLeaguePlanResponse } from '@/lib/api';
import { Button, Chip, Heading, LinkButton, Row, Text, Tile, useDisplayPreferences, type ButtonAction, type StatedRefusal } from '@/features/shared/ui';
import { formatPlanCapHighlight } from '../plan-labels';
import { FeatureList } from './feature-list';
import { planFeatureLines } from './plan-feature-lines';

/** What stands under a card's price: the one thing to do with the plan, or the one word on it. */
export type PlanCardAction =
  /** A mark instead of a button: "Your plan" (`isCurrent`), or "Coming soon". */
  | { kind: 'mark'; words: string; isCurrent?: boolean; testId: string }
  /** A page to go to. `state` is the router's. */
  | { kind: 'goes'; label: string; to: LinkProps['to']; state?: unknown; testId: string }
  /** Something the page opens, such as its question about the move. `isMain` is the gold button; `isHeld` while a move is being saved. */
  | { kind: 'opens'; label: string; opens: () => void; isMain: boolean; isHeld: boolean; testId: string }
  /** The move itself, which asks first. `isMain` is the gold button; `refusal` is why the API says the league takes no move now. */
  | { kind: 'moves'; label: string; action: PlanMove; isMain: boolean; refusal: StatedRefusal | null; testId: string };

/** The write that moves a league to a plan, with its request, as the page defines it. */
type PlanMove = ButtonAction<UpdateLeaguePlanResponse, Options<UpdateLeaguePlanData>, undefined>;

/** One plan's card: the plan as the API sends it, and what its page says of it. */
export interface PlanCard {
  plan: Pick<ComparedPlanDto, 'plan' | 'pricing' | 'adds'>;
  /** Null while the page cannot say yet what the plan offers this viewer. */
  action: PlanCardAction | null;
  /** What a bigger contest costs on this plan, and a note under it. Left out, the card has no such lines. */
  biggerContests?: { words: string; note?: string };
}

/** The muted words after a price: none for a plan that is simply free. */
function priceNote(pricing: LeaguePlanPricing): string | null {
  switch (pricing) {
    case LeaguePlanPricing.FREE:
      return null;
    case LeaguePlanPricing.FREE_FOR_NOW:
      return displayString('page.plans.planCardsForNow');
  }
}

/** What a plan adds to the one below, a line each: its limits, every contest type on the lowest plan, then its features. */
function additionLines({ caps, comparedWith, features }: ComparedPlanDto['adds'], featureGroups: readonly PlanFeatureGroupDto[], locale: string): string[] {
  const isLowest = comparedWith === null;
  return [
    ...caps.map(({ cap, limit }) => formatPlanCapHighlight(cap, limit, locale)),
    ...(isLowest ? [displayString('page.plans.everyContestType')] : []),
    ...planFeatureLines(features, featureGroups, !isLowest),
  ];
}

/** A card's action, drawn. The card owns how each kind looks. */
function CardAction({ action }: { action: PlanCardAction }) {
  switch (action.kind) {
    case 'mark':
      return <Row><Chip data-testid={action.testId} tone={action.isCurrent ? 'active' : undefined}>{action.words}</Chip></Row>;
    case 'goes':
      return <LinkButton data-testid={action.testId} state={action.state} to={action.to}>{action.label}</LinkButton>;
    case 'opens':
      return <Button data-testid={action.testId} disabled={action.isHeld} onClick={action.opens} variant={action.isMain ? 'primary' : 'secondary'}>{action.label}</Button>;
    case 'moves':
      return <Button action={action.action} data-testid={action.testId} refusal={action.refusal} variant={action.isMain ? 'primary' : 'secondary'}>{action.label}</Button>;
  }
}

/**
 * One card per plan, in the order given (#971): name, who it is for, price, the page's action, then
 * what the plan adds to the one below. Every card has the same rows in the same order, so they
 * line up side by side; on a phone they stack. What a plan adds and its kind of price are the API's
 * (#4510); the page hands over the action. The cards only fold a long group of features into one
 * counted line.
 */
export function PlanCards({ cards, featureGroups }: {
  cards: readonly PlanCard[];
  /** Which group each feature is in, from the plans API. */
  featureGroups: readonly PlanFeatureGroupDto[];
}) {
  const { locale } = useDisplayPreferences();
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="plan-cards">
      {cards.map(({ plan: { adds, plan, pricing }, action, biggerContests }) => (
        <Tile data-testid={`plan-card-${plan}`} key={plan} padding="md">
          <div className="flex flex-col gap-4">
            <div className="space-y-1">
              <Heading level={3} variant="card" size="2xl">{enumLabel('LeaguePlan', plan)}</Heading>
              <div className="min-h-10"><Text as="p" variant="meta">{enumLine('LeaguePlan', plan)}</Text></div>
            </div>
            <p className="flex items-baseline gap-1.5" data-testid={`plan-card-${plan}-price`}>
              <Text size="headline" tone="default" variant="display">{enumLabel('LeaguePlanPricing', pricing)}</Text>
              {priceNote(pricing) === null ? null : <Text variant="meta">{priceNote(pricing)}</Text>}
            </p>
            {action === null ? null : <CardAction action={action} />}
            {biggerContests === undefined ? null : (
              <div className="space-y-1" data-testid={`plan-card-${plan}-expansion`}>
                <Text as="p" tone="default">{biggerContests.words}</Text>
                {biggerContests.note === undefined ? null : <Text as="p" variant="meta">{biggerContests.note}</Text>}
              </div>
            )}
            <div className="border-t border-border pt-4">
              <FeatureList
                features={additionLines(adds, featureGroups, locale)}
                label={adds.comparedWith === null ? displayString('page.plans.planCardsIncluded') : displayString('page.plans.planCardsEverythingIn', { plan: enumLabel('LeaguePlan', adds.comparedWith) })}
                testId={`plan-card-${plan}-highlights`}
              />
            </div>
          </div>
        </Tile>
      ))}
    </div>
  );
}
