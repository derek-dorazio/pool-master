import type { ReactNode } from "react";

type PendingPageProps = {
  /** The shared `LoadingState` or `ErrorState` for the read the header waits on. */
  children: ReactNode;
  /** Draw a placeholder tab row too, for a page whose header has tabs. */
  hasTabs?: boolean;
  /** The gap between header and body: match the loaded page's own, so the body does not shift. */
  spacing?: PendingPageSpacing;
  testId?: string;
};

type PendingPageSpacing = 5 | 6 | 8;

const SPACING_CLASSES: Record<PendingPageSpacing, string> = {
  5: "space-y-5",
  6: "space-y-6",
  8: "space-y-8",
};

/**
 * The frame of a page whose header names the thing being read (a team, a contest): while that
 * read loads or fails, a faint placeholder stands in for the `PageHeader`, at its height and
 * with its rule, so the frame stays put and only the body below swaps from the shared loading
 * or error state to the page. A page whose header is fixed draws its real header instead.
 *
 * - Use when: the `PageHeader` shows the team, contest or league being read.
 * - Don't use when: the header is fixed text; draw the real header and put `QueryState`
 *   (`size="tile"`) in the body.
 * - Props that matter: `hasTabs` draws a placeholder tab row too, for a header with tabs;
 *   `spacing` matches the loaded page's gap between header and body, so the body does not shift.
 */
export function PendingPage({ children, hasTabs = false, spacing = 6, testId }: PendingPageProps) {
  return (
    <section className={SPACING_CLASSES[spacing]} data-testid={testId}>
      <PageHeaderPlaceholder hasTabs={hasTabs} testId={testId ? `${testId}-header` : undefined} />
      {children}
    </section>
  );
}

function PageHeaderPlaceholder({ hasTabs, testId }: { hasTabs: boolean; testId?: string }) {
  return (
    <div aria-hidden="true" data-testid={testId}>
      <div className={hasTabs ? "pb-2" : "border-b border-border pb-3.5"}>
        <div className="h-8 w-64 max-w-full animate-pulse rounded-md bg-muted" />
        <div className="mt-2 h-4 w-40 max-w-full animate-pulse rounded bg-muted" />
      </div>
      {hasTabs ? (
        <div className="flex gap-6 border-b border-border pt-2 pb-3" data-testid={testId ? `${testId}-tabs` : undefined}>
          <div className="h-4 w-16 animate-pulse rounded bg-muted" />
          <div className="h-4 w-16 animate-pulse rounded bg-muted" />
          <div className="h-4 w-16 animate-pulse rounded bg-muted" />
        </div>
      ) : null}
    </div>
  );
}
