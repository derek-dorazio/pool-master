import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";
import { OneLineRow } from "./one-line-row";
import { Text } from "./text";
import { TileFrame } from "./tile";
import { hasActions, type ActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/** What a closed tile shows, as data: the tile owns the fonts, the order and the padding. */
export type ExpandableTileFace = {
  /** The drawing at the top, sized by its own piece. */
  picture: ReactNode;
  title: string;
  /** One or two short lines under the title. */
  line: string;
  /** Small icons on one line, "+N" for those that do not fit (`OneLineRow`), while the tile is closed. */
  icons?: {
    items: readonly { key: string; node: ReactNode }[];
    /** One icon's width plus the gap after it. */
    itemPx: number;
    /** The whole list in words, for a screen reader. */
    label: string;
  };
};

type ExpandableTileProps = {
  /** The closed tile's own actions, as `actionOf` data; none while open. A node the page drew is the old form. */
  actions?: ActionSlotValue;
  /** The name in the address (`#...`) that this tile answers to. */
  anchor?: string;
  /** The details, shown only while open. */
  children: ReactNode;
  /**
   * What an action of the closed tile opens the tile for, drawn last among the details. When an
   * action opened the tile, the keyboard goes to the first control in here.
   */
  choice?: ReactNode;
  face: ExpandableTileFace;
  isOpen: boolean;
  onToggle: () => void;
  testId: string;
};

/** Whether the person asked their device for less movement. Read when a tile is about to scroll. */
function wantsLessMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A tile whose face is one button that opens it: open, it spans the whole grid row, takes the
 * primary border and shows its details under a rule. The caller owns which tile is open.
 * `actions` sit on their own row at the closed tile's bottom right, beside the face's button
 * rather than inside it, so each is a control of its own (#1701: a commissioner's "+ Create").
 *
 * - Don't: compare the address with the tile, scroll to it or move the keyboard from the page. A
 *   link that names the tile's `anchor` brings it into view and puts the keyboard on it, once; the
 *   page only decides that it starts open.
 * - Props that matter: `face` as data (picture, title, line and an optional row of icons); `isOpen`
 *   and `onToggle`; `anchor`; `actions`; `choice`, for what an action opens the tile to choose from.
 */
export function ExpandableTile({ actions, anchor, children, choice, face, isOpen, onToggle, testId }: ExpandableTileProps) {
  const { hash } = useLocation();
  const isLinkedTo = anchor !== undefined && hash === `#${anchor}`;
  const faceRef = useRef<HTMLButtonElement>(null);
  const choiceRef = useRef<HTMLDivElement>(null);
  const wasActionPressed = useRef(false);

  useEffect(() => {
    if (!isLinkedTo) return;
    // The scroll is the tile's own, so the focus must not make one first.
    faceRef.current?.focus({ preventScroll: true });
    faceRef.current?.parentElement?.scrollIntoView({ block: "start", behavior: wantsLessMotion() ? "auto" : "smooth" });
  }, [isLinkedTo]);

  useLayoutEffect(() => {
    if (!isOpen || !wasActionPressed.current) return;
    // The action pressed is gone from an open tile, so the keyboard would be left nowhere.
    wasActionPressed.current = false;
    (choiceRef.current?.querySelector<HTMLElement>("a[href], button:not([disabled])") ?? faceRef.current)?.focus();
  }, [isOpen]);

  return (
    <TileFrame
      className={cn("flex flex-col gap-3", isOpen ? "col-span-full" : null)}
      data-testid={testId}
      emphasis={isOpen ? "featured" : "none"}
      id={anchor}
      padding="none"
    >
      <button
        aria-expanded={isOpen}
        className={cn(buttonVariants({ layout: "row", size: "auto", variant: "ghost" }), "flex-col items-stretch gap-2 rounded-2xl p-2 font-normal")}
        data-testid={`${testId}-toggle`}
        onClick={() => {
          wasActionPressed.current = false;
          onToggle();
        }}
        ref={faceRef}
        type="button"
      >
        {face.picture}
        <div className="px-1"><Text as="div" size="base" tone="default" variant="display">{face.title}</Text></div>
        <div className="px-1"><Text as="div" size="xsToSm" variant="meta">{face.line}</Text></div>
        {face.icons && !isOpen ? (
          <span className="block min-w-0 px-1"><OneLineRow {...face.icons} testId={`${testId}-icons`} /></span>
        ) : null}
      </button>
      {hasActions(actions) && !isOpen ? (
        <div className="-mt-2 flex flex-1 items-end justify-end px-2 pb-2" data-testid={`${testId}-actions`} onClickCapture={() => { wasActionPressed.current = true; }}>
          <ActionSlot actions={actions} place="tile" testId={`${testId}-actions`} />
        </div>
      ) : null}
      {isOpen ? (
        <div className="space-y-3 border-t border-border px-3 pb-3 pt-3 text-sm" data-testid={`${testId}-details`}>
          {children}
          {choice ? <div data-testid={`${testId}-choice`} ref={choiceRef}>{choice}</div> : null}
        </div>
      ) : null}
    </TileFrame>
  );
}
