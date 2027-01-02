import { use, type ComponentProps, type ReactNode } from "react";
import { FilterPicker, type FilterPickerProps } from "./filter-picker";
import { BackButton } from "./named-buttons";
import { Stack } from "./layout";
import { PageHeader, type PageHeaderProps } from "./page-header";
import { PageHeaderPlaceholder } from "./header-placeholder";
import { ReadStates } from "./read-states";
import type { StateSize } from "./state";
import { readFailureText } from "./state-copy";
import { StatusPage } from "./status-page";
import { frameAnswers, FrameReads } from "./frame-reads";
import { isOneRead, useReads, type Read, type Reads, type ReadsData } from "./use-reads";

/** `Omit` that keeps each side of `PageHeader`'s either-or props. */
type EachWithout<TProps, TKey extends PropertyKey> = TProps extends unknown ? Omit<TProps, TKey> : never;

/**
 * A page's header as data: `PageHeader`'s props, without a line the page drew. It takes no tabs:
 * moving between pages is navigation, which the app shell draws, never a page (#4309).
 */
export type PageFacts = EachWithout<PageHeaderProps, "meta" | "tabsEnd" | "testId"> & {
  /**
   * The one filter that changes the whole page, as `FilterPicker` takes it, such as its season
   * (`yearPickerProps`). Its choice lives in the address. A filter of one section is that section's.
   */
  picker?: FilterPickerProps;
};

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

type ReadingPageProps<TReads extends Reads> = PageReads<TReads> & {
  /** The page's sections, one under another, which only run once every read's data is there. */
  children: (data: ReadsData<TReads>) => ReactNode;
  /** The header, from the data that names the thing. */
  header: (data: ReadsData<TReads>) => PageFacts;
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
 * (`StatusPage`); a public invite or join page (`PublicInviteJoinPage`); a public page that opens on a
 * hero (`LandingPage`); an address whose data
 * decides which page it is (`PageByRead`). A layout it has no
 * option for is raised, never wrapped in a `div` on the page.
 *
 * - Props that matter: `header`, `PageHeader`'s props as data, its fact line as `facts` (each by
 *   kind) and the filter that changes the whole page as `picker` (one section's filter goes on that
 *   section); `reads`, what the header needs, one read's query options or several by name, which the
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

function ReadingPage<TReads extends Reads>({ children, header, ...reading }: ReadingPageProps<TReads>) {
  const { testId } = reading;
  return (
    <PageOverReads
      {...reading}
      // One element, waiting or not, so the body keeps its place and with it the focus after Try again.
      frame={(data, body) => (
        <Stack as="section" gap="section" testId={testId}>
          {data === undefined
            ? <PageHeaderPlaceholder testId={`${testId}-header`} />
            : <HeaderOf header={header(data.is)} testId={testId} />}
          {body}
        </Stack>
      )}
      rows={3}
      size="tile"
    >
      {children}
    </PageOverReads>
  );
}

function HeaderOf({ header: { picker, ...header }, testId }: { header: PageFacts; testId: string }) {
  return <PageHeader {...header} tabsEnd={picker && <FilterPicker {...picker} />} testId={`${testId}-header`} />;
}

/**
 * A page whose data decides which page it is: one address that opens as a bracket, a week's picks,
 * a lineup or a result. While its reads wait it draws what `Page` draws: the header's faint
 * placeholder over the loading or failed line, or a `StatusPage` with one way on. Once they are
 * there it draws only `children`, a whole page with a frame and header of its own.
 *
 * Use it for: an address that several page frames share, where nothing can be said in a header
 * until the data has chosen the page.
 *
 * Do not use it for: a page with one shape, which hands its `reads` to `Page` or its own frame; a
 * part of a page (`SectionCard`'s `reads`).
 *
 * - Props that matter: `reads` and `wayBack`, as on `Page`; `children`, a function of the data
 *   that returns the page.
 */
export function PageByRead<TReads extends Reads>({ children, ...reading }: PageReads<TReads> & {
  /** The page the data asks for, whole: its own frame, header and sections. */
  children: (data: ReadsData<TReads>) => ReactNode;
}) {
  return (
    <PageOverReads
      {...reading}
      // One element, waiting or not, so the body keeps its place and with it the focus after Try again.
      frame={(data, body) => (
        <Stack gap="section" testId={data === undefined ? reading.testId : undefined}>
          {data === undefined ? <PageHeaderPlaceholder testId={`${reading.testId}-header`} /> : null}
          {body}
        </Stack>
      )}
      rows={3}
      size="tile"
    >
      {children}
    </PageOverReads>
  );
}

/** Why a page's thing is over, as a status page's symbol, title and one line. */
export type PageEnd = { kind: "expired" | "notFound"; title: string; body: string };

/**
 * The part every page frame that takes `reads` shares (`Page`, `PageByRead`, `LandingPage`, `PublicInviteJoinPage`): it runs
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
  // The same reads, counted as loading while any is read again: what a form in the body waits on.
  const answers = frameAnswers(use(FrameReads), useReads(reads, { waitsForLatest: true }));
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
    // A form in the body starts from this answer once, so it is told whether it is the latest.
    <FrameReads value={answers}>
      <ReadStates failed={failed} loading={loading} rows={rows} size={size} state={state} testId={testId}>{children}</ReadStates>
    </FrameReads>,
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
