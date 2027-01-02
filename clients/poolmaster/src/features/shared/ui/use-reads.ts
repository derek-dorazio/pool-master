import { useQueries, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import type { ApiErrorCode } from "@poolmaster/contract";
import { isNoAccess, isNotThere, isRefusal, notNowCodeOf, refusalCodeOf } from "@/lib/errors";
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

/**
 * Why a read failed, by the API's answer: the thing is not there, it is not this viewer's to
 * see, it was refused for another reason (`isRefusal`), or something went wrong, which
 * reading again may put right. A screen never reads an error's kind, a status or a refusal's code.
 */
export type ReadFailure =
  /** `read` is the read's place among the reads given; `code` is the API's reason. */
  | { kind: "notFound" | "noAccess"; read: number; code?: ApiErrorCode }
  /** `code` is the API's reason, whose own words say why; none when this build does not know it. */
  | { kind: "refused"; code?: ApiErrorCode }
  /** `code` only where its words say what to do, such as a rate limit's "Wait a minute". */
  | { kind: "wentWrong"; code?: ApiErrorCode };

function failureOf(queries: readonly QueryLike<unknown>[]): ReadFailure {
  for (const [read, { error, isError }] of queries.entries()) {
    if (!isError || !isRefusal(error)) continue;
    if (isNotThere(error)) return { kind: "notFound", read, code: refusalCodeOf(error) };
    if (isNoAccess(error)) return { kind: "noAccess", read, code: refusalCodeOf(error) };
    return { kind: "refused", code: refusalCodeOf(error) };
  }
  return { kind: "wentWrong", code: queries.filter(({ isError }) => isError).map(({ error }) => notNowCodeOf(error)).find((code) => code !== undefined) };
}

/** What failed, and how to run it again. */
type FailedReads = {
  /** Runs again only the reads that failed. */
  retry: () => void;
  /** A failed read is being run again. */
  isRetrying: boolean;
  /** Tells these reads' last failures from another read's: the same while they run again. */
  lastFailure: string;
  /** Why, for the first read reading again cannot help, else that it went wrong. */
  failure: ReadFailure;
};

/** Where the reads stand. Data exists only when every one of them is there. */
export type ReadsState<TData> =
  | ({ status: "failed" } & FailedReads)
  | { status: "loading"; lastFailure: string }
  | {
      status: "ready";
      data: TData;
      /** Set when a read behind this data was run again and that went wrong: the data is the API's last answer. */
      notRefreshed?: FailedReads;
    };

/** The parts of a query's result that say where it stands. */
export type QueryLike<TData> = {
  data: TData | undefined;
  isError: boolean;
  /** What the query failed with, which says whether Try again can help. */
  error: unknown;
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
 * no data yet, else ready. A read running again over data already shown is still ready, and so is
 * one that then went wrong: its last answer stays, with `notRefreshed` to say so. A refusal is
 * always failed, since the thing is gone or no longer this viewer's to see. A read that is
 * switched off has no data, so it counts as loading.
 */
export function readsState<TData>(queries: readonly QueryLike<unknown>[], data: () => TData): ReadsState<TData> {
  const failed = queries.filter((query) => query.isError);
  const lastFailure = queries.map((query) => query.errorUpdatedAt).join();
  const hasAllData = queries.every((query) => query.data !== undefined);
  if (failed.length > 0) {
    const reads: FailedReads = { retry: refetchFailed(...failed), isRetrying: failed.some((query) => query.isFetching), lastFailure, failure: failureOf(queries) };
    return hasAllData && reads.failure.kind === "wentWrong" ? { status: "ready", data: data(), notRefreshed: reads } : { status: "failed", ...reads };
  }
  return hasAllData ? { status: "ready", data: data() } : { status: "loading", lastFailure };
}

export function isOneRead(reads: Reads): reads is Read {
  return Array.isArray(reads["queryKey"]);
}

/**
 * Runs the reads a shared piece is given and says where they stand together. Only for the shared
 * pieces that take `reads` (`SectionCard`, `Page`, `ListPage`, `ListSection` and `FormDialog`), which draw the
 * answer with `ReadStates`; a page hands its options to one of them and never sees a loading or
 * error flag. A sibling that names the same read shares its cache entry, so nothing is read twice.
 *
 * `waitsForLatest` is for a piece that takes the answer once (`FormDialog`): an earlier answer
 * still in the cache counts as loading while it is read again, or waits for a connection to be
 * read again, and as failed when that goes wrong.
 */
export function useReads<TReads extends Reads>(reads: TReads, { waitsForLatest = false }: { waitsForLatest?: boolean } = {}): ReadsState<ReadsData<TReads>> {
  const named: [string, Read][] = isOneRead(reads) ? [["", reads]] : Object.entries<Read>(reads);
  // Each read keeps its own answer type in `ReadsData`; the list React Query runs has one type for all.
  const results = useQueries({ queries: named.map(([, read]) => read as UseQueryOptions) });
  const queries = waitsForLatest ? results.map((result) => (result.isFetching || result.isPaused || result.isError ? { ...result, data: undefined } : result)) : results;
  return readsState(queries, () => {
    const data: unknown = isOneRead(reads)
      ? results[0]?.data
      : Object.fromEntries(named.map(([name], index) => [name, results[index]?.data]));
    return data as ReadsData<TReads>;
  });
}
