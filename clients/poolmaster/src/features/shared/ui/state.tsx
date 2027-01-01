import type { ReactNode, Ref } from "react";
import { RetryButton } from "./frame-buttons";
import { cn } from "./class-names";
import { Heading } from "./heading";
import { loadingText, readFailureText } from "./state-copy";
import { hasActions, type OneActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/**
 * `inline` is one line inside a card that already has its title, such as a section whose list is
 * still loading. `tile` is the same line in a card of its own, for a page body below a header
 * that stays put. `plain` is the line with no padding of its own, for a body that is already
 * padded (a `padded` section card, a form).
 */
export type StateSize = "tile" | "inline" | "plain";

/** The padding a state line takes: none when its host already pads it. */
function linePadding(size: StateSize) {
  return size === "plain" ? undefined : "px-4 py-3";
}

/** A `tile` state is its own card: the same 8px-cornered card as a section. */
function frame(size: StateSize) {
  return size === "tile" ? "overflow-hidden rounded-lg border border-border bg-card" : undefined;
}

/** That card is a light surface wherever it sits, so what is in it reads on it inside a navy panel too. */
function surface(size: StateSize) {
  return size === "tile" ? "default" : undefined;
}

/** One faint bar standing where words will be. `state` draws it, and a row whose value is still loading. */
export function PlaceholderBar({ className, testId }: { className: string; testId: string }) {
  return <div aria-hidden="true" className={cn("h-3 rounded border border-[color:var(--state-placeholder-border)] bg-[var(--state-placeholder-surface)]", className)} data-testid={testId} />;
}

// Placeholder bars stagger their widths so they read as rows, not as one block.
const PLACEHOLDER_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-3/5"];

type LoadingStateProps = {
  /** What is loading, as "Loading members...". Defaults to `loadingText`. */
  body?: string;
  /** An id for the words, for a control they explain (`aria-describedby`). */
  lineId?: string;
  /** For a list: this many faint placeholder rows under the spinner line. */
  rows?: number;
  size?: StateSize;
  testId?: string;
};

/** Something is still loading: a spinner and what it is, plus faint placeholder rows for a list. */
export function LoadingState({ body = loadingText(), lineId, rows = 0, size = "tile", testId }: LoadingStateProps) {
  return (
    <div aria-live="polite" className={frame(size)} data-surface={surface(size)} data-testid={testId} role="status">
      <p className={cn("flex items-center gap-2.5 text-sm [color:var(--state-text)]", linePadding(size))} id={lineId}>
        <span
          aria-hidden="true"
          className="size-3.5 flex-none rounded-full border-2 border-[color:var(--state-placeholder-border)] border-t-primary motion-safe:animate-spin"
          data-testid="loading-spinner"
        />
        {body}
      </p>
      {rows > 0 ? (
        <div aria-hidden="true" className={cn("grid gap-2", size === "plain" ? "pt-3" : "px-4 pb-3.5")} data-testid="loading-placeholder-rows">
          {Array.from({ length: rows }, (_, index) => (
            <PlaceholderBar className={PLACEHOLDER_WIDTHS[index % PLACEHOLDER_WIDTHS.length]} key={index} testId="loading-placeholder-row" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

type ErrorStateProps = {
  /** Another way out besides Try again, such as a link back to the welcome page, as `actionOf` data. A node the page drew is the old form. */
  action?: OneActionSlotValue;
  body?: string;
  /** The failed read is running again: Try again shows it is busy. */
  isRetrying?: boolean;
  /** An id for the words, for a control they explain (`aria-describedby`). */
  lineId?: string;
  /**
   * Runs the failed read again. Every failed read offers it; `null` says the failure is permanent
   * (not found, no access), where reading again cannot help, and draws no Try again.
   */
  onRetry?: (() => void) | null;
  ref?: Ref<HTMLDivElement>;
  size?: StateSize;
  testId?: string;
  /** A lead-in drawn in bold before the body, such as "League not found." */
  title?: string;
};

/**
 * Something failed to load: one red line saying what, with Try again at its right. The message keeps
 * at least 13rem, so on a phone the actions drop under it rather than squeeze it to a word a line.
 */
export function ErrorState({ action, body, isRetrying = false, lineId, onRetry, ref, size = "tile", testId, title }: ErrorStateProps) {
  return (
    <div
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 text-sm [color:var(--state-error-text)]", linePadding(size), frame(size))}
      data-surface={surface(size)}
      data-testid={testId}
      ref={ref}
      role="alert"
    >
      <p className="min-w-0 flex-1 basis-52" id={lineId}>
        {title ? <strong className="font-semibold">{title}</strong> : null}
        {title && body ? " " : null}
        {body ?? (title ? null : readFailureText().title)}
      </p>
      {onRetry || hasActions(action) ? (
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {onRetry ? (
            <RetryButton busy={isRetrying} inLine onClick={onRetry} />
          ) : null}
          <ActionSlot actions={action} place="notice" />
        </span>
      ) : null}
    </div>
  );
}

type EmptyStateProps = {
  /** The one thing to do about it, as `actionOf` data. A node the page drew is the old form. */
  action?: OneActionSlotValue;
  body?: string;
  size?: StateSize;
  testId?: string;
  /** A tile only: a heading over the body, for a page with nothing in it yet. */
  title?: string;
};

/** There is nothing to show: one quiet italic line, so it never reads as data. */
export function EmptyState({ action, body, size = "tile", testId, title }: EmptyStateProps) {
  if (size !== "tile") {
    return <p className={cn("text-sm italic [color:var(--state-text)]", size === "inline" ? "px-4 py-3.5" : undefined)} data-testid={testId}>{body ?? title}</p>;
  }
  return (
    <div className={cn("px-4 py-3.5", frame(size))} data-surface={surface(size)} data-testid={testId}>
      {title ? <Heading level={2} variant="section">{title}</Heading> : null}
      {body ? <p className={cn("text-sm italic [color:var(--state-text)]", title ? "mt-1" : undefined)}>{body}</p> : null}
      {hasActions(action) ? <div className="mt-3"><ActionSlot actions={action} place="state" /></div> : null}
    </div>
  );
}

type InlineErrorProps = {
  children: ReactNode;
  id?: string;
  testId?: string;
};

/** A one-line failure next to what failed, such as a save that was refused. Screen readers announce it. */
export function InlineError({ children, id, testId }: InlineErrorProps) {
  return (
    <p className="text-sm [color:var(--state-error-text)]" data-testid={testId} id={id} role="alert">
      {children}
    </p>
  );
}
