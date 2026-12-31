import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn, PHONE_TAP_TARGET } from "./class-names";
import { HOVER_CLOSE_GRACE_MS } from "./popover-timing";
import { TileFrame } from "./tile";

const CALLOUT_WIDTH = 288;

/** How each kind of trigger button looks. */
const TRIGGER_LOOK = {
  // 36px in its line, with 44px to tap on a phone: the margin gives back what the size adds.
  icon: "inline-flex size-9 max-sm:-m-1 max-sm:size-11 items-center justify-center rounded-full transition hover:bg-muted/50",
  // The icon look sized to a line of small text, such as a grid's column header, so the row
  // keeps its height; padding with a matching negative margin keeps the target bigger.
  inline: "-m-1 inline-flex items-center justify-center rounded-full p-1 transition hover:bg-muted/50",
  // Padding with a matching negative margin: a bigger target to tap, no taller a row.
  text: "-mx-1 -my-2 rounded-sm px-1 py-2 underline decoration-dotted underline-offset-2",
  // The text look for a value that stands on its own rather than in a table line: a full tap target on a phone.
  count: `-mx-1 -my-2 rounded-sm px-1 py-2 underline decoration-dotted underline-offset-2 max-sm:my-0 ${PHONE_TAP_TARGET}`,
  // The whole cell is the button; the cell inside draws the look.
  cell: "block size-full rounded-[inherit] text-inherit",
} as const;
const SCREEN_GUTTER = 16;

/**
 * A small icon button that keeps secondary facts out of the way: hovering it with a mouse, or
 * tapping or pressing it, shows them in a callout. Leaving it, tapping it again, tapping elsewhere or Escape
 * hides them, and so does moving the keyboard's focus on past the callout. Escape from inside the
 * callout gives focus back to the icon. Tap is the phone's way in, since a phone has no hover. The pointer can move from
 * the icon into the callout, to reach a link there, without it closing: the space between them is
 * part of the callout, and the callout waits a moment after the mouse leaves before it closes. The callout's content
 * mounts only while it is open, so content that reads data reads it when first opened.
 */
export function InfoPopover({
  children,
  className,
  hoverDelayMs = 0,
  icon,
  label,
  look = "card",
  onHoverStart,
  padding = "sm",
  testId,
  trigger = "icon",
}: {
  /** The callout's content. */
  children: ReactNode;
  className?: string;
  /** How long a mouse rests on the icon before the callout shows, so a pointer passing down a list does not flash every row. */
  hoverDelayMs?: number;
  /** What the button shows. */
  icon: ReactNode;
  /** The button's accessible name, which also says what the callout is about. */
  label: string;
  /** `card` is the light peek card; `tooltip` is the small navy tooltip a HelpTip shows. */
  look?: "card" | "tooltip";
  /** Called as soon as a mouse reaches the icon, before any delay: the moment to start reading what the callout shows. */
  onHoverStart?: () => void;
  /** The callout's padding: `none` for content that draws its own sections. */
  padding?: "none" | "sm";
  testId: string;
  /**
   * `icon` is a round icon button; `inline` is the same, no taller than the small text it sits in; `text` is a value in a line of text, such as a score in a
   * table cell, dotted underneath to say it opens, and no taller than the text around it.
   * `count` is that look for a value that stands on its own, with a full tap target on a phone.
   * `cell` fills a small cell of a board, such as a squares box, which draws its own look.
   */
  trigger?: "cell" | "count" | "icon" | "inline" | "text";
}) {
  // Hover opens it while the mouse is over it; a tap or click pins it open until tapped again.
  // Only a mouse hovers: a phone's tap also fires enter, which would fight the tap's toggle.
  const [isHovered, setIsHovered] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  // Where the callout sits on screen. It is fixed to the viewport, below its icon, so a card
  // that clips its own overflow (a SectionCard's rounded corners) cannot cut it off; it shifts
  // left to end inside the screen when its icon sits near the right edge, as it does beside a
  // long title on a phone.
  const [place, setPlace] = useState({ left: 0, top: 0 });
  const isOpen = isHovered || isPinned;
  const panelId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHover = () => {
    for (const timer of [hoverTimer, closeTimer]) {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    }
  };
  useEffect(() => cancelHover, []);
  const placeCallout = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    const left = rect?.left ?? 0;
    const width = Math.min(CALLOUT_WIDTH, window.innerWidth - 2 * SCREEN_GUTTER);
    setPlace({
      left: left - Math.max(0, left + width - (window.innerWidth - SCREEN_GUTTER)),
      top: rect?.bottom ?? 0,
    });
  };
  const close = useCallback(() => {
    cancelHover();
    setIsHovered(false);
    setIsPinned(false);
  }, []);

  // A fixed callout stays put while the page moves, so it follows its icon on scroll and resize.
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    window.addEventListener("scroll", placeCallout, true);
    window.addEventListener("resize", placeCallout);
    return () => {
      window.removeEventListener("scroll", placeCallout, true);
      window.removeEventListener("resize", placeCallout);
    };
  }, [isOpen]);

  // Escape closes it wherever the focus is in it, and also once a focused button in it, such as
  // Try again, has gone and left the focus nowhere. Focus lost with the callout goes back to the icon.
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      const focused = document.activeElement;
      if (rootRef.current?.contains(focused) || (isPinned && focused === document.body)) {
        buttonRef.current?.focus();
      }
      close();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [close, isOpen, isPinned]);

  // A tap elsewhere, or focus arriving elsewhere, closes a pinned callout. The button's blur alone
  // misses both: Safari does not focus a tapped button, and focus may leave from inside the callout.
  useEffect(() => {
    if (!isPinned) {
      return undefined;
    }
    const closeFromOutside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsPinned(false);
      }
    };
    document.addEventListener("pointerdown", closeFromOutside);
    document.addEventListener("focusin", closeFromOutside);
    return () => {
      document.removeEventListener("pointerdown", closeFromOutside);
      document.removeEventListener("focusin", closeFromOutside);
    };
  }, [isPinned]);

  return (
    <span
      // Auto, so the icon and its callout stay live inside a summary that passes taps through
      // to its row (an ExpandableRow).
      className={cn("pointer-events-auto relative inline-flex", className)}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") {
          return;
        }
        cancelHover();
        if (isHovered) {
          // Back from a short trip outside: the callout never closed, so it does not wait again.
          return;
        }
        onHoverStart?.();
        placeCallout();
        if (hoverDelayMs > 0) {
          hoverTimer.current = setTimeout(() => setIsHovered(true), hoverDelayMs);
        } else {
          setIsHovered(true);
        }
      }}
      onPointerLeave={() => {
        cancelHover();
        closeTimer.current = setTimeout(() => setIsHovered(false), HOVER_CLOSE_GRACE_MS);
      }}
      ref={rootRef}
    >
      <button
        aria-controls={panelId}
        aria-expanded={isOpen}
        aria-label={label}
        className={cn(
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          TRIGGER_LOOK[trigger],
        )}
        data-testid={testId}
        onBlur={(event) => {
          // Focus moving into the callout, to its link say, keeps it open.
          if (!rootRef.current?.contains(event.relatedTarget)) {
            close();
          }
        }}
        onClick={() => {
          placeCallout();
          setIsPinned((pinned) => !pinned);
        }}
        ref={buttonRef}
        type="button"
      >
        {icon}
      </button>
      {isOpen ? (
        // The gap above the card is padding on this wrapper, not margin, so it belongs to the
        // callout's hit area and a mouse crossing it never leaves.
        <span
          className="pointer-events-auto fixed z-40 block pt-2 text-left"
          data-testid={`${testId}-callout`}
          id={panelId}
          style={{ left: place.left, top: place.top, width: `min(${CALLOUT_WIDTH}px, calc(100vw - ${2 * SCREEN_GUTTER}px))` }}
        >
          <TileFrame
            className={cn("shadow-xl", padding === "none" && "overflow-hidden", look === "tooltip" && "rounded-lg")}
            padding={padding}
            variant={look === "tooltip" ? "inverse" : "default"}
          >
            {children}
          </TileFrame>
        </span>
      ) : null}
    </span>
  );
}
