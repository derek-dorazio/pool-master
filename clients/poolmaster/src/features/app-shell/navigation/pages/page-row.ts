import type { DisplayStringKey } from '@poolmaster/contract/display-strings';

/** A page's one name: its menu item, its way back and its tab title all read it. */
export type PageNameKey = Extract<DisplayStringKey, `page.pageNames.${string}`>;

/**
 * Who may open a page. The router puts the page behind the guard of this kind, and a menu hides
 * an item whose page the viewer may not open; the API's facts decide each (the session, the league
 * context's `managesLeague`, the user's root admin flag), never a role compared here.
 */
export type PageGuard = 'anyone' | 'member' | 'commissioner' | 'rootAdmin';

/** A fact of the viewer, given by the API, that picks a page's other name. */
export type PageNameFact = 'viewerHasNoSquad';

/** What every row states: its address as the router writes it, who may open it, and the frame it is drawn in. */
type Addressed = {
  path: `/${string}`;
  guard: PageGuard;
  /** The frame (a layout that draws its pages inside it) the page sits in. */
  frame?: string;
};

/**
 * One page. The registry says what a page is and nothing about where it shows: menus name pages
 * by key and own their order and grouping.
 */
export type PageRow = Addressed & {
  title: PageNameKey;
  /** The page's name as one view among its siblings, where that is not its title: "General", "Open". */
  menuTitle?: PageNameKey;
  /** The page's name while a fact of the viewer holds: "Yours" with no squad in the league. */
  titleWhen?: { fact: PageNameFact; title: PageNameKey };
  /**
   * Who writes the tab title and description. Left out, the shell does, from this row. A page
   * whose built shell carries its own title, description and link preview says so here, and the
   * shell writes nothing over them (rules/ux-rules.md §13 *Event Pages*).
   */
  head?: 'ownedByPage';
  /** One sentence for the page's description tag, and for a menu or tile that shows one. */
  description?: Extract<DisplayStringKey, `page.pageDescriptions.${string}`>;
  /** One sentence, for agents and planners, on what the page is for. Written by each page group as it is rebuilt. */
  purpose?: string;
};

/** An address that opens another page: a section's own address, which lands on its first page. */
export type ForwardRow = Addressed & { opens: string };

/** A frame: a layout at an address, which the pages naming it are drawn inside. */
export type FrameRow = Addressed;

/** The params an address pattern names: `:leagueCode` and the rest. */
export type PathParams<Path extends string> = Path extends `${string}:${infer Param}/${infer Rest}`
  ? Param | PathParams<`/${Rest}`>
  : Path extends `${string}:${infer Param}`
    ? Param
    : never;
