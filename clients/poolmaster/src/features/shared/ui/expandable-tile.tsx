import type { ReactNode } from "react";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";
import { TileFrame } from "./tile";
import { hasActions, type ActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/**
 * A tile whose face is one button that opens it: open, it spans the whole grid row, takes the
 * primary border and shows its details under a rule. The caller owns which tile is open.
 * `actions` sit on their own row at the closed tile's bottom right, beside the face's button
 * rather than inside it, so each is a control of its own (#1701: a commissioner's "+ Create").
 *
 * - Props that matter: `face`, `isOpen` and `onToggle` (the caller owns which tile is open),
 *   `actions` on their own row so each stays a control of its own.
 */
export function ExpandableTile({
  actions,
  children,
  face,
  id,
  isOpen,
  onToggle,
  testId,
}: {
  /** The closed tile's own actions, as `actionOf` data; none while open. A node the page drew is the old form. */
  actions?: ActionSlotValue;
  /** The details, shown only while open. */
  children: ReactNode;
  /** What the closed tile shows: its picture, name and line. */
  face: ReactNode;
  /** The tile's anchor, for a page that scrolls to it. */
  id?: string;
  isOpen: boolean;
  onToggle: () => void;
  testId: string;
}) {
  return (
    <TileFrame
      className={cn("flex flex-col gap-3", isOpen ? "col-span-full" : null)}
      data-testid={testId}
      emphasis={isOpen ? "featured" : "none"}
      id={id}
      padding="none"
    >
      <button
        aria-expanded={isOpen}
        className={cn(buttonVariants({ layout: "row", size: "auto", variant: "ghost" }), "flex-col items-stretch gap-2 rounded-2xl p-2 font-normal")}
        data-testid={`${testId}-toggle`}
        onClick={onToggle}
        type="button"
      >
        {face}
      </button>
      {hasActions(actions) && !isOpen ? (
        <div className="-mt-2 flex justify-end px-2 pb-2" data-testid={`${testId}-actions`}><ActionSlot actions={actions} place="tile" testId={`${testId}-actions`} /></div>
      ) : null}
      {isOpen ? (
        <div className="space-y-3 border-t border-border px-3 pb-3 pt-3 text-sm" data-testid={`${testId}-details`}>
          {children}
        </div>
      ) : null}
    </TileFrame>
  );
}
