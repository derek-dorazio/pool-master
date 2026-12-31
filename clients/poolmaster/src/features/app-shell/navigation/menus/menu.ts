import { displayString, type DisplayStringKey } from '@poolmaster/contract/display-strings';
import type { NavigationItem, NavigationRow, NavigationWayBack } from '@/features/shared/ui';
import { fillPath, PAGES, paramNames, type PageGuard, type PageNameFact, type PageKey } from '../pages';

/*
 * A menu says where pages show: which pages, in what order, grouped how. It names pages by key and
 * holds no name and no address of a page, so it cannot restate either: both come from the page's
 * registry row. What a menu does own is its own words (its name, a group's heading), its test ids,
 * and which API fact an item's count shows.
 */

/** A menu's own words: its name, a group's heading, a row's name for a screen reader. */
export type MenuWordKey = Extract<DisplayStringKey, `page.menus.${string}`>;

/** A count the API gives, which an item may show beside its name. The menu names it; the shell reads it. */
export type MenuCount = 'findingsNeedingAction';

/** One place in a menu: a page, by key. */
export type MenuItem = {
  page: PageKey;
  testId: string;
  /** Other pages that keep the item lit: the pages opened from it (Create contest under Contests). */
  alsoLitBy?: readonly PageKey[];
  /** The page the item opens while its own page's address cannot be written yet: a year not yet known. */
  otherwise?: PageKey;
  count?: MenuCount;
};

/** A level 1 item with pages of its own, drawn as the second row while it is lit. */
type MenuItemWithViews = MenuItem & { views?: { label: MenuWordKey; items: readonly MenuItem[] } };

/** A level 1 heading over pages, none of which is the heading's own: it opens its first. */
export type MenuGroup = {
  id: string;
  heading: MenuWordKey;
  testId: string;
  count?: MenuCount;
  /** The second row's name for a screen reader. */
  label: MenuWordKey;
  /** At least one: the heading opens the first. */
  items: readonly [MenuItem, ...MenuItem[]];
};

export type MenuEntry = MenuItemWithViews | MenuGroup;

/** What a record's read is made with: generated query options, so the shell shares the page's cache entry. */
export type RecordRead = { queryKey: readonly unknown[] };

/** How a record's read stands: its answer once it has one, and whether it failed. */
export type RecordReadState<Answer = unknown> = { answer: Answer | undefined; failed: boolean };

/** Where a way back goes: a page by key, with what its address still needs, and the record's own name where the link shows one. */
export type WayBackTarget = { page: PageKey; params?: Readonly<Record<string, string | number>>; search?: string; name?: string };

/**
 * A record's pages (a contest, a team, an event): the way back to its list comes first in the
 * second row, then the record's own views. A record whose list depends on the record itself names
 * one read, by generated query options built from the address's params; the shell makes it, and no
 * page hands a fact up. `wayBack` may answer null while that read is out, so it never points
 * somewhere else; a read that failed still gets a way back.
 */
export type MenuRecord = {
  pages: readonly PageKey[];
  /** The level 1 entry the record's pages keep lit: a page item's key, or a group's id. */
  lights: string;
  /** The second row's name for a screen reader; left out, the lit entry's name. */
  label?: MenuWordKey;
  read?: (params: Params) => RecordRead;
  wayBack: (params: Params, read: RecordReadState) => WayBackTarget | null;
  /** The record's own name, for the tab title, once its read has answered. */
  name?: (read: RecordReadState) => string | undefined;
  views?: readonly MenuItem[];
};

/** Declares a record whose way back reads the record: `read`, `wayBack` and `name` agree on the answer's type here, once. */
export function recordWithRead<Answer>(record: Omit<MenuRecord, 'read' | 'wayBack' | 'name'> & {
  read: (params: Params) => RecordRead & { queryFn?: (...args: never[]) => Answer | Promise<Answer> };
  wayBack: (params: Params, read: RecordReadState<Answer>) => WayBackTarget | null;
  name?: (answer: Answer) => string | null;
}): MenuRecord {
  const { name, ...rest } = record;
  return {
    ...rest,
    // The shell hands these the answer of the read this same record names.
    wayBack: (params, read) => record.wayBack(params, read as RecordReadState<Answer>),
    ...(name === undefined ? {} : { name: (read: RecordReadState) => (read.answer === undefined ? undefined : name(read.answer as Answer) ?? undefined) }),
  };
}

/** A link from one menu into another: Commissioner tools from the league, the league from Commissioner tools. */
type MenuDoor = { opens: PageKey; name: MenuWordKey; testId: string };

/** One mode's navigation, declared once. */
export type Menu = {
  name: MenuWordKey;
  entries: readonly MenuEntry[];
  records: readonly MenuRecord[];
  /** Held at the end of the bar, for those who may open it. */
  endLink?: MenuDoor;
  /** The way out, first in the bar. */
  exit?: MenuDoor;
};

/** The params of the address on screen, and any the shell adds from an API fact. */
export type Params = Readonly<Record<string, string | number | undefined>>;

/** A param of the address, read by a record's `read` or `wayBack`. A record that asks for one its pages do not name is a mistake in the menu, said out loud here. */
export function routeParam(params: Params, name: string): string {
  const value = params[name];
  if (value === undefined) throw new Error(`The menu read the route param "${name}", which the page's address does not name.`);
  return String(value);
}

/** What the viewer's API facts say, as the menus need them. */
export type MenuViewer = {
  /** Whether the viewer may open pages behind a guard of this kind. */
  mayOpen: (guard: PageGuard) => boolean;
  /** The page-name facts that hold for the viewer. */
  nameFacts: readonly PageNameFact[];
  /** Each count the API has given so far. */
  counts: Partial<Record<MenuCount, NonNullable<NavigationItem['count']>>>;
};

/** What the shell is given for one page: the bar's rows with the chosen item of each, the ways out, and the page's record. */
export type ResolvedMenu = {
  bar: {
    label: string;
    items: NavigationItem[];
    current: string | null;
    beneath?: boolean;
    second?: NavigationRow & { wayBack?: NavigationWayBack };
  };
  endLink?: NavigationItem;
  exit?: NavigationWayBack;
  /** The record the page belongs to, for the shell's tab title. */
  record: MenuRecord | null;
};

const isGroup = (entry: MenuEntry): entry is MenuGroup => 'heading' in entry;

/** Whether every param the page's address names is at hand. */
const canAddress = (page: PageKey, params: Params) => paramNames(PAGES[page].path).every((name) => params[name] !== undefined);

/** The page an item opens now, and its address. */
function opened(item: MenuItem, params: Params): { page: PageKey; to: string } {
  const page = item.otherwise !== undefined && !canAddress(item.page, params) ? item.otherwise : item.page;
  return { page, to: fillPath(PAGES[page].path, params) };
}

/** A page's name, as the menus show it: among its siblings on the second row, and as the viewer's facts pick it. */
function pageName(page: PageKey, viewer: MenuViewer, amongSiblings: boolean): string {
  const row: { title: DisplayStringKey; menuTitle?: DisplayStringKey; titleWhen?: { fact: PageNameFact; title: DisplayStringKey } } = PAGES[page];
  if (row.titleWhen !== undefined && viewer.nameFacts.includes(row.titleWhen.fact)) return displayString(row.titleWhen.title);
  return displayString(amongSiblings ? row.menuTitle ?? row.title : row.title);
}

const litBy = (item: MenuItem, page: PageKey) => item.page === page || item.otherwise === page || (item.alsoLitBy?.includes(page) ?? false);

/** A level 1 entry as one shape: what it is called, the item it opens, and its second row. */
function levelOne(entry: MenuEntry) {
  if (isGroup(entry)) {
    return { id: entry.id, heading: entry.heading, testId: entry.testId, count: entry.count, opens: entry.items[0], views: { label: entry.label, items: entry.items } };
  }
  return { id: entry.page, heading: undefined, testId: entry.testId, count: entry.count, opens: entry, views: entry.views };
}

/**
 * The one place a page is placed in a mode's menu. The page is the router's own answer (its
 * match's key), so no address is matched here. `recordRead` is how the read the page's record
 * names stands (no answer and not failed where it names none).
 */
export function resolveMenu(menu: Menu, page: PageKey, params: Params, viewer: MenuViewer, recordRead: RecordReadState): ResolvedMenu {
  const mayOpen = (item: MenuItem) => viewer.mayOpen(PAGES[item.page].guard);
  const entries = menu.entries.map(levelOne).filter((entry) => mayOpen(entry.opens));
  const record = menu.records.find((candidate) => candidate.pages.includes(page)) ?? null;
  const drawCount = (count: MenuCount | undefined) => (count === undefined || viewer.counts[count] === undefined ? {} : { count: viewer.counts[count] });
  const drawItem = (item: MenuItem): NavigationItem => ({
    id: item.page,
    label: pageName(item.page, viewer, true),
    testId: item.testId,
    to: opened(item, params).to,
    ...drawCount(item.count),
  });
  const chosen = record
    ? null
    : entries.find((entry) => litBy(entry.opens, page) || (entry.views?.items.some((item) => litBy(item, page)) ?? false)) ?? null;
  const current = record ? record.lights : chosen?.id ?? null;
  const levelTwo = (record ? record.views ?? [] : chosen?.views?.items ?? []).filter(mayOpen);
  const chosenTwo = levelTwo.find((item) => litBy(item, page));
  // An item is the page only when it opens it; a page lit under it (Create contest under Contests) is its part.
  const isBeneath = (item: MenuItem | undefined) => item !== undefined && opened(item, params).page !== page;
  const door = (link: MenuDoor) => ({ label: displayString(link.name), testId: link.testId, to: fillPath(PAGES[link.opens].path, params) });
  const bar: ResolvedMenu['bar'] = {
    label: displayString(menu.name),
    items: entries.map((entry) => ({
      id: entry.id,
      label: entry.heading === undefined ? pageName(entry.opens.page, viewer, false) : displayString(entry.heading),
      testId: entry.testId,
      to: opened(entry.opens, params).to,
      ...drawCount(entry.count),
    })),
    current,
    ...(isBeneath(chosen?.opens) ? { beneath: true } : {}),
  };
  const doors = {
    ...(menu.endLink !== undefined && viewer.mayOpen(PAGES[menu.endLink.opens].guard) ? { endLink: { id: menu.endLink.opens, ...door(menu.endLink) } } : {}),
    ...(menu.exit === undefined ? {} : { exit: door(menu.exit) }),
    record,
  };
  const secondRow = { items: levelTwo.map(drawItem), current: chosenTwo?.page ?? null, ...(isBeneath(chosenTwo) ? { beneath: true } : {}) };
  if (record) {
    const back = record.wayBack(params, recordRead);
    const label = record.label === undefined ? bar.items.find((item) => item.id === record.lights)?.label ?? bar.label : displayString(record.label);
    const wayBack = back === null
      ? {}
      : {
        wayBack: {
          // A way back names its page plainly: the viewer's own name for a page ("Yours") is the menu item's.
          label: back.name ?? pageName(back.page, { ...viewer, nameFacts: [] }, false),
          testId: 'navigation-way-back',
          to: `${fillPath(PAGES[back.page].path, { ...params, ...back.params })}${back.search === undefined ? '' : `?${back.search}`}`,
        },
      };
    return { bar: { ...bar, second: { label, ...secondRow, ...wayBack } }, ...doors };
  }
  const views = chosen?.views;
  return views === undefined || levelTwo.length === 0 ? { bar, ...doors } : { bar: { ...bar, second: { label: displayString(views.label), ...secondRow } }, ...doors };
}
