/**
 * PaymentHistoryService (#987): a league's payment history for its commissioners, and the
 * payments a user made across their leagues for their Account page (the #931 plan §8).
 * Every line is a real record: $0 lines say they were free, and no card data is kept.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, LeaguePaymentLine, LeaguePaymentRepository, LeagueRepository, PayerPaymentLine, UserRepository, LeaguePaymentKindDefinitionReader } from '@poolmaster/shared/db';
import { type LeaguePaymentKind, type ContestRow, type League, type User } from '@poolmaster/shared/domain';

/** One line of a league's payment history (#987), with its contest and payer when they still exist. */
export interface LeaguePaymentRecord extends Omit<LeaguePaymentLine, 'contestId' | 'payerId'> {
  /** The contest it was for, and where that contest stands; null when the contest was deleted. */
  contest: Pick<ContestRow, 'id' | 'status'> | null;
  /** Who paid; null for a free grant, and when their account was deleted. */
  payer: Pick<User, 'id' | 'firstName' | 'lastName' | 'username' | 'email'> | null;
}

/** One payment a user made (#987), with the league it was made in. */
export interface PayerPaymentRecord extends Omit<PayerPaymentLine, 'leagueId'> {
  league: Pick<League, 'id' | 'name' | 'leagueCode'>;
}

export interface PaymentHistoryServiceDeps {
  payments: LeaguePaymentRepository;
  contests: Pick<ContestRepository, 'findRowsByIds'>;
  users: Pick<UserRepository, 'findByIds'>;
  leagues: Pick<LeagueRepository, 'findNames'>;
  paymentKinds: Pick<LeaguePaymentKindDefinitionReader, 'allDefinitions'>;
  logger: FastifyBaseLogger;
}

/** Reads a league's and a user's payment history; it writes nothing. */
export class PaymentHistoryService {
  constructor(private readonly deps: PaymentHistoryServiceDeps) {}

  /**
   * What was paid or given free in one league, for its commissioners' payment history. A free grant
   * names no payer: the staff member who gave it is not league data.
   * Don't use for: what one person paid. Use `listForPayer`.
   */
  async listForLeague(leagueId: string): Promise<LeaguePaymentRecord[]> {
    const payments = await this.deps.payments.listForLeague(leagueId);
    this.deps.logger.debug({ action: 'paymentHistory.league', data: { leagueId, count: payments.length } }, 'Listed league payments');
    // A grant reads "given free by" the product name; the staff member who gave it isn't league data.
    const paidByPayer = this.paidByPayerKinds();
    const payerIdOf = (payment: Pick<LeaguePaymentLine, 'kind' | 'payerId'>) => (paidByPayer.includes(payment.kind) ? payment.payerId : null);
    const [contests, payers] = await Promise.all([
      this.deps.contests.findRowsByIds(namedIds(payments.map((payment) => payment.contestId))),
      this.deps.users.findByIds(namedIds(payments.map(payerIdOf))),
    ]);
    const contestsById = new Map(contests.map((contest) => [contest.id, contest]));
    const payersById = new Map(payers.map((payer) => [payer.id, payer]));
    return payments.map(({ contestId, payerId, ...line }) => {
      const contest = contestsById.get(contestId ?? '');
      return { ...line, contest: contest ? { id: contest.id, status: contest.status } : null, payer: payersById.get(payerIdOf({ kind: line.kind, payerId }) ?? '') ?? null };
    });
  }

  /**
   * What one user paid across all their leagues, for their Account page. Free grants a root admin
   * gave are left out, since the admin did not pay them.
   * Don't use for: a league's own history. Use `listForLeague`.
   */
  async listForPayer(userId: string): Promise<PayerPaymentRecord[]> {
    const payments = await this.deps.payments.listForPayer(userId, this.paidByPayerKinds());
    this.deps.logger.debug({ action: 'paymentHistory.payer', data: { userId, count: payments.length } }, 'Listed a user\'s payments');
    const leagues = await this.deps.leagues.findNames(namedIds(payments.map((payment) => payment.leagueId)));
    const leaguesById = new Map(leagues.map((league) => [league.id, league]));
    return payments.flatMap(({ leagueId, ...line }) => {
      // A league deleted since took its payment lines with it.
      const league = leaguesById.get(leagueId);
      return league === undefined ? [] : [{ ...line, league: { id: league.id, name: league.name, leagueCode: league.leagueCode } }];
    });
  }

  /** The kinds of line their payer paid; a line of any other kind names no payer to its reader. */
  private paidByPayerKinds(): LeaguePaymentKind[] {
    return this.deps.paymentKinds.allDefinitions().filter((kind) => kind.paidByPayer).map(({ code }) => code);
  }
}

/** The ids that name a row, each once. */
function namedIds(ids: readonly (string | null)[]): string[] {
  return [...new Set(ids)].filter((id): id is string => id !== null);
}
