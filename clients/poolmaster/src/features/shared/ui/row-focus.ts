import { createContext, useContext, useLayoutEffect, useMemo, useRef, type FocusEvent, type RefObject } from "react";

/**
 * Hears, as rows leave the page all together, whether the keyboard was in one of them, for a
 * shared piece that puts something else in their place (`List`'s first-use words). Internal to
 * shared UI: a page never provides it.
 */
export const RowsLeaving = createContext<((isFocusHeld: boolean) => void) | null>(null);

/** What a row offers the keyboard, best first: its "⋯", its link or its ⤢ button, then anything else it holds. */
const ROW_PLACES = ["button[aria-haspopup='menu']", "a[data-row-link], button[data-row-dialog]", "a[href], button:not(:disabled)"] as const;

function placeIn(row: Element): HTMLElement | null {
  for (const selector of ROW_PLACES) {
    const place = row.querySelector<HTMLElement>(selector);
    if (place) return place;
  }
  return null;
}

/** Where a row that has left stood: among which rows, and in what. */
type Stood = { at: number; container: HTMLElement; rows: readonly Element[] };

/** Written by `useRowFocus` as rows leave, and read for a dialog that closes after its row has gone. */
const whereRowsStood = new WeakMap<Element, Stood>();

/** The nearest row left to where a row stood, the ones after it first, then the line that says there are no rows. */
function placeNear({ at, container, rows }: Stood): HTMLElement | null {
  for (const row of [...rows.slice(at + 1), ...rows.slice(0, at).reverse()]) {
    const place = row.isConnected ? placeIn(row) : null;
    if (place) return place;
  }
  return container.isConnected ? container.querySelector<HTMLElement>("[data-rows-empty]") : null;
}

/** The shared pieces something stands in, nearest first, as they were while it was on the page. Written by `noteFrames`. */
const framesAround = new WeakMap<Element, readonly HTMLElement[]>();

/** Marks a shared piece that takes the keyboard when a button in it goes. `Tile` and `SectionCard` carry it; another frame joins the same way. */
export const FOCUS_FRAME = { "data-focus-frame": "" } as const;

/** A dialog's own frame comes before the cards in it; then each card outwards. */
function framesOf(button: Element): HTMLElement[] {
  const frames: HTMLElement[] = [];
  const dialog = button.closest<HTMLElement>("[role='dialog']");
  if (dialog) frames.push(dialog);
  for (let frame = button.closest<HTMLElement>("[data-focus-frame]"); frame; frame = frame.parentElement?.closest<HTMLElement>("[data-focus-frame]") ?? null) {
    frames.push(frame);
  }
  return frames;
}

/**
 * Notes what an element stands in while it is still on the page, for `focusInstead` once it has
 * gone. A writing button does it as it leaves, and `Modal` for what it was opened from.
 */
export function noteFrames(element: Element) {
  framesAround.set(element, framesOf(element));
}

const NAMED = "[aria-label], [aria-labelledby]";

/**
 * Puts the keyboard on a whole frame, which says its own name, its title. Only for this moment:
 * what makes it focusable leaves with the keyboard, so a press in a card never lands on the card.
 */
function focusFrame(frame: HTMLElement) {
  const given = new Map<string, string>();
  if (!frame.hasAttribute("tabindex")) given.set("tabindex", "-1");
  const title = frame.matches(NAMED) ? null : frame.querySelector("h1, h2, h3, h4, h5, h6")?.textContent;
  if (title) {
    given.set("aria-label", title);
    if (!frame.hasAttribute("role")) given.set("role", "group");
  }
  given.forEach((value, name) => frame.setAttribute(name, value));
  frame.addEventListener("blur", () => {
    given.forEach((_, name) => frame.removeAttribute(name));
  }, { once: true });
  // It is on screen already: the button was in it.
  frame.focus({ preventScroll: true });
}

const isKeyboardNowhere = () => document.activeElement === null || document.activeElement === document.body;

/**
 * Puts the keyboard where it goes when what it was on, or would return to, has left the page. The
 * one answer, in this order:
 *
 * 1. a set of rows decides for its own: the row that took that row's place, or its empty words;
 * 2. the dialog the button was in;
 * 3. the nearest shared frame still there: its card, else its section. Never another action: the
 *    person hears what the card says now, and the next Tab goes on from there.
 *
 * A person who has already moved on is left alone.
 */
export function focusInstead(gone: Element) {
  if (!isKeyboardNowhere()) return;
  const row = gone.closest("[data-focus-row]");
  const stood = row ? whereRowsStood.get(row) : undefined;
  const place = stood ? placeNear(stood) : null;
  if (place) {
    place.focus();
    return;
  }
  const frame = framesAround.get(gone)?.find((each) => each.isConnected);
  if (frame) focusFrame(frame);
}

/**
 * For every shared button that runs a write: when the button leaves the page with the keyboard on
 * it, as one whose write replaces it with words does, the keyboard goes where `focusInstead` says.
 * Called by the component that leaves together with the button.
 */
export function useButtonFocus(buttonRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const button = buttonRef.current;
    return () => {
      if (button === null) return;
      // The button is still on the page here. What it stood in is read now, for its question too, which closes later.
      noteFrames(button);
      // A button the keyboard is not on leaves it alone: a page read again may drop one the person never touched.
      if (document.activeElement !== button) return;
      // Once it has gone, and its rows, if it was in some, have had their say.
      queueMicrotask(() => focusInstead(button));
    };
  }, [buttonRef]);
}

/** The rows of one set, without those of another set drawn inside one of them. */
function rowsOf(container: HTMLElement): readonly Element[] {
  return [...container.querySelectorAll("[data-focus-row]")].filter((row) => {
    const around = row.parentElement?.closest("[data-focus-row]");
    return !around || !container.contains(around);
  });
}

/** What each row's own element takes. */
export type RowFocusProps = { "data-focus-row": ""; onBlur: () => void; onFocus: (event: FocusEvent) => void };

/** Lets a shared row piece join the rows it is drawn in (`SectionRow` in `SectionRows`, `ExpandableRow` in `ExpandableRows`). Internal to shared UI. */
export const RowFocusContext = createContext<RowFocusProps | null>(null);

/**
 * Keeps the keyboard's place in a set of rows when a row's own action takes the row away, such as
 * a Delete in its "⋯": the menu and its question go with the row, and would leave the keyboard on
 * the page's body. It goes to the nearest row left, the ones after first, then to the line that
 * says there are no rows. A person who has already moved on is never pulled back.
 *
 * Each row's own element in `containerRef` takes the props this answers, and the empty line
 * carries `data-rows-empty` and `tabIndex={-1}`. What a row's menu and question draw elsewhere on
 * the page still counts as in the row. Rows are told apart by their elements, so they must be
 * keyed: React then keeps a row's element for as long as the row is drawn, wherever it moves.
 */
export function useRowFocus(containerRef: RefObject<HTMLElement | null>): RowFocusProps {
  const heldRow = useRef<Element | null>(null);
  const shownRows = useRef<readonly Element[]>([]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const before = shownRows.current;
    shownRows.current = container ? rowsOf(container) : [];
    if (container) {
      before.forEach((row, at) => {
        if (!row.isConnected) whereRowsStood.set(row, { at, container, rows: before });
      });
    }
    const held = heldRow.current;
    // React sends no blur for an element it takes off the page, so a row still held with the keyboard nowhere has lost it.
    if (held === null || !isKeyboardNowhere()) return;
    heldRow.current = null;
    const stood = whereRowsStood.get(held);
    const place = held.isConnected ? placeIn(held) : stood ? placeNear(stood) : null;
    place?.focus();
  });

  const tellLeaving = useContext(RowsLeaving);
  useLayoutEffect(() => () => tellLeaving?.(heldRow.current !== null), [tellLeaving]);

  return useMemo(() => ({
    "data-focus-row": "",
    onBlur: () => {
      heldRow.current = null;
    },
    onFocus: (event) => {
      heldRow.current = event.currentTarget;
    },
  }), []);
}
