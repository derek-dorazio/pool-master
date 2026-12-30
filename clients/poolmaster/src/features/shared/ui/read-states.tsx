import type { ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState, type StateSize } from "./state";
import type { QueryLike, ReadsState } from "./use-reads";
import { readsState } from "./use-reads";

type ReadStatesProps<TData> = {
  /** The body, which only runs with data there. */
  children: (data: TData) => ReactNode;
  /** The empty line, and whether the data has nothing to show. */
  empty?: { when: (data: TData) => boolean; words: ReactNode };
  /** The failed line. */
  failed?: ReactNode;
  /** The loading line. */
  loading?: ReactNode;
  /** Placeholder rows under the loading line. */
  rows?: number;
  size: StateSize;
  state: ReadsState<TData>;
  testId?: string;
};

/**
 * The one drawing of a waiting piece: failed, then loading, then empty, then the body. Every
 * shared piece that waits on reads draws through this, so the states look and read the same in a
 * section, a dialog, a page and a grid. Not exported to features: they use a piece built on it.
 */
export function ReadStates<TData>({ children, empty, failed, loading, rows, size, state, testId }: ReadStatesProps<TData>) {
  const idOf = (part: string) => (testId ? `${testId}-${part}` : undefined);
  if (state.status === "failed") {
    return <ErrorState body={failed} isRetrying={state.isRetrying} onRetry={state.retry} size={size} testId={idOf("error")} />;
  }
  if (state.status === "loading") {
    return <LoadingState body={loading} rows={rows} size={size} testId={idOf("loading")} />;
  }
  if (empty?.when(state.data)) {
    return <EmptyState body={empty.words} size={size} testId={idOf("empty")} />;
  }
  return <>{children(state.data)}</>;
}

/** An empty state needs both its words and its test; without them, data is never empty. */
type QueryStateEmpty<T> =
  | {
      /** What to say when the data is there but holds nothing to show. */
      empty: ReactNode;
      /** Whether the data counts as empty. */
      isEmpty: (data: T) => boolean;
    }
  | { empty?: never; isEmpty?: never };

type QueryStateProps<T> = QueryStateEmpty<T> & {
  children: (data: T) => ReactNode;
  error?: ReactNode;
  loading?: ReactNode;
  query: QueryLike<T>;
  /** For a list: placeholder rows under the loading line. */
  rows?: number;
  size?: StateSize;
  testId?: string;
};

/**
 * One query's failed, loading and empty states in place, and its data once it is there. Its error
 * offers Try again, which refetches the query. Loading is "no data and no error", so a disabled
 * query (`enabled: false`) shows the loading line until it runs; render nothing in its place when
 * the query may never run.
 *
 * Use it for: a read that is not a section's own, such as one inside a dialog or a peek, or a
 * piece in a section's body whose read needs a value from the section's.
 *
 * Do not use it for: what a section waits on (`SectionCard` with `reads`).
 */
export function QueryState<T>({ children, empty, error, isEmpty, loading, query, rows, size = "inline", testId }: QueryStateProps<T>) {
  return (
    <ReadStates
      empty={isEmpty ? { when: isEmpty, words: empty } : undefined}
      failed={error}
      loading={loading}
      rows={rows}
      size={size}
      // The state is ready only when the query's data is there.
      state={readsState([query], () => query.data as T)}
      testId={testId}
    >
      {children}
    </ReadStates>
  );
}
