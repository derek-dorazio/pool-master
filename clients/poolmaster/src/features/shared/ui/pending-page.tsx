import type { ReactNode } from "react";

type PendingPageProps = {
  /** The shared `LoadingState` or `ErrorState` for the read the header waits on. */
  children: ReactNode;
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
 * - Props that matter: `spacing` matches the loaded page's gap between header and body, so the body does not shift.
 */
export function PendingPage({ children, spacing = 6, testId }: PendingPageProps) {
  return (
    <section className={SPACING_CLASSES[spacing]} data-testid={testId}>
      <PageHeaderPlaceholder testId={testId ? `${testId}-header` : undefined} />
      {children}
    </section>
  );
}

/** The stand-in for a `PageHeader` whose words are still being read. */
export function PageHeaderPlaceholder({ testId }: { testId?: string }) {
  return (
    <div aria-hidden="true" data-testid={testId}>
      <div className="border-b border-border pb-3.5">
        <TitlePlaceholder />
        <div className="mt-2 h-4 w-40 max-w-full animate-pulse rounded bg-muted" />
      </div>
    </div>
  );
}

/** The stand-in for a page's title while the thing it names is still being read. */
export function TitlePlaceholder({ testId }: { testId?: string }) {
  return <div aria-hidden="true" data-testid={testId} className="h-8 w-64 max-w-full animate-pulse rounded-md bg-muted" />;
}
