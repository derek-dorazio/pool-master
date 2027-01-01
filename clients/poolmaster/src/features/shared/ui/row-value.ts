import type { ReactNode } from "react";
import type { Fact } from "./fact-kinds";
import { readsState, type QueryLike } from "./use-reads";

/** What stands at the row's end: its value, words for there being none, or where its read stands. Never two of them. */
export type RowValue =
  /** The row's value: words, or a `Fact` such as a figure or a status. A node the page drew is the old form (`rules/architecture-principles.md` §5 row O). */
  | { value?: ReactNode | Fact; valueNone?: never; valueState?: never }
  /** Nothing to show, in the row's own words ("Not set"), muted. Never a bare dash. */
  | { valueNone: string; value?: never; valueState?: never }
  /** The value's read has not answered. Made by `rowValueOf`, never worked out by a page. */
  | { valueState: "loading" | "failed"; value?: never; valueNone?: never };

/**
 * A row's value from the read that answers it, for a row whose card does not wait on that read:
 * spread it on the `SectionRow`. It says whether the read is loading or failed; `value` turns the
 * answer into the value, or into `valueNone` when the answer holds nothing. A card given `reads`
 * already waits for its rows, which then take plain values.
 */
export function rowValueOf<TData>(read: QueryLike<TData>, value: (data: TData) => Exclude<RowValue, { valueState: string }>): RowValue {
  // Ready only when the read's data is there.
  const state = readsState([read], () => read.data as TData);
  return state.status === "ready" ? value(state.data) : { valueState: state.status };
}
