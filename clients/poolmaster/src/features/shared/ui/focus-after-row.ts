import { useLayoutEffect, useRef } from "react";

/** Marks a row's own button (its "⋯", or a button that runs a write), so the row beside one that goes can be found. */
const ROW_ACTIONS_MARK = "data-row-actions-button";
/** What the keyboard can rest on when no row has a marked button. */
const CONTROLS = "button:enabled, a[href], input:enabled";

/**
 * Keeps the keyboard's place in a list when the row it is on goes, such as an invite just
 * cancelled: the next row's button, else the one before it, else the first control of the list's
 * own section. For a button in a list's row (`tr`, `li`) that can take its own row away: the "⋯",
 * and a `Button` given a write. Does nothing for a button that is not in a row, when the keyboard
 * is somewhere else, or when the whole list left with the row (the person went to another page).
 *
 * Spread `props` on the button and call `owes` as a question opens from it: until the button has
 * the keyboard again, the question has yet to hand it back.
 */
export function useFocusAfterRow() {
  const button = useRef<HTMLButtonElement>(null);
  const isOwedFocus = useRef(false);
  // Runs as the row leaves the list, while its button is still in the page.
  useLayoutEffect(() => () => keepFocusInList(button.current, isOwedFocus.current), []);
  return {
    button,
    owes: () => { isOwedFocus.current = true; },
    props: { [ROW_ACTIONS_MARK]: "", onFocus: () => { isOwedFocus.current = false; }, ref: button },
  };
}

function keepFocusInList(rowButton: HTMLButtonElement | null, isOwedFocus: boolean) {
  const row = rowButton?.closest("tr, li");
  if (!row || !(isOwedFocus || document.activeElement === rowButton)) return;
  const section = row.closest("section");
  const rows = [...(row.parentElement?.children ?? [])];
  const at = rows.indexOf(row);
  // The row itself comes first: it may stay, with another button in this one's place.
  const nearest = [...rows.slice(at), ...rows.slice(0, at).reverse()];
  window.requestAnimationFrame(() => {
    // A person who has already moved on keeps the keyboard where they put it.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const stays = nearest.find((other) => other.isConnected && other.querySelector(`[${ROW_ACTIONS_MARK}]`) !== null);
    const target = stays?.querySelector<HTMLElement>(`[${ROW_ACTIONS_MARK}]`)
      ?? (section?.isConnected ? section.querySelector<HTMLElement>(CONTROLS) : null);
    target?.focus();
  });
}
