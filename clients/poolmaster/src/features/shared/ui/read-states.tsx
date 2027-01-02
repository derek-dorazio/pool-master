import { displayString } from "@poolmaster/contract/display-strings";
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { RetryButton } from "./frame-buttons";
import { Notice } from "./notice";
import { EmptyState, ErrorState, LoadingState, type StateSize } from "./state";
import { failedLineText } from "./state-copy";
import type { QueryLike, ReadFailure, ReadsState } from "./use-reads";
import { readsState } from "./use-reads";

type ReadStatesProps<TData> = {
  /** The body, which only runs with data there. */
  children: (data: TData) => ReactNode;
  /** The empty line, and whether the data has nothing to show. */
  empty?: { when: (data: TData) => boolean; words: string };
  /** The failed line. */
  failed?: string;
  /** What to say where the API answers that the thing is not there. */
  notFound?: string;
  /** The loading line. */
  loading?: string;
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
 * Data already shown stays when a refresh goes wrong, under a notice with Try again, so nothing
 * typed is lost; only a refusal takes it away.
 * A press belongs to the failure it was made on, so a piece that moves to another read meanwhile
 * shows that read loading.
 */
export function ReadStates<TData>({ children, empty, failed, lineId, loading, notFound, rows, size, state, testId }: ReadStatesProps<TData>) {
  /** The reads that failed, whether there is an earlier answer to show or not. */
  const failedReads = state.status === "failed" ? state : state.status === "ready" ? state.notRefreshed : undefined;
  const isRereading = failedReads?.isRetrying ?? false;
  const phase = state.status === "ready" && state.notRefreshed ? "notRefreshed" : state.status;
  /** `pressedOn` is the failure Try again was pressed on, until its read settles. */
  const [seen, setSeen] = useState<{ phase: typeof phase; isRereading: boolean; pressedOn: string | null; hasLanded: boolean }>(
    { phase, isRereading, pressedOn: null, hasLanded: false },
  );
  const isTryingAgain = state.status === "loading" && seen.pressedOn === state.lastFailure;
  if (seen.phase !== phase || seen.isRereading !== isRereading) {
    // A press lasts until its read settles: with the data (landed) or failed again.
    const hasFailedAgain = failedReads !== undefined && !isRereading;
    setSeen({
      phase,
      isRereading,
      pressedOn: phase === "ready" || hasFailedAgain ? null : seen.pressedOn,
      hasLanded: phase === "ready" && seen.pressedOn !== null,
    });
  }
  /** The line keeps the words it was pressed on until its read settles. */
  const [pressedWords, setPressedWords] = useState<string | undefined>(undefined);
  const lineHeldFocus = useRef(false);
  const noteFocus = useCallback((isHeld: boolean) => { lineHeldFocus.current = isHeld; }, []);
  const takeFocus = useCallback(() => {
    const isHeld = lineHeldFocus.current;
    lineHeldFocus.current = false;
    return isHeld;
  }, []);
  const words = (failure: ReadFailure) => (failure.kind === "notFound" ? notFound : undefined) ?? failedLineText(failure, failed);
  const idOf = (part: string) => (testId ? `${testId}-${part}` : undefined);

  // While the read runs the button is busy and ignores the press.
  const tryAgain = () => {
    if (failedReads === undefined) return;
    setSeen((current) => ({ ...current, pressedOn: failedReads.lastFailure }));
    setPressedWords(words(failedReads.failure));
    failedReads.retry();
  };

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
        onRetry={tryAgain}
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
      {state.notRefreshed ? <NotRefreshedNotice isRetrying={isRereading} onLeave={noteFocus} onRetry={tryAgain} size={size} testId={idOf("not-refreshed")} /> : null}
      {empty?.when(state.data) ? <EmptyState body={empty.words} size={size} testId={idOf("empty")} /> : children(state.data)}
    </>
  );
}

/** The failed line, which says as it leaves the page whether the focus was on it. */
function FailedLine({ onLeave, ...line }: ComponentProps<typeof ErrorState> & { onLeave: (isFocusHeld: boolean) => void }) {
  return <ErrorState {...line} ref={useLeavingFocus(onLeave)} />;
}

/**
 * Above data whose last refresh went wrong: what is on screen is the last answer, and stays with
 * anything typed in it. Says as it leaves whether the focus was on it.
 */
function NotRefreshedNotice({ isRetrying, onLeave, onRetry, size, testId }: {
  isRetrying: boolean;
  onLeave: (isFocusHeld: boolean) => void;
  onRetry: () => void;
  size: StateSize;
  testId?: string;
}) {
  const boxRef = useLeavingFocus(onLeave);
  return (
    <div className={size === "inline" ? "px-4 py-3" : "mb-4"} data-testid={testId} ref={boxRef} role="status">
      <Notice action={<RetryButton busy={isRetrying} onClick={onRetry} />} tone="warning">{displayString("page.shared.stateNotRefreshed")}</Notice>
    </div>
  );
}

/** Tells, as the element leaves the page, whether the focus was in it. */
function useLeavingFocus(onLeave: (isFocusHeld: boolean) => void) {
  const elementRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = elementRef.current;
    return () => onLeave(element?.contains(document.activeElement) ?? false);
  }, [onLeave]);
  return elementRef;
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
      empty: string;
      /** Whether the data counts as empty. */
      isEmpty: (data: T) => boolean;
    }
  | { empty?: never; isEmpty?: never };

type QueryStateProps<T> = QueryStateEmpty<T> & {
  children: (data: T) => ReactNode;
  error?: string;
  loading?: string;
  /** What to say where the API answers that the thing is not there, as `Page`'s `wayBack` does. Words only: the piece judges the answer. */
  notFound?: string;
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
export function QueryState<T>({ children, empty, error, isEmpty, loading, notFound, query, rows, size = "inline", testId }: QueryStateProps<T>) {
  return (
    <ReadStates
      empty={isEmpty ? { when: isEmpty, words: empty } : undefined}
      failed={error}
      loading={loading}
      notFound={notFound}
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
