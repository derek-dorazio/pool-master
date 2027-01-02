import { buildEventPagePath } from '@poolmaster/contract';
import { matchRoutes, type RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_MENU } from '@/features/app-shell/navigation/menus/account-menu';
import { LEAGUE_MENU } from '@/features/app-shell/navigation/menus/league-menu';
import { MANAGE_MENU } from '@/features/app-shell/navigation/menus/manage-menu';
import { resolveMenu, type Menu } from '@/features/app-shell/navigation/menus/menu';
import { TOOLS_MENU } from '@/features/app-shell/navigation/menus/tools-menu';
import { ACCOUNT_PAGES, fillPath, FORWARDS, LEAGUE_PAGES, MANAGE_PAGES, pageAt, PAGES, paramNames, pathTo, TOOLS_PAGES, type PageKey } from '@/features/app-shell/navigation/pages';
import { router } from './index';

/** Every leaf route in the tree with its address pattern from the root. */
function everyLeaf(routes: readonly RouteObject[], parentPath = ''): string[] {
  return routes.flatMap((route) => {
    const path = route.path === undefined ? parentPath : `${parentPath.replace(/\/$/, '')}/${route.path.replace(/^\//, '')}`;
    return route.children === undefined ? [path === '' ? '/' : path] : everyLeaf(route.children, path);
  });
}

const PAGE_KEYS = Object.keys(PAGES) as PageKey[];
/** An address of the page, with a value of its own for each param its pattern names. */
const sampleAddress = (key: PageKey) => fillPath(PAGES[key].path, new Proxy({}, { get: (_target, name) => `the-${String(name)}` }));
/** The pattern of the route the router picks for an address. */
const routedPattern = (address: string) => (matchRoutes([...router.routes], address) ?? []).map((match) => match.route.path ?? '').filter((part) => part !== '' && part !== '/').join('/');

describe('the page registry', () => {
  it('routes every page and every forwarding address exactly once, and nothing else but the not-found page', () => {
    const registered = [...PAGE_KEYS.map((key) => PAGES[key].path), ...Object.values(FORWARDS).map((forward) => forward.path)];
    expect(everyLeaf(router.routes).sort()).toEqual([...registered, '/*'].sort());
    expect(new Set(registered).size).toBe(registered.length);
  });

  it.each(PAGE_KEYS)('matches an address of %s to its own page, in the router and in the shell alike', (key) => {
    const address = sampleAddress(key);
    expect(`/${routedPattern(address)}`.replace(/^\/$/, '/')).toBe(PAGES[key].path === '/' ? '/' : PAGES[key].path);
    expect(pageAt(address)?.page).toBe(key);
  });

  it('writes a page\'s address from its row, with each param as given', () => {
    expect(pathTo('welcome')).toBe('/welcome');
    expect(pathTo('teamYear', { leagueCode: 'BIGDAWGS', year: 2026, teamId: 'team-2' })).toBe('/league/BIGDAWGS/championships/2026/teams/team-2');
  });

  it('refuses to write an address with a param missing, naming the param', () => {
    expect(() => fillPath(PAGES.contest.path, { leagueCode: 'BIGDAWGS' })).toThrow('needs the param "contestId"');
  });

  it('gives the public event page the address the API\'s own links are written with', () => {
    const address = { sportUrlSegment: 'football', sportLeagueUrlSegment: 'nfl', urlSegment: 'championship-weekend' };
    expect(pathTo('eventPage', address)).toBe(buildEventPagePath(address));
  });

  it('sends each forwarding address to a page whose address needs no param the forwarding address lacks', () => {
    for (const forward of Object.values(FORWARDS)) {
      const params = Object.fromEntries(paramNames(forward.path).map((name) => [name, 'x']));
      expect(() => fillPath(PAGES[forward.opens].path, params)).not.toThrow();
    }
  });
});

describe('the league page\'s old Structure address', () => {
  it('opens the Season tab, which holds what the Structure tab showed of each year (#3477)', () => {
    const forward = Object.values(FORWARDS).find((each) => each.path.endsWith('/leagues/:leagueId/structure'));
    expect(forward?.opens).toBe('manageLeagueSeason');
  });
});

describe('the menus over the registry', () => {
  const everyone = { mayOpen: () => true, nameFacts: [], counts: {} };
  const unread = { answer: undefined, failed: false };
  const sections: Array<[string, Menu, Record<string, unknown>]> = [['My account', ACCOUNT_MENU, ACCOUNT_PAGES], ['league', LEAGUE_MENU, LEAGUE_PAGES], ['Commissioner tools', TOOLS_MENU, TOOLS_PAGES], ['Manage', MANAGE_MENU, MANAGE_PAGES]];

  it.each(sections)('lights one level 1 item of the %s menu on every page of its section', (_name, menu, pages) => {
    for (const key of Object.keys(pages) as PageKey[]) {
      const params = Object.fromEntries(paramNames(PAGES[key].path).map((name) => [name, 'x']));
      const resolved = resolveMenu(menu, key, params, everyone, unread);
      expect(resolved.bar.items.map((item) => item.id)).toContain(resolved.bar.current);
    }
  });

  it.each(sections)('has no page of the %s menu claimed by two records, or by a record and a bar item', (_name, menu) => {
    const inRecords = menu.records.flatMap((record) => record.pages);
    expect(new Set(inRecords).size).toBe(inRecords.length);
    const inItems = menu.entries.flatMap((entry) => ('heading' in entry ? entry.items : [entry, ...(entry.views?.items ?? [])])).flatMap((item) => [item.page, ...(item.alsoLitBy ?? [])]);
    expect(inItems.filter((page) => inRecords.includes(page))).toEqual([]);
  });
});
