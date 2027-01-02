import { ArrowLeft, Shield, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "./class-names";
import { useScrollRow } from "./scroll-row";

/** One place to go: a link in a row of the navigation. */
export type NavigationItem = {
  /** Unique within its row; the row's `current` names the chosen one by it. */
  id: string;
  label: string;
  to: string;
  testId: string;
  /** A number the API gives for what the item opens, shown small after its name; `hint` says what it counts, to a screen reader. */
  count?: { value: number; hint: string };
};

/** A way out or back: the league from Commissioner tools, or a record page's list. */
export type NavigationWayBack = { label: string; to: string; testId: string };

/** One row of the navigation: its name for a screen reader, its items and the chosen one. */
export type NavigationRow = {
  label: string;
  items: readonly NavigationItem[];
  current: string | null;
  /** The page sits beneath the chosen item and is not the item's own page (Create contest under Contests), so the item is marked as its part, not as the page. */
  beneath?: boolean;
};

type NavigationLevels = {
  /** The landmark's name. */
  label: string;
  /** Level 1. */
  items: readonly NavigationItem[];
  current: string | null;
  /** As a row's `beneath`, for the bar's own chosen item. */
  beneath?: boolean;
  /** Level 2, attached under the bar. On a record page its way back comes first. */
  second?: NavigationRow & { wayBack?: NavigationWayBack };
  /** Level 3, the slim row under level 2. Drawn only with a level 2 row. */
  third?: NavigationRow;
};

export type NavigationBarProps = NavigationLevels & (
  | {
    /** White with navy words: a member's own pages, in a league or outside one. */
    mode: "light";
    /** Commissioner tools, held at the bar's right end for those the API says manage the league. */
    endLink?: NavigationItem;
  }
  | {
    mode: "tools";
    /** The area's name, in gold beside its wrench. */
    modeName: string;
    /** The way back to the league, first in the bar. */
    exit: NavigationWayBack;
  }
  | {
    mode: "manage";
    /** The area's name, in gold beside its shield. */
    modeName: string;
  }
);

type Mode = NavigationBarProps["mode"];

/** Each mode's colours: its bar, the lighter second row, the text on them, the pointer that joins them, and which surface both rows are (`data-surface`). */
const MODE_LOOK: Record<Mode, { bar: string; row: string; chosen: string; quiet: string; divider: string; pointer: string; surface: "default" | "inverse" }> = {
  light: {
    bar: "bg-card",
    row: "bg-nav-row-league",
    chosen: "text-foreground",
    quiet: "text-label hover:text-foreground",
    divider: "bg-border",
    pointer: "after:border-b-nav-row-league",
    surface: "default",
  },
  tools: {
    bar: "bg-surface-inverse-deep",
    row: "bg-nav-row-tools",
    chosen: "text-on-inverse",
    quiet: "text-on-inverse-muted hover:text-on-inverse",
    divider: "bg-inverse-border-strong",
    pointer: "after:border-b-nav-row-tools",
    surface: "inverse",
  },
  manage: {
    bar: "bg-ink",
    row: "bg-nav-row-manage",
    chosen: "text-on-inverse",
    quiet: "text-on-inverse-muted hover:text-on-inverse",
    divider: "bg-inverse-border-strong",
    pointer: "after:border-b-nav-row-manage",
    surface: "inverse",
  },
};

const MODE_ICON = { tools: Wrench, manage: Shield } as const;

const FRAME_CLASS_NAME = "mx-auto flex max-w-6xl items-stretch gap-3 px-4 sm:px-6";
// On a phone a row can run past the edge: it scrolls, keeps the chosen item in view and fades
// the edges with more beyond them (`useScrollRow`).
const SCROLL_ROW_CLASS_NAME = "relative flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto";
const LINK_CLASS_NAME =
  "relative inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 transition focus-ring-inset";
const BAR_TYPE_CLASS_NAME = "text-sm font-semibold uppercase tracking-label";
const ROW_TYPE_CLASS_NAME = "text-sm font-medium";
/** The small triangle under a chosen item, in the colour of the row it opens. */
const POINTER_CLASS_NAME =
  "after:absolute after:-bottom-0.5 after:left-1/2 after:-translate-x-1/2 after:border-x-[7px] after:border-b-[7px] after:border-x-transparent after:content-['']";
const UNDERLINE_CLASS_NAME = "border-primary";
// The second row's frame (inside its border) keeps its height with nothing in it yet, so the page under it does not move when a record's way back arrives.
const SECOND_ROW_CLASS_NAME = "min-h-11";

function ScrollRow({ children }: { children: ReactNode }) {
  const { fadeClassName, ref } = useScrollRow<HTMLUListElement>();
  return <ul className={cn(SCROLL_ROW_CLASS_NAME, fadeClassName)} ref={ref}>{children}</ul>;
}

function ItemLink({ className, isChosen, isDeepest, item }: { className: string; isChosen: boolean; isDeepest: boolean; item: NavigationItem }) {
  return (
    <Link
      // The deepest chosen item is the page when the address is its own; a chosen item over the page is the part it sits in.
      aria-current={isChosen ? (isDeepest ? "page" : "true") : undefined}
      className={className}
      data-testid={item.testId}
      to={item.to}
    >
      {item.label}
      {item.count === undefined ? null : (
        <span className="text-xs font-medium tabular-nums opacity-80">
          {item.count.value}
          <span className="sr-only">{` ${item.count.hint}`}</span>
        </span>
      )}
    </Link>
  );
}

/** An item's place in its row. The chosen one is marked so a phone keeps it in view (`useScrollRow`). */
function ChosenSlot({ children, isChosen }: { children: ReactNode; isChosen: boolean }) {
  return <li className="flex flex-none" data-chosen={isChosen ? "true" : undefined}>{children}</li>;
}

// A way back can be a record's own name, as long as its owner allowed: the arrow stays whole and
// the name is cut short with an ellipsis, with the whole name read out and shown on hover.
function WayBack({ className, wayBack }: { className: string; wayBack: NavigationWayBack }) {
  return (
    <Link className={cn("min-w-0", className)} data-testid={wayBack.testId} to={wayBack.to}>
      <ArrowLeft aria-hidden className="flex-none" size={16} />
      <span className="truncate" title={wayBack.label}>{wayBack.label}</span>
    </Link>
  );
}

/**
 * The bar under the app bar and its attached rows: where you are and where you can go. One bar in
 * three modes (light, for the league and the member's own account; Commissioner tools; Manage), a second row attached under it in a
 * lighter shade of the mode's colour, and a rare slim third row. A pointer under a chosen item
 * joins it to the row it opens, and a gold underline marks the chosen item of the last row.
 *
 * The app shell draws it from the mode's menu and the page on screen, and nothing else does: a
 * page never renders it; a new page gets a row in the page registry, and its mode's menu names it
 * by key. It takes data only.
 */
export function NavigationBar(props: NavigationBarProps) {
  const { beneath = false, current, items, label, mode, second, third } = props;
  const look = MODE_LOOK[mode];
  const shownThird = second ? third : undefined;
  const ModeIcon = mode === "light" ? null : MODE_ICON[mode];
  const linkClassName = (isChosen: boolean, opensRow: boolean, type: string, pointer: string) => cn(
    LINK_CLASS_NAME,
    type,
    isChosen ? look.chosen : look.quiet,
    isChosen && (opensRow ? cn(POINTER_CLASS_NAME, pointer) : UNDERLINE_CLASS_NAME),
  );

  return (
    <nav aria-label={label} data-mode={mode} data-testid="navigation-bar">
      <div className={cn(look.bar, mode === "light" && !second && "border-b border-border")} data-surface={look.surface} data-testid="navigation-bar-first">
        <div className={cn(FRAME_CLASS_NAME, "max-sm:gap-2")}>
          {/* The start of the bar is held outside the scrolling row: the way out and the mode's mark stay in view on a phone, and only the items scroll. */}
          {props.mode === "light" || ModeIcon === null ? null : (
            <div className="flex flex-none items-center gap-3 max-sm:gap-1.5" data-testid="navigation-bar-start">
              {props.mode === "tools" ? (
              <WayBack
                className={cn(
                  "inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-md border border-inverse-border-strong px-3 transition hover:bg-on-inverse-hover focus-ring max-sm:min-h-11 max-sm:px-2",
                  BAR_TYPE_CLASS_NAME,
                  look.chosen,
                )}
                wayBack={props.exit}
              />
              ) : null}
              <span className={cn("flex min-h-11 flex-none items-center gap-2 whitespace-nowrap px-1 italic text-accent max-sm:min-w-6 max-sm:justify-center max-sm:px-0", BAR_TYPE_CLASS_NAME)} data-testid="navigation-bar-mode">
                <ModeIcon aria-hidden size={16} />
                {/* A phone shows the mode's icon alone, so the items keep the room; the name is still read out. */}
                <span className="max-sm:sr-only" data-screen="wide">{props.modeName}</span>
              </span>
              <span aria-hidden className={cn("my-3 w-px flex-none self-stretch", look.divider)} />
            </div>
          )}
          <ScrollRow>
            {items.map((item) => (
              <ChosenSlot isChosen={item.id === current} key={item.id}>
                <ItemLink
                  className={linkClassName(item.id === current, Boolean(second), BAR_TYPE_CLASS_NAME, look.pointer)}
                  isChosen={item.id === current}
                  isDeepest={!second && !beneath}
                  item={item}
                />
              </ChosenSlot>
            ))}
          </ScrollRow>
          {props.mode === "light" && props.endLink ? (
            <Link
              aria-label={props.endLink.label}
              className={cn(LINK_CLASS_NAME, BAR_TYPE_CLASS_NAME, look.quiet, "min-w-11 flex-none justify-center")}
              data-testid={props.endLink.testId}
              to={props.endLink.to}
            >
              <Wrench aria-hidden size={16} />
              {/* A phone shows the wrench alone, so the league's own links keep the bar's width. */}
              <span className="max-sm:hidden">{props.endLink.label}</span>
            </Link>
          ) : null}
        </div>
      </div>
      {second ? (
        <div className={cn(look.row, mode === "light" && "border-b border-border")} data-surface={look.surface} data-testid="navigation-bar-second">
          <div className={cn(FRAME_CLASS_NAME, SECOND_ROW_CLASS_NAME)} data-testid="navigation-bar-second-frame">
            {second.wayBack ? (
              // With views beside it the way back takes at most half the row, so they stay in reach.
              <div className={cn("flex min-w-0 items-stretch gap-3", second.items.length > 0 ? "max-w-[50%] flex-none" : "max-w-full")} data-testid="navigation-bar-way-back">
                <WayBack className={cn(LINK_CLASS_NAME, "text-sm font-semibold", look.chosen)} wayBack={second.wayBack} />
                {second.items.length > 0 ? <span aria-hidden className={cn("my-3 w-px flex-none", look.divider)} /> : null}
              </div>
            ) : null}
            <ScrollRow>
              {second.items.map((item) => (
                <ChosenSlot isChosen={item.id === second.current} key={item.id}>
                  <ItemLink
                    className={cn(
                      linkClassName(item.id === second.current, false, ROW_TYPE_CLASS_NAME, ""),
                      // The chosen item keeps its gold underline and also points into the third row.
                      item.id === second.current && shownThird && cn(POINTER_CLASS_NAME, "after:border-b-card"),
                    )}
                    isChosen={item.id === second.current}
                    isDeepest={!shownThird && !second.beneath}
                    item={item}
                  />
                </ChosenSlot>
              ))}
            </ScrollRow>
          </div>
        </div>
      ) : null}
      {shownThird ? (
        <div className="border-b border-border bg-card" data-testid="navigation-bar-third">
          <div className={FRAME_CLASS_NAME}>
            <ScrollRow>
              {shownThird.items.map((item) => (
                <ChosenSlot isChosen={item.id === shownThird.current} key={item.id}>
                  <ItemLink
                    className={cn(
                      LINK_CLASS_NAME,
                      "min-h-10 text-xs max-sm:min-h-11",
                      item.id === shownThird.current ? cn("font-semibold text-foreground", UNDERLINE_CLASS_NAME) : "font-medium text-label hover:text-foreground",
                    )}
                    isChosen={item.id === shownThird.current}
                    isDeepest
                    item={item}
                  />
                </ChosenSlot>
              ))}
            </ScrollRow>
          </div>
        </div>
      ) : null}
    </nav>
  );
}
