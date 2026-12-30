import { useQueries, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { refetchFailed } from "./refetch-failed";

/**
 * One read, as its generated query options (`listCupsOptions({ ... })`), or the feature's named
 * options over them that add `enabled` or a `select` which unwraps the envelope.
 */
export type Read = {
  queryKey: QueryKey;
  queryFn?: unknown;
  select?: (answer: never) => unknown;
};

/** What a shared piece waits on: one read, or several by name (`{ entries, contests }`). */
export type Reads = Read | { readonly [name: string]: Read };

type DataOfRead<TRead> = TRead extends { select?: ((answer: never) => infer TData) | undefined } ? TData : never;

/** The data of `Reads`, in the same shape: one read's own data, or each one's under its name. */
export type ReadsData<TReads extends Reads> = TReads extends Read
  ? DataOfRead<TReads>
  : { [TName in keyof TReads]: DataOfRead<TReads[TName]> };

/** Where the reads stand. Data exists only when every one of them is there. */
export type ReadsState<TData> =
  | {
      status: "failed";
      /** Runs again only the reads that failed. */
      retry: () => void;
      /** A failed read is being run again. */
      isRetrying: boolean;
      /** Tells these reads' last failures from another read's: the same while they run again. */
      lastFailure: string;
    }
  | { status: "loading"; lastFailure: string }
  | { status: "ready"; data: TData };

/** The parts of a query's result that say where it stands. */
export type QueryLike<TData> = {
  data: TData | undefined;
  isError: boolean;
  isFetching?: boolean;
  /**
   * When the query last failed, which it keeps while it runs again; 0 if it never has. Every query
   * has it. A caller that builds this object from parts and leaves it out must stay on one read.
   */
  errorUpdatedAt?: number;
  /** The query's own `refetch`, which Try again calls. */
  refetch: () => unknown;
};

/**
 * The one order every waiting piece uses: failed if any read failed, else loading while any has
 * no data yet, else ready. A read running again over data already shown is still ready. A read
 * that is switched off has no data, so it counts as loading.
 */
export function readsState<TData>(queries: readonly QueryLike<unknown>[], data: () => TData): ReadsState<TData> {
  const failed = queries.filter((query) => query.isError);
  const lastFailure = queries.map((query) => query.errorUpdatedAt).join();
  if (failed.length > 0) {
    return { status: "failed", retry: refetchFailed(...failed), isRetrying: failed.some((query) => query.isFetching), lastFailure };
  }
  if (queries.some((query) => query.data === undefined)) return { status: "loading", lastFailure };
  return { status: "ready", data: data() };
}

function isOneRead(reads: Reads): reads is Read {
  return Array.isArray(reads["queryKey"]);
}

/**
 * Runs the reads a shared piece is given and says where they stand together. Only for the shared
 * pieces that take `reads` (`SectionCard`; the page frame and the grid next), which draw the
 * answer with `ReadStates`; a page hands its options to one of them and never sees a loading or
 * error flag. A sibling that names the same read shares its cache entry, so nothing is read twice.
 */
export function useReads<TReads extends Reads>(reads: TReads): ReadsState<ReadsData<TReads>> {
  const named: [string, Read][] = isOneRead(reads) ? [["", reads]] : Object.entries<Read>(reads);
  // Each read keeps its own answer type in `ReadsData`; the list React Query runs has one type for all.
  const results = useQueries({ queries: named.map(([, read]) => read as UseQueryOptions) });
  return readsState(results, () => {
    const data: unknown = isOneRead(reads)
      ? results[0]?.data
      : Object.fromEntries(named.map(([name], index) => [name, results[index]?.data]));
    return data as ReadsData<TReads>;
  });
}
