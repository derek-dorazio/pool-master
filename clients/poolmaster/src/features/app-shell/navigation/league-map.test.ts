import type { RouteObject } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ContestStatus } from '@poolmaster/contract';
import { router } from '@/routes';
import { LEAGUE_MAP, leagueEndLink, type LeagueFacts } from './league-map';
import { resolveNavigation, type RecordReadState } from './navigation-map';

const facts: LeagueFacts = { hasSquad: true, managesLeague: false, currentChampionshipYear: null };
const NO_READ: RecordReadState = { answer: undefined, failed: false };

const at = (pathname: string, given: Partial<LeagueFacts> = {}, read: RecordReadState = NO_READ) =>
  resolveNavigation(LEAGUE_MAP, pathname, { ...facts, ...given }, read);
const answered = (answer: unknown): RecordReadState => ({ answer, failed: false });

/** Every page route in the router's own table, as its whole pattern: a route that loads a page, not a redirect. */
function pagePatterns(routes: readonly RouteObject[], base = ''): string[] {
  return routes.flatMap((route) => {
    const path = route.path === undefined ? base : `${base}/${route.path}`.replace(/\/+/g, '/');
    return [...(route.lazy ? [path] : []), ...pagePatterns(route.children ?? [], path)];
  });
}

/** An address a pattern matches: each param given a sample value. */
const addressOf = (pattern: string) => pattern.replace(/:year\b/g, '2026').replace(/:(\w+)/g, 'a-$1');

const LEAGUE_ROOT = '/league/:leagueCode';
const TOOLS_ROOT = `${LEAGUE_ROOT}/admin`;
const leaguePages = pagePatterns(router.routes).filter(
  (pattern) => (pattern === LEAGUE_ROOT || pattern.startsWith(`${LEAGUE_ROOT}/`)) && pattern !== TOOLS_ROOT && !pattern.startsWith(`${TOOLS_ROOT}/`),
);

describe('the league navigation map', () => {
  it('finds the league pages in the router table, so the check below is not empty', () => {
    expect(leaguePages).toContain('/league/:leagueCode/teams');
    expect(leaguePages.length).toBeGreaterThan(10);
  });

  it.each(leaguePages)('lights exactly one bar item on the page at %s', (pattern) => {
    const resolved = at(addressOf(pattern));

    expect(resolved).not.toBeNull();
    expect(resolved?.items.filter((item) => item.id === resolved.current)).toHaveLength(1);
  });

  it('answers nothing for an address outside a league', () => {
    expect(at('/welcome')).toBeNull();
    expect(at('/manage/findings')).toBeNull();
  });

  it('lists Home, Championships, My team and Members, each at the league in the address', () => {
    expect(at('/league/BIGDAWGS')?.items.map(({ label, to }) => [label, to])).toEqual([
      ['Home', '/league/BIGDAWGS'],
      ['Championships', '/league/BIGDAWGS/championships'],
      ['My team', '/league/BIGDAWGS/team'],
      ['Members', '/league/BIGDAWGS/teams'],
    ]);
  });

  it('calls the team item "Yours" for a viewer with no squad in the league', () => {
    expect(at('/league/BIGDAWGS', { hasSquad: false })?.items.map((item) => item.label)).toContain('Yours');
  });

  it.each([
    ['/league/BIGDAWGS', 'home'],
    ['/league/BIGDAWGS/contests/c1', 'home'],
    ['/league/BIGDAWGS/championships/2026/race', 'championships'],
    ['/league/BIGDAWGS/history', 'championships'],
    ['/league/BIGDAWGS/team', 'myTeam'],
    ['/league/BIGDAWGS/team/edit', 'myTeam'],
    ['/league/BIGDAWGS/teams', 'members'],
    ['/league/BIGDAWGS/teams/t1', 'members'],
  ])('lights the bar item for %s: %s', (pathname, current) => {
    expect(at(pathname)?.current).toBe(current);
  });

  it('shows no second row on a page whose bar item has no pages of its own', () => {
    expect(at('/league/BIGDAWGS')?.second).toBeUndefined();
    expect(at('/league/BIGDAWGS/team')?.second).toBeUndefined();
  });

  it.each([
    ['/league/BIGDAWGS/championships/2026', 'championship'],
    ['/league/BIGDAWGS/championships/2026/trophies', 'trophies'],
    ['/league/BIGDAWGS/championships/2026/race/cups/cup1', 'race'],
    ['/league/BIGDAWGS/championships/2026/teams/t1', 'teams'],
    ['/league/BIGDAWGS/history/teams/t1', 'teams'],
    ['/league/BIGDAWGS/history', 'allYears'],
  ])('lights the Championships view for %s: %s', (pathname, current) => {
    expect(at(pathname)?.second?.current).toBe(current);
  });

  it('opens every Championships view at the year in the address', () => {
    expect(at('/league/BIGDAWGS/championships/2025/trophies')?.second?.items.map((item) => item.to)).toEqual([
      '/league/BIGDAWGS/championships/2025',
      '/league/BIGDAWGS/championships/2025/trophies',
      '/league/BIGDAWGS/championships/2025/race',
      '/league/BIGDAWGS/championships/2025/teams',
      '/league/BIGDAWGS/history',
    ]);
  });

  it('opens the year views at the league\'s current year from a page that names no year', () => {
    const views = at('/league/BIGDAWGS/history', { currentChampionshipYear: 2026 })?.second?.items;

    expect(views?.find((item) => item.id === 'trophies')?.to).toBe('/league/BIGDAWGS/championships/2026/trophies');
  });

  it('opens the year views at Championships, which finds the year, until the current year is known', () => {
    const views = at('/league/BIGDAWGS/history')?.second?.items;

    expect(views?.find((item) => item.id === 'race')?.to).toBe('/league/BIGDAWGS/championships');
  });

  it('puts "Members" as the way back on a team\'s page', () => {
    expect(at('/league/BIGDAWGS/teams/t1')?.second).toEqual({
      label: 'Members',
      items: [],
      current: null,
      wayBack: { label: 'Members', testId: 'navigation-way-back', to: '/league/BIGDAWGS/teams' },
    });
  });

  it('shows no way back on a contest page until the contest has been read', () => {
    expect(at('/league/BIGDAWGS/contests/c1')?.second).toEqual({ label: 'Home', items: [], current: null });
  });

  it('goes back to Home from a contest that could not be read, so its page is never left without a way out', () => {
    expect(at('/league/BIGDAWGS/contests/c1', {}, { answer: undefined, failed: true })?.second?.wayBack).toMatchObject({ label: 'Home', to: '/league/BIGDAWGS' });
  });

  it('goes back from a running contest to Home, with the contest in focus', () => {
    const contest = answered({ contest: { id: 'c1', status: ContestStatus.ACTIVE, championshipYear: 2026 } });

    expect(at('/league/BIGDAWGS/contests/c1', {}, contest)?.second?.wayBack).toMatchObject({ label: 'Home', to: '/league/BIGDAWGS?focus=c1' });
  });

  it('goes back from a finished contest to My team\'s past contests at its championship year, not the year it ended, with the contest in focus', () => {
    const contest = answered({ contest: { id: 'c1', status: ContestStatus.COMPLETED, championshipYear: 2025 } });

    expect(at('/league/BIGDAWGS/contests/c1', {}, contest)?.second?.wayBack).toMatchObject({
      label: 'My team',
      to: '/league/BIGDAWGS/team?past=all&pastYear=2025&focus=c1',
    });
  });

  it('goes back from an entry\'s page to its contest, by the contest\'s name once it has been read', () => {
    const contest = answered({ contest: { id: 'c1', name: 'Masters Pool', status: ContestStatus.ACTIVE, championshipYear: 2026 } });

    expect(at('/league/BIGDAWGS/contests/c1/entries/e1', {}, contest)?.second?.wayBack).toMatchObject({ label: 'Masters Pool', to: '/league/BIGDAWGS/contests/c1' });
  });

  it('goes back from an entry\'s page to "Contest" at the same address while the contest is being read or could not be', () => {
    expect(at('/league/BIGDAWGS/contests/c1/entries/e1')?.second?.wayBack).toMatchObject({ label: 'Contest', to: '/league/BIGDAWGS/contests/c1' });
    expect(at('/league/BIGDAWGS/contests/c1/entries/e1', {}, { answer: undefined, failed: true })?.second?.wayBack).toMatchObject({ label: 'Contest', to: '/league/BIGDAWGS/contests/c1' });
  });

  it('offers Commissioner tools only to a viewer the API says manages the league', () => {
    expect(leagueEndLink('BIGDAWGS', facts)).toBeUndefined();
    expect(leagueEndLink('BIGDAWGS', { ...facts, managesLeague: true })).toMatchObject({ label: 'Commissioner tools', to: '/league/BIGDAWGS/admin' });
  });
});
