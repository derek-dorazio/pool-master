import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { useLocation } from "react-router";
import { cn, type Unstyled } from "./class-names";

type DropdownMenuProps = {
  children: ReactNode;
  /**
   * For a menu that also closes itself, once a row's own work is done (`RowActionsMenu`): the
   * menu closes each time this number changes. Left out, only the person closes it.
   */
  closes?: number;
};

/**
 * The one dropdown menu on the site: a button that opens a short list of choices, following the
 * WAI-ARIA menu button pattern. It opens on a click or tap, or Enter, Space or Arrow Down; arrow
 * keys move through the items; and it closes on a choice, a click or tap outside, Escape, a
 * second click on its button, or a move to another page. It never opens or closes on hover.
 * Focus goes back to the button when it closes.
 *
 * Not modal, so a click outside both closes this menu and reaches what was clicked: the page
 * stays usable, and opening a second menu closes the first.
 *
 * - Props that matter: built from its parts: `DropdownMenuTrigger`, `DropdownMenuContent`,
 *   `DropdownMenuItem` rows, `DropdownMenuLabel` and `DropdownMenuSeparator`. The trigger's `shape` is `pill`.
 */
export function DropdownMenu({ children, closes = 0 }: DropdownMenuProps) {
  const { pathname } = useLocation();
  // The page the menu was opened on. A page change (the browser's back button, a link
  // elsewhere) closes the menu, because it is only open on that page.
  const [openOnPath, setOpenOnPath] = useState<string | null>(null);
  if (openOnPath !== null && openOnPath !== pathname) {
    // Forget the old page too, so coming back to it does not reopen the menu.
    setOpenOnPath(null);
  }
  const [closesSeen, setClosesSeen] = useState(closes);
  if (closes !== closesSeen) {
    // Its owner closed it.
    setClosesSeen(closes);
    setOpenOnPath(null);
  }

  return (
    <RadixMenu.Root
      modal={false}
      onOpenChange={(open) => setOpenOnPath(open ? pathname : null)}
      open={openOnPath === pathname}
    >
      {children}
    </RadixMenu.Root>
  );
}

/** Opens a menu from the shell's navy bar. */
const TRIGGER_SHAPE = {
  pill: "flex flex-none items-center gap-1.5 rounded-pill p-1 text-on-inverse transition hover:bg-on-inverse-subtle data-[state=open]:bg-on-inverse-subtle",
} as const;

type DropdownMenuTriggerProps = {
  "aria-label"?: string;
  children: ReactNode;
  /** `pill` round the account's initials. */
  shape: keyof typeof TRIGGER_SHAPE;
  testId?: string;
};

/**
 * The button that opens the menu. It is marked open (`data-state="open"`) while the menu shows,
 * for an open look. To open the menu from one of the shared buttons instead, use
 * `DropdownMenuTriggerSlot` with that button as its only child.
 */
export function DropdownMenuTrigger({ "aria-label": ariaLabel, children, shape, testId }: DropdownMenuTriggerProps) {
  return (
    <RadixMenu.Trigger
      aria-label={ariaLabel}
      className={cn("cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring", TRIGGER_SHAPE[shape])}
      data-testid={testId}
    >
      {children}
    </RadixMenu.Trigger>
  );
}

/** Opens the menu from the button passed as its only child, such as a shared `Button`. */
export function DropdownMenuTriggerSlot({ children }: { children: ReactNode }) {
  return <RadixMenu.Trigger asChild>{children}</RadixMenu.Trigger>;
}

const contentWidthClassNames = {
  /** The account menu. */
  md: "w-64",
};

type DropdownMenuContentProps = {
  align?: "start" | "end";
  children: ReactNode;
  testId?: string;
  width: keyof typeof contentWidthClassNames;
};

/**
 * The open menu: a fixed width whatever the items say, so long names end in an ellipsis inside
 * it. On a phone it takes the screen's width less the side margins.
 */
export function DropdownMenuContent({ align = "start", children, testId, width }: DropdownMenuContentProps) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        align={align}
        className={cn(
          "z-50 grid max-w-[calc(100vw-2rem)] gap-0.5 max-sm:w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg",
          contentWidthClassNames[width],
        )}
        collisionPadding={16}
        data-testid={testId}
        sideOffset={8}
      >
        {children}
      </RadixMenu.Content>
    </RadixMenu.Portal>
  );
}

/** A small heading over a group of items. */
export function DropdownMenuLabel({ children }: { children: ReactNode }) {
  return (
    <RadixMenu.Label className="px-2.5 pb-1.5 pt-2 font-display text-xs font-bold uppercase tracking-label text-label">
      {children}
    </RadixMenu.Label>
  );
}

/** A thin line between groups of items. */
export function DropdownMenuSeparator() {
  return <RadixMenu.Separator className="mx-0.5 my-1 h-px bg-border" />;
}

type DropdownMenuItemProps = Unstyled<ComponentPropsWithoutRef<typeof RadixMenu.Item>>;

/**
 * One flat row, at least 44px tall, that tints when the pointer or keyboard is on it. Choosing it
 * runs `onSelect` and closes the menu. With `aria-disabled` it stays where the keyboard is
 * and tints like any other, so its reason can be reached and read; its owner ignores the choice
 * and mutes its name (`isMuted`), which keeps both lines readable. For a link, pass `asChild` and the link as the child.
 */
export function DropdownMenuItem({ children, ...props }: DropdownMenuItemProps) {
  return (
    <RadixMenu.Item
      className={cn(
        "group/item flex min-h-11 min-w-0 cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-foreground outline-none transition-colors data-[highlighted]:bg-muted aria-disabled:cursor-not-allowed",
      )}
      {...props}
    >
      {children}
    </RadixMenu.Item>
  );
}

/** Muted words, a step darker on the row that is tinted, where the muted grey falls short of 4.5:1. */
const MUTED_WORDS = "text-muted-foreground group-data-[highlighted]/item:[color:var(--text-secondary)]";

type DropdownMenuItemTextProps = {
  detail?: string | null;
  /** The second line runs on to further lines instead of ending in an ellipsis: a reason the person has to read whole. */
  detailWraps?: boolean;
  /** A quieter name: a league that is not currently active, or an action that is off. */
  isMuted?: boolean;
  name: string;
  /** `danger`: a choice that removes or ends something, such as Delete, in the danger colour. */
  tone?: "default" | "danger";
};

/** A row's text: a name and an optional second line, each ending in an ellipsis when too long. */
export function DropdownMenuItemText({ detail, detailWraps = false, isMuted = false, name, tone = "default" }: DropdownMenuItemTextProps) {
  return (
    <span className="block min-w-0 flex-1">
      <span
        className={cn(
          "block truncate font-semibold",
          isMuted && MUTED_WORDS,
          tone === "danger" && "text-destructive",
        )}
        data-muted={isMuted || undefined}
        data-tone={tone === "danger" ? tone : undefined}
      >
        {name}
      </span>
      {detail ? <span className={cn("block text-xs", MUTED_WORDS, detailWraps ? "whitespace-normal" : "truncate")}>{detail}</span> : null}
    </span>
  );
}
