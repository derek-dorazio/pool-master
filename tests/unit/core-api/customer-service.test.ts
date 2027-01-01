/**
 * The Customers rows (#1882): each league lists all its active commissioners, none ranked above
 * another (#2416), its counts default to zero, and its Premium preview end shows only while the
 * preview runs.
 */
import { expect } from '@jest/globals';
import type { CustomerAccount } from '@poolmaster/shared/db';
import { LeagueStatus, LeaguePlan, type League } from '@poolmaster/shared/domain';
import { buildLeague, buildUser } from '../../factories';
import { fakeLogger } from '../../support/fake-logger';
import { CustomerService, customerLeagues as leagueRows, type CustomerLeagueFacts, type CustomerServiceDeps } from '../../../packages/core-api/src/modules/customers/customer-service';
import { platinumEntitlements } from '../../support/plan-entitlements';

const NOW = new Date('2026-11-19T12:00:00.000Z');

function league(overrides: Partial<League> = {}): League {
  return buildLeague({
    id: 'league-1',
    leagueCode: 'HOOPS22',
    name: 'Office Hoops',
    status: LeagueStatus.ACTIVE,
    plan: LeaguePlan.PREMIUM,
    planRenewsAt: new Date('2027-03-01T00:00:00.000Z'),
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  });
}

const person = (id: string, firstName: string, lastName: string) => ({ id, firstName, lastName });

const planEntitlements = platinumEntitlements();

/** The rows of `facts` as the service builds them at `now`: each league's gift end asked of the entitlements. */
function customerLeagues(rows: Omit<CustomerLeagueFacts, 'giftEndsAt'>, now: Date) {
  return leagueRows({ ...rows, giftEndsAt: new Map(rows.leagues.map((each) => [each.id, planEntitlements.giftEndsAt(each, now)])) });
}

function facts(overrides: Partial<CustomerLeagueFacts> = {}): Omit<CustomerLeagueFacts, 'giftEndsAt'> {
  return { leagues: [league()], commissioners: [], users: [], memberCounts: new Map(), activeContestCounts: new Map(), ...overrides };
}

describe('customerLeagues', () => {
  it('lists every active commissioner of a league, in the order they are read, each by the name on their account, with no owner among them', () => {
    const [row] = customerLeagues(facts({
      commissioners: [
        { leagueId: 'league-1', userId: 'user-a' },
        { leagueId: 'league-1', userId: 'user-b' },
        { leagueId: 'league-1', userId: 'user-c' },
      ],
      users: [person('user-c', 'Cy', 'Wu'), person('user-a', 'Ana', 'Diaz'), person('user-b', 'Ben', 'Ruiz')],
    }), NOW);

    expect(row.commissioners).toEqual([
      { userId: 'user-a', firstName: 'Ana', lastName: 'Diaz' },
      { userId: 'user-b', firstName: 'Ben', lastName: 'Ruiz' },
      { userId: 'user-c', firstName: 'Cy', lastName: 'Wu' },
    ]);
    expect(row).not.toHaveProperty('owner');
  });

  it('gives each league its own commissioners and counts, and zero counts and no commissioners to a league with none', () => {
    const rows = customerLeagues(facts({
      leagues: [league(), league({ id: 'league-2', name: 'Golf Pals' })],
      commissioners: [{ leagueId: 'league-2', userId: 'user-g' }],
      users: [person('user-g', 'Gail', 'Ruiz')],
      memberCounts: new Map([['league-2', 7]]),
      activeContestCounts: new Map([['league-2', 2]]),
    }), NOW);

    expect(rows).toEqual([
      expect.objectContaining({ id: 'league-1', commissioners: [], memberCount: 0, activeContestCount: 0 }),
      expect.objectContaining({ id: 'league-2', commissioners: [{ userId: 'user-g', firstName: 'Gail', lastName: 'Ruiz' }], memberCount: 7, activeContestCount: 2 }),
    ]);
  });

  it('leaves out a commissioner whose account was deleted between the two reads', () => {
    const [row] = customerLeagues(facts({
      commissioners: [{ leagueId: 'league-1', userId: 'user-gone' }, { leagueId: 'league-1', userId: 'user-a' }],
      users: [person('user-a', 'Ana', 'Diaz')],
    }), NOW);

    expect(row.commissioners.map((found) => found.userId)).toEqual(['user-a']);
  });

  it('shows the preview end while the league is on the gifted plan and its date is ahead, and none once it has ended, ends this instant, or the league is on another plan', () => {
    const rows = customerLeagues(facts({
      leagues: [
        league({ id: 'running', planRenewsAt: new Date('2027-01-01T00:00:00.000Z') }),
        league({ id: 'ended', planRenewsAt: new Date('2026-10-01T00:00:00.000Z') }),
        league({ id: 'ending-now', planRenewsAt: NOW }),
        league({ id: 'free-date-ahead', plan: LeaguePlan.FREE, planRenewsAt: new Date('2027-01-01T00:00:00.000Z') }),
        league({ id: 'pro-date-ahead', plan: LeaguePlan.PRO, planRenewsAt: new Date('2027-01-01T00:00:00.000Z') }),
      ],
    }), NOW);

    expect(rows.map((row) => [row.id, row.giftEndsAt])).toEqual([
      ['running', new Date('2027-01-01T00:00:00.000Z')],
      ['ended', null],
      ['ending-now', null],
      ['free-date-ahead', null],
      ['pro-date-ahead', null],
    ]);
  });

  it('carries each league\'s code, name, status, plan and creation date through unchanged', () => {
    const [row] = customerLeagues(facts({ leagues: [league({ status: LeagueStatus.INACTIVE, plan: LeaguePlan.FREE })] }), NOW);

    expect(row).toMatchObject({ leagueCode: 'HOOPS22', name: 'Office Hoops', status: LeagueStatus.INACTIVE, plan: LeaguePlan.FREE, createdAt: new Date('2026-09-01T00:00:00.000Z') });
  });
});

describe('CustomerService', () => {
  const HOOPS = { id: 'league-1', leagueCode: 'HOOPS22', name: 'Office Hoops' };
  const GOLF = { id: 'league-2', leagueCode: 'GOLF22', name: 'Golf Pals' };
  const account = (id: string, lastName: string): CustomerAccount => ({
    id, email: `${id}@example.com`, username: id, firstName: 'Ana', lastName, isRootAdmin: false, status: 'ACTIVE', joinedAt: new Date('2026-09-02T00:00:00.000Z'), lastSignInAt: null,
  });
  const owners = () => ({
    planEntitlements,
    leagues: { findAllForCustomers: jest.fn(async () => [league()]) },
    memberships: {
      findCommissionersOfLeagues: jest.fn(async () => [{ leagueId: 'league-1', userId: 'user-1' }]),
      countActiveByLeagues: jest.fn(async () => new Map([['league-1', 4]])),
      findLeaguesOfActiveMembers: jest.fn(async () => [{ userId: 'user-1', league: GOLF }, { userId: 'user-1', league: HOOPS }]),
    },
    contests: { countActiveByLeagues: jest.fn(async () => new Map([['league-1', 3]])) },
    users: { findAllForCustomers: jest.fn(async () => [account('user-1', 'Ruiz'), account('user-2', 'Wu')]), findByIds: jest.fn(async () => [buildUser({ id: 'user-1', firstName: 'Ana', lastName: 'Ruiz' })]) },
  }) satisfies Omit<CustomerServiceDeps, 'now' | 'logger'>;

  it('joins each league to its commissioners\' names, its members and its contests, asking each owner once about the leagues listed', async () => {
    const deps = owners();

    const leagues = await new CustomerService({ ...deps, now: () => NOW }).listLeagues();

    expect(leagues).toEqual([expect.objectContaining({ id: 'league-1', commissioners: [{ userId: 'user-1', firstName: 'Ana', lastName: 'Ruiz' }], memberCount: 4, activeContestCount: 3 })]);
    expect(deps.memberships.findCommissionersOfLeagues.mock.calls).toEqual([[['league-1']]]);
    expect(deps.memberships.countActiveByLeagues.mock.calls).toEqual([[['league-1']]]);
    expect(deps.contests.countActiveByLeagues.mock.calls).toEqual([[['league-1']]]);
    expect(deps.users.findByIds.mock.calls).toEqual([[['user-1']]]);
  });

  it('lists every league with its preview judged against the service clock, and logs how many', async () => {
    const logger = fakeLogger();
    const service = new CustomerService({ ...owners(), now: () => new Date('2027-06-01T00:00:00.000Z'), logger });

    const leagues = await service.listLeagues();

    expect(leagues).toEqual([expect.objectContaining({ id: 'league-1', giftEndsAt: null })]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'customers.leagues.success', data: { leagueCount: 1 } }), expect.any(String));
  });

  it('judges the preview against the current time when no clock is given', async () => {
    const leagues = await new CustomerService({ now: () => new Date(), ...owners() }).listLeagues();

    // The fixture's preview ends 2027-03-01, after any day this suite runs before then, and before any after.
    expect(leagues[0]?.giftEndsAt).toEqual(Date.now() < Date.parse('2027-03-01T00:00:00.000Z') ? new Date('2027-03-01T00:00:00.000Z') : null);
  });

  it('lists every user, each with the leagues they are an active member of in the order read, and none for a user in no league', async () => {
    const logger = fakeLogger();
    const deps = owners();
    const users = await new CustomerService({ now: () => new Date(), ...deps, logger }).listUsers();

    expect(users).toEqual([{ ...account('user-1', 'Ruiz'), leagues: [GOLF, HOOPS] }, { ...account('user-2', 'Wu'), leagues: [] }]);
    expect(deps.memberships.findLeaguesOfActiveMembers.mock.calls).toEqual([[['user-1', 'user-2']]]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'customers.users.success', data: { userCount: 2 } }), expect.any(String));
  });
});
