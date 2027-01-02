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
