import type { ReactNode } from "react";
import { FactValue, type Fact } from "./fact-kinds";
import { Stack } from "./layout";
import { PageHeader, type PageHeaderProps } from "./page-header";
import { PageHeaderPlaceholder } from "./pending-page";
import { PageOverReads, type PageReads } from "./page-reads";
import type { Reads, ReadsData } from "./use-reads";

/** `Omit` that keeps each side of `PageHeader`'s either-or props. */
type EachWithout<TProps, TKey extends PropertyKey> = TProps extends unknown ? Omit<TProps, TKey> : never;

/**
 * A page's header as data: `PageHeader`'s props, with its fact line as `facts`. It takes no tabs:
 * moving between pages is navigation, which the app shell draws, never a page (#4309).
 */
export type PageFacts = EachWithout<PageHeaderProps, "meta" | "tabsEnd" | "testId"> & {
  /** The line under the title: what the thing is, in two or three facts. */
  facts?: readonly Fact[];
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

function ReadingPage<TReads extends Reads>({ children, header, ...reading }: ReadingPageProps<TReads>) {
  const { testId } = reading;
  return (
    <PageOverReads
      {...reading}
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

function HeaderOf({ header: { facts, ...header }, testId }: { header: PageFacts; testId: string }) {
  return (
    <PageHeader
      {...header}
      meta={facts?.length ? facts.map((fact, index) => <span key={index}><FactValue fact={fact} /></span>) : undefined}
      testId={`${testId}-header`}
    />
  );
}
