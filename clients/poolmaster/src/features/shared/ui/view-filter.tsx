import { displayString } from '@poolmaster/contract/display-strings';
import { Link } from "react-router";
import { cn } from "./class-names";
import { useDisplayPreferences } from "./display-preferences";
import { formatNumber } from "./format";
import type { TwoToFour } from "./list-views";
import { radioGroupKeyboard } from "./radio-group-keys";
import { rowCountText, type RowNoun } from "./row-count-text";

/** One part of the switch, with how many rows it holds and what they are called. */
export type ViewFilterOption = {
  count?: { noun: RowNoun; total: number };
  label: string;
  testId?: string;
  value: string;
};

/** A view that has an address of its own, such as a team's one year and its All time page. */
export type ViewLink = { isChosen: boolean; label: string; testId?: string; to: string };

// A long name wraps onto a second line where the row is short, so no name is ever cut.
const TRACK_CLASS_NAME = "inline-flex max-w-full rounded-md border border-border bg-muted p-0.5";
const PART_CLASS_NAME =
  "inline-flex min-h-8 items-center justify-center gap-1.5 rounded border border-transparent px-3 text-left text-sm font-semibold leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11 max-sm:px-2.5";
const CHOSEN_CLASS_NAME = "border-border bg-card text-foreground shadow-sm";
// Not `muted-foreground`: on the grey track it falls just under the 4.5 to 1 small text needs.
const UNCHOSEN_CLASS_NAME = "text-foreground/75 hover:text-foreground";

function partClassName(isChosen: boolean) {
  return cn(PART_CLASS_NAME, isChosen ? CHOSEN_CLASS_NAME : UNCHOSEN_CLASS_NAME);
}

/**
 * The switch between the two to four views of one list or of one card's subject (Active /
 * History, Pending / Expired), drawn as one small control so it never reads as tabs that load a
 * page. `DataGrid` and `SectionCard` draw it from their `views`; a page never does. A radio
 * group: one Tab stop, the arrow keys moving between views. A count shows as "Pending 3" and is
 * read out as "Pending, 3 invites".
 *
 * - What it does for you: the choice is kept in the page's address under `param`, the first view
 *   being the default, and replaces the history entry, so Back leaves the page. It is a radio
 *   group with one Tab stop. In a grid whose `views` say which rows each `shows`, it narrows the
 *   rows, counts each view and says the view's `empty` line when it holds none.
 * - Props that matter: `label` (its name for a screen reader), `param`, `choices` (`value`,
 *   `label`, `empty`), and a grid's `shows`, which only compares a field the API sent with the
 *   view's value. Without `shows` each view is a read of its own. A `SectionCard` takes counts the
 *   page read (`count`, `countNoun`), or `links` when its views have their own addresses.
 * - Declare it once, outside the component, and give the same object to the grid or card and, when
 *   the page's read depends on the choice, to `useListView`, which answers the chosen view.
 */
export function ViewFilter({ "aria-label": ariaLabel, onChange, options, value }: {
  "aria-label": string;
  onChange: (value: string) => void;
  options: readonly ViewFilterOption[];
  value: string;
}) {
  const { locale } = useDisplayPreferences();
  const keyboard = radioGroupKeyboard(options, value, onChange);
  return (
    <div aria-label={ariaLabel} className={TRACK_CLASS_NAME} role="radiogroup" {...keyboard.group}>
      {options.map(({ count, label, testId, value: optionValue }) => (
        <button
          aria-checked={optionValue === value}
          aria-label={count === undefined ? undefined : displayString('page.shared.viewFilterCounted', { label, rows: rowCountText({ locale, noun: count.noun, shown: count.total, total: count.total }) }, locale)}
          className={partClassName(optionValue === value)}
          data-testid={testId}
          key={optionValue}
          onClick={() => onChange(optionValue)}
          role="radio"
          tabIndex={keyboard.tabIndexFor(optionValue)}
          type="button"
        >
          <span>{label}</span>
          {count === undefined ? null : <span className={cn("font-medium tabular-nums", optionValue === value && "text-muted-foreground")}>{formatNumber(count.total, locale)}</span>}
        </button>
      ))}
    </div>
  );
}

/** The same switch for views that have addresses of their own: links, the open one marked current. */
export function ViewLinks({ "aria-label": ariaLabel, links }: { "aria-label": string; links: TwoToFour<ViewLink> }) {
  return (
    <nav aria-label={ariaLabel} className={TRACK_CLASS_NAME}>
      {links.map((link) => (
        <Link aria-current={link.isChosen ? "page" : undefined} className={partClassName(link.isChosen)} data-testid={link.testId} key={link.to} to={link.to}>
          <span>{link.label}</span>
        </Link>
      ))}
    </nav>
  );
}
