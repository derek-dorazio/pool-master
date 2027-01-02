import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Hears, as rows leave the page all together, whether the keyboard was in one of them, for a
 * shared piece that puts something else in their place (`List`'s first-use words). Internal to
 * shared UI: a page never provides it.
 */
export const RowsLeaving = createContext<((isFocusHeld: boolean) => void) | null>(null);

/** What a row offers the keyboard, best first: its "⋯", its link or its ⤢ button, then anything else it holds. */
const ROW_PLACES = ["button[aria-haspopup='menu']", "a[data-row-link], button[data-row-dialog]", "a[href], button"] as const;

function placeIn(row: Element | null | undefined): HTMLElement | null {
  for (const selector of ROW_PLACES) {
    const place = row?.querySelector<HTMLElement>(selector);
    if (place) return place;
  }
  return null;
}

/**
 * Keeps the keyboard's place in a set of rows when a row's own action takes the row away, such as
 * a Delete in its "⋯": the menu and its question go with the row, and would leave the keyboard on
 * the page's body. It goes to the nearest row left, the ones after first, then to the line that
 * says there are no rows. A person who has already moved on is never pulled back.
 *
 * In `containerRef`, each row carries `data-row-id` and the props `rowFocus(id)` answers, and the
 * empty line carries `data-rows-empty` and `tabIndex={-1}`. What a row's menu and question draw
 * elsewhere on the page still counts as in the row. `rowIds` is the rows drawn, in order.
 */
export function useRowFocus(containerRef: RefObject<HTMLElement | null>, rowIds: readonly string[]) {
  const heldRowId = useRef<string | null>(null);
  const shownRowIds = useRef(rowIds);

  useLayoutEffect(() => {
    const before = shownRowIds.current;
    shownRowIds.current = rowIds;
    const held = heldRowId.current;
    // React sends no blur for an element it takes off the page, so a row still held with the keyboard nowhere has lost it.
    if (held === null || (document.activeElement !== null && document.activeElement !== document.body)) return;
    heldRowId.current = null;
    const at = before.indexOf(held);
    const left = new Set(rowIds);
    for (const id of [held, ...before.slice(at + 1), ...before.slice(0, Math.max(at, 0)).reverse()]) {
      const place = left.has(id) ? placeIn(containerRef.current?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)) : null;
      if (place) {
        place.focus();
        return;
      }
    }
    containerRef.current?.querySelector<HTMLElement>("[data-rows-empty]")?.focus();
  });

  const tellLeaving = useContext(RowsLeaving);
  useLayoutEffect(() => () => tellLeaving?.(heldRowId.current !== null), [tellLeaving]);

  return (rowId: string) => ({
    onFocus: () => {
      heldRowId.current = rowId;
    },
    onBlur: () => {
      heldRowId.current = null;
    },
  });
}
