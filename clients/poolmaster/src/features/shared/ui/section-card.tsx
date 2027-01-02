import { displayString } from '@poolmaster/contract/display-strings';
import { ChevronRight } from "lucide-react";
import { useContext, useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";
import { Button } from "./button";
import { cn, HELD_AT_END, TOP_EDGE_WHEN_REFUSED } from "./class-names";
import { AlignedFactValue } from "./fact-kinds";
import { FilterPicker, type FilterPickerProps } from "./filter-picker";
import { HeadingFrame } from "./heading";
import { HelpTip, type WordsHelp } from "./help-tip";
import { Icon, IconFrame, type WordsIcon } from "./icon";
import { ReadStates } from "./read-states";
import { SectionFooterLink } from "./section-footer-link";
import { EmptyState, PlaceholderBar, type StateSize } from "./state";
import { useListView, type ListView, type ListViews, type TwoToFour } from "./list-views";
import { isFact } from "./is-fact";
import { FOCUS_FRAME, RowFocusContext, useRowFocus } from "./row-focus";
import type { RowNoun } from "./row-count-text";
import type { RowValue } from "./row-value";
import { Text } from "./text";
import { useAddressChoice } from "./use-address-choice";
import { useReads, type Reads, type ReadsData, type ReadsState } from "./use-reads";
import { useWraps } from "./use-wraps";
import { ViewFilter, ViewLinks, type ViewLink } from "./view-filter";
import { hasActions, isActionData, type ActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

/**
 * The one section look (#1561): a title bar with a rule, a body of rows, padded content or one
 * empty line, and an optional footer link. Every part owns its fonts and colours; callers pass
 * content only, and a new look becomes a variant here, never classes on a page.
 */

type SectionTone = "danger" | "default";

type SectionFooter = { label: string; testId: string; to: string };

/**
 * A section's title in the house uppercase italic, with an optional (?) `HelpTip` that holds how
 * the section works (sentences never sit in the body) and an optional trailing slot for one
 * badge, count or filter.
 */
export function SectionTitle({
  help,
  helpLink,
  helpTestId,
  icon,
  id,
  level = 2,
  testId,
  title,
  tone = "default",
  trailing,
}: {
  /** How the section works, in one to three sentences, shown by the title's (?). */
  help?: string;
  /** The (?)'s one link on, such as How to Play. */
  helpLink?: { label: string; to: string };
  /** The (?)'s test id, when the title has none to derive it from. */
  helpTestId?: string;
  icon?: WordsIcon;
  id?: string;
  level?: 2 | 3 | 4;
  testId?: string;
  title: string;
  tone?: SectionTone;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-2">
      {/* The title and its (?) never part: on a phone a long title wraps with the (?) beside it. */}
      <span className="flex min-w-0 items-center">
        <HeadingFrame
          className={cn("flex items-center gap-2", tone === "danger" ? "text-destructive" : undefined)}
          data-testid={testId}
          id={id}
          level={level}
          size="sm"
          tone={tone === "danger" ? "inherit" : "default"}
          variant="card"
        >
          {icon ? <Icon {...icon} size={18} /> : null}
          {title}
        </HeadingFrame>
        {help ? (
          <HelpTip
            label={displayString('page.shared.sectionCardHowThisSection')}
            learnMore={helpLink}
            testId={helpTestId ?? (testId ? `${testId}-help` : "section-help")}
          >
            {help}
          </HelpTip>
        ) : null}
      </span>
      {trailing ? <div className={cn("ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground", TOP_EDGE_WHEN_REFUSED, HELD_AT_END)}>{trailing}</div> : null}
    </div>
  );
}

/**
 * The two to four views of what the card is about, drawn as a switch at the end of its title bar.
 * Either the choice is kept in the address, the body reading it with `useListView` from the same
 * object, or each view already has an address of its own and `links` go to them. A count is a
 * number the API sent, and `countNoun` says what it counts.
 */
export type SectionCardViews =
  | (ListViews<string, ListView & { count?: never }> & { countNoun?: never; links?: never })
  | (ListViews<string, ListView & { count: number }> & { countNoun: RowNoun; links?: never })
  | { label: string; links: TwoToFour<ViewLink> };

type SectionCardBaseProps = {
  bare?: boolean;
  /**
   * "See it, then Edit": one Edit button in the title bar that opens the section's `FormModal`,
   * over `SectionRow`s with `layout="setting"` showing the current values.
   */
  edit?: { onClick: () => void; testId?: string };
  headingLevel?: 2 | 3 | 4;
  /** How the section works, behind the title's (?). */
  help?: string;
  /** The (?)'s one link on, such as How to Play. */
  helpLink?: { label: string; to: string };
  /** One icon before the title, such as a trophy. */
  icon?: WordsIcon;
  padded?: boolean;
  testId?: string;
  titleTestId?: string;
  /** Two to four views of the card's subject, as a switch at the end of the title bar. */
  views?: SectionCardViews;
};

type SectionCardTitleProps =
  (
    | {
        /** The section's name, which also names it for screen readers. */
        title: string;
        tone?: "default";
      }
    | {
        /** A danger zone's title and help default to "Danger zone" and that its actions confirm first. */
        title?: string;
        tone: "danger";
      }
  );

type SectionCardFrameProps = SectionCardBaseProps & SectionCardTitleProps;

/** A section whose body is drawn as given: it reads nothing itself, or its page has the data. */
type PlainSectionCardProps = SectionCardFrameProps & {
  children: ReactNode;
  empty?: never;
  failed?: never;
  footer?: SectionFooter;
  loading?: never;
  reads?: never;
  rows?: never;
  /** One badge, count or filter, or the section's actions as `actionOf` data. A node holding a button is the old form. */
  trailing?: ActionSlotValue;
};

/** A section that waits on its reads and draws their loading, failed and empty states itself. */
type ReadingSectionCardProps<TReads extends Reads> = SectionCardFrameProps & {
  /**
   * What the body needs: one read's generated query options, or several by name
   * (`{ entries, contests }`). The card runs them. A read the body can draw without is left to
   * its own piece inside the body, and so is one that needs a value from another's data.
   */
  reads: TReads;
  /** The body, which only runs once every read's data is there. */
  children: (data: ReadsData<TReads>) => ReactNode;
  /** The one line in place of the body when there are no rows. `when` asks only that; any other reason is a fact from the API. */
  empty?: { when: (data: ReadsData<TReads>) => boolean; words: string };
  /** What did not load, when the shared sentence is too little. */
  failed?: string;
  /** What is loading, when the shared "Loading..." is too little. */
  loading?: string;
  /** Placeholder rows while loading. */
  rows?: number;
  /** Where the section leads, in every state; as a function of the data, once the data is there, or nothing. */
  footer?: SectionFooter | ((data: ReadsData<TReads>) => SectionFooter | undefined);
  /**
   * Given as is, one badge, count or filter in every state. As a function of the data, a filter
   * whose choices are the read's own (the years there are): it answers the picker's props, or
   * nothing, never a drawn element, and the card draws the `FilterPicker` once the data is there.
   */
  trailing?: ActionSlotValue | ((data: ReadsData<TReads>) => FilterPickerProps | undefined);
};

type SectionCardProps<TReads extends Reads> = PlainSectionCardProps | ReadingSectionCardProps<TReads>;

/**
 * A titled section: its title bar, its body and an optional footer link. The body is unpadded,
 * for `SectionRows` or a `SectionEmpty` line; `padded` gives other content the card's padding.
 * `bare` keeps the title and rule but drops the box, for long page content such as Owners;
 * `tone="danger"` is a danger zone, titled "Danger zone" unless it says otherwise.
 *
 * Given `reads`, the card runs them and draws every state but the body's: failed (one line and
 * one Try again, which re-reads only what failed) if any read failed, else loading while any has
 * no data, else the `empty` line, else the body. The title bar stays through all of them, `Edit`
 * held until the data is there, and reading again behind data already shown draws nothing.
 *
 * Use `reads` for: a section that shows data it reads itself, from one read or several.
 *
 * Do not use `reads` for: a read inside a dialog or a peek (`QueryState`); a list with search,
 * sort or filters (`DataGrid`); a page whose read also names its header (`Page` with `reads`).
 *
 * - Props that matter:
 *   - `SectionTitle` in the ruled bar: house uppercase italic, `help` for a `HelpTip` holding how
 *     the section works, `trailing` for one badge, count or filter.
 *   - `reads` for a section that reads its own data: one read's query options, or several by name
 *     (`{ entries, contests }`). The card runs them and draws loading, failed (with one Try again
 *     for whatever failed) and `empty` itself, under a title that stays; `children` is a function
 *     of the data and runs only once it is all there. The section holds no `isLoading` or
 *     `isError`. `loading` and `failed` name what it is; `rows` sets the placeholder rows. As a
 *     function of the data, `trailing` answers a `FilterPicker`'s props (`yearPickerProps(...)`
 *     for a season picker) and `footer` a link, or nothing: data, never a drawn element. A read
 *     that needs a value from another's data is its own piece inside the body, with a
 *     `QueryState`; so is one the body can draw without.
 *   - `views` puts the list switch in the title bar (see *The list switch*).
 *   - `edit` puts one Edit in the title; with `reads` it is held until the data is there. In
 *     transition: it served the settings card, which is retired, and leaves with its last caller;
 *     nothing new uses it.
 *   - `padded` gives forms, charts or metric grids the card's padding; `bare` keeps the title and
 *     rule without the box (a section whose body is a `DataGrid`); `tone="danger"` is a danger
 *     zone, whose rows are `SectionRow`s with `layout="action"`.
 *   - The body is `SectionRows` of `SectionRow`s, or one `SectionEmpty` italic line. A
 *     `SectionRow` has a name, a muted fact line and note, one figure as `value`, and one badge,
 *     action or `Switch` as `aside`; `to` makes the whole row a link, `control` puts a checkbox at
 *     its start with the row as its label, `picture` a small 16:10 drawing, `layout="setting"`
 *     sets name left and value right, and `layout="action"` is one action of a danger zone: its
 *     name and what it does, never truncated, with its button beside them (under them on a phone).
 *   - `SectionBody` is the padded block on its own beside rows, `SectionNote` a muted line about
 *     the data, `SectionStack` divides a section's row lists from a form or notice between them,
 *     and `SectionFooterLink` is the blue small-caps footer link with an arrow.
 *   - A section inside another's padded body titles itself one level down (`headingLevel={4}`
 *     under a level 3).
 * - Rules: data is never a raw `ul`/`li`; rows are `SectionRow`s, and a list that is not rows is a
 *   named composite in its feature folder (`FeatureList`). The parts own their type and colours:
 *   pass content, never text classes, and a new look is a gap, raised as an enhancement.
 */
export function SectionCard<TReads extends Reads = never>(props: SectionCardProps<TReads>) {
  return waitsOnReads(props) ? <ReadingSectionCard {...props} /> : <SectionCardFrame {...props} />;
}

function waitsOnReads<TReads extends Reads>(props: SectionCardProps<TReads>): props is ReadingSectionCardProps<TReads> {
  return props.reads !== undefined;
}

function ReadingSectionCard<TReads extends Reads>({
  children,
  empty,
  failed,
  footer,
  loading,
  reads,
  rows = 3,
  trailing,
  ...frame
}: ReadingSectionCardProps<TReads>) {
  const state: ReadsState<ReadsData<TReads>> = useReads(reads);
  const lineId = useId();
  const { bare = false, padded = false, testId } = frame;
  const picker = typeof trailing === "function" && state.status === "ready" ? trailing(state.data) : undefined;
  // A line with no box around it takes one of its own; one in a padded body adds no padding.
  const size: StateSize = bare ? "tile" : padded ? "plain" : "inline";
  return (
    <SectionCardFrame
      {...frame}
      footer={typeof footer === "function" ? (state.status === "ready" ? footer(state.data) : undefined) : footer}
      editHeldBy={state.status === "ready" ? undefined : lineId}
      trailing={typeof trailing !== "function" ? trailing : picker ? <FilterPicker {...picker} /> : undefined}
    >
      <ReadStates empty={empty} failed={failed} lineId={lineId} loading={loading} rows={rows} size={size} state={state} testId={testId}>
        {children}
      </ReadStates>
    </SectionCardFrame>
  );
}

type AddressedViews = Exclude<SectionCardViews, { links: TwoToFour<ViewLink> }>;

function CardViewSwitch({ views }: { views: AddressedViews }) {
  const { choices, countNoun, label, param } = views;
  const [, choose] = useAddressChoice(param, choices.map((view) => view.value));
  return (
    <ViewFilter
      aria-label={label}
      onChange={choose}
      options={choices.map((view) => ({
        count: countNoun === undefined || view.count === undefined ? undefined : { noun: countNoun, total: view.count },
        label: view.label,
        testId: view.testId,
        value: view.value,
      }))}
      value={useListView(views)}
    />
  );
}

function CardViews({ views }: { views: SectionCardViews }) {
  return views.links ? <ViewLinks aria-label={views.label} links={views.links} /> : <CardViewSwitch views={views} />;
}

function SectionCardFrame(
  props: SectionCardFrameProps & {
    children: ReactNode;
    footer?: SectionFooter;
    /** The values Edit would open on are not there yet: the id of the line that says so. */
    editHeldBy?: string;
    trailing?: ActionSlotValue;
  },
) {
  const {
    bare = false,
    children,
    edit,
    editHeldBy,
    footer,
    headingLevel = 2,
    helpLink,
    icon,
    padded = false,
    testId,
    titleTestId,
    tone = "default",
    views,
  } = props;
  // A danger zone is always called that, and always says its actions confirm first.
  const title = props.title ?? displayString('page.shared.dangerZoneTitle');
  const help = props.help ?? (tone === "danger" ? displayString('page.shared.dangerZoneHelp') : undefined);
  const titleId = useId();
  const editButton = edit ? (
    <Button aria-label={displayString('page.shared.sectionCardEditTitle', { title })} aria-describedby={editHeldBy} aria-disabled={editHeldBy ? true : undefined} data-testid={edit.testId} onClick={editHeldBy ? undefined : edit.onClick} size="sm" variant="secondary">
      {displayString('page.shared.sectionCardEdit')}
    </Button>
  ) : null;
  const given = hasActions(props.trailing) ? <ActionSlot about={typeof title === "string" ? title : undefined} actions={props.trailing} place="title" testId={testId ? `${testId}-actions` : undefined} /> : null;
  const trailing = editButton || views ? <>{given}{views ? <CardViews views={views} /> : null}{editButton}</> : given;
  return (
    <section
      {...FOCUS_FRAME}
      aria-labelledby={titleId}
      className={cn(
        bare ? "space-y-4" : "overflow-hidden rounded-lg border bg-card",
        !bare && (tone === "danger" ? "border-destructive/40" : "border-border"),
      )}
      data-surface={bare ? undefined : "default"}
      data-tone={tone === "danger" ? tone : undefined}
      data-testid={testId}
    >
      <div className={cn("border-b", tone === "danger" ? "border-destructive/40" : "border-border", bare ? "pb-1" : "px-4 py-1")}>
        <SectionTitle help={help} helpLink={helpLink} helpTestId={!titleTestId && testId ? `${testId}-help` : undefined} icon={icon} id={titleId} level={headingLevel} testId={titleTestId} title={title} tone={tone} trailing={trailing} />
      </div>
      {padded && !bare ? <SectionBody testId={testId ? `${testId}-body` : undefined}>{children}</SectionBody> : children}
      {footer ? <SectionFooterLink label={footer.label} testId={footer.testId} to={footer.to} /> : null}
    </section>
  );
}

/**
 * A section's blocks when it holds more than rows, such as a form or a notice between two row
 * lists: each block (a `SectionRows`, a `SectionBody`, a form) divided from the next like rows.
 */
export function SectionStack({ children, testId }: { children: ReactNode; testId?: string }) {
  return <div className="divide-y divide-border" data-testid={testId}>{children}</div>;
}

/** A section's rows: divided, every other one lightly shaded. */
export function SectionRows({ children, testId }: { children: ReactNode; testId?: string }) {
  const listRef = useRef<HTMLUListElement>(null);
  const rowFocus = useRowFocus(listRef);
  return <RowFocusContext value={rowFocus}><ul className="divide-y divide-border" data-testid={testId} ref={listRef}>{children}</ul></RowFocusContext>;
}

/** Every SectionRow layout but `stacked`. */
interface LinkableSectionRowProps {
  /**
   * The row's actions, as `actionOf` data: each is its own target, and the row's `to` covers the
   * rest of it. The row draws them and folds what does not fit into its "⋯". A node the page drew
   * is the old form (`rules/architecture-principles.md` §5 row J).
   */
  actions?: ActionSlotValue;
  /** A status badge, or one action as `actionOf` data (not on a row with `control`), which a row with `to` draws beside its link. A node holding a button is the old form. */
  aside?: ActionSlotValue;
  /** A checkbox at the row's start, which the whole row labels. Not with `to`. */
  control?: ReactNode;
  /** The row's muted fact line. */
  facts?: ReactNode;
  isHighlighted?: boolean;
  isSelected?: boolean;
  /**
   * `setting` is one setting in a "see it, then Edit" section: the name as a muted label at the
   * left, the current value and any action at the right, on one line even on a phone.
   * `action` is one action of a danger zone: its name and what it does, never truncated, with
   * its button beside them, or under them on a phone. Not clickable itself, so it has no hover.
   * `stacked` (see `StackedSectionRowProps`) is a row whose figure can run long.
   */
  layout?: "action" | "row" | "setting";
  /** One icon before the name, such as a trophy. */
  icon?: WordsIcon;
  name: string;
  /** A marker beside the name, such as You or Inactive. */
  nameAddon?: ReactNode;
  /** A second muted line, in words, with the row's test id and `-note`. */
  note?: string;
  /** A small decorative picture at the row's start, drawn to fill a 16:10 frame. */
  picture?: ReactNode;
  testId?: string;
  to?: string;
  valueTestId?: string;
}

/** The value as the row draws it, in every layout; null for a row with none. The row keeps its height whichever it is. */
function drawnValue({ value, valueNone, valueState }: RowValue, align: "start" | "end"): ReactNode {
  if (valueState === "loading") return <span className="inline-flex h-5 items-center align-top"><PlaceholderBar className="w-24" testId="section-row-value-loading" /></span>;
  const quietWords = valueState === "failed" ? displayString("page.shared.sectionRowValueFailed") : valueNone;
  if (quietWords !== undefined) return <span className="font-normal text-muted-foreground" data-value-state={valueState ?? "none"}>{quietWords}</span>;
  return isFact(value) ? <AlignedFactValue align={align} fact={value} /> : value;
}

/**
 * A `stacked` row: one whose figure can run long, such as a record and every holder of it: the
 * whole name, then the figure on its own wrapping line, then the facts, so a long figure never
 * squeezes the name. Not clickable itself, so it takes no `to`, `actions` or `control`.
 */
interface StackedSectionRowProps extends Omit<LinkableSectionRowProps, "actions" | "control" | "layout" | "to"> {
  layout: "stacked";
  actions?: never;
  control?: never;
  to?: never;
}

/** The (?) is a button of its own, so a row that is itself a link or a checkbox's label has none. */
type RowHelp =
  | { help?: never }
  /** How the row works, behind one (?) after its name. */
  | { control?: never; help?: WordsHelp; to?: never };

/** A row that leads with a checkbox is that checkbox's label, so its `aside` cannot be an action: a button never sits inside a label. */
type AsideBesideControl = { control?: undefined } | { aside?: ReactNode };

type SectionRowProps = ((LinkableSectionRowProps & AsideBesideControl) | StackedSectionRowProps) & RowHelp & RowValue;

/**
 * One row of a section: a name, up to two muted fact lines, and at the right one figure
 * (`value`) and one badge or action (`aside`). With `to` the whole row is a link; `actions` are
 * buttons of their own at the row's end (under the name on a phone), and with `to` a tap anywhere
 * else on the row still opens `to`; with `control`
 * (a checkbox) the control leads the row and the whole row is its label, so a tap anywhere on it
 * toggles it. `picture` puts a small drawing at the row's start (a contest type's picture),
 * 64×40 on a phone and 96×60 from the small breakpoint up. A row that
 * goes somewhere ends in an arrow; one that does something when pressed tints, and one that does
 * neither has no arrow and no tint. The name is never cut: a long one wraps, and the figure,
 * badge and arrow then stand beside its first line; `isHighlighted`
 * tints the row the viewer came from and scrolls it into view, and `isSelected` tints the one a
 * list has chosen (a year, say) and marks it current. `icon` is one decorative icon before the
 * name, and `help` one (?) after it, on a row that is not itself a link. The value is words or a
 * `Fact`; `valueNone` says there is none, and `rowValueOf` gives the value of a read the card does
 * not wait on: a placeholder bar while it loads and muted words when it failed, with no Try again.
 */
export function SectionRow({
  actions: givenActions,
  aside: givenAside,
  control,
  facts,
  help,
  icon,
  isHighlighted = false,
  isSelected = false,
  layout = "row",
  name,
  nameAddon,
  note,
  picture,
  testId,
  to,
  value: givenValue,
  valueNone,
  valueState,
  valueTestId,
}: SectionRowProps) {
  const rowFocus = useContext(RowFocusContext);
  const value = drawnValue({ value: givenValue, valueNone, valueState } as RowValue, layout === "setting" ? "end" : "start");
  const linkRef = useRef<HTMLAnchorElement>(null);
  const rowRef = useRef<HTMLElement>(null);
  const nameId = useId();
  const { ref: nameRef, wraps: nameWraps } = useWraps();
  useEffect(() => {
    if (isHighlighted) {
      (linkRef.current ?? rowRef.current)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [isHighlighted]);

  const about = typeof name === "string" ? name : undefined;
  const asideSlot = hasActions(givenAside) ? <ActionSlot about={about} actions={givenAside} place="row" testId={testId ? `${testId}-aside` : undefined} /> : null;
  // An action given as data is a control of its own: an ordinary row draws it with its actions, beside the row's link
  // and never inside it. The `action` and `setting` layouts are not links, and keep it in place.
  const asideIsAnAction = layout === "row" && asideSlot !== null && isActionData(givenAside);
  const aside = asideIsAnAction ? null : asideSlot;
  const actionsSlot = hasActions(givenActions) ? <ActionSlot about={about} actions={givenActions} place="row" testId={testId ? `${testId}-actions` : undefined} /> : null;
  const actions = asideIsAnAction ? <>{asideSlot}{actionsSlot}</> : actionsSlot;
  const isPressable = Boolean(to || control);
  /** What the row's look says, for a test to read: pressing it does something, its name takes more than one line, it is the one come from. */
  const look = {
    "data-highlighted": isHighlighted || undefined,
    "data-name-wraps": nameWraps || undefined,
    "data-pressable": isPressable || undefined,
  };
  const className = cn(
    "flex items-center justify-between gap-3 px-4 py-3",
    // Tint means pressing the row does something; the arrow means it goes somewhere.
    isPressable ? "transition hover:bg-row-hover active:bg-row-hover" : undefined,
    isHighlighted || isSelected ? "bg-primary/10" : undefined,
  );
  const words = <>{icon ? <Icon {...icon} inline size={16} /> : null}{name}</>;
  const tip = help ? <HelpTip label={help.label} testId={help.testId}>{help.text}</HelpTip> : null;
  const ariaCurrent = isSelected ? "true" : undefined;
  if (layout === "action") {
    return (
      <li className="even:bg-row-alt" {...rowFocus}>
        <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-testid={testId}>
          <div className="min-w-0 max-w-xl">
            <Text as="div" size="base" variant="strong" weight="semibold">{words}{tip}</Text>
            {facts ? <div className="mt-0.5"><Text as="div" variant="meta">{facts}</Text></div> : null}
          </div>
          {aside ? <div className="flex-none self-start sm:self-center">{aside}</div> : null}
        </div>
      </li>
    );
  }
  if (layout === "stacked") {
    return (
      <li className="even:bg-row-alt" {...rowFocus}>
        <div className="min-w-0 px-4 py-3" data-testid={testId}>
          <Text as="div" size="base" variant="strong" weight="semibold">{words}{tip}</Text>
          {value !== undefined && value !== null ? <div className="block break-words text-sm font-semibold tabular-nums text-foreground" data-testid={valueTestId}>{value}</div> : null}
          {facts ? <div className="mt-0.5"><Text as="div" variant="meta">{facts}</Text></div> : null}
        </div>
      </li>
    );
  }
  if (layout === "setting") {
    return (
      <li className="even:bg-row-alt" {...rowFocus}>
        {/* Wraps: a value too long to share the line drops under its name, still at the right. */}
        <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2" data-testid={testId}>
          <div className="min-w-0"><Text as="div" variant="meta"><div className="flex min-w-0 items-center gap-1">{words}{tip}</div></Text></div>
          {/* On a phone an action held with its reason takes the line under the value. */}
          <div className="ml-auto flex min-w-0 items-center justify-end gap-3 text-right max-sm:has-[[data-refused]]:flex-wrap">
            {value !== undefined && value !== null ? <div className="min-w-0 break-words"><Text as="div" data-testid={valueTestId} variant="strong" weight="semibold">{value}</Text></div> : null}
            {aside ? <span className={cn("flex flex-none items-center justify-end max-sm:has-[[data-refused]]:basis-full", HELD_AT_END)}>{aside}</span> : null}
          </div>
        </div>
      </li>
    );
  }
  const arrow = to ? <IconFrame className="flex-none" data-testid="section-row-opens" icon={ChevronRight} size={16} tone="muted" /> : null;
  const content = (
    <>
      {control ? <span className="flex flex-none items-center">{control}</span> : null}
      {picture ? <span className="block aspect-[16/10] w-16 flex-none self-start overflow-hidden rounded-md sm:w-24 sm:self-center" data-testid={testId ? `${testId}-picture` : undefined}>{picture}</span> : null}
      <span className="min-w-0 flex-1">
        <span className={cn("flex min-w-0 gap-2", nameWraps ? "items-start" : "items-center")}>
          <span className="min-w-0 font-semibold text-foreground [overflow-wrap:anywhere]" id={nameId} ref={nameRef}>{words}</span>
          {tip}
          {nameAddon}
        </span>
        {facts ? <span className="block text-sm text-muted-foreground">{facts}</span> : null}
        {note ? <span className="block text-sm text-muted-foreground" data-testid={testId ? `${testId}-note` : undefined}>{note}</span> : null}
      </span>
      {value || aside || (arrow && !actions) ? (
        <span className={cn("flex min-h-6 flex-none items-center gap-2", nameWraps && "self-start")}>
          {value ? <span className="font-semibold tabular-nums text-foreground" data-testid={valueTestId}>{value}</span> : null}
          {aside}
          {actions ? null : arrow}
        </span>
      ) : null}
    </>
  );

  if (actions) {
    // The row's link stretches over the whole row beneath the buttons, so the buttons stay their
    // own targets (a button is never inside a link) and a tap anywhere else opens `to`: the space
    // around the buttons, and the arrow, let a press through to the link.
    return (
      <li className="even:bg-row-alt" {...rowFocus}>
        <div
          className={cn(className, "relative flex-wrap")}
          {...look}
          data-testid={testId}
          ref={rowRef as RefObject<HTMLDivElement>}
        >
          {to ? (
            <Link aria-current={ariaCurrent} aria-labelledby={nameId} className="absolute inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" data-testid={testId ? `${testId}-link` : undefined} ref={linkRef} to={to} />
          ) : null}
          {content}
          <span className={cn("pointer-events-none relative flex w-full flex-wrap items-center gap-2 sm:w-auto", nameWraps && "sm:-mt-1.5 sm:self-start")} data-testid={testId ? `${testId}-actions` : undefined}><span className="pointer-events-auto contents">{actions}</span>{arrow ? <span className="ml-auto">{arrow}</span> : null}</span>
        </div>
      </li>
    );
  }

  return (
    <li className="even:bg-row-alt" {...rowFocus}>
      {to ? (
        <Link aria-current={ariaCurrent} className={className} {...look} data-testid={testId} ref={linkRef} to={to}>
          {content}
        </Link>
      ) : control ? (
        <label
          aria-current={ariaCurrent}
          className={cn(className, "cursor-pointer")}
          {...look}
          data-testid={testId}
          ref={rowRef as RefObject<HTMLLabelElement>}
        >
          {content}
        </label>
      ) : (
        <div aria-current={ariaCurrent} className={className} {...look} data-testid={testId} ref={rowRef as RefObject<HTMLDivElement>}>
          {content}
        </div>
      )}
    </li>
  );
}

/**
 * A padded block inside a section card, for a grid, chart or form beside rows in the same card
 * (a `padded` card wraps its whole body in one).
 */
export function SectionBody({ children, testId }: { children: ReactNode; testId?: string }) {
  return <div className="space-y-3 p-4" data-testid={testId}>{children}</div>;
}

/**
 * A line of words about the section's data inside a padded body, such as a standing or a
 * projection: muted by default, `tone="default"` for the one line the section leads with.
 */
export function SectionNote({ children, testId, tone = "muted" }: { children: ReactNode; testId?: string; tone?: "default" | "muted" }) {
  return <p className={cn("text-sm", tone === "default" ? "text-foreground" : "text-muted-foreground")} data-testid={testId}>{children}</p>;
}

/** A section with nothing to show: one short muted line in italics, so it never reads as data. */
export function SectionEmpty({ children, testId }: { children: string; testId?: string }) {
  return <EmptyState body={children} size="inline" testId={testId} />;
}
