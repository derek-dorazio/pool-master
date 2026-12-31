import type { RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { router } from '@/routes';
import { resolveNavigation, routeParam, type RecordReadState } from './navigation-map';
import { TOOLS_MAP, toolsExit } from './tools-map';

const NO_READ: RecordReadState = { answer: undefined, failed: false };
const at = (pathname: string) => resolveNavigation(TOOLS_MAP, pathname, { managesLeague: true }, NO_READ);

/** Every page route in the router's own table, as its whole pattern: a route that loads a page, not a redirect. */
function pagePatterns(routes: readonly RouteObject[], base = ''): string[] {
  return routes.flatMap((route) => {
    const path = route.path === undefined ? base : `${base}/${route.path}`.replace(/\/+/g, '/');
    return [...(route.lazy ? [path] : []), ...pagePatterns(route.children ?? [], path)];
  });
}

/** An address a pattern matches: each param given a sample value. */
const addressOf = (pattern: string) => pattern.replace(/:(\w+)/g, 'a-$1');

const TOOLS_ROOT = '/league/:leagueCode/admin';
const toolsPages = pagePatterns(router.routes).filter((pattern) => pattern === TOOLS_ROOT || pattern.startsWith(`${TOOLS_ROOT}/`));

describe('the Commissioner tools navigation map', () => {
  it('finds the tools pages in the router table, so the check below is not empty', () => {
    expect(toolsPages).toContain('/league/:leagueCode/admin/invites');
    expect(toolsPages.length).toBeGreaterThan(10);
  });

  it.each(toolsPages)('lights exactly one bar item on the page at %s', (pattern) => {
    const resolved = at(addressOf(pattern));

    expect(resolved).not.toBeNull();
    expect(resolved?.items.filter((item) => item.id === resolved.current)).toHaveLength(1);
  });

  it('answers nothing for a league page outside Commissioner tools', () => {
    expect(at('/league/BIGDAWGS')).toBeNull();
    expect(at('/league/BIGDAWGS/teams')).toBeNull();
  });

  it('lists Settings, Members, Invites and Contests, each at the league in the address', () => {
    expect(at('/league/BIGDAWGS/admin/invites')?.items.map(({ label, to }) => [label, to])).toEqual([
      ['Settings', '/league/BIGDAWGS/admin'],
      ['Members', '/league/BIGDAWGS/admin/teams'],
      ['Invites', '/league/BIGDAWGS/admin/invites'],
      ['Contests', '/league/BIGDAWGS/admin/contests'],
    ]);
    expect(at('/league/BIGDAWGS/admin/invites')?.second).toBeUndefined();
  });

  it.each([
    ['/league/BIGDAWGS/admin', 'general'],
    ['/league/BIGDAWGS/admin/championships/edit', 'championships'],
    ['/league/BIGDAWGS/admin/event-emails/edit', 'eventEmails'],
    ['/league/BIGDAWGS/admin/plan', 'plan'],
  ])('opens Settings with its four pages as the second row at %s, and marks %s', (pathname, view) => {
    const resolved = at(pathname);

    expect(resolved?.current).toBe('settings');
    expect(resolved?.second?.items.map(({ label, to }) => [label, to])).toEqual([
      ['General', '/league/BIGDAWGS/admin'],
      ['Championships', '/league/BIGDAWGS/admin/championships/edit'],
      ['Event emails', '/league/BIGDAWGS/admin/event-emails/edit'],
      ['Plan', '/league/BIGDAWGS/admin/plan'],
    ]);
    expect(resolved?.second?.current).toBe(view);
  });

  it.each([
    ['/league/BIGDAWGS/admin/teams/team-2', 'members', 'Members', '/league/BIGDAWGS/admin/teams'],
    ['/league/BIGDAWGS/admin/teams/team-2/edit', 'members', 'Members', '/league/BIGDAWGS/admin/teams'],
    ['/league/BIGDAWGS/admin/contests/c1', 'contests', 'Contests', '/league/BIGDAWGS/admin/contests'],
    ['/league/BIGDAWGS/admin/contests/c1/edit', 'contests', 'Contests', '/league/BIGDAWGS/admin/contests'],
  ])('goes back from the record page at %s to its list, with %s lit', (pathname, item, label, to) => {
    const resolved = at(pathname);

    expect(resolved?.current).toBe(item);
    expect(resolved?.second?.wayBack).toEqual({ label, testId: 'navigation-way-back', to });
  });

  it.each([
    '/league/BIGDAWGS/admin/contests',
    '/league/BIGDAWGS/admin/contests/new',
    '/league/BIGDAWGS/admin/contests/new/event-1',
    '/league/BIGDAWGS/admin/contest-types',
  ])('keeps Contests lit with no way back at %s, which is not a contest\'s own page', (pathname) => {
    const resolved = at(pathname);

    expect(resolved?.current).toBe('contests');
    expect(resolved?.second).toBeUndefined();
  });

  it('leaves Commissioner tools for the league in the address', () => {
    expect(toolsExit('BIGDAWGS')).toEqual({ label: 'League', testId: 'commissioner-tools-back', to: '/league/BIGDAWGS' });
  });

  it('reads a route param the matched pattern names, and refuses one it does not name as a mistake in the map', () => {
    expect(routeParam({ leagueCode: 'BIGDAWGS' }, 'leagueCode')).toBe('BIGDAWGS');
    expect(() => routeParam({ leagueCode: 'BIGDAWGS' }, 'contestId')).toThrow('"contestId"');
  });
});
