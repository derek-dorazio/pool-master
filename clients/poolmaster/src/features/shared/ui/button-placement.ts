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
};

const PLACEMENT_WIDTH = { full: "w-full", fullOnPhone: "w-full sm:w-auto" } as const;

export function placementClassName(placement: ButtonPlacement | undefined) {
  if (!placement) return undefined;
  return cn(
    placement.width ? PLACEMENT_WIDTH[placement.width] : null,
    placement.noShrink ? "shrink-0" : null,
    placement.atRowEnd ? "ml-auto" : null,
  );
}
