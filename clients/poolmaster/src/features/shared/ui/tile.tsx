import { cva, type VariantProps } from "class-variance-authority";
import { useState, type ComponentProps } from "react";
import { cn } from "./class-names";
import { TILE_PADDING } from "./tile-styles";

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
        /** The navy panel: a hero, a featured card, the next thing to do. */
        inverse: "border-inverse-border bg-surface-inverse text-on-inverse",
        /** The darker navy, for a panel inside a navy panel or a strip that sits apart. */
        inverseDeep: "border-inverse-border bg-surface-inverse-deep text-on-inverse",
      },
    padding: TILE_PADDING,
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

/**
 * A content tile, with the one 8px content corner (the same as `SectionCard` and `Notice`).
 *
 * - Use when: a card that is not a page section: a landing tile, a panel, a frame for a list.
 * - Don't use when: the box has a title; that is a `SectionCard`.
 * - Props that matter: `variant` (`subtle`; `inverse` or `inverseDeep` for a navy panel);
 *   `padding` (`sm`, or `none` plus your own). A `Tile` always has the one 8px content corner; the
 *   larger corner is `PanelCard` (the same props), only for the panels `rules/ux-rules.md` §12
 *   item 13 names. A page never types `rounded-2xl`, `rounded-3xl` or `rounded-4xl`.
 * - `PanelCard` with `photo`: a sport's photo across the top of the one panel that opens a page,
 *   one to a page, with the title below it. The photo is decoration; the card owns its crop,
 *   corner and padding, so it takes no `padding` or `className`. Don't use it for a card in the
 *   page's content (`SectionCard`, `Tile`), a picture that carries information (its own named
 *   picture with alt text), a logo or an avatar (`Icon`, `TrophyMark`), or text over a picture.
 */
export function Tile(props: TileProps) {
  return <TileFrame {...props} radius="sm" />;
}

type PanelPhotoProps = {
  /** The picture's address, 1200 by 480: for a sport's photo, `sportHeaderImagePath`. */
  src: string;
  testId?: string;
};

/** The photo across a panel's top. One that will not load is taken away, not left as a broken mark. */
function PanelPhoto({ src, testId }: PanelPhotoProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) {
    return null;
  }
  // The width and height hold its place while it loads, so the page does not jump.
  return <img alt="" className="aspect-[5/2] w-full object-cover" data-testid={testId} height={480} onError={() => setFailedSrc(src)} src={src} width={1200} />;
}

type PhotoPanelProps = Omit<TileProps, "className" | "padding" | "style"> & {
  /**
   * A sport's photo across the top of the one panel that opens a page, cropped to 5:2 from its
   * centre, with the content below it. It is decoration with an empty `alt`: never the only place
   * a fact is shown, never under text, and one to a page. The card owns the crop, the corner and
   * the padding under it. A picture that carries information is a named picture with its own alt
   * text, and a card inside the page's content (`SectionCard`, `Tile`) has no photo.
   */
  photo: PanelPhotoProps;
  className?: never;
  padding?: never;
  style?: never;
};

export type PanelCardProps = (TileProps & { photo?: never }) | PhotoPanelProps;

/**
 * A panel that stands apart from the content, with the larger 16px corner. The only way to the
 * panel corner: rules/ux-rules.md §12 item 13 *One section look* names where a panel belongs, so
 * a new use is one a reviewer sees by name.
 */
export function PanelCard({ children, photo, ...props }: PanelCardProps) {
  if (photo === undefined) {
    return <TileFrame {...props} radius="panel">{children}</TileFrame>;
  }
  return (
    <TileFrame {...props} className="overflow-hidden" padding="none" radius="panel">
      <PanelPhoto {...photo} />
      <div className={TILE_PADDING.lg}>{children}</div>
    </TileFrame>
  );
}
