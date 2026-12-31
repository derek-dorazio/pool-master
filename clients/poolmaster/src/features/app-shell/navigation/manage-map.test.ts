import type { RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { router } from '@/routes';
import { MANAGE_MAP } from './manage-map';
import { resolveNavigation, type RecordReadState } from './navigation-map';

const NO_READ: RecordReadState = { answer: undefined, failed: false };
const at = (pathname: string, findingsCount: number | null = null, read: RecordReadState = NO_READ) =>
  resolveNavigation(MANAGE_MAP, pathname, { findingsCount }, read);

/** Every page route in the router's own table, as its whole pattern: a route that loads a page, not a redirect. */
function pagePatterns(routes: readonly RouteObject[], base = ''): string[] {
  return routes.flatMap((route) => {
    const path = route.path === undefined ? base : `${base}/${route.path}`.replace(/\/+/g, '/');
    return [...(route.lazy ? [path] : []), ...pagePatterns(route.children ?? [], path)];
  });
}

/** An address a pattern matches: each param given a sample value. */
const addressOf = (pattern: string) => pattern.replace(/\/\*$/, '').replace(/:(\w+)/g, 'a-$1');

const managePages = pagePatterns(router.routes).filter((pattern) => pattern.startsWith('/manage/'));

describe('the Manage navigation map', () => {
  it('finds the Manage pages in the router table, so the check below is not empty', () => {
    expect(managePages).toContain('/manage/customers/users');
    expect(managePages.length).toBeGreaterThan(20);
  });

  it.each(managePages)('lights exactly one bar item on the page at %s', (pattern) => {
    const resolved = at(addressOf(pattern));

    expect(resolved).not.toBeNull();
    expect(resolved?.items.filter((item) => item.id === resolved.current)).toHaveLength(1);
  });

  it('answers nothing for an address outside Manage', () => {
    expect(at('/league/BIGDAWGS')).toBeNull();
  });

  it('lists Findings, Sports, Customers and Settings, with the API\'s count on Findings once it is read and none before', () => {
    expect(at('/manage/findings')?.items.map(({ label, to }) => [label, to])).toEqual([
      ['Findings', '/manage/findings'],
      ['Sports', '/manage/sports'],
      ['Customers', '/manage/customers/leagues'],
      ['Settings', '/manage/providers'],
    ]);
    expect(at('/manage/findings')?.items.some((item) => item.count !== undefined)).toBe(false);
    const counted = at('/manage/findings', 4);
    expect(counted?.items.filter((item) => item.count !== undefined).map((item) => [item.id, item.count?.value])).toEqual([['findings', 4]]);
    expect(counted?.second?.items.map((item) => [item.label, item.count?.value])).toEqual([['Open', 4], ['Starting soon', undefined]]);
  });

  it.each([
    ['/manage/findings', 'findings', 'open', ['Open', 'Starting soon']],
    ['/manage/findings/starting-soon', 'findings', 'startingSoon', ['Open', 'Starting soon']],
    ['/manage/sports', 'sports', 'leagues', ['Sport leagues', 'Profiles', 'Championship years']],
    ['/manage/sports/profiles', 'sports', 'profiles', ['Sport leagues', 'Profiles', 'Championship years']],
    ['/manage/sports/championship-years', 'sports', 'championshipYears', ['Sport leagues', 'Profiles', 'Championship years']],
    ['/manage/customers/leagues', 'customers', 'leagues', ['Leagues', 'Users']],
    ['/manage/customers/users', 'customers', 'users', ['Leagues', 'Users']],
    ['/manage/providers', 'settings', 'providers', ['Providers', 'Notifications', 'Plans', 'Pricing', 'Activity']],
    ['/manage/notifications', 'settings', 'notifications', ['Providers', 'Notifications', 'Plans', 'Pricing', 'Activity']],
    ['/manage/plans', 'settings', 'plans', ['Providers', 'Notifications', 'Plans', 'Pricing', 'Activity']],
    ['/manage/pricing', 'settings', 'pricing', ['Providers', 'Notifications', 'Plans', 'Pricing', 'Activity']],
    ['/manage/activity', 'settings', 'activity', ['Providers', 'Notifications', 'Plans', 'Pricing', 'Activity']],
  ])('at %s lights %s in the bar and %s in its second row', (pathname, item, view, views) => {
    const resolved = at(pathname);

    expect(resolved?.current).toBe(item);
    expect(resolved?.second?.current).toBe(view);
    expect(resolved?.second?.items.map((entry) => entry.label)).toEqual(views);
    expect(resolved?.second?.wayBack).toBeUndefined();
  });

  it('goes back from mapping a finding\'s participant to Findings, and from Load a document to Providers', () => {
    expect(at('/manage/findings/f1/map-participant')?.current).toBe('findings');
    expect(at('/manage/findings/f1/map-participant')?.second?.wayBack).toEqual({ label: 'Findings', testId: 'navigation-way-back', to: '/manage/findings' });
    expect(at('/manage/providers/load-document')?.current).toBe('settings');
    expect(at('/manage/providers/load-document')?.second?.wayBack).toEqual({ label: 'Providers', testId: 'navigation-way-back', to: '/manage/providers' });
  });

  it('draws a sport league\'s page with its way back to Sports and its five views at the league in the address', () => {
    const resolved = at('/manage/sports/golf/leagues/pga/participants');

    expect(resolved?.current).toBe('sports');
    expect(resolved?.second?.wayBack).toEqual({ label: 'Sports', testId: 'navigation-way-back', to: '/manage/sports' });
    expect(resolved?.second?.items.map(({ label, to }) => [label, to])).toEqual([
      ['Events', '/manage/sports/golf/leagues/pga/events'],
      ['Participants', '/manage/sports/golf/leagues/pga/participants'],
      ['Activity', '/manage/sports/golf/leagues/pga/activity'],
      ['Contest templates', '/manage/sports/golf/leagues/pga/contest-templates'],
      ['Structure', '/manage/sports/golf/leagues/pga/structure'],
    ]);
    expect(resolved?.second?.current).toBe('participants');
    expect(resolved?.second?.items.some((item) => item.count !== undefined)).toBe(false);
  });

  it('draws an event\'s page with its five views, and its way back to its sport league\'s Events once the event is read', () => {
    const waiting = at('/manage/sports/golf/events/e1/rounds');
    expect(waiting?.current).toBe('sports');
    expect(waiting?.second?.wayBack).toBeUndefined();
    expect(waiting?.second?.items.map((item) => item.label)).toEqual(['Field', 'Slots', 'Rounds and matches', 'Contests', 'Activity']);
    expect(waiting?.second?.current).toBe('rounds');
    expect(waiting?.second?.items[0]?.to).toBe('/manage/sports/golf/events/e1/field');

    const read = at('/manage/sports/golf/events/e1/rounds', null, { answer: { event: { sportLeagueId: 'pga', sportLeagueName: 'PGA Tour' } }, failed: false });
    expect(read?.second?.wayBack).toEqual({ label: 'PGA Tour events', testId: 'navigation-way-back', to: '/manage/sports/golf/leagues/pga/events' });
  });

  it('goes back to Sports from an event that cannot be read', () => {
    expect(at('/manage/sports/golf/events/e1/field', null, { answer: undefined, failed: true })?.second?.wayBack)
      .toEqual({ label: 'Sports', testId: 'navigation-way-back', to: '/manage/sports' });
  });
});
