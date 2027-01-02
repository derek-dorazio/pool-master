import { describe, expect, it } from 'vitest';
import { ACCOUNT_MENU } from './account-menu';
import { LEAGUE_MENU } from './league-menu';
import { MANAGE_MENU } from './manage-menu';
import { resolveMenu, routeParam, type MenuViewer } from './menu';
import { TOOLS_MENU } from './tools-menu';

const member: MenuViewer = { mayOpen: (guard) => guard === 'anyone' || guard === 'member', nameFacts: [], counts: {} };
const commissioner: MenuViewer = { mayOpen: () => true, nameFacts: [], counts: {} };
const unread = { answer: undefined, failed: false };
const league = { leagueCode: 'BIGDAWGS' };
/** A contest's read, answered: only what the way back reads of it. */
const contestRead = (historyYear: number | null = null) => ({ answer: { contest: { id: 'c1', name: 'Masters Pool', historyYear } }, failed: false });

describe('the league menu', () => {
  it('names each bar item by its page and links it to the page\'s address in this league', () => {
    const resolved = resolveMenu(LEAGUE_MENU, 'leagueHome', league, member, unread);

    expect(resolved.bar.label).toBe('League');
    expect(resolved.bar.items.map((item) => [item.label, item.to])).toEqual([
      ['Home', '/league/BIGDAWGS'],
      ['Championships', '/league/BIGDAWGS/championships'],
      ['My team', '/league/BIGDAWGS/team'],
      ['Members', '/league/BIGDAWGS/teams'],
    ]);
    expect(resolved.bar.current).toBe('leagueHome');
    expect(resolved.bar.beneath).toBeUndefined();
    expect(resolved.bar.second).toBeUndefined();
  });

  it('calls My team "Yours" for a viewer the API says has no squad in the league', () => {
    const resolved = resolveMenu(LEAGUE_MENU, 'leagueHome', league, { ...member, nameFacts: ['viewerHasNoSquad'] }, unread);

    expect(resolved.bar.items.map((item) => item.label)).toContain('Yours');
    expect(resolved.bar.items.map((item) => item.label)).not.toContain('My team');
  });

  it('offers Commissioner tools at the end only to a viewer who may open them', () => {
    expect(resolveMenu(LEAGUE_MENU, 'leagueHome', league, member, unread).endLink).toBeUndefined();
    expect(resolveMenu(LEAGUE_MENU, 'leagueHome', league, commissioner, unread).endLink).toEqual({
      id: 'leagueSettings', label: 'Commissioner tools', testId: 'league-menu-commissioner-tools', to: '/league/BIGDAWGS/admin',
    });
  });

  it('opens each year view at the year in the address, and All years at its own address', () => {
    const resolved = resolveMenu(LEAGUE_MENU, 'trophyCase', { ...league, year: 2025 }, member, unread);

    expect(resolved.bar.current).toBe('leagueChampionships');
    expect(resolved.bar.beneath).toBe(true);
    expect(resolved.bar.second?.label).toBe('Championship views');
    expect(resolved.bar.second?.current).toBe('trophyCase');
    expect(resolved.bar.second?.items.map((item) => [item.label, item.to])).toEqual([
      ['Championship', '/league/BIGDAWGS/championships/2025'],
      ['Trophy case', '/league/BIGDAWGS/championships/2025/trophies'],
      ['Points race', '/league/BIGDAWGS/championships/2025/race'],
      ['Teams', '/league/BIGDAWGS/championships/2025/teams'],
      ['All years', '/league/BIGDAWGS/history'],
    ]);
  });

  it('opens Championships, which finds the year, from a year view while no year is known', () => {
    const resolved = resolveMenu(LEAGUE_MENU, 'allYears', league, member, unread);

    expect(resolved.bar.second?.items.find((item) => item.id === 'trophyCase')?.to).toBe('/league/BIGDAWGS/championships');
    expect(resolved.bar.second?.current).toBe('allYears');
  });

  it('keeps Teams lit on a team\'s year page and on its All time page, as a part of Teams', () => {
    for (const page of ['teamYear', 'teamAllTime'] as const) {
      const resolved = resolveMenu(LEAGUE_MENU, page, { ...league, year: 2025, teamId: 'team-2' }, member, unread);
      expect(resolved.bar.second?.current).toBe('championshipTeams');
      expect(resolved.bar.second?.beneath).toBe(true);
    }
  });

  it('goes back from a team to Members', () => {
    const resolved = resolveMenu(LEAGUE_MENU, 'leagueTeam', { ...league, teamId: 'team-2' }, member, unread);

    expect(resolved.bar.current).toBe('leagueTeams');
    expect(resolved.bar.second).toEqual({ label: 'Members', items: [], current: null, wayBack: { label: 'Members', testId: 'navigation-way-back', to: '/league/BIGDAWGS/teams' } });
  });

  it('goes back from a contest the API lists in no past year to Home, with the contest in focus', () => {
    const resolved = resolveMenu(LEAGUE_MENU, 'contest', { ...league, contestId: 'c1' }, member, contestRead(null));
    expect(resolved.bar.second?.wayBack).toEqual({ label: 'Home', testId: 'navigation-way-back', to: '/league/BIGDAWGS?focus=c1' });
  });

  it('goes back from a contest the API lists in a past year to My team\'s past contests at that year, with the contest in focus, however late it went final', () => {
    // An NFL 2025 contest settled with the Super Bowl in February 2026 is still in 2025.
    const resolved = resolveMenu(LEAGUE_MENU, 'contest', { ...league, contestId: 'c1' }, member, contestRead(2025));

    expect(resolved.bar.second?.wayBack).toEqual({ label: 'My team', testId: 'navigation-way-back', to: '/league/BIGDAWGS/team?past=all&pastYear=2025&focus=c1' });
  });

  it('shows no way back while the contest is being read, and Home once the read has failed', () => {
    const on = { ...league, contestId: 'c1' };
    expect(resolveMenu(LEAGUE_MENU, 'contest', on, member, unread).bar.second?.wayBack).toBeUndefined();
    expect(resolveMenu(LEAGUE_MENU, 'contest', on, member, { answer: undefined, failed: true }).bar.second?.wayBack?.to).toBe('/league/BIGDAWGS');
  });

  it('goes back from an entry to its contest, by the page\'s name until the contest is read and by the contest\'s name after', () => {
    const on = { ...league, contestId: 'c1', entryId: 'e1' };
    expect(resolveMenu(LEAGUE_MENU, 'contestEntry', on, member, unread).bar.second?.wayBack).toEqual({ label: 'Contest', testId: 'navigation-way-back', to: '/league/BIGDAWGS/contests/c1' });
    expect(resolveMenu(LEAGUE_MENU, 'contestEntry', on, member, contestRead()).bar.second?.wayBack?.label).toBe('Masters Pool');
  });

  it('gives a record\'s own name for the tab title once its read has answered', () => {
    const { record } = resolveMenu(LEAGUE_MENU, 'contest', { ...league, contestId: 'c1' }, member, unread);

    expect(record?.name?.(unread)).toBeUndefined();
    expect(record?.name?.(contestRead())).toBe('Masters Pool');
  });
});

describe('the Commissioner tools menu', () => {
  it('opens Settings on its first page, with each of its pages named as a view', () => {
    const resolved = resolveMenu(TOOLS_MENU, 'leagueSettings', league, commissioner, unread);

    expect(resolved.bar.items.map((item) => [item.label, item.to])).toEqual([
      ['Settings', '/league/BIGDAWGS/admin'],
      ['Members', '/league/BIGDAWGS/admin/teams'],
      ['Invites', '/league/BIGDAWGS/admin/invites'],
      ['Contests', '/league/BIGDAWGS/admin/contests'],
    ]);
    expect(resolved.bar.current).toBe('settings');
    expect(resolved.bar.beneath).toBeUndefined();
    expect(resolved.bar.second?.items.map((item) => item.label)).toEqual(['General', 'Championships', 'Event emails', 'Plan', 'League status']);
    expect(resolved.bar.second?.current).toBe('leagueSettings');
    expect(resolved.exit).toEqual({ label: 'League', testId: 'commissioner-tools-back', to: '/league/BIGDAWGS' });
  });

  it('marks Settings as holding the page on a settings page that is not its first', () => {
    const resolved = resolveMenu(TOOLS_MENU, 'eventEmails', league, commissioner, unread);

    expect(resolved.bar.current).toBe('settings');
    expect(resolved.bar.beneath).toBe(true);
    expect(resolved.bar.second?.current).toBe('eventEmails');
  });

  it.each(['createContest', 'setUpContest', 'contestTypes'] as const)('keeps Contests lit on %s, as its part and not as a contest', (page) => {
    const resolved = resolveMenu(TOOLS_MENU, page, { ...league, sportEventId: 'event-1' }, commissioner, unread);

    expect(resolved.bar.current).toBe('manageContests');
    expect(resolved.bar.beneath).toBe(true);
    expect(resolved.bar.second).toBeUndefined();
  });

  it.each([['manageContest', 'Contests', '/league/BIGDAWGS/admin/contests'], ['editContest', 'Contests', '/league/BIGDAWGS/admin/contests'], ['manageTeamEdit', 'Members', '/league/BIGDAWGS/admin/teams']] as const)(
    'goes back from %s to %s',
    (page, label, to) => {
      const resolved = resolveMenu(TOOLS_MENU, page, { ...league, contestId: 'c1', teamId: 'team-2' }, commissioner, unread);
      expect(resolved.bar.second?.wayBack).toEqual({ label, testId: 'navigation-way-back', to });
    },
  );

  it('hides every item from a viewer who may not open the tools\' pages', () => {
    expect(resolveMenu(TOOLS_MENU, 'leagueSettings', league, member, unread).bar.items).toEqual([]);
  });
});

describe('the My account menu', () => {
  it('has one bar item, My account, with the six pages on its row and no way back', () => {
    const resolved = resolveMenu(ACCOUNT_MENU, 'myAccountPayments', {}, member, unread);

    expect(resolved.bar.items.map((item) => [item.label, item.to])).toEqual([['My account', '/my-account']]);
    expect(resolved.bar.second?.items.map((item) => [item.label, item.to])).toEqual([
      ['Profile', '/my-account'],
      ['Preferences', '/my-account/preferences'],
      ['Sign in and security', '/my-account/sign-in'],
      ['Email notifications', '/my-account/emails'],
      ['Payments', '/my-account/payments'],
      ['Account', '/my-account/account'],
    ]);
    expect(resolved.bar.second?.current).toBe('myAccountPayments');
    expect(resolved.bar.second?.wayBack).toBeUndefined();
    expect(resolved.exit).toBeUndefined();
  });
});

describe('the Manage menu', () => {
  const counted: MenuViewer = { ...commissioner, counts: { findingsNeedingAction: { value: 4, hint: 'Findings that need an action' } } };

  it('shows the API\'s count on Findings and on its Open view, and on nothing else', () => {
    const resolved = resolveMenu(MANAGE_MENU, 'manageFindings', {}, counted, unread);

    expect(resolved.bar.items.map((item) => [item.label, item.to, item.count?.value])).toEqual([
      ['Findings', '/manage/findings', 4],
      ['Sports', '/manage/sports', undefined],
      ['Customers', '/manage/customers/leagues', undefined],
      ['Settings', '/manage/providers', undefined],
    ]);
    expect(resolved.bar.second?.items.map((item) => [item.label, item.count?.value])).toEqual([['Open', 4], ['Starting soon', undefined]]);
  });

  it('shows no count until the API has given one', () => {
    expect(resolveMenu(MANAGE_MENU, 'manageFindings', {}, commissioner, unread).bar.items[0]?.count).toBeUndefined();
  });

  it('draws a league\'s views, with no Tools view, with Sports lit and the way back to Sports', () => {
    const resolved = resolveMenu(MANAGE_MENU, 'manageLeagueActivity', { sport: 'basketball', leagueId: 'nba' }, commissioner, unread);

    expect(resolved.bar.current).toBe('sports');
    expect(resolved.bar.second?.label).toBe('League views');
    expect(resolved.bar.second?.current).toBe('manageLeagueActivity');
    expect(resolved.bar.second?.items.map((item) => [item.label, item.to])).toEqual([
      ['Events', '/manage/sports/basketball/leagues/nba/events'],
      ['Participants', '/manage/sports/basketball/leagues/nba/participants'],
      ['Season', '/manage/sports/basketball/leagues/nba/season'],
      ['Definitions', '/manage/sports/basketball/leagues/nba/definitions'],
      ['Contest templates', '/manage/sports/basketball/leagues/nba/contest-templates'],
      ['Activity', '/manage/sports/basketball/leagues/nba/activity'],
    ]);
    expect(resolved.bar.second?.wayBack).toEqual({ label: 'Sports', testId: 'navigation-way-back', to: '/manage/sports' });
  });

  it('draws an event\'s views, with no Tools view, and goes back to its league\'s events, named by the league the event\'s read gives', () => {
    const read = { answer: { event: { name: 'The Masters', sportLeagueId: 'pga', sportLeagueName: 'PGA Tour' } }, failed: false };
    const resolved = resolveMenu(MANAGE_MENU, 'manageEventField', { sport: 'golf', eventId: 'e1' }, commissioner, read);

    expect(resolved.bar.second?.items.map((item) => item.label)).toEqual(['Field', 'Slots', 'Rounds and matches', 'Contests', 'Activity', 'Settings']);
    expect(resolved.bar.second?.wayBack).toEqual({ label: 'PGA Tour events', testId: 'navigation-way-back', to: '/manage/sports/golf/leagues/pga/events' });
    expect(resolved.record?.name?.(read)).toBe('The Masters');
  });

  it('goes back from Load a document to Providers, under Settings', () => {
    const resolved = resolveMenu(MANAGE_MENU, 'manageLoadDocument', {}, commissioner, unread);

    expect(resolved.bar.current).toBe('settings');
    expect(resolved.bar.second?.wayBack?.to).toBe('/manage/providers');
  });
});

describe('a menu reading the address', () => {
  it('says which param a record asked for when the page\'s address does not name it', () => {
    expect(() => routeParam({}, 'contestId')).toThrow('The menu read the route param "contestId"');
  });
});
