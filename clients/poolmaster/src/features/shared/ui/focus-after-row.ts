/**
 * Keeps the keyboard's place in a list when the row it is on goes, such as an invite just
 * cancelled: the next row's "⋯", else the one before it, else the first control of the list's own
 * section. Called as the row leaves, with its "⋯" and whether a question opened from it has yet to
 * hand the keyboard back. Does nothing when the keyboard is somewhere
 * else, or when the whole list left with the row (the person went to another page).
 */
export function keepFocusInList(rowButton: HTMLButtonElement | null, isOwedFocus: boolean) {
  if (rowButton === null || !(isOwedFocus || document.activeElement === rowButton)) return;
  const row = rowButton.closest("tr, li");
  const section = rowButton.closest("section");
  const rows = [...(row?.parentElement?.children ?? [])];
  const at = row === null ? -1 : rows.indexOf(row);
  const nearest = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).reverse()]
    .map((other) => other.querySelector<HTMLElement>(`[${ROW_ACTIONS_MARK}]`));
  window.requestAnimationFrame(() => {
    // A person who has already moved on keeps the keyboard where they put it.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const stays = nearest.find((button) => button?.isConnected)
      ?? (section?.isConnected ? section.querySelector<HTMLElement>("button:enabled, a[href], input:enabled") : null);
    stays?.focus();
  });
}

/** Marks a row's "⋯", so the row beside one that goes can be found. */
export const ROW_ACTIONS_MARK = "data-row-actions-button";
