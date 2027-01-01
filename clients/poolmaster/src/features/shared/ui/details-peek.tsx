import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { DETAILS_PEEK_HOVER_DELAY_MS } from "./popover-timing";
import { cn } from "./class-names";
import { FactList } from "./fact-list";
import { InfoPopover } from "./info-popover";
import { SectionFooterLink } from "./section-footer-link";

export type DetailsPeekProps = {
  /** The peek card, usually a `PeekCard`, or a component that reads its data and draws one. */
  children: ReactNode;
  /** What the button shows instead of the (i), such as an entry's status glyph. */
  icon?: ReactNode;
  /** The button's accessible name: what the peek is about, such as "About Incubus 1". */
  label: string;
  onHoverStart?: () => void;
  testId: string;
  /**
   * `icon` is the (i) after a thing's name; `text` makes a value itself the way in, dotted
   * underneath, such as a team's wins on a leaderboard opening the games it played.
   * `count` is that look for a value on its own rather than in a table line (`CountPeek`).
   * `cell` makes a whole board cell the way in, such as a squares box opening its holder: the
   * `icon` is the cell's content, which draws its own look.
   */
  trigger?: "cell" | "count" | "icon" | "text";
};

/** A peek whose cell is laid out by the board that holds it. Not exported from `index.ts`. */
export function DetailsPeekFrame({
  children,
  className,
  icon,
  label,
  onHoverStart,
  testId,
  trigger = "icon",
}: DetailsPeekProps & { className?: string }) {
  return (
    <InfoPopover
      // The (i) places itself after its words and never makes their line taller, as a `HelpTip` does.
      className={trigger === "icon" ? "-my-2 shrink-0" : className}
      hoverDelayMs={DETAILS_PEEK_HOVER_DELAY_MS}
      icon={icon ?? <Info aria-hidden className="text-muted-foreground" size={16} />}
      label={label}
      onHoverStart={onHoverStart}
      padding="none"
      testId={testId}
      trigger={trigger}
    >
      {children}
    </InfoPopover>
  );
}

/**
 * Details (#1585 pattern 2): "who or what is this?" answered in place. An (i) after the name of
 * one thing on screen (an entry, an event, a golfer, a team) opens a light peek card about it.
 * A mouse resting on the icon opens it after a short delay, so scanning down a list does not
 * flash every row; keyboard and tap open it too. Its content mounts only when it opens, so a
 * peek that reads data reads it then; `onHoverStart` lets it start that read as the mouse
 * arrives, before the delay ends.
 *
 * - Props that matter: `label`; `onHoverStart` to start a read as the mouse arrives. It opens
 *   after a short hover delay, so scanning a list does not flash every row, and mounts its card
 *   only when it opens. `trigger="text"` makes a value itself the way in instead of the (i),
 *   dotted underneath, such as a game's score opening that game's stats; `icon` is then the value.
 *   `trigger="cell"` makes a whole board cell the way in, such as a squares box opening its
 *   holder; the cell's content is the `icon` and draws its own look. `PeekCard` takes `title`,
 *   `subtitle`, `facts` and one `link`. The (i) never makes its line taller. `EntryDetailsPeek` in `features/contests` is the product
 *   peek for an entry.
 */
export function DetailsPeek(props: DetailsPeekProps) {
  return <DetailsPeekFrame {...props} />;
}

/** What an open peek is about, at the top of its card. */
export function PeekTitle({ children, testId }: { children: ReactNode; testId?: string }) {
  return <span className="font-display text-base font-bold text-foreground" data-testid={testId}>{children}</span>;
}

export type PeekFact = { label: string; testId?: string; value: ReactNode };

/**
 * A peek card: the thing's name, a short subtitle, up to four label and value facts, and an
 * optional link on to its full page. Each fact's label must be unique within the card.
 */
export function PeekCard({
  facts,
  link,
  subtitle,
  testId,
  title,
}: {
  facts: readonly PeekFact[];
  link?: { label: string; testId: string; to: string };
  subtitle?: string;
  /** Also names the title (`-title`) and the subtitle (`-subtitle`). */
  testId?: string;
  title: string;
}) {
  return (
    <div className="text-sm" data-testid={testId}>
      <div className={cn("grid gap-0.5 px-4 py-3", (facts.length > 0 || link) && "border-b border-border")}>
        <PeekTitle testId={testId ? `${testId}-title` : undefined}>{title}</PeekTitle>
        {subtitle ? <span className="text-muted-foreground" data-testid={testId ? `${testId}-subtitle` : undefined}>{subtitle}</span> : null}
      </div>
      {/* No facts yet, such as a squares box before the draw, is a card of its name alone. */}
      {facts.length > 0 ? (
        <div className="px-4 py-2">
          <FactList
            density="compact"
            facts={facts.map((fact) => ({ id: fact.label, label: fact.label, testId: fact.testId, value: fact.value }))}
          />
        </div>
      ) : null}
      {link ? <SectionFooterLink label={link.label} testId={link.testId} to={link.to} /> : null}
    </div>
  );
}
