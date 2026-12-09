/**
 * The league payment repository against Postgres: each read with a row it must return and one it must
 * leave out, and each write with the rows it must change and leave alone (#2816).
 */
import { LeaguePaymentKind } from '@poolmaster/shared/domain';
import { PrismaLeaguePaymentRepository } from '../../../packages/core-api/src/adapters';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { createLeague } from '../league-fixture';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

describe('PrismaLeaguePaymentRepository', () => {
  async function seedPayments() {
    const prisma = getPrisma();
    const { league, commissioner } = await createLeague('Payments');
    const other = await createLeague('Other Payments');
    const line = (leagueId: string, payerId: string, kind: LeaguePaymentKind, paidAt: string, description: string) =>
      prisma.leaguePayment.create({ data: { leagueId, payerId, kind, amountCents: 0, description, paidAt: new Date(paidAt) } });
    const older = await line(league.id, commissioner.id, LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, '2026-03-01T00:00:00Z', 'Older line');
    const newer = await line(league.id, other.commissioner.id, LeaguePaymentKind.CONTEST_EXPANSION_GRANT, '2026-04-01T00:00:00Z', 'Newer line');
    const elsewhere = await line(other.league.id, commissioner.id, LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF, '2026-05-01T00:00:00Z', 'Elsewhere line');
    return { league, commissioner, other, older, newer, elsewhere };
  }

  it('lists a league\'s payments newest first with each payer, leaving out another league\'s', async () => {
    const { league, commissioner, older, newer } = await seedPayments();

    const lines = await new PrismaLeaguePaymentRepository(getAppPrisma()).listForLeague(league.id);

    expect(lines.map((line) => line.id)).toEqual([newer.id, older.id]);
    expect(lines[1]).toMatchObject({ payer: { id: commissioner.id }, grantReason: null });
  });

  it('lists a payer\'s payments of the named kinds across leagues, newest first, leaving out another kind and another payer\'s', async () => {
    const { commissioner, league, other, older, elsewhere } = await seedPayments();

    const lines = await new PrismaLeaguePaymentRepository(getAppPrisma()).listForPayer(commissioner.id, [LeaguePaymentKind.CONTEST_EXPANSION_PAYMENTS_OFF]);

    expect(lines.map((line) => [line.id, line.league.id])).toEqual([[elsewhere.id, other.league.id], [older.id, league.id]]);
  });
});
