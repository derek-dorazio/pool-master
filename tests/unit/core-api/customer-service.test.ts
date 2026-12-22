/**
 * The Customers rows (#1882): each league lists all its active commissioners, none ranked above
 * another (#2416), its counts default to zero, and its Premium preview end shows only while the
 * preview runs.
 */
import { expect } from '@jest/globals';
import type { CustomerLeagueCommissioner, CustomerLeagueFacts, CustomerLeagueRecord, CustomerReader } from '@poolmaster/shared/db';
import { LeagueStatus, LeaguePlan, type CustomerUser } from '@poolmaster/shared/domain';
import { fakeLogger } from '../../support/fake-logger';
import { CustomerService, customerLeagues } from '../../../packages/core-api/src/modules/customers/customer-service';

const NOW = new Date('2026-11-19T12:00:00.000Z');

function league(overrides: Partial<CustomerLeagueRecord> = {}): CustomerLeagueRecord {
  return {
    id: 'league-1',
    leagueCode: 'HOOPS22',
    name: 'Office Hoops',
    status: LeagueStatus.ACTIVE,
    plan: LeaguePlan.PREMIUM,
    planRenewsAt: new Date('2027-03-01T00:00:00.000Z'),
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
    ...overrides,
  };
}

function commissioner(overrides: Partial<CustomerLeagueCommissioner> = {}): CustomerLeagueCommissioner {
  return { leagueId: 'league-1', userId: 'user-b', firstName: 'Ana', lastName: 'Ruiz', ...overrides };
}

function facts(overrides: Partial<CustomerLeagueFacts> = {}): CustomerLeagueFacts {
  return { leagues: [league()], commissioners: [], memberCounts: new Map(), activeContestCounts: new Map(), ...overrides };
}

describe('customerLeagues', () => {
  it('lists every active commissioner the reader found for a league, in the reader\'s order, with no owner among them', () => {
    const [row] = customerLeagues(facts({
      commissioners: [
        commissioner({ userId: 'user-a', firstName: 'Ana', lastName: 'Diaz' }),
        commissioner({ userId: 'user-b', firstName: 'Ben', lastName: 'Ruiz' }),
        commissioner({ userId: 'user-c', firstName: 'Cy', lastName: 'Wu' }),
      ],
    }), NOW);

    expect(row.commissioners).toEqual([
      { userId: 'user-a', firstName: 'Ana', lastName: 'Diaz' },
      { userId: 'user-b', firstName: 'Ben', lastName: 'Ruiz' },
      { userId: 'user-c', firstName: 'Cy', lastName: 'Wu' },
    ]);
    expect(row).not.toHaveProperty('owner');
  });

  it('gives each league its own commissioners and counts, and zero counts and no commissioners to a league the reader found none for', () => {
    const rows = customerLeagues(facts({
      leagues: [league(), league({ id: 'league-2', name: 'Golf Pals' })],
      commissioners: [commissioner({ leagueId: 'league-2', userId: 'user-g', firstName: 'Gail' })],
      memberCounts: new Map([['league-2', 7]]),
      activeContestCounts: new Map([['league-2', 2]]),
    }), NOW);

    expect(rows).toEqual([
      expect.objectContaining({ id: 'league-1', commissioners: [], memberCount: 0, activeContestCount: 0 }),
      expect.objectContaining({ id: 'league-2', commissioners: [{ userId: 'user-g', firstName: 'Gail', lastName: 'Ruiz' }], memberCount: 7, activeContestCount: 2 }),
    ]);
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
  const user: CustomerUser = {
    id: 'user-1', email: 'ana@example.com', username: 'ana', firstName: 'Ana', lastName: 'Ruiz', isRootAdmin: false, status: 'ACTIVE',
    leagues: [{ id: 'league-1', leagueCode: 'HOOPS22', name: 'Office Hoops' }], joinedAt: new Date('2026-09-02T00:00:00.000Z'), lastSignInAt: null,
  };
  const reader = (): CustomerReader => ({
    readLeagueFacts: jest.fn().mockResolvedValue(facts()),
    readUsers: jest.fn().mockResolvedValue([user]),
  });

  it('lists every league with its preview judged against the service clock, and logs how many', async () => {
    const logger = fakeLogger();
    const service = new CustomerService({ reader: reader(), now: () => new Date('2027-06-01T00:00:00.000Z'), logger });

    const leagues = await service.listLeagues();

    expect(leagues).toEqual([expect.objectContaining({ id: 'league-1', giftEndsAt: null })]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'customers.leagues.success', data: { leagueCount: 1 } }), expect.any(String));
  });

  it('judges the preview against the current time when no clock is given', async () => {
    const leagues = await new CustomerService({ now: () => new Date(), reader: reader() }).listLeagues();

    // The fixture's preview ends 2027-03-01, after any day this suite runs before then, and before any after.
    expect(leagues[0]?.giftEndsAt).toEqual(Date.now() < Date.parse('2027-03-01T00:00:00.000Z') ? new Date('2027-03-01T00:00:00.000Z') : null);
  });

  it('lists every user as the reader found them', async () => {
    const logger = fakeLogger();
    const users = await new CustomerService({ now: () => new Date(), reader: reader(), logger }).listUsers();

    expect(users).toEqual([user]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ action: 'customers.users.success', data: { userCount: 1 } }), expect.any(String));
  });
});
