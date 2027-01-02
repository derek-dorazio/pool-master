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

/**
 * Where the keyboard goes in place of an element that left the page with its row: the row that
 * took that row's place. Null for an element that was in no such row. For `Modal` alone.
 */
export function placeInstead(gone: Element): HTMLElement | null {
  const row = gone.closest("[data-focus-row]");
  const stood = row ? whereRowsStood.get(row) : undefined;
  return stood ? placeNear(stood) : null;
}

/** What each row's own element takes. */
export type RowFocusProps = { "data-focus-row": ""; onBlur: () => void; onFocus: (event: FocusEvent) => void };

/** Lets a shared row piece join the rows it is drawn in (`SectionRow` in `SectionRows`). Internal to shared UI. */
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
    shownRows.current = container ? [...container.querySelectorAll("[data-focus-row]")] : [];
    if (container) {
      before.forEach((row, at) => {
        if (!row.isConnected) whereRowsStood.set(row, { at, container, rows: before });
      });
    }
    const held = heldRow.current;
    // React sends no blur for an element it takes off the page, so a row still held with the keyboard nowhere has lost it.
    if (held === null || (document.activeElement !== null && document.activeElement !== document.body)) return;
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
