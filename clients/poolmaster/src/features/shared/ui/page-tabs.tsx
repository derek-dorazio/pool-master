import * as TabsPrimitive from "@radix-ui/react-tabs";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "./class-names";
import { useScrollRow } from "./scroll-row";

type PageTabBase = {
  /** How many things the view holds, shown small after its name. */
  count?: number;
  /** What the count counts, on hover, when its name alone does not say. */
  countHint?: string;
  /** Unique within its strip: a link strip keys its tabs by name, since two can share an address. */
  label: string;
  testId?: string;
};

/** A view with its own address: a link, marked `aria-current="page"` while it is open. */
export type PageLinkTab = PageTabBase & { isActive: boolean; to: string };

/** A view held in the page's state: a Radix tab, so the arrow keys move between them. */
export type PageStateTab = PageTabBase & { value: string };

type PageTabsProps = { "aria-label": string } & (
  | { variant: "link"; items: PageLinkTab[] }
  /** Sits inside the page's own Radix `Tabs` root, which also holds the `TabsContent`. */
  | { variant: "state"; items: PageStateTab[] }
);

// On a phone the tabs can run past the edge: the row scrolls, keeps the selected tab in view and
// fades the edges with more tabs beyond them, as the navigation bar does (`useScrollRow`).
const ROW_CLASS_NAME = "relative flex min-w-0 gap-6 overflow-x-auto";

// The selected-tab blue underline, one level below the league menu's gold one.
const TAB_CLASS_NAME =
  "whitespace-nowrap border-b-2 border-transparent pb-2.5 pt-2 text-sm font-semibold text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const ACTIVE_TAB_CLASS_NAME = "border-selected text-foreground";

function TabLabel({ count, countHint, label }: Pick<PageTabBase, "count" | "countHint" | "label">) {
  return (
    <>
      {label}
      {count === undefined ? null : (
        <>
          {" "}
          <span className="text-xs font-medium tabular-nums text-muted-foreground" title={countHint}>{count}</span>
        </>
      )}
    </>
  );
}

/**
 * The views of one page as quiet underlined tabs, inside a section of a page until the list switch replaces them (#4310). Route-backed
 * views are links; views held in state are Radix tabs. Never a `SegmentedControl`, which is for
 * choosing a value inside a form or panel.
 *
 * - Props that matter: `variant="link"` for views with their own address, `variant="state"` inside
 *   the page's own `Tabs` root; a tab's `count`. On a phone they scroll sideways through
 *   `useScrollRow`, keeping the selected tab in view.
 */
export function PageTabs(props: PageTabsProps): ReactNode {
  const { fade, fadeClassName, ref } = useScrollRow<HTMLDivElement>();
  if (props.variant === "link") {
    return (
      <nav aria-label={props["aria-label"]} className={cn(ROW_CLASS_NAME, fadeClassName)} data-fade={fade} ref={ref}>
        {props.items.map((item) => (
          <Link
            aria-current={item.isActive ? "page" : undefined}
            className={cn(TAB_CLASS_NAME, item.isActive && ACTIVE_TAB_CLASS_NAME)}
            data-testid={item.testId}
            // Two views can share an address (Championships' tabs before the year is known), never a label.
            key={item.label}
            to={item.to}
          >
            <TabLabel count={item.count} countHint={item.countHint} label={item.label} />
          </Link>
        ))}
      </nav>
    );
  }

  return (
    <TabsPrimitive.List aria-label={props["aria-label"]} className={cn(ROW_CLASS_NAME, fadeClassName)} data-fade={fade} ref={ref}>
      {props.items.map((item) => (
        <TabsPrimitive.Trigger
          className={cn(TAB_CLASS_NAME, "data-[state=active]:border-selected data-[state=active]:text-foreground")}
          data-testid={item.testId}
          key={item.value}
          value={item.value}
        >
          <TabLabel count={item.count} countHint={item.countHint} label={item.label} />
        </TabsPrimitive.Trigger>
      ))}
    </TabsPrimitive.List>
  );
}
