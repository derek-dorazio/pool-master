import type { LeaguePaymentKind, LeagueStatus } from '../domain';

/** A contest's expansions, summed (#987). */
export interface ContestExpansionState {
  /**
   * The contest's highest expansion band, or null when it was never expanded. It is the contest's
   * entry cap only, never a price credit: a step up is credited `paidCents`.
   */
  expandedTo: number | null;
  /**
   * What was paid for the contest's expansions, in US cents (#2412): the sum of their payment
   * lines' `amountCents`. 0 for a contest never expanded, or expanded free.
   */
  paidCents: number;
}

/** One expansion and its payment history line, written together (#987). */
export interface ContestExpansionWrite {
  contestId: string;
  leagueId: string;
  /** The band the contest is expanded to. */
  entriesPerContest: number;
  /** Who expanded it: the commissioner, or the root admin who gave it. */
  payerId: string;
  kind: LeaguePaymentKind;
  amountCents: number;
  /** The history line's description, from the band the contest had when the write took its lock. */
  describe: (expandedTo: number | null) => string;
  /** A grant's reason (#1080); null for anything but a grant. */
  grantReason: string | null;
  /**
   * The league statuses the expansion may be written in, read under the league's lock (#3571): a
   * commissioner's expansion only in an active league, a root admin's grant in any.
   */
  whileLeagueStatusIn: readonly LeagueStatus[];
}

/**
 * `notAbove`: under the contest's lock, the contest already had this band or a higher one (two
 * commissioners expanding at once); nothing is written. `leagueGone`: the league's delete took
 * its row first and committed, so there is no contest left to expand. `leagueNotIn`: under the
 * league's lock, the league had left `whileLeagueStatusIn` (an inactivation that committed first).
 * Nothing is written for either.
 */
export type ContestExpansionWriteResult =
  | { status: 'expanded'; expandedTo: number }
  | { status: 'notAbove'; expandedTo: number }
  | { status: 'leagueGone' }
  | { status: 'leagueNotIn'; leagueStatus: LeagueStatus };

export interface ContestExpansionRepository {
  /**
   * What the contest's expansions came to, for its expansion page (#931): its highest band and what
   * was paid. For `ContestExpansionService` answering what a commissioner may buy next.
   * Returns: the highest band, null for none, and the sum paid; how many entries the contest holds is the contests owner's
   * (`ContestEntryRepository.countAllOfContest`).
   * Don't use for: several contests' bands (`findHighestBands`).
   */
  findState(contestId: string): Promise<ContestExpansionState>;
  /** Each listed contest's highest expansion band; a contest never expanded is absent. */
  findHighestBands(contestIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Takes the league's row lock, then the contest's, the one entries are counted under, then writes the payment
   * line and the expansion in one transaction when the band is above the contest's highest.
   */
  expand(write: ContestExpansionWrite): Promise<ContestExpansionWriteResult>;
}

/** One line of a league's payment history (#987), with the ids of what it was for and who paid. */
export interface LeaguePaymentLine {
  id: string;
  kind: LeaguePaymentKind;
  /** The contest it was for; null when that contest was deleted. */
  contestId: string | null;
  /** The user who bought or gave it; null when their account was deleted. */
  payerId: string | null;
  amountCents: number;
  description: string;
  /** A grant's reason (#1080); null for anything else, and for a grant written before #1080. */
  grantReason: string | null;
  paidAt: Date;
}

/** One payment a user made (#987), with the id of the league it was made in. */
export interface PayerPaymentLine {
  id: string;
  leagueId: string;
  amountCents: number;
  description: string;
  paidAt: Date;
}

export interface LeaguePaymentRepository {
  /**
   * The league's payment history, newest first, for `PaymentHistoryService`, which names each
   * line's contest and payer from their owners.
   * Returns: each line's own columns with a grant's reason.
   * Don't use for: what one user paid (`listForPayer`).
   */
  listForLeague(leagueId: string): Promise<LeaguePaymentLine[]>;
  /**
   * The user's payments of the listed kinds, in any league, newest first, for
   * `PaymentHistoryService`, which names each line's league from its owner.
   * Returns: each line's own columns.
   * Don't use for: a league's own history (`listForLeague`).
   */
  listForPayer(userId: string, kinds: readonly LeaguePaymentKind[]): Promise<PayerPaymentLine[]>;
}
