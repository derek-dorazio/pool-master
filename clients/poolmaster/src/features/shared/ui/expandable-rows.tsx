import { Children, useRef, type ReactNode } from "react";
import { RowFocusContext, useRowFocus } from "./row-focus";
import { EmptyState } from "./state";

type ExpandableRowsProps = {
  /** The rows, keyed: each is an `ExpandableRow`, in a tile of its own or not. */
  children: ReactNode;
  /** What the list says while it has no rows, with the one thing to do about it. */
  empty: Pick<Parameters<typeof EmptyState>[0], "action" | "body" | "testId" | "title">;
  testId?: string;
};

/**
 * A list of `ExpandableRow`s that can lose or gain a row while the page is open. When a row's own
 * action takes the row away, the keyboard goes to the next row, else to the one before, else to
 * the empty words, so the list stays on the page with no rows and says so itself.
 *
 * Rows that are fixed (questions and answers, a form's folded part) need none of this: a bare
 * `ExpandableRow` is right there.
 */
export function ExpandableRows({ children, empty, testId }: ExpandableRowsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const rowFocus = useRowFocus(listRef);
  const rows = Children.toArray(children);
  return (
    <RowFocusContext value={rowFocus}>
      <div className="space-y-3" data-testid={testId} ref={listRef}>
        {rows.length > 0 ? rows : <div className="rounded-lg focus-ring" data-rows-empty="" data-testid={testId && `${testId}-empty`} tabIndex={-1}><EmptyState {...empty} /></div>}
      </div>
    </RowFocusContext>
  );
}
