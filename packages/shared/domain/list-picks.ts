/**
 * Reads from an in-memory list that say what they rely on, and check it (#3153). With
 * `noUncheckedIndexedAccess` on, `list[i]` is `T | undefined`; these turn the assumption a read
 * makes (exactly one item, at most one, an index the list holds, the ends by an order) into a check
 * that throws when the list breaks it. A read the database can answer (one row by a unique key, an
 * order in the query) is fixed in the query instead, not here.
 */

/** The list's one item. Throws unless it holds exactly one; `what` names the list in the error. */
export function onlyOne<T>(items: readonly T[], what: string): T {
  const [item] = items;
  if (items.length !== 1 || item === undefined) throw new Error(`Expected exactly one ${what}, found ${String(items.length)}.`);
  return item;
}

/**
 * The item of a list that holds one or none, such as a relation read with `take: 1` or a row's
 * optional child. Throws when it holds more, which the read promised it never would.
 */
export function atMostOne<T>(items: readonly T[], what: string): T | undefined {
  if (items.length > 1) throw new Error(`Expected at most one ${what}, found ${String(items.length)}.`);
  return items[0];
}

/** The item when the list holds exactly one; undefined when it holds none or several. */
export function soleItem<T>(items: readonly T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

/**
 * The item at `index`, for an index the caller worked out from the list itself (a match's pair in
 * the round before, the side a number names). Throws when the list has no item there.
 */
export function itemAt<T>(items: readonly T[], index: number, what: string): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Expected a ${what} at ${String(index)}, found ${String(items.length)} in all.`);
  return item;
}

/**
 * The first and last items by `compare`, whatever order the list is in; undefined when empty. A
 * run read by its ends (first to last week) names them by the items' own order, not the list's.
 * Items that compare equal keep the one seen first, at both ends: give `compare` a key that is
 * unique (a play order) when the choice between ties matters.
 */
export function firstAndLastBy<T>(items: readonly T[], compare: (left: T, right: T) => number): { first: T; last: T } | undefined {
  let ends: { first: T; last: T } | undefined;
  for (const item of items) {
    ends = ends === undefined
      ? { first: item, last: item }
      : { first: compare(item, ends.first) < 0 ? item : ends.first, last: compare(item, ends.last) > 0 ? item : ends.last };
  }
  return ends;
}
