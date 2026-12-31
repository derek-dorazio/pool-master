import type { ComponentProps, ReactNode } from "react";
import { BackButton } from "./named-buttons";
import { ReadStates } from "./read-states";
import { readFailureText } from "./state-copy";
import type { StateSize } from "./state";
import { StatusPage } from "./status-page";
import { isOneRead, useReads, type Read, type Reads, type ReadsData } from "./use-reads";

/** Where a page leads when a read's thing is not there, or is not this viewer's to see. */
export type WayBack = {
  /** A list the thing would be in, or home. */
  back: { label: string; to: string };
  /** What to say when it is not there, when the shared words are too little. */
  notFound?: { title: string; body: string };
};

/** The way back from one read, or from each of several under its name. */
export type WayBackOf<TReads extends Reads> = TReads extends Read ? WayBack : { readonly [TName in keyof TReads]: WayBack };

/** What a page frame that waits on reads takes from its page. */
export type PageReads<TReads extends Reads> = {
  /** What did not load, when the shared sentence is too little. */
  failed?: string;
  /** What is loading, when the shared "Loading..." is too little. */
  loading?: string;
  /**
   * What the page needs before it can say what it is about: one read's query options, or several
   * by name (`{ league, team }`). The page frame runs them. A read only one section needs is that
   * section's own.
   */
  reads: TReads;
  testId: string;
  wayBack: WayBackOf<TReads>;
};

/** Why a page's thing is over, as a status page's symbol, title and one line. */
export type PageEnd = { kind: "expired" | "notFound"; title: string; body: string };

/**
 * The part every page frame that takes `reads` shares (`Page`, `PublicInviteJoinPage`): it runs
 * them, draws a `StatusPage` with the way back when the API answers that the thing is not there
 * (404) or not this viewer's to see (403), and otherwise hands the frame its body, which is the
 * loading or failed line until the data is there. Internal to shared UI.
 */
export function PageOverReads<TReads extends Reads>({ children, ended, failed, frame, loading, reads, rows, size, testId, wayBack }: PageReads<TReads> & {
  /** The page's content, which only runs once every read's data is there. */
  children: (data: ReadsData<TReads>) => ReactNode;
  /** Why the thing that was read has nothing to do on it, for a page that can be over; null when it is not. The first read's way back leads on. */
  ended?: (data: ReadsData<TReads>) => PageEnd | null;
  /** The frame's own chrome around the body. No data means the page is still waiting, or could not load. */
  frame: (data: { is: ReadsData<TReads> } | undefined, body: ReactNode) => ReactNode;
  /** Placeholder rows under the loading line. */
  rows?: number;
  size: StateSize;
}) {
  const state = useReads(reads);
  if (state.status === "failed" && "read" in state.failure) {
    const { kind, read } = state.failure;
    const { back, notFound } = wayBackOf(reads, wayBack, read);
    const words = (kind === "notFound" ? notFound : undefined) ?? readFailureText(kind);
    return <DeadEnd back={back} body={words.body} kind={kind} testId={`${testId}-${kind === "notFound" ? "not-found" : "no-access"}`} title={words.title} />;
  }
  const end = state.status === "ready" ? ended?.(state.data) ?? null : null;
  if (end !== null) return <DeadEnd {...end} back={wayBackOf(reads, wayBack, 0).back} testId={`${testId}-ended`} />;
  return frame(
    state.status === "ready" ? { is: state.data } : undefined,
    <ReadStates failed={failed} loading={loading} rows={rows} size={size} state={state} testId={testId}>{children}</ReadStates>,
  );
}

/** A page with nothing to do on it: why, and one way on. */
function DeadEnd({ back, ...status }: Omit<ComponentProps<typeof StatusPage>, "action"> & { back: WayBack["back"]; testId: string }) {
  return <StatusPage {...status} action={<BackButton data-testid={`${status.testId}-back`} label={back.label} to={back.to} />} />;
}

/** The way back of the read at this place: a named set of ways follows the names of its reads. */
function wayBackOf<TReads extends Reads>(reads: TReads, wayBack: WayBackOf<TReads>, place: number): WayBack {
  if (isOneRead(reads)) return wayBack as WayBack;
  return (wayBack as { readonly [name: string]: WayBack })[Object.keys(reads)[place]];
}
