import { cn } from "./class-names";

/**
 * Where a button sits, never how it looks: its look is `variant`, `size` and `layout`, and a look
 * they don't offer is a new variant here. So a button takes no `className` or `style` (#1615, #3163).
 */
export type ButtonPlacement = {
  /** `full`: its container's width. `fullOnPhone`: full on a phone, its own width from `sm` up. */
  width?: "full" | "fullOnPhone";
  /** Keeps its own width in a flex row that runs short. */
  noShrink?: boolean;
  /** Pushed to the end of its flex row. */
  atRowEnd?: boolean;
  /** Space above it, from the content it follows. */
  spaceAbove?: boolean;
  /** A little space after it, from the text it leads. */
  spaceAfter?: boolean;
  /** Sits in a line of text without making the line taller: pulls back 4px (`sm`) or 8px (`md`) top and bottom. */
  inLine?: "sm" | "md";
};

const PLACEMENT_WIDTH = { full: "w-full", fullOnPhone: "w-full sm:w-auto" } as const;
const PLACEMENT_IN_LINE = { sm: "-my-1", md: "-my-2" } as const;

export function placementClassName(placement: ButtonPlacement | undefined) {
  if (!placement) return undefined;
  return cn(
    placement.width ? PLACEMENT_WIDTH[placement.width] : null,
    placement.noShrink ? "shrink-0" : null,
    placement.atRowEnd ? "ml-auto" : null,
    placement.spaceAbove ? "mt-3" : null,
    placement.spaceAfter ? "mr-1" : null,
    placement.inLine ? PLACEMENT_IN_LINE[placement.inLine] : null,
  );
}
