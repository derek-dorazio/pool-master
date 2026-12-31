import { useEffect, useId, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "./class-names";
import { Heading } from "./heading";
import { TileFrame } from "./tile";
import { hasActions, type ActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/**
 * A hero (#1763): the navy panel League Home leads with, one per contest that matters now. Its
 * top edge says what kind it is (red for live, gold for open), a link over the whole tile opens
 * `to` beneath its buttons, so a button is never inside a link, and the buttons sit on their own
 * row at the bottom. Highlighted, it takes a ring and scrolls into view.
 */
export function HeroTile({
  actions,
  children,
  edge,
  eyebrow,
  isHighlighted = false,
  testId,
  title,
  to,
}: {
  /** The tile's actions, as `actionOf` data, the main one first. A node the page drew is the old form. */
  actions?: ActionSlotValue;
  children?: ReactNode;
  edge: "live" | "open";
  /** The line over the title. */
  eyebrow: ReactNode;
  isHighlighted?: boolean;
  testId: string;
  title: string;
  to: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (isHighlighted) {
      ref.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [isHighlighted]);

  return (
    <TileFrame
      aria-labelledby={titleId}
      as="section"
      className={cn("relative flex flex-col gap-3", isHighlighted ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : undefined)}
      data-highlighted={isHighlighted || undefined}
      data-testid={testId}
      edge={edge}
      radius="panel"
      ref={ref}
      variant="inverse"
    >
      <Link
        aria-labelledby={titleId}
        className="absolute inset-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        data-testid={`${testId}-link`}
        to={to}
      />
      {eyebrow}
      <Heading data-testid={`${testId}-name`} id={titleId} level={2} size="xl" tone="inherit" variant="card">{title}</Heading>
      {children}
      {hasActions(actions) ? <div className="relative mt-auto flex flex-wrap items-center gap-3" data-testid={`${testId}-actions`}><ActionSlot about={title} actions={actions} place="hero" testId={`${testId}-actions`} /></div> : null}
    </TileFrame>
  );
}
