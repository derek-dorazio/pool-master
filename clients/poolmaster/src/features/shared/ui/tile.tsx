import { cva, type VariantProps } from "class-variance-authority";
import { useState, type ComponentProps } from "react";
import type { ActionData } from "./action-data";
import { ActionSlot } from "./action-slot";
import { cn, type Unstyled } from "./class-names";
import { Eyebrow, type EyebrowProps } from "./eyebrow";
import { HeadingFrame } from "./heading";
import { FOCUS_FRAME } from "./row-focus";
import { TILE_PADDING } from "./tile-styles";

const tileVariants = cva("border", {
    variants: {
      variant: {
        default: "border-border bg-card focus-ring",
        section: "border-border bg-card focus-ring",
        subtle: "border-border bg-background focus-ring",
        warning:
          "border-[color:var(--status-warning-border)] bg-[var(--status-warning-surface)] [--surface-fill:var(--status-warning-surface)] [color:var(--status-warning-text)] focus-ring",
        danger:
          "border-[color:var(--status-danger-border)] bg-[var(--status-danger-surface)] [--surface-fill:var(--status-danger-surface)] [color:var(--status-danger-text)] focus-ring",
        /** The navy panel: a hero, a featured card, the next thing to do. Its ring is inside, on its own navy, whose colours it has. */
        inverse: "border-inverse-border bg-surface-inverse text-on-inverse focus-ring-inset",
        /** The darker navy, for a panel inside a navy panel or a strip that sits apart. */
        inverseDeep: "border-inverse-border bg-surface-inverse-deep text-on-inverse focus-ring-inset",
      },
    padding: TILE_PADDING,
    /** The colour of the whole border, for the one tile that is not like its neighbours. */
    emphasis: {
      none: "",
      /** Gold: the one of a set to look at first, as on a `LinkTile`. */
      featured: "border-primary",
      /** A paler gold: the viewer's own. Never the only sign of it: its "Yours" mark or name says so too. */
      mine: "border-primary/40",
      /**
       * A red edge on the normal fill: what is in it needs putting right before going on, and words
       * in it say so. `variant="danger"` is the red fill, for an area whose action destroys something.
       */
      danger: "border-destructive",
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
    emphasis: "none",
    padding: "md",
    radius: "sm",
    variant: "default",
  },
});

export type TileFrameProps = ComponentProps<"div"> &
  VariantProps<typeof tileVariants> & {
    /** `section` when the tile is a labelled region of the page, such as a hero. */
    as?: "div" | "section";
  };

/**
 * A tile that says which surface it is (`data-surface`), so the theme gives the pieces inside a
 * navy one their navy colours. It still takes classes, only for the shared pieces drawn on one. `index.ts` does not
 * export it: a page has `Tile` and `PanelCard`, which take none.
 */
export function TileFrame({ as: Tag = "div", className, edge, emphasis, padding, radius, variant, ...props }: TileFrameProps) {
  return (
    <Tag
      className={cn(tileVariants({ edge, emphasis, padding, radius, variant }), className)}
      {...props}
      {...FOCUS_FRAME}
      data-edge={edge === "none" ? undefined : edge ?? undefined}
      data-emphasis={emphasis === "none" ? undefined : emphasis ?? undefined}
      data-surface={variant === "inverse" || variant === "inverseDeep" ? "inverse" : "default"}
    />
  );
}

type TileLookProps = Unstyled<Omit<TileFrameProps, "radius" | "title">>;

/** A card's one or two actions, as `actionOf` data, the main one first. */
type TileFoot = ActionData | readonly [ActionData, ActionData];

/**
 * Where a titled card stands, which decides its title's look and its place in the page's outline:
 * straight under a section's title (level 3, the large card title), or in a named group of cards
 * inside a section (level 4, a smaller title).
 */
const CARD_TITLES = {
  section: { className: "space-y-4", heading: { level: 3, size: "xl", variant: "card" } },
  group: { className: "space-y-1", heading: { level: 4, variant: "subtitle" } },
} as const;

/** A card's title, drawn by the card. The small line over it is the card's kind. */
type TitledProps =
  | {
      title: string;
      /** Where the card stands: in a section (the default), or in a named group inside one. */
      titleIn?: keyof typeof CARD_TITLES;
      /** The small line over the title, such as the contest type of a ready-made setup. */
      eyebrow?: { icon?: EyebrowProps["icon"]; words: string };
    }
  | NoTitle;

/** A box without an action of its own has no title: with one it is a `SectionCard`. */
type NoTitle = { title?: undefined; titleIn?: undefined; eyebrow?: undefined };

type FootedTileProps = Omit<TileLookProps, "padding"> & TitledProps & {
  /**
   * The card's action, drawn at its bottom left whatever the height of what is above it, so the
   * buttons of a `Grid`'s row line up. At most two.
   */
  foot: TileFoot;
  /** A card with an action has room around it. */
  padding?: Exclude<TileLookProps["padding"], "none" | null>;
};

/** A tile's props. The corner is not one of them: content tiles have the one 8px corner. Nor is a class: what is in the tile lays itself out. */
export type TileProps = (TileLookProps & NoTitle & { foot?: undefined }) | FootedTileProps;

/**
 * Content with no padding around it reaches the edges, so the tile clips it to its corners. It
 * also stays inside its place: without `min-w-0` a wide table would stretch the tile, and the page.
 */
function clipFor(padding: TileProps["padding"]) {
  return padding === "none" ? "min-w-0 overflow-clip" : undefined;
}

/** A card's title over its content, each with the gap its place gives it. A card with no title is its content alone. */
function TitledContent({ children, eyebrow, title, titleIn = "section" }: Pick<FootedTileProps, "children" | "eyebrow" | "title" | "titleIn">) {
  if (title === undefined) return children;
  const { className, heading } = CARD_TITLES[titleIn];
  return (
    <div className="space-y-3">
      {eyebrow ? <Eyebrow icon={eyebrow.icon} tone="muted">{eyebrow.words}</Eyebrow> : null}
      <div className={className}>
        <HeadingFrame {...heading}>{title}</HeadingFrame>
        {children}
      </div>
    </div>
  );
}

/** The box with its content, and its foot pushed to the bottom when it has one: a grid makes the boxes of a row one height. */
function FilledTile({ children, eyebrow, foot, title, titleIn, ...frame }: TileProps & Pick<TileFrameProps, "radius"> & { "data-testid"?: string }) {
  if (foot === undefined) {
    return <TileFrame {...frame} className={clipFor(frame.padding)}>{children}</TileFrame>;
  }
  const testId = frame["data-testid"];
  return (
    <TileFrame {...frame} className="flex flex-col gap-3">
      <div className="min-w-0"><TitledContent eyebrow={eyebrow} title={title} titleIn={titleIn}>{children}</TitledContent></div>
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1" data-testid={testId ? `${testId}-foot` : undefined}>
        <ActionSlot actions={foot} place="tile" />
      </div>
    </TileFrame>
  );
}

/**
 * A content tile, with the one 8px content corner (the same as `SectionCard` and `Notice`).
 *
 * - Props that matter: `variant` (`subtle`; `inverse` or `inverseDeep` for a navy panel);
 *   `padding` (`sm`, or `none` for content that reaches the edges, which is clipped to the
 *   corners); `emphasis` (`featured`, `mine` or `danger`) for the colour of its edge. A `Tile` always has the one 8px content corner; the
 *   larger corner is `PanelCard` (the same props), only for the panels `rules/ux-rules.md` §12
 *   item 13 names. `foot`, the card's one or two actions as `actionOf` data, drawn at its bottom
 *   left so the buttons line up across a `Grid`'s row; a page never places a card's button itself.
 *   `title`, only on a card with a `foot`: the card draws its own heading, and `titleIn` says whether
 *   it stands in a section or in a named group inside one. A titled box with no action is a `SectionCard`. A page never types `rounded-2xl`, `rounded-3xl` or `rounded-4xl`.
 * - `PanelCard` with `photo`: a sport's photo across the top of the one panel that opens a page,
 *   one to a page, with the title below it. The photo is decoration; the card owns its crop,
 *   corner and padding, so it takes no `padding`. Don't use it for a card in the
 *   page's content (`SectionCard`, `Tile`), a picture that carries information (its own named
 *   picture with alt text), a logo or an avatar (`Icon`, `TrophyMark`), or text over a picture.
 */
export function Tile(props: TileProps) {
  return <FilledTile {...props} radius="sm" />;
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

type PhotoPanelProps = Omit<TileLookProps, "padding"> & {
  /**
   * A sport's photo across the top of the one panel that opens a page, cropped to 5:2 from its
   * centre, with the content below it. It is decoration with an empty `alt`: never the only place
   * a fact is shown, never under text, and one to a page. The card owns the crop, the corner and
   * the padding under it. A picture that carries information is a named picture with its own alt
   * text, and a card inside the page's content (`SectionCard`, `Tile`) has no photo.
   */
  photo: PanelPhotoProps;
  eyebrow?: never;
  foot?: never;
  padding?: never;
  title?: never;
  titleIn?: never;
};

export type PanelCardProps = (TileProps & { photo?: never }) | PhotoPanelProps;

/**
 * A panel that stands apart from the content, with the larger 16px corner. The only way to the
 * panel corner: rules/ux-rules.md §12 item 13 *One section look* names where a panel belongs, so
 * a new use is one a reviewer sees by name.
 */
export function PanelCard(given: PanelCardProps) {
  if (given.photo === undefined) return <FilledTile {...given} radius="panel" />;
  const { children, photo, ...props } = given;
  return (
    <TileFrame {...props} className={clipFor("none")} padding="none" radius="panel">
      <PanelPhoto {...photo} />
      <div className={TILE_PADDING.lg}>{children}</div>
    </TileFrame>
  );
}
