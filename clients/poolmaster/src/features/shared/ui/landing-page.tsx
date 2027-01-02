import type { ReactNode } from "react";
import type { ActionData } from "./action-data";
import { Eyebrow } from "./eyebrow";
import { FactValue, type Fact } from "./fact-kinds";
import { Heading } from "./heading";
import { Stack } from "./layout";
import { MainActionTwice } from "./main-action-twice";
import { PageOverReads, type PageReads } from "./page";
import { Breadcrumbs, type PageHeaderProps } from "./page-header";
import { TitlePlaceholder } from "./header-placeholder";
import { Chip } from "./status-badge";
import { Text } from "./text";
import { PanelCard } from "./tile";
import type { Reads, ReadsData } from "./use-reads";

/** What opens a landing page, as data. */
export type LandingHero = {
  /** The one thing the page asks for, made with `actionOf`. The frame draws it here and again in the phone's bar. */
  action: ActionData;
  /**
   * `photo`: a sport's photo across the top of the hero's panel (`PanelCard`'s `photo`), by its address.
   * `picture`: a drawing that stands beside the words and owns its own size, such as a contest type's.
   */
  art: { photo: string; picture?: never } | { picture: ReactNode; photo?: never };
  /** The trail up to this page. */
  breadcrumbs?: PageHeaderProps["breadcrumbs"];
  /** A few words over the title. */
  eyebrow?: string;
  /** Two or three facts, each a chip under the line: a date, when entries close. */
  facts?: readonly Fact[];
  /** One sentence under the title. */
  line: string;
  /** One line under the actions: plain words, or an offer, which is a gold chip ("Your first league is free"). */
  note?: { kind: "text" | "offer"; text: string } | null;
  /** A second way on, such as a jump to a section. Always the outlined button. */
  secondAction?: ActionData | null;
  /** The page's one top heading. A pair is two short lines. */
  title: string | readonly [string, string];
};

type PlainLandingProps = {
  /** The page's sections, one under another. */
  children: ReactNode;
  failed?: never;
  hero: LandingHero;
  loading?: never;
  reads?: never;
  /** The last line of the page, in small type: whom it is not affiliated with. */
  smallPrint?: string;
  testId: string;
  wayBack?: never;
};

type ReadingLandingProps<TReads extends Reads> = PageReads<TReads> & {
  /** The page's sections, which only run once every read's data is there. */
  children: (data: ReadsData<TReads>) => ReactNode;
  /** The hero, from the data that names the thing. */
  hero: (data: ReadsData<TReads>) => LandingHero;
  /** The small print, from the same data. */
  smallPrint?: (data: ReadsData<TReads>) => string;
};

type LandingPageProps<TReads extends Reads> = PlainLandingProps | ReadingLandingProps<TReads>;

/**
 * A landing page: a hero with the page's one action, then its sections 40px apart, then its small
 * print. It is to a landing page what `Page` is to an ordinary one. The page states its
 * action once: the frame draws it in the hero, and again in a bar at the bottom of a phone once the
 * hero's button has scrolled away, and leaves the room under the bar.
 *
 * Given `reads`, it runs them and draws loading, failed, not found and no access as `Page` does,
 * by the same code. The page's own test id names the parts: `-hero`, `-title`, `-line`, `-facts`,
 * `-actions`, `-note`, `-photo`, `-small-print`, `-sticky`, `-loading`, `-error`, `-not-found`, `-no-access`.
 *
 * Use it for: a public page someone arrives on from an ad, a link or a search.
 *
 * Do not use it for: a page inside the app (`Page`); an invite (`PublicInviteJoinPage`).
 *
 * - Props that matter: `hero`, as data: `title`, `line`, `facts` (each by kind, drawn as a chip), `art`
 *   (`photo` across the top or `picture` beside the words), `action` and at most one `secondAction`,
 *   which is never gold; `smallPrint`; `reads` and `wayBack`, as on `Page`, and then `hero`, `smallPrint` and
 *   `children` are functions of the data. An address whose data decides whether there is a page at all (one that has moved)
 *   is a `PageByRead` that draws this frame from what it read.
 */
export function LandingPage<TReads extends Reads = never>(props: LandingPageProps<TReads>) {
  if (waitsOnReads(props)) return <ReadingLandingPage {...props} />;
  const { children, hero, smallPrint, testId } = props;
  return <Frame testId={testId}><Loaded hero={hero} smallPrint={smallPrint} testId={testId}>{children}</Loaded></Frame>;
}

function waitsOnReads<TReads extends Reads>(props: LandingPageProps<TReads>): props is ReadingLandingProps<TReads> {
  return props.reads !== undefined;
}

function ReadingLandingPage<TReads extends Reads>({ children, hero, smallPrint, ...reading }: ReadingLandingProps<TReads>) {
  const { testId } = reading;
  return (
    <PageOverReads
      {...reading}
      // One element, waiting or not, so the body keeps its place and with it the focus after Try again.
      frame={(data, body) => (
        <Frame testId={testId}>
          {data === undefined ? <TitlePlaceholder testId={`${testId}-title-placeholder`} /> : null}
          {body}
        </Frame>
      )}
      rows={3}
      size="tile"
    >
      {(data) => <Loaded hero={hero(data)} smallPrint={smallPrint?.(data)} testId={testId}>{children(data)}</Loaded>}
    </PageOverReads>
  );
}

/** The sections' one gap, and on a phone the room under the bar. */
function Frame({ children, testId }: { children: ReactNode; testId: string }) {
  return <section className="space-y-10 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-0" data-testid={testId}>{children}</section>;
}

function Loaded({ children, hero, smallPrint, testId }: Pick<PlainLandingProps, "children" | "hero" | "smallPrint" | "testId">) {
  return (
    <>
      <Hero hero={hero} testId={testId} />
      {children}
      {smallPrint === undefined ? null : <Text as="p" data-testid={`${testId}-small-print`} variant="caption">{smallPrint}</Text>}
    </>
  );
}

function Hero({ hero, testId }: { hero: LandingHero; testId: string }) {
  const words = <HeroWords hero={hero} testId={testId} />;
  if (hero.art.photo !== undefined) {
    return <PanelCard data-testid={`${testId}-hero`} photo={{ src: hero.art.photo, testId: `${testId}-photo` }}>{words}</PanelCard>;
  }
  return (
    <div className="grid items-center gap-6 md:grid-cols-[1fr_auto]" data-testid={`${testId}-hero`}>
      {words}
      {hero.art.picture}
    </div>
  );
}

function HeroWords({ hero, testId }: { hero: LandingHero; testId: string }) {
  const { action, breadcrumbs, eyebrow, facts = [], line, note, secondAction, title } = hero;
  return (
    <Stack>
      {breadcrumbs === undefined ? null : <Breadcrumbs items={breadcrumbs} />}
      {eyebrow === undefined ? null : <Eyebrow>{eyebrow}</Eyebrow>}
      <Heading data-testid={`${testId}-title`} level={1} variant="hero">
        {typeof title === "string" ? title : <>{title[0]} <br />{title[1]}</>}
      </Heading>
      <Text as="p" data-testid={`${testId}-line`} measure="reading" size="base" variant="meta">{line}</Text>
      {facts.length === 0 ? null : (
        <div className="flex flex-wrap gap-2" data-testid={`${testId}-facts`}>
          {facts.map((fact, index) => (
            // In a line of its own inside the chip, whose flex row would drop the space between words and a date.
            <Chip key={index}><span><FactValue fact={fact} /></span></Chip>
          ))}
        </div>
      )}
      <MainActionTwice actions={secondAction ? [action, secondAction] : [action]} barTestId={`${testId}-sticky`} place="hero" rowTestId={`${testId}-actions`} />
      {note ? <Note note={note} testId={`${testId}-note`} /> : null}
    </Stack>
  );
}

function Note({ note, testId }: { note: NonNullable<LandingHero["note"]>; testId: string }) {
  if (note.kind === "offer") return <div className="flex"><Chip data-testid={testId} tone="active">{note.text}</Chip></div>;
  return <Text as="p" data-testid={testId} variant="meta">{note.text}</Text>;
}
