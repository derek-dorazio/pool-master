import { displayString } from '@poolmaster/contract/display-strings';
import { Lock, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WriteRequest } from '@/lib/api-writes';
import { Button, ExpandableRow, FactValue, FormField, hasTypedText, Input, PickChoice, PickChoiceSet, Text, type FactByKind, type PickAction, type StatedRefusal } from '@/features/shared/ui';

/**
 * One fact the API sent for a row of the list, in the list's own order (world rank, odds, price).
 * `label` heads its column and is spoken before the value; `fact` is a figure of the one set of
 * fact kinds (`FactValue`), in the API's own text, so the row holds no list of kinds of its own.
 */
export type PickRowFact = { label: string; fact: Extract<FactByKind, { kind: 'figure' }> };

type PickRowLine = {
  /** The participant's name. A long one is cut with an ellipsis on screen and still spoken whole. */
  name: string;
  /** Their team, country or club, after the name in quieter text. */
  affiliation?: string;
  /** Up to three facts, in the API's order. On a phone the third is not shown. */
  facts?: readonly PickRowFact[];
  /** The participant's status in the event, where the API says the row shows one (a withdrawn golfer): a status of the one set of fact kinds. */
  status?: Extract<FactByKind, { kind: 'status' }>;
  testId: string;
};

type DrawnLine = PickRowLine & {
  /** Why the row cannot be picked, or is out of the event, drawn after the name where no status badge already says it. */
  reason?: string;
  /** The pick choice already speaks the reason as the row's description, so the drawing of it is not read twice. */
  reasonIsSpokenElsewhere?: boolean;
};

/** What a press on a row does: the pick it saves, or a setup preview's trial, which saves nothing. */
export type PickRowPress<TAnswer, TRequest> = { pick: PickAction<TAnswer, TRequest>; trial?: undefined } | { pick?: undefined; trial: { choose: () => void; isHeld: boolean } };

/** A fact column is the same width in the heading and in every row, so the values line up down the list. */
const FACT_COLUMN = 'w-14 flex-none text-right sm:w-16';
/** Only two fact columns fit beside a name on a phone, so the third is left off there. */
const factColumn = (at: number) => `${FACT_COLUMN} ${at === 2 ? 'max-sm:hidden' : ''}`;

/** The line itself: name and affiliation, the status, then the facts in their columns. */
function Line({ affiliation, facts = [], name, reason, reasonIsSpokenElsewhere = false, status: statusFact, testId }: DrawnLine) {
  // A status fact with no value draws nothing, so it holds no place on the line either.
  const status = statusFact?.value == null ? undefined : statusFact;
  return (
    // The single spaces between the parts are for the row's spoken name; a flex line draws none of them.
    <span className="flex min-w-0 items-center gap-3">
      <span className="min-w-0 flex-1 truncate">
        <Text as="span" size="sm" variant="strong" weight="semibold">{name}</Text>
        {affiliation === undefined ? null : <>{' '}<Text as="span" size="sm" tone="muted">{affiliation}</Text></>}
      </span>
      {status === undefined ? null : <>{' '}<FactValue fact={status} testId={`${testId}-status`} /></>}
      {status !== undefined || reason === undefined ? null : <>{' '}<span aria-hidden={reasonIsSpokenElsewhere || undefined} className="flex-none" data-testid={`${testId}-reason`}><Text as="span" tone="muted" variant="caption">{reason}</Text></span></>}
      {facts.slice(0, 3).map((fact, at) => (
        <Fragment key={fact.label}>
          {' '}
          {/* On a phone a status badge and the fact columns do not both fit beside a name, so the status, or the reason the row cannot be picked, stands in their place. */}
          <span className={`${factColumn(at)} ${status !== undefined || reason !== undefined ? 'max-sm:hidden' : ''}`} data-testid={`${testId}-fact-${at}`}>
            <Text as="span" size="sm" tone="muted" variant="value">
              <span className="sr-only">{fact.label}</span>
              {' '}
              <FactValue fact={fact.fact} />
            </Text>
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/**
 * One participant in a list a member picks from, as one compact line: ten to a phone screen
 * (#3451). It draws what is inside the shared `PickChoice`, which owns the press, the save and the
 * refusal; the caller gives the row's facts as data from the API's answer and no markup. One row
 * for every sport and every contest type that picks from a list, by which facts the row has.
 *
 * Use it for: a tier's golfers, a budget's field, a Clutch Card's players. It stands in a `PickList`.
 *
 * Do not use it for: a side of a game (`PickOption`); a pick that can no longer change
 * (`LockedPickRow`); a list nobody picks from (`SectionRow`); one of a few explained options
 * (`ChoiceCard`).
 */
export function PickRow<TAnswer, TRequest extends WriteRequest>({ isPicked, press, refusal, ...line }: PickRowLine & {
  /** Whether the entry holds this participant, as the API last said. */
  isPicked: boolean;
  press: PickRowPress<TAnswer, TRequest>;
  /** Why the API says it cannot be picked now; null on a row the entry holds, which can be given back. */
  refusal?: StatedRefusal | null;
}) {
  return (
    <PickChoice isChosen={isPicked} look="row" refusal={refusal} testId={line.testId} {...press}>
      <Line {...line} reason={refusal?.words} reasonIsSpokenElsewhere />
    </PickChoice>
  );
}

/**
 * A pick once it can no longer change: the same line as `PickRow`, not a button, with a padlock
 * where the check box was. It stands in a `PickList` that is `locked`.
 */
export function LockedPickRow(line: PickRowLine & {
  /** Why the pick is out of the event, in the API's words for it (a withdrawn golfer), where no status badge says it. */
  reason?: string;
}) {
  return (
    <li className="flex min-h-12 items-center gap-3 px-3" data-testid={line.testId}>
      <span className="flex-none"><Text as="span" tone="muted"><Lock aria-hidden="true" size={16} /></Text></span>
      <span className="min-w-0 flex-1"><Line {...line} /></span>
    </li>
  );
}

/** One row of a list that can be searched: the row as drawn, and the name the search finds it by. */
export type PickListRow = {
  id: string;
  /** The participant's name, as the API sent it: the same `name` the row is given. */
  name: string;
  row: ReactNode;
};

type PickListFrame = {
  /** The fact columns' headings, in the rows' own order: each row's `facts[n].label`. */
  columns?: readonly string[];
  /**
   * The list is one of several that fold, such as a lineup's tiers: it starts closed behind a row
   * that shows its title and progress, and opens on a press. Which list to open is never chosen for
   * the member. Several stand in a `SectionStack` in a card with no padding. A `locked` list is only
   * read, so it never folds.
   */
  folds?: boolean;
  /**
   * How far along the list is, which the list words itself ("2/3 picked"): how many of the rows it
   * draws are picked, the group's own `picksFromGroup`, and whether the picks are only made or
   * already handed in.
   */
  progress?: { picked: number; picksFromGroup: number; says: 'picked' | 'saved' };
  testId: string;
  /** What the list is: "Tier 1", "Your picks". */
  title: string;
};

type PickListProps = PickListFrame & (
  | { children: ReactNode; locked?: boolean; rows?: never; search?: never }
  | {
      children?: never;
      locked?: false;
      /** The rows as data, in the API's order, in place of `children`: the list narrows them by `name`. */
      rows: readonly PickListRow[];
      /** Turns the name search on, for a list too long to scan. `label` names the box; `placeholder` is its hint. */
      search: { label: string; placeholder?: string };
    }
);

/** The progress in words, by what it says of the picks: as drawn after the title, and as spoken in the list's name. */
const PROGRESS_WORDS = {
  picked: { drawn: 'page.contests.tierPicked', spoken: 'page.contests.pickListSpokenPicked' },
  saved: { drawn: 'page.contests.tierSaved', spoken: 'page.contests.pickListSpokenSaved' },
} as const;

/** How long typing rests before a screen reader is told how many names match. */
const SPOKEN_AFTER_MS = 600;

/**
 * The list a member picks from: a heading line that names the list and its fact columns, then
 * its rows, each ruled off from the next. Open, it is the set its `PickRow`s stand in, where
 * several can be picked; `locked`, it is a plain list of `LockedPickRow`s.
 *
 * `folds` puts the list behind a row that opens it. The row shows the title and progress and is
 * spoken by the same words an unfolded list is named by. The row is then the list's title and the card
 * its frame, so the list under it draws neither again: its columns' headings, then its rows from edge
 * to edge. A `locked` list stands open whatever `folds` says.
 *
 * `search`, with `rows` in place of `children`, puts a name search above the rows of a long list
 * (a budget lineup's whole field). The list owns the box, the narrowing and the words when nothing
 * matches. Narrowing is a view only: a row that does not match is hidden and stays mounted, so a
 * pick being saved keeps its place and a picked row stays picked; `progress` and every count come
 * from the API and never move. It matches the name alone, by the one rule a grid's search uses.
 * Not for a list of a few rows, nor for a filter by anything but the name.
 */
export function PickList({ children, columns = [], folds: mayFold = false, locked = false, progress, rows: searched, search, testId, title }: PickListProps) {
  const folds = mayFold && !locked;
  const [typed, setTyped] = useState('');
  const shown = searched?.filter((row) => hasTypedText(row.name, typed));
  const firstShown = shown?.[0]?.id;
  // Said once typing rests, never on each key.
  const [spoken, setSpoken] = useState('');
  const matchCount = shown?.length ?? 0;
  useEffect(() => {
    if (search === undefined) return undefined;
    const saying = typed.trim() === ''
      ? ''
      : matchCount === 0
        ? displayString('page.contests.pickListSearchNoMatch', { search: typed.trim() })
        : displayString('page.contests.pickListSearchMatches', { count: matchCount });
    const timer = setTimeout(() => setSpoken(saying), SPOKEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [matchCount, search, typed]);
  const box = useRef<HTMLInputElement>(null);
  // The button goes as it is pressed, so the keyboard is put back in the box.
  const clear = () => {
    setTyped('');
    box.current?.focus();
  };
  const progressWords = progress === undefined ? undefined : displayString(PROGRESS_WORDS[progress.says].drawn, { picked: progress.picked, total: progress.picksFromGroup });
  // The heading line is drawn only, so the list's name is where a screen reader hears how far along it is.
  const spokenName = progress === undefined ? title : displayString(PROGRESS_WORDS[progress.says].spoken, { title, picked: progress.picked, total: progress.picksFromGroup });
  const drawnTitle = progressWords === undefined ? title : displayString('page.contests.pickListTitleProgress', { title, progress: progressWords });
  // The row a folded list stands behind has said how far along it is, so the list's name is only its title.
  const listName = folds ? title : spokenName;
  const heading = folds && columns.length === 0 ? null : (
    <div aria-hidden="true" className="border-b border-border px-3 py-2" data-testid={`${testId}-heading`}>
    <Text as="div" variant="label">
    {/* On a phone the title has a line of its own, whole, and the columns' headings stand under it. Behind a row that says the title, the headings have the line to themselves. */}
    <span className="flex items-center gap-x-3 gap-y-1 max-sm:flex-wrap max-sm:justify-end">
      {/* Stands where a row's check box or padlock is, so the title starts above the names. */}
      <span className={locked ? 'w-4 flex-none' : 'w-5 flex-none'} />
      {folds ? <span className="flex-1" /> : <span className="min-w-0 flex-1 sm:truncate max-sm:basis-[calc(100%-2rem)] max-sm:[overflow-wrap:anywhere]">{drawnTitle}</span>}
      {columns.slice(0, 3).map((column, at) => <span className={factColumn(at)} key={column}>{column}</span>)}
    </span>
    </Text>
    </div>
  );
  const rows = 'divide-y divide-border';
  const searchBox = search === undefined ? null : (
    <div className="flex items-end gap-2 border-b border-border p-3">
      <div className="min-w-0 flex-1">
        <FormField label={search.label}>
          <Input
            data-testid={`${testId}-search`}
            ref={box}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && typed !== '') setTyped('');
            }}
            placeholder={search.placeholder}
            role="searchbox"
            type="text"
            value={typed}
          />
        </FormField>
      </div>
      {typed === '' ? null : (
        // A full-height target on a phone, beside the box.
        <span className="flex-none max-sm:[&>button]:min-h-11 max-sm:[&>button]:min-w-11">
          <Button aria-label={displayString('page.contests.pickListSearchClear')} data-testid={`${testId}-search-clear`} onClick={clear} size="sm" type="button" variant="ghost">
            <X aria-hidden="true" size={16} />
          </Button>
        </span>
      )}
      <span aria-live="polite" className="sr-only" data-testid={`${testId}-search-spoken`} role="status">{spoken}</span>
    </div>
  );
  const list = (
    <div className={folds ? 'bg-background' : 'overflow-hidden rounded-lg border border-border bg-background'} data-testid={testId}>
      {searchBox}
      {heading}
      {/* The padlocks are silent: the list says once that it is locked. */}
      {locked ? <p className="sr-only">{displayString('page.contests.pickRowLocked')}</p> : null}
      {locked
        ? <ul aria-label={listName} className={rows}>{children}</ul>
        : (
          <PickChoiceSet label={listName} selects="several">
            {searched === undefined ? <div className={rows}>{children}</div> : (
              // While something is typed the rows' place stays a screen tall, so the page never gets too short to keep the box where it is.
              <div className={typed === '' ? undefined : 'min-h-svh'} data-testid={`${testId}-rows`}>
                {shown?.length === 0 ? (
                  <p className="px-3 py-4 [overflow-wrap:anywhere]" data-testid={`${testId}-search-none`}>
                    <Text as="span" size="sm" tone="muted">{displayString('page.contests.pickListSearchNoMatch', { search: typed.trim() })}</Text>
                  </p>
                ) : null}
                {/* Hidden, not gone: a press in flight keeps its place, and a picked row stays picked. */}
                {searched.map((row) => {
                  const isShown = shown?.includes(row) ?? true;
                  return <div className={row.id === firstShown ? undefined : 'border-t border-border'} hidden={!isShown} key={row.id}>{row.row}</div>;
                })}
              </div>
            )}
          </PickChoiceSet>
        )}
    </div>
  );
  if (!folds) return list;
  return (
    <ExpandableRow label={spokenName} look="card" summary={<Text variant="strong">{drawnTitle}</Text>} testId={`${testId}-fold`}>
      {list}
    </ExpandableRow>
  );
}
