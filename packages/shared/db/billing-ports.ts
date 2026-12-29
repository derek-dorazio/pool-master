import type { ContestStatus, LeaguePaymentKind, LeagueStatus } from '../domain';

/** A contest's expansion and entry count (#987), read together. */
export interface ContestExpansionState {
  /**
   * The contest's highest expansion band, or null when it was never expanded. It is the contest's
   * entry cap only, never a price credit: a step up is credited `paidCents`.
   */
  expandedTo: number | null;
  /** Every entry the contest holds, drafts included: what its cap counts. */
  entryCount: number;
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
   * The contest's entry cap inputs for its expansion page (#931): its highest band, how many entries
   * it holds (drafts included) and what its expansions were paid. For `ContestExpansionService`
   * answering what a commissioner may buy next.
   * Don't use for: several contests' bands (`findHighestBands`), or counting entries for anything
   * but the cap (`ContestEntryRepository.countByContests`).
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

/** Who a league's payment history line names as its payer: enough to show their name. */
export interface PaymentPayer {
  id: string;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
}

/** One line of a league's payment history (#987), with its payer when they still exist. */
export interface LeaguePaymentRecord {
  id: string;
  kind: LeaguePaymentKind;
  /** The contest it was for, and where that contest stands; null when the contest was deleted. */
  contest: { id: string; status: ContestStatus } | null;
  payer: PaymentPayer | null;
  amountCents: number;
  description: string;
  /** A grant's reason (#1080); null for anything else, and for a grant written before #1080. */
  grantReason: string | null;
  paidAt: Date;
}

/** One payment a user made (#987), with the league it was made in. */
export interface PayerPaymentRecord {
  id: string;
  league: { id: string; name: string; leagueCode: string };
  amountCents: number;
  description: string;
  paidAt: Date;
}

export interface LeaguePaymentRepository {
  /** The league's payment history, newest first. */
  listForLeague(leagueId: string): Promise<LeaguePaymentRecord[]>;
  /** The user's payments of the listed kinds, in any league, newest first. */
  listForPayer(userId: string, kinds: readonly LeaguePaymentKind[]): Promise<PayerPaymentRecord[]>;
}
