import { cva } from "class-variance-authority";
import type { ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import { cn } from "./class-names";
import { TILE_PADDING, type TilePadding } from "./tile-styles";

const linkTileVariants = cva(
  "block h-full rounded-lg border bg-[var(--workflow-default-surface)] transition hover:border-[color:var(--status-active-border)] hover:bg-[var(--workflow-default-hover-surface)] active:border-[color:var(--status-active-border)] active:bg-[var(--workflow-default-hover-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
  {
    variants: {
      emphasis: {
        normal: "border-border",
        featured: "border-primary",
      },
      padding: TILE_PADDING,
    },
  },
);

type LinkTileProps = {
  /** What the tile shows. Never a button or a second link: the whole tile is already one. */
  children: ReactNode;
  /** `featured` is the gold edge on the one tile of a set to look at first, such as the next event. */
  emphasis?: "featured" | "normal";
  /** The link's spoken name, when the tile's own words do not make a good one. */
  label?: string;
  padding?: TilePadding;
  testId?: string;
  /** The page the tile opens. */
  to: LinkProps["to"];
};

/**
 * A tile that is one link: a coming-up event, a contest format, a calendar entry. It fills its
 * `Grid` cell, so tiles in a row are one height, and owns its hover, press and focus looks. A line
 * in a list is a `SectionRow` with `to`; the screen's call to action is a `LinkButton`; a tile that
 * opens in place is an `ExpandableTile`; one option to pick is a `ChoiceCard`; a tile with a
 * button or link inside is a `Tile`.
 *
 * - Use when: a whole card goes to one place: a coming-up event, a contest format, a calendar
 *   entry.
 * - Don't use when: it is a line in a list (`SectionRow` with `to`), the screen's call to action
 *   (`LinkButton`), a tile that opens in place (`ExpandableTile`), one of several options to pick
 *   (`ChoiceCard`), or it holds a button or a second link (a `Tile` with a `LinkButton` in it).
 * - Props that matter: `to`; `emphasis="featured"`, the gold edge on the one tile to look at
 *   first; `label`, the spoken name when its own words do not make a good one; `padding`.
 * - Don't: wrap a `Tile` in a `Link`, or put a class on a `Link`.
 */
export function LinkTile({ children, emphasis = "normal", label, padding = "md", testId, to }: LinkTileProps) {
  return (
    <Link aria-label={label} className={cn(linkTileVariants({ emphasis, padding }))} data-testid={testId} to={to}>
      {children}
    </Link>
  );
}
