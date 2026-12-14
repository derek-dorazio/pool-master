import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./class-names";

const tileVariants = cva("border", {
    variants: {
      variant: {
        default: "border-border bg-card",
        section: "border-border bg-card",
        subtle: "border-border bg-background",
        warning:
          "border-[color:var(--status-warning-border)] bg-[var(--status-warning-surface)] [color:var(--status-warning-text)]",
        danger:
          "border-[color:var(--status-danger-border)] bg-[var(--status-danger-surface)] [color:var(--status-danger-text)]",
        interactive:
          "border-border bg-[var(--workflow-default-surface)] transition hover:border-[color:var(--status-active-border)] hover:bg-[var(--workflow-default-hover-surface)]",
        /** The navy panel: a hero, a featured card, the next thing to do. */
        inverse: "border-inverse-border bg-surface-inverse text-on-inverse",
        /** The darker navy, for a panel inside a navy panel or a strip that sits apart. */
        inverseDeep: "border-inverse-border bg-surface-inverse-deep text-on-inverse",
      },
    padding: {
      none: "p-0",
      sm: "p-4",
      // Phones get less padding: cards nest, and every level would otherwise take 48px of a
      // 390px screen.
      md: "p-4 sm:p-6",
      lg: "p-5 sm:p-8",
    },
    /**
     * A 4px top edge that says what a hero is about at a glance (#1763): `live` red for a contest
     * under way, `open` gold for one taking entries. Both read on the navy in either mode.
     */
    edge: {
      none: "",
      live: "border-t-4 border-t-[color:var(--text-danger)]",
      open: "border-t-4 border-t-[color:var(--accent-primary)]",
    },
    radius: {
      /** The one content corner, 8px, the same as `SectionCard` and `Notice`. */
      sm: "rounded-lg",
      /**
       * The larger corner, only for a panel that stands apart from the content: reached only
       * through `PanelCard`, never as a prop (rules/ux-rules.md §12 item 13).
       */
      panel: "rounded-2xl",
    },
  },
  defaultVariants: {
    edge: "none",
    padding: "md",
    radius: "sm",
    variant: "default",
  },
});

type TileFrameProps = ComponentProps<"div"> &
  VariantProps<typeof tileVariants> & {
    /** `section` when the tile is a labelled region of the page, such as a hero. */
    as?: "div" | "section";
  };

function TileFrame({ as: Tag = "div", className, edge, padding, radius, variant, ...props }: TileFrameProps) {
  return (
    <Tag
      className={cn(tileVariants({ className, edge, padding, radius, variant }))}
      {...props}
    />
  );
}

/** A tile's props: the corner is not one of them. Content tiles have the one 8px corner. */
export type TileProps = Omit<TileFrameProps, "radius">;

/** A content tile, with the one 8px content corner (the same as `SectionCard` and `Notice`). */
export function Tile(props: TileProps) {
  return <TileFrame {...props} radius="sm" />;
}

/**
 * A panel that stands apart from the content, with the larger 16px corner. The only way to the
 * panel corner: rules/ux-rules.md §12 item 13 *One section look* names where a panel belongs, so
 * a new use is one a reviewer sees by name.
 */
export function PanelCard(props: TileProps) {
  return <TileFrame {...props} radius="panel" />;
}
