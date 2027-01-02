import { ChevronDown } from "lucide-react";
import { useContext, useId, useState, type ReactNode, type Ref } from "react";
import { hasActions, type ActionData } from "./action-data";
import { ActionSlot } from "./action-slot";
import { cn } from "./class-names";
import { RowFocusContext } from "./row-focus";

type ExpandableRowLook = "bar" | "card" | "row";

/**
 * Expand (more-info pattern 3): "show me the breakdown". A row with a chevron at its right end;
 * clicking or tapping anywhere on it opens its breakdown in place beneath it, and it stays open
 * until closed, so several rows can be open to compare. It never opens on hover.
 *
 * The whole row is one button laid over the summary, so the summary can carry a button or link
 * of its own (an entry's (i) peek) that sits above it and keeps working.
 *
 * Uncontrolled by default (`defaultOpen`); a page that must keep rows open across reloads of its
 * data passes `isOpen` and `onToggle`.
 *
 * In a list where only some rows have something to open, a row given no `children` is the same bar
 * with no chevron: it cannot be pressed and does not tint.
 *
 * Rows that can come and go while the page is open stand in `ExpandableRows`, which keeps the
 * keyboard's place. What a row opens is outside that list: a row drawn in there is not one of its rows.
 *
 * - Props that matter: `summary`, `label`, `defaultOpen`, or `isOpen` with `onToggle` when the
 *   caller owns it. The summary can hold its own button or link, such as a peek. `actions` are
 *   `actionOf` data at the row's end, each a target of its own beside the one that opens the row.
 */
export function ExpandableRow({
  about,
  actions,
  children,
  defaultOpen = false,
  isOpen: controlledIsOpen,
  label,
  look = "row",
  onToggle,
  rowTestId,
  summary,
  testId,
  toggleRef,
  toggleTestId,
}: {
  /** What the row is, in words ("Big Dawgs"): the "⋯" its actions fold into then says so to a screen reader. */
  about?: string;
  /** The row's own actions, as `actionOf` data. */
  actions?: readonly ActionData[];
  defaultOpen?: boolean;
  isOpen?: boolean;
  /**
   * `row` is a plain section row; `bar` is the shaded bar that heads a leaderboard entry; `card`
   * is the roomier head of a card that opens, such as a tier of the picks.
   */
  look?: ExpandableRowLook;
  onToggle?: () => void;
  /** The clickable row's test id; `<testId>-row` when left out. */
  rowTestId?: string;
  /** What the row shows open or closed: its name, facts and figure. */
  summary: ReactNode;
  testId?: string;
  /** The toggle button itself, for a page that moves focus to the row it opens next. */
  toggleRef?: Ref<HTMLButtonElement>;
  /** The toggle button's test id; `<testId>-toggle` when left out. */
  toggleTestId?: string;
} & (
  | {
    /** The breakdown, shown only while open. */
    children: ReactNode;
    /** The toggle's accessible name: what opens, such as "Picks for Incubus 1". */
    label: string;
  }
  | { children?: undefined; label?: undefined }
)) {
  const [ownIsOpen, setOwnIsOpen] = useState(defaultOpen);
  const rowFocus = useContext(RowFocusContext);
  const opens = children !== undefined;
  const isOpen = opens && (controlledIsOpen ?? ownIsOpen);
  const panelId = useId();
  const toggle = () => {
    if (controlledIsOpen === undefined) {
      setOwnIsOpen((open) => !open);
    }
    onToggle?.();
  };

  return (
    <div data-open={isOpen || undefined} data-testid={testId} {...rowFocus}>
      <div
        className={cn(
          "relative flex items-center gap-3 px-4",
          opens ? "transition hover:bg-row-hover" : undefined,
          look === "bar" ? "bg-muted py-3" : look === "card" ? "py-4" : "py-2",
          isOpen ? "border-b border-border" : undefined,
        )}
        data-testid={rowTestId ?? (testId ? `${testId}-row` : undefined)}
      >
        {opens ? <button
          aria-controls={panelId}
          aria-expanded={isOpen}
          aria-label={label}
          className="absolute inset-0 rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-testid={toggleTestId ?? (testId ? `${testId}-toggle` : undefined)}
          onClick={toggle}
          ref={toggleRef}
          type="button"
        /> : null}
        {/* Taps on the summary fall through to the toggle; its own buttons and links stay live. */}
        <div className="pointer-events-none relative min-w-0 flex-1 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
          {summary}
        </div>
        {hasActions(actions) ? (
          // Beside the button that opens the row, never inside it, and above it, so each keeps its own press.
          <div className="relative flex flex-none items-center gap-2" data-testid={testId ? `${testId}-actions` : undefined}><ActionSlot about={about} actions={actions} place="row" /></div>
        ) : null}
        {opens ? <ChevronDown
          aria-hidden
          className={cn("pointer-events-none relative size-4 flex-none text-muted-foreground transition-transform", isOpen ? "rotate-180" : undefined)}
        /> : null}
      </div>
      {isOpen ? (
        <div data-testid={testId ? `${testId}-details` : undefined} id={panelId}>
          <RowFocusContext value={null}>{children}</RowFocusContext>
        </div>
      ) : null}
    </div>
  );
}
