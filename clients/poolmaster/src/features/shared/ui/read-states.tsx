import { displayString } from "@poolmaster/contract/display-strings";
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState, type StateSize } from "./state";
import { failedLineText } from "./state-copy";
import type { QueryLike, ReadFailure, ReadsState } from "./use-reads";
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
  /** An id for the loading or failed line's words, for a control they explain. */
  lineId?: string;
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
 *
 * Try again never loses the keyboard's place. The failed line stays, its button busy, until the
 * read settles; after another failure the focus is still on the button, and when the data lands
 * it moves to the start of what replaced the line. Focus the person has moved elsewhere stays there.
 * A read the API refused (not there, not this viewer's to see, or any other no) offers no Try again.
 * A press belongs to the failure it was made on, so a piece that moves to another read meanwhile
 * shows that read loading.
 */
export function ReadStates<TData>({ children, empty, failed, lineId, loading, rows, size, state, testId }: ReadStatesProps<TData>) {
  const isRereading = state.status === "failed" && state.isRetrying;
  /** `pressedOn` is the failure Try again was pressed on, until its read settles. */
  const [seen, setSeen] = useState<{ status: ReadsState<unknown>["status"]; isRereading: boolean; pressedOn: string | null; hasLanded: boolean }>(
    { status: state.status, isRereading, pressedOn: null, hasLanded: false },
  );
  const isTryingAgain = state.status === "loading" && seen.pressedOn === state.lastFailure;
  if (seen.status !== state.status || seen.isRereading !== isRereading) {
    // A press lasts until its read settles: with the data (landed) or failed again.
    const hasFailedAgain = state.status === "failed" && !isRereading;
    setSeen({
      status: state.status,
      isRereading,
      pressedOn: state.status === "ready" || hasFailedAgain ? null : seen.pressedOn,
      hasLanded: state.status === "ready" && seen.pressedOn !== null,
    });
  }
  /** The line keeps the words it was pressed on until its read settles. */
  const [pressedWords, setPressedWords] = useState<ReactNode>(null);
  const lineHeldFocus = useRef(false);
  const noteFocus = useCallback((isHeld: boolean) => { lineHeldFocus.current = isHeld; }, []);
  const takeFocus = useCallback(() => {
    const isHeld = lineHeldFocus.current;
    lineHeldFocus.current = false;
    return isHeld;
  }, []);
  const words = (failure: ReadFailure) => failedLineText(failure, failed);
  const idOf = (part: string) => (testId ? `${testId}-${part}` : undefined);

  if (state.status === "failed" && state.failure.kind !== "wentWrong") {
    // Reading again cannot help: the line says why, and offers no Try again.
    return <ErrorState body={words(state.failure)} lineId={lineId} onRetry={null} size={size} testId={idOf("error")} />;
  }
  if (state.status === "failed" || isTryingAgain) {
    return (
      <FailedLine
        body={state.status === "failed" ? words(state.failure) : pressedWords}
        isRetrying={isRereading || state.status === "loading"}
        lineId={lineId}
        onLeave={noteFocus}
        // While the read runs the button is busy and ignores the press.
        onRetry={() => {
          if (state.status !== "failed") return;
          setSeen((current) => ({ ...current, pressedOn: state.lastFailure }));
          setPressedWords(words(state.failure));
          state.retry();
        }}
        size={size}
        testId={idOf("error")}
      />
    );
  }
  if (state.status === "loading") {
    return <LoadingState body={loading} lineId={lineId} rows={rows} size={size} testId={idOf("loading")} />;
  }
  return (
    <>
      {seen.hasLanded ? <LandingSpot takeFocus={takeFocus} /> : null}
      {empty?.when(state.data) ? <EmptyState body={empty.words} size={size} testId={idOf("empty")} /> : children(state.data)}
    </>
  );
}

/** The failed line, which says as it leaves the page whether the focus was on it. */
function FailedLine({ onLeave, ...line }: ComponentProps<typeof ErrorState> & { onLeave: (isFocusHeld: boolean) => void }) {
  const lineRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = lineRef.current;
    return () => onLeave(element?.contains(document.activeElement) ?? false);
  }, [onLeave]);
  return <ErrorState {...line} ref={lineRef} />;
}

/**
 * Where the focus goes when the failed line it was on gives way to the data: unseen, before the
 * body, and read out as "Loaded." The body after it keeps the place of a first child, so a parent
 * that spaces its children adds nothing.
 */
function LandingSpot({ takeFocus }: { takeFocus: () => boolean }) {
  const spotRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (takeFocus()) spotRef.current?.focus({ preventScroll: true });
  }, [takeFocus]);
  return <span className="sr-only [&:first-child+*]:!mt-0" ref={spotRef} tabIndex={-1}>{displayString("page.shared.stateLoaded")}</span>;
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
 *
 * - Props that matter: `size` (a card of its own by default, `inline` for one line inside a card,
 *   `tile` for a body under a fixed header, `plain` inside a padded body); `rows` for faint
 *   placeholder rows in a list.
 * - Inside a shared piece: one that takes `reads` runs them with `useReads` and draws the answer
 *   with `ReadStates` (`use-reads.ts`, `read-states.tsx`), so the order and the look stay one.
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
