import type { LinkProps } from 'react-router';
import type { LeaguePlan } from '@poolmaster/contract';
import { displayString, enumLabel, enumLine } from '@poolmaster/contract/display-strings';
import { Button, Chip, Heading, LinkButton, Row, Text, Tile } from '@/features/shared/ui';
import { FeatureList } from './feature-list';

/** What stands under a card's price: the one thing to do with the plan, or the one word on it. */
export type PlanCardAction =
  /** A mark instead of a button: "Your plan" (`isCurrent`), or "Coming soon". */
  | { kind: 'mark'; words: string; isCurrent?: boolean; testId: string }
  /** A page to go to. `state` is the router's. */
  | { kind: 'goes'; label: string; to: LinkProps['to']; state?: unknown; testId: string }
  /** Something the page opens, such as its question about the move. `isMain` is the gold button; `isHeld` while a move is being saved. */
  | { kind: 'opens'; label: string; opens: () => void; isMain: boolean; isHeld: boolean; testId: string };

/** One plan's card, as its page read it and worded it. */
export interface PlanCard {
  plan: LeaguePlan;
  /** The price as the card shows it, with the muted words after it: "Free", "for now". */
  price: { words: string; note?: string };
  /** Null while the page cannot say yet what the plan offers this viewer. */
  action: PlanCardAction | null;
  /** What a bigger contest costs on this plan, and a note under it. Left out, the card has no such lines. */
  biggerContests?: { words: string; note?: string };
  /** The plan below, whose card this one adds to ("Everything in Pro, plus"), or null for the lowest. */
  adds: LeaguePlan | null;
  /** What the plan has beyond the one it adds to, a line each. */
  lines: readonly string[];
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
  }
}

/**
 * One card per plan, in the order given (#971): name, who it is for, price, the page's action, then
 * what the plan adds to the one below. Every card has the same rows in the same order, so they
 * line up side by side; on a phone they stack. The page hands over each card's facts and words:
 * the cards choose no feature, price or action.
 */
export function PlanCards({ cards }: { cards: readonly PlanCard[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="plan-cards">
      {cards.map((card) => (
        <Tile data-testid={`plan-card-${card.plan}`} key={card.plan} padding="md">
          <div className="flex flex-col gap-4">
            <div className="space-y-1">
              <Heading level={3} variant="card" size="2xl">{enumLabel('LeaguePlan', card.plan)}</Heading>
              <div className="min-h-10"><Text as="p" variant="meta">{enumLine('LeaguePlan', card.plan)}</Text></div>
            </div>
            <p className="flex items-baseline gap-1.5" data-testid={`plan-card-${card.plan}-price`}>
              <span className="font-display text-3xl font-bold text-foreground">{card.price.words}</span>
              {card.price.note === undefined ? null : <Text variant="meta">{card.price.note}</Text>}
            </p>
            {card.action === null ? null : <CardAction action={card.action} />}
            {card.biggerContests === undefined ? null : (
              <div className="space-y-1" data-testid={`plan-card-${card.plan}-expansion`}>
                <Text as="p" tone="default">{card.biggerContests.words}</Text>
                {card.biggerContests.note === undefined ? null : <Text as="p" variant="meta">{card.biggerContests.note}</Text>}
              </div>
            )}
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
