import type { LeaguePaymentLine, LeaguePaymentRepository, PayerPaymentLine } from '@poolmaster/shared/db';
import { ContestStatus, LeaguePaymentKind } from '@poolmaster/shared/domain';
import { PaymentHistoryService } from '../../../packages/core-api/src/modules/billing/payment-history-service';
import { buildContest, buildLeague, buildUser } from '../../factories';
import { fakeLogger } from '../../support/fake-logger';
import { mockFn } from '../../support/mock-fn';
import { leaguePaymentKindDefinitions } from '../../../packages/core-api/src/composition/definitions';

// Payment history (#987): a league's payments for its commissioners, each joined to its contest and
// its payer, with a root admin's grant shown without the staff member who gave it, and a user's own
// payments, which leave grants out.

const casey = buildUser({ id: 'user-1', firstName: 'Casey', lastName: 'Commish' });
const staff = buildUser({ id: 'staff-1', firstName: 'Sam', lastName: 'Staff' });
const contest = buildContest({ id: 'contest-1', status: ContestStatus.ACTIVE });
const hoops = buildLeague({ id: 'league-1', name: 'Office Hoops', leagueCode: 'HOOPS22' });
const PAID_AT = new Date('2026-11-01');

const line = (id: string, over: Partial<LeaguePaymentLine> = {}): LeaguePaymentLine =>
  ({ id, kind: LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, contestId: 'contest-1', payerId: 'user-1', amountCents: 0, description: id, grantReason: null, paidAt: PAID_AT, ...over });

const payerLine = (id: string, leagueId: string): PayerPaymentLine => ({ id, leagueId, amountCents: 0, description: id, paidAt: PAID_AT });

function service({ league = [], payer = [] }: { league?: LeaguePaymentLine[]; payer?: PayerPaymentLine[] }) {
  const listForPayer = mockFn<LeaguePaymentRepository['listForPayer']>(async () => payer);
  const findUsers = jest.fn(async (ids: readonly string[]) => [casey, staff].filter((user) => ids.includes(user.id)));
  const findContests = jest.fn(async (ids: readonly string[]) => [contest].filter((row) => ids.includes(row.id)));
  const history = new PaymentHistoryService({
    paymentKinds: leaguePaymentKindDefinitions,
    payments: { listForLeague: async () => league, listForPayer },
    contests: { findRowsByIds: findContests },
    users: { findByIds: findUsers },
    leagues: { findNames: async (ids) => [hoops].filter((row) => ids.includes(row.id)) },
    logger: fakeLogger(),
  });
  return { history, listForPayer, findUsers, findContests };
}

describe('PaymentHistoryService', () => {
  it('lists a league\'s payments with a grant\'s giver left out, and never read, and a paid line\'s payer kept', async () => {
    const { history, findUsers } = service({ league: [line('paid'), line('gift', { kind: LeaguePaymentKind.CONTEST_EXPANSION_GRANT, payerId: 'staff-1', grantReason: 'Charity' })] });

    const listed = await history.listForLeague('league-1');

    expect(listed.map((row) => [row.id, row.payer?.id ?? null, row.grantReason])).toEqual([['paid', 'user-1', null], ['gift', null, 'Charity']]);
    expect(findUsers.mock.calls).toEqual([[['user-1']]]);
  });

  it('names each line\'s contest and where it stands, reading a contest or payer several lines share once, and names none for one deleted since', async () => {
    const { history, findUsers, findContests } = service({ league: [line('first'), line('second'), line('deleted', { contestId: null, payerId: null })] });

    const listed = await history.listForLeague('league-1');

    expect(listed.map((row) => [row.id, row.contest, row.payer?.id ?? null])).toEqual([
      ['first', { id: 'contest-1', status: ContestStatus.ACTIVE }, 'user-1'],
      ['second', { id: 'contest-1', status: ContestStatus.ACTIVE }, 'user-1'],
      ['deleted', null, null],
    ]);
    expect(findContests.mock.calls).toEqual([[['contest-1']]]);
    expect(findUsers.mock.calls).toEqual([[['user-1']]]);
  });

  it('reads a user\'s payments of only the kinds a payer pays, leaving grants out', async () => {
    const { history, listForPayer } = service({});

    await history.listForPayer('user-1');

    expect(listForPayer).toHaveBeenCalledWith('user-1', [LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF]);
  });

  it('names the league each of a user\'s payments was made in, and leaves out one whose league was deleted since', async () => {
    const { history } = service({ payer: [payerLine('kept', 'league-1'), payerLine('gone', 'league-gone')] });

    expect(await history.listForPayer('user-1')).toEqual([
      { id: 'kept', amountCents: 0, description: 'kept', paidAt: PAID_AT, league: { id: 'league-1', name: 'Office Hoops', leagueCode: 'HOOPS22' } },
    ]);
  });
});
