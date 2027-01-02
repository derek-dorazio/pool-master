import { Link } from "react-router";
import { ChoiceMark } from "./choice-mark";
import { cn } from "./class-names";

/**
 * One line of a `ChoiceList`: a link to the page with it chosen, marked `aria-current="page"`
 * while it is. `depth` indents it under the line before (a sport, its league, the league's
 * round); `tone` sets a heading line in the display face (`heading`), a quiet one such as
 * "+ 3 more" (`muted`), or a plain one.
 */
export type ChoiceListItem = {
  /** How many choices it holds, shown small at the line's end. */
  count?: number;
  depth?: 0 | 1 | 2;
  isChosen: boolean;
  label: string;
  /** A small mark after the label, named by this text on hover and for screen readers (`ChoiceMark`). */
  mark?: string;
  /** Runs as the link is followed, before the page shows the choice. */
  onClick?: () => void;
  testId?: string;
  to: string;
  tone?: "default" | "heading" | "muted";
};

const DEPTH_CLASS_NAMES = { 0: "pl-2", 1: "pl-4", 2: "pl-7" } as const;
const TONE_CLASS_NAMES = {
  default: "text-sm font-medium text-foreground",
  heading: "font-display text-sm font-bold text-foreground",
  muted: "text-sm font-medium text-muted-foreground",
} as const;

/**
 * Choices as a column of indented links in a card, such as every sport and league beside How to
 * Play's ways to play (#1701). The chosen line is bold on a navy tint with a gold edge, as a
 * navigation row marks where you are. Pass `className` for the column's place, such as
 * `sticky top-4`.
 *
 * - Props that matter: each item's `depth` and `tone` (`heading`, `muted`), and `mark`, a small
 *   tick named on hover (`ChoiceMark`), such as Create contest's sports leagues used this year.
 * - Don't: use it where each option needs a line to choose by and decides what the page below is
 *   (`ChoiceCards`), or for a value a form sends (`field.choice`).
 */
export function ChoiceList({
  "aria-label": ariaLabel,
  items,
  testId,
}: {
  "aria-label": string;
  items: readonly ChoiceListItem[];
  testId?: string;
}) {
  return (
    <nav aria-label={ariaLabel} className="rounded-lg border border-border bg-card p-2" data-testid={testId}>
      <ul className="space-y-0.5">
        {items.map((item, index) => (
          // Two lines can share a link: a sport and its "+ N more" both open the sport.
          <li key={`${index}:${item.to}`}>
            <Link
              aria-current={item.isChosen ? "page" : undefined}
              className={cn(
                "flex items-baseline justify-between gap-2 rounded-md border-l-4 py-1 pr-2 transition hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                DEPTH_CLASS_NAMES[item.depth ?? 0],
                TONE_CLASS_NAMES[item.tone ?? "default"],
                item.isChosen ? "border-primary bg-foreground/10 font-bold text-foreground" : "border-transparent",
              )}
              data-testid={item.testId}
              onClick={item.onClick}
              replace
              to={item.to}
            >
              <span className="inline-flex min-w-0 items-center gap-1">
                {item.label}
                {item.mark === undefined ? null : <ChoiceMark label={item.mark} testId={item.testId === undefined ? undefined : `${item.testId}-mark`} />}
              </span>
              {item.count === undefined ? null : (
                <>
                  {" "}
                  <span className={cn("shrink-0 font-body text-xs font-medium tabular-nums", item.isChosen ? "text-foreground" : "text-muted-foreground")}>{item.count}</span>
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
