import type { ReactNode } from "react";
import { BackButton } from "./named-buttons";
import { FactValue, type Fact } from "./fact-kinds";
import { Stack } from "./layout";
import { PageHeader, type PageHeaderProps } from "./page-header";
import { PageHeaderPlaceholder } from "./pending-page";
import { ReadStates } from "./read-states";
import { readFailureText } from "./state-copy";
import { StatusPage } from "./status-page";
import { isOneRead, useReads, type Read, type Reads, type ReadsData } from "./use-reads";

/** `Omit` that keeps each side of `PageHeader`'s either-or props. */
type EachWithout<TProps, TKey extends PropertyKey> = TProps extends unknown ? Omit<TProps, TKey> : never;

/**
 * A page's header as data: `PageHeader`'s props, with its fact line as `facts`. It takes no tabs:
 * moving between pages is navigation, which the app shell draws, never a page (#4309).
 */
export type PageFacts = EachWithout<PageHeaderProps, "meta" | "tabs" | "tabsEnd" | "testId"> & {
  /** The line under the title: what the thing is, in two or three facts. */
  facts?: readonly Fact[];
};

/** Where a page leads when a read's thing is not there, or is not this viewer's to see. */
export type WayBack = {
  /** A list the thing would be in, or home. */
  back: { label: string; to: string };
  /** What to say when it is not there, when the shared words are too little. */
  notFound?: { title: string; body: string };
};

/** The way back from one read, or from each of several under its name. */
type WayBackOf<TReads extends Reads> = TReads extends Read ? WayBack : { readonly [TName in keyof TReads]: WayBack };

type PlainPageProps = {
  /** The page's sections, one under another. */
  children: ReactNode;
  failed?: never;
  header: PageFacts;
  loading?: never;
  reads?: never;
  testId: string;
  wayBack?: never;
};

type ReadingPageProps<TReads extends Reads> = {
  /** The page's sections, one under another, which only run once every read's data is there. */
  children: (data: ReadsData<TReads>) => ReactNode;
  /** What did not load, when the shared sentence is too little. */
  failed?: string;
  /** The header, from the data that names the thing. */
  header: (data: ReadsData<TReads>) => PageFacts;
  /** What is loading, when the shared "Loading..." is too little. */
  loading?: string;
  /**
   * What the header needs: one read's query options, or several by name (`{ league, team }`).
   * The page runs them. A read only one section needs is that section's own.
   */
  reads: TReads;
  testId: string;
  wayBack: WayBackOf<TReads>;
};

type PageProps<TReads extends Reads> = PlainPageProps | ReadingPageProps<TReads>;

/**
 * An ordinary page: its header, then its sections, with one gap between them all. The page file
 * says what the header holds and lists the sections; it types no wrapper, gap or waiting state.
 *
 * Given `reads`, the page runs them and draws every state but the loaded one. While they wait, a
 * faint placeholder holds the header's place over the loading line, or over one failed line with
 * Try again. When the API answers that the thing is not there (404) or not this viewer's to see
 * (403), the page is a `StatusPage` with one way on and no Try again, since reading again cannot
 * help. The page's own test id names the parts: `-header`, `-loading`, `-error`, `-not-found`, `-no-access`.
 *
 * Use it for: any page made of a header and sections. A notice about the whole page (an inactive
 * league) is its first section.
 *
 * Do not use it for: a page that is one form (`FormPage`); a page that is only a status
 * (`StatusPage`); a public invite or join page (`PublicInviteJoinPage`). A layout it has no
 * option for is raised, never wrapped in a `div` on the page.
 *
 * - Props that matter: `header`, `PageHeader`'s props as data, its fact line as `facts` (each by
 *   kind); `reads`, what the header needs, one read's query options or several by name, which the
 *   page runs, and then `header` and `children` are functions of the data; `wayBack`, where the
 *   page leads when a read answers that its thing is not there or not this viewer's to see, with
 *   `notFound` words where the shared ones are too little. A read only one section needs is that
 *   section's own `reads`. A notice about the whole page is its first section.
 */
export function Page<TReads extends Reads = never>(props: PageProps<TReads>) {
  if (waitsOnReads(props)) return <ReadingPage {...props} />;
  return (
    <Stack as="section" gap="section" testId={props.testId}>
      <HeaderOf header={props.header} testId={props.testId} />
      {props.children}
    </Stack>
  );
}

function waitsOnReads<TReads extends Reads>(props: PageProps<TReads>): props is ReadingPageProps<TReads> {
  return props.reads !== undefined;
}

function ReadingPage<TReads extends Reads>({ children, failed, header, loading, reads, testId, wayBack }: ReadingPageProps<TReads>) {
  const state = useReads(reads);
  if (state.status === "failed" && "read" in state.failure) {
    const { kind, read } = state.failure;
    const { back, notFound } = wayBackOf(reads, wayBack, read);
    const words = (kind === "notFound" ? notFound : undefined) ?? readFailureText(kind);
    return (
      <StatusPage
        action={<BackButton label={back.label} to={back.to} />}
        body={words.body}
        kind={kind}
        testId={`${testId}-${kind === "notFound" ? "not-found" : "no-access"}`}
        title={words.title}
      />
    );
  }
  return (
    <Stack as="section" gap="section" testId={testId}>
      {state.status === "ready"
        ? <HeaderOf header={header(state.data)} testId={testId} />
        : <PageHeaderPlaceholder hasTabs={false} testId={`${testId}-header`} />}
      <ReadStates failed={failed} loading={loading} rows={3} size="tile" state={state} testId={testId}>{children}</ReadStates>
    </Stack>
  );
}

/** The way back of the read at this place: a named set of ways follows the names of its reads. */
function wayBackOf<TReads extends Reads>(reads: TReads, wayBack: WayBackOf<TReads>, place: number): WayBack {
  if (isOneRead(reads)) return wayBack as WayBack;
  return (wayBack as { readonly [name: string]: WayBack })[Object.keys(reads)[place]];
}

function HeaderOf({ header: { facts, ...header }, testId }: { header: PageFacts; testId: string }) {
  return (
    <PageHeader
      {...header}
      meta={facts?.length ? facts.map((fact, index) => <span key={index}><FactValue fact={fact} /></span>) : undefined}
      testId={`${testId}-header`}
    />
  );
}
