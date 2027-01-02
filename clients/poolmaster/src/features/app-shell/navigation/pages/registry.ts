import { LEAGUE_FRAMES, LEAGUE_PAGES } from './league-pages';
import { MANAGE_FORWARDS, MANAGE_FRAMES, MANAGE_PAGES } from './manage-pages';
import type { ForwardRow, FrameRow, PageRow, PathParams } from './page-row';
import { ACCOUNT_PAGES, MEMBER_PAGES, PUBLIC_PAGES } from './public-pages';
import { TOOLS_PAGES } from './tools-pages';


/*
 * The one registry of the app's pages (#4375). A row says what a page is: its address, who may
 * open it, its name. The router, every address the app writes (`pathTo`), the menus and the tab
 * title are derived from it, so a new page is one row here, its module beside the router and its
 * page file.
 *
 * This folder imports no feature: every feature reads it. The pages' modules are in
 * `routes/page-modules.tsx`, which only the router imports.
 */

/** Every frame, by its key. A frame may sit only in a frame that exists. */
export type FrameKey = keyof typeof LEAGUE_FRAMES | keyof typeof MANAGE_FRAMES;
export const FRAMES = { ...LEAGUE_FRAMES, ...MANAGE_FRAMES } as const satisfies Record<FrameKey, FrameRow & { frame?: FrameKey }>;

/** Every page, by its key. A page may name only a frame that exists. */
export const PAGES = { ...PUBLIC_PAGES, ...ACCOUNT_PAGES, ...MEMBER_PAGES, ...LEAGUE_PAGES, ...TOOLS_PAGES, ...MANAGE_PAGES } as const satisfies Record<string, PageRow & { frame?: FrameKey }>;
export type PageKey = keyof typeof PAGES;

/** Every address that opens another page, by its key. It may open only a page that exists. */
export const FORWARDS = { ...MANAGE_FORWARDS } as const satisfies Record<string, ForwardRow & { opens: PageKey; frame?: FrameKey }>;

/** What an address's params are given as. */
type ParamValue = string | number;

/** The params a page's address names, each required. */
export type PageParams<Key extends PageKey> = { [Param in PathParams<(typeof PAGES)[Key]['path']>]: ParamValue };

/** `pathTo`'s arguments after the key: the params, required exactly when the address names any. */
type PathToArgs<Key extends PageKey> = PathParams<(typeof PAGES)[Key]['path']> extends never ? [] : [params: PageParams<Key>];

/** The params an address pattern names, in order. */
export const paramNames = (pattern: string) => pattern.split('/').filter((part) => part.startsWith(':')).map((part) => part.slice(1));

/** An address pattern with its params filled in, as given: a caller that needs a value encoded encodes it. */
export function fillPath(pattern: string, params: Readonly<Record<string, ParamValue | undefined>>): string {
  return pattern.replace(/:(\w+)/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`The address "${pattern}" needs the param "${name}".`);
    return String(value);
  });
}

/** A page's address. The one way the app writes one: a page's address is stated once, on its row. */
export function pathTo<Key extends PageKey>(key: Key, ...[params]: PathToArgs<Key>): string {
  return fillPath(PAGES[key].path, params ?? {});
}
