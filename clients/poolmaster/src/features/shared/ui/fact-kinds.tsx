import { PickOutcome } from "@poolmaster/contract";
import { displayString, type SharedEnums } from "@poolmaster/contract/display-strings";
import type { AnchorHTMLAttributes, ComponentProps, ReactNode } from "react";
import { Link } from "react-router";
import type { AsOf } from "@/lib/timed-read";
import { cn, PHONE_REACH } from "./class-names";
import { formatFactDate, formatMonthYearDisplay, type DateDisplayFormat } from "./date-time-format";
import { DateDisplay } from "./date-time";
import { DetailsPeek, type DetailsPeekProps } from "./details-peek";
import { useDisplayPreferences } from "./display-preferences";
import { useLinedUpDates } from "./lined-up-dates";
import { EnumBadge } from "./enum-badge";
import type { TonedEnum } from "./enum-tones";
import { HelpTip, type WordsHelp } from "./help-tip";
import { MineMarker } from "./mine-marker";
import { TeamLine, type TeamLineMark } from "./team-line";
import { NOTHING_YET } from "./format";
import { Text } from "./text";
import { TimeUntil } from "./time-until";

/** A range of dates: either end may be blank, leaving that side open. */
export type DateRangeValue = { start: string | null; end: string | null };

/**
 * The (i) after a name: what `DetailsPeek` takes. The card reads what it shows by id when it opens,
 * so it is given the thing's id and never the data.
 */
export type FactPeek = Pick<DetailsPeekProps, "children" | "label" | "onHoverStart" | "testId">;

/** The (?) after words a reader may not know, such as a contest type: what `HelpTip` takes. */
export type FactHelp = WordsHelp & Pick<ComponentProps<typeof HelpTip>, "learnMore">;

/** How a date is written: its month as a word (the default) or a number, and the words for no date. */
type DateWriting = { format?: DateDisplayFormat; blank?: string };

/** How much of a labelled date is written: its day and time, or its month and year alone ("Jan 2027"). */
type DateShows = "dayAndTime" | "month";

/** The line under a text or a name, as a fact of its own: never words and a date a page has joined. */
export type DetailFact = Exclude<Fact, { kind: "name" | "text" }> | (Extract<Fact, { kind: "text" }> & {
  /**
   * Whether the line says something is wrong, as the API states it, drawn in the danger tone: "Email
   * bounced. Check the address." Only for a sentence that names the problem, never a bare value
   * turned red; a state with a badge is a `status`.
   */
  isProblem?: boolean;
});

/** The thing the facts are about: an entry, a member, a contest, a team. */
export type NameFact = {
  kind: "name";
  name: string;
  /** The page the name links to. */
  to?: string;
  /** One supporting fact that belongs to the name, in a muted line under it. */
  detail?: DetailFact | null;
  /** Whether it is the viewer's own, marked "Yours". */
  isMine?: boolean;
  /** The (i) after the name. */
  peek?: FactPeek | null;
};

/** A team picked or held in a bracket, with how that pick stands; no name while there is no team. */
export type TeamFact = {
  kind: "team";
  name: string | null;
  seed?: number | null;
  /** The pick's outcome as the API sent it; no mark without one. */
  outcome?: PickOutcome | null;
};

/** One fact as data: its kind says how it is drawn, wherever it stands. */
export type Fact =
  /** Plain words, with one supporting fact in a muted line under them, or the (?) that explains them after them. */
  | { kind: "text"; text: string; detail?: DetailFact | null; help?: never }
  | { kind: "text"; text: string; detail?: never; help: FactHelp }
  /** Yes or No, and nothing while unknown. */
  | { kind: "boolean"; value: boolean | null }
  | ({ kind: "date" | "datetime"; value: Date | string | null } & DateWriting)
  /** An instant with the words that say what it is, read as one phrase: "Entries close Apr 9, 8:35 AM". The words follow a status the API sent, never a comparison of times. `shows: "month"` is for a date whose day does not matter to the reader, such as how long someone has been a member. */
  | { kind: "labelledDate"; label: string; value: string; shows?: DateShows }
  /**
   * How long until an instant the API sent, after the words that say what it is: "Entries close in 2d 14h". `asOf` is the
   * timed read's (`asOfRead`). Nothing once it has passed, words included: whether the thing is over is the API's to say.
   */
  | { kind: "timeUntil"; label: string; until: string; asOf: AsOf | null }
  | ({ kind: "dateRange"; value: DateRangeValue | null } & DateWriting)
  /** An enum the API sent, as its `EnumBadge`; nothing while it has none. */
  | { kind: "status"; enumName: TonedEnum; value: SharedEnums[TonedEnum] | null }
  /** A place, points or total in the API's own text ("T2", "+3"); a dash while there is none. */
  | { kind: "figure"; text: string | null }
  /** How far something moved among the places: the API's own number, above 0 up, below 0 down, 0 no change, null none yet. */
  | { kind: "movement"; places: number | null }
  | TeamFact
  | NameFact;

/** An enum the API sent, for a slot that takes only a status. */
export type StatusFact = Extract<Fact, { kind: "status" }>;

/** The mark each outcome of a picked team draws; a push counts for neither side, so it has none. */
const OUTCOME_MARK: Record<PickOutcome, TeamLineMark> = {
  [PickOutcome.PENDING]: "none",
  [PickOutcome.CORRECT]: "right",
  [PickOutcome.PUSH]: "none",
  [PickOutcome.BUSTED]: "wrong",
};

/** A date, a time or a figure: read at a glance, so it stays on one line while the words around it wrap. */
function Unbroken({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap" data-unbroken="">{children}</span>;
}

type FactValueProps = {
  fact: Fact;
  /** A name in a place of fixed width: cut short to one line, whole on hover and to a screen reader. */
  isOneLine?: boolean;
  /** What the place adds to a name's link, such as the mark that it is its whole row's link. */
  linkProps?: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { "data-row-link"?: string };
  /** On the name, badge, figure or team; the name's line under it adds `-detail`. */
  testId?: string;
};

/**
 * Draws one fact by its kind: the one place a kind gets its look, read by every piece that takes
 * facts as data. A kind is added here once, never drawn by the piece that shows it.
 *
 * Use it for: a shared piece that takes facts as data, such as `Page`'s header and `DataGrid`'s cells.
 *
 * Do not use it for: a page, which gives its facts to the shared piece that shows them.
 */
export function FactValue(props: FactValueProps): ReactNode {
  return <AlignedFactValue align="start" {...props} />;
}

/**
 * `FactValue` with the edge its text and the line under it share. Inside shared UI only, for
 * `SectionRow`, whose settings layout ends its value at the right: never exported to a page.
 */
export function AlignedFactValue({ align, fact, isOneLine = false, linkProps, testId }: FactValueProps & { align: "start" | "end" }): ReactNode {
  const isLinedUp = useLinedUpDates();
  const preferences = useDisplayPreferences();
  switch (fact.kind) {
    case "text":
      if (fact.help) {
        const { text, ...help } = fact.help;
        return <span className="inline-flex items-center" data-testid={testId}>{fact.text}<HelpTip {...help}>{text}</HelpTip></span>;
      }
      return fact.detail ? (
        <span className="flex min-w-0 flex-col items-start data-[align=end]:items-end" data-align={align}>
          <span data-testid={testId}>{fact.text}</span>
          <DetailLine fact={fact.detail} testId={testId} />
        </span>
      ) : fact.text;
    case "labelledDate":
      return (
        <>
          {fact.label}{" "}
          <Unbroken>{fact.shows === "month" ? formatMonthYearDisplay(fact.value, preferences) : <DateDisplay tone="inherit" value={fact.value} />}</Unbroken>
        </>
      );
    case "timeUntil":
      return <TimeUntil asOf={fact.asOf} form="short" label={fact.label} testId={testId} until={fact.until} />;
    case "boolean":
      return fact.value === null ? null : displayString(fact.value ? "page.shared.factYes" : "page.shared.factNo");
    case "date":
    case "datetime": {
      const date = formatFactDate(fact.value, { format: fact.format ?? "words", isLinedUp, withTime: fact.kind === "datetime" }, preferences);
      return date ? <Unbroken>{date}</Unbroken> : fact.blank;
    }
    case "dateRange": {
      const { blank, format = "words", value } = fact;
      if (!value?.start && !value?.end) return blank;
      const end = (date: string | null) => formatFactDate(date, { format, isLinedUp, withTime: false }, preferences) || "…";
      return <><Unbroken>{end(value.start)}</Unbroken> – <Unbroken>{end(value.end)}</Unbroken></>;
    }
    case "status":
      return fact.value === null ? null : <EnumBadge enum={fact.enumName} testId={testId} value={fact.value} />;
    case "figure":
      return <Unbroken><Text data-testid={testId} size="inherit" weight="semibold">{fact.text ?? NOTHING_YET}</Text></Unbroken>;
    case "movement":
      return <Movement places={fact.places} testId={testId} />;
    case "team":
      return fact.name === null ? <span data-testid={testId}>{NOTHING_YET}</span> : (
        // One width, so every row's line ends at the same place and a long name is cut short.
        <span className="block w-36">
          <TeamLine mark={fact.outcome ? OUTCOME_MARK[fact.outcome] : "none"} name={fact.name} seed={fact.seed} testId={testId} />
        </span>
      );
    case "name":
      return <Name fact={fact} isOneLine={isOneLine} linkProps={linkProps} testId={testId} />;
  }
}

/** The mark for a movement, and in its place for a screen reader the words: the one place the number's sign is read. */
function Movement({ places, testId }: { places: number | null; testId: string | undefined }) {
  const moved = places === null || places === 0
    ? { mark: "–", tone: "muted" as const, words: displayString(places === null ? "page.championships.cupNoMovement" : "page.championships.cupNoChange") }
    : places > 0
      ? { mark: `▲${places}`, tone: "default" as const, words: displayString("page.championships.cupUp", { count: places }) }
      : { mark: `▼${-places}`, tone: "danger" as const, words: displayString("page.championships.cupDown", { count: -places }) };
  return (
    <Text data-testid={testId} tone={moved.tone} variant="caption" weight="bold">
      <span aria-hidden="true">{moved.mark}</span>
      <span className="sr-only">{moved.words}</span>
    </Text>
  );
}

/** The name, its (i) and "Yours", with the line under them. On one line, "Yours" drops under the name on a phone. */
function Name({ fact, isOneLine, linkProps, testId }: Omit<FactValueProps, "fact" | "isOneLine"> & { fact: NameFact; isOneLine: boolean }) {
  const { detail, isMine, name, peek, to } = fact;
  const title = isOneLine ? name : undefined;
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <span
        className={cn(
          "flex min-w-0 max-w-full gap-1",
          isOneLine ? "flex-col items-start sm:flex-row sm:items-center" : "flex-wrap items-center",
        )}
      >
        <span className="flex min-w-0 max-w-full items-center gap-x-1">
          <Text asChild size="inherit" truncate={isOneLine} variant="strong">
            {to === undefined ? (
              <span data-testid={testId} title={title}>{name}</span>
            ) : (
              // A row's own link is reached by its whole row; any other name has a link's reach on a phone.
              <Link title={title} {...linkProps} className={cn("rounded-sm text-left hover:underline focus-ring", linkProps === undefined ? PHONE_REACH : null, linkProps?.className)} data-testid={testId} to={to}>{name}</Link>
            )}
          </Text>
          {peek ? <DetailsPeek {...peek} /> : null}
        </span>
        {isMine ? <span className="flex-none"><MineMarker /></span> : null}
      </span>
      {detail ? <DetailLine fact={detail} isOneLine={isOneLine} testId={testId} /> : null}
    </span>
  );
}

/** The line under a name or a text: muted, or in the danger tone when it says what is wrong. */
function DetailLine({ fact, isOneLine = false, testId }: { fact: DetailFact; isOneLine?: boolean; testId: string | undefined }) {
  const isProblem = fact.kind === "text" && fact.isProblem === true;
  return (
    <span className="flex max-w-full">
      <Text data-problem={isProblem || undefined} data-testid={testId && `${testId}-detail`} title={isOneLine && fact.kind === "text" ? fact.text : undefined} tone={isProblem ? "danger" : "muted"} truncate={isOneLine} variant="caption">
        <FactValue fact={fact} />
      </Text>
    </span>
  );
}
