import { displayString } from "@poolmaster/contract/display-strings";
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { DetailsPeek, PeekTitle } from "./details-peek";
import { QueryState } from "./read-states";
import { Text } from "./text";

/**
 * How long the names stay fresh, so opening the same count again reads nothing. The count comes from
 * the page's own read, so for this long the two can differ by a name that has just come or gone.
 */
const NAMES_STALE_MS = 5 * 60_000;

/**
 * The read of the names: the API's generated query options, with a `select` that takes the list
 * out of its answer. When it runs and how long it keeps are the peek's own.
 */
type NamesRead<TAnswer, TError, TRow, TKey extends QueryKey> = Omit<
  UseQueryOptions<TAnswer, TError, readonly TRow[], TKey>,
  "enabled" | "retry" | "staleTime"
>;

export type CountPeekProps<TAnswer, TError, TRow, TKey extends QueryKey> = {
  /** The API's count with its noun, from the shared formatter: "32 teams". `null` when the API has no count yet, which draws nothing. */
  count: string | null;
  /** What the card is headed with, and what a screen reader calls the count: "32 teams in NFL Playoffs". */
  title: string;
  names: NamesRead<TAnswer, TError, TRow, TKey>;
  nameOf: (row: TRow) => string;
  testId: string;
};

/**
 * A count with its noun that opens the names it counts. The names are read when someone opens it
 * (a mouse reaching the count starts the read), never before, and are shown in the API's order.
 *
 * Use it for: a count on screen where the names behind it answer "who?", such as the teams a
 * contest covers. The API must bound the list by what it is.
 *
 * Do not use it for: three names or fewer (write the names); names that each have facts of their
 * own, a list to work with, or one that grows with a league (a dialog with a `SimpleTable` or
 * `DataGrid`); a count that goes to a page (`LinkButton`); facts about one thing (`DetailsPeek`
 * with a `PeekCard`). It is a button, so it sits beside a card that is one, never inside it.
 *
 * - Props that matter: `count`, the API's number from the shared formatter (`null` draws nothing);
 *   `title`; `names`, the read's generated query options with a `select` that takes out the list,
 *   and `nameOf`. The peek runs the read when it opens (a mouse reaching the count starts it),
 *   once however often it is opened, and shows the names in the API's order.
 */
export function CountPeek<TAnswer, TError, TRow, TKey extends QueryKey>({ count, nameOf, names, testId, title }: CountPeekProps<TAnswer, TError, TRow, TKey>) {
  const queryClient = useQueryClient();
  if (count === null) return null;
  const read = { ...names, retry: false, staleTime: NAMES_STALE_MS };
  return (
    <Text as="div" variant="caption">
      <DetailsPeek
        icon={count}
        label={title}
        // A failed read shows in the card once it opens, so starting it early needs no handler of its own.
        onHoverStart={() => {
          queryClient.query(read).catch(() => undefined);
        }}
        testId={testId}
        trigger="count"
      >
        <Names nameOf={nameOf} read={read} testId={testId} title={title} />
      </DetailsPeek>
    </Text>
  );
}

/** The open card. It mounts when the peek opens, which is what starts the read. */
function Names<TAnswer, TError, TRow, TKey extends QueryKey>({ nameOf, read, testId, title }: {
  nameOf: (row: TRow) => string;
  read: UseQueryOptions<TAnswer, TError, readonly TRow[], TKey>;
  testId: string;
  title: string;
}) {
  const query = useQuery(read);
  return (
    <div className="grid gap-0.5 px-4 py-3 text-sm" data-testid={`${testId}-card`}>
      <PeekTitle>{title}</PeekTitle>
      <QueryState
        error={displayString("page.shared.countPeekFailed")}
        loading={displayString("page.shared.countPeekLoading")}
        query={query}
        size="plain"
        testId={testId}
      >
        {/* About ten lines, then the names scroll inside the card. */}
        {(rows) => <NameRun title={title}>{rows.map(nameOf).join(", ")}</NameRun>}
      </QueryState>
    </div>
  );
}

/** The run of names: when there are more than fit, a stop of its own that the keyboard can scroll, named by the card's title. */
function NameRun({ children, title }: { children: ReactNode; title: string }) {
  const [scrolls, setScrolls] = useState(false);
  return (
    <div
      className="max-h-52 overflow-y-auto text-muted-foreground focus-ring-inset"
      ref={(node) => {
        if (node) setScrolls(node.scrollHeight > node.clientHeight);
      }}
      {...(scrolls ? { "aria-label": title, role: "region", tabIndex: 0 } : {})}
    >
      {children}
    </div>
  );
}
