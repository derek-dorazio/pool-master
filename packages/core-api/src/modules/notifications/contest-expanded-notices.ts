/**
 * "Contest expanded" (#987, the #931 plan §8): when a contest's entry cap is raised, the
 * league's commissioners hear who did it and the new cap, except whoever expanded it. A root
 * admin's free grant names the product (`PRODUCT_NAME`) rather than the admin, and every commissioner hears of it.
 *
 * Account category, so always sent. Each expansion is told once: an expansion only ever raises a
 * contest's cap, so the contest and its new cap name it, and that is the outbox subject.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { LeagueMembershipRepository, LeagueRepository, UserRepository } from '@poolmaster/shared/db';
import { isActiveAccount, isActiveLeague, EmailSubjectKind, LeagueMembershipStatus, type Contest, type User, formatPersonName } from '@poolmaster/shared/domain';
import { emailRecipientOf, buildContestAdminUrl, type EmailService } from '../email';
import { activeCommissionersByLeague, type LeagueMemberDeps } from './league-members';
import { errorMessage } from '../../core/error-message';

/** One expansion, as the email tells it. */
export interface ContestExpansionNotice {
  contest: Contest;
  /** The contest's entry cap now. */
  entriesPerContest: number;
  /** Who expanded it; they are not told of their own expansion. */
  expandedById: string;
  /** True for a root admin's free grant, which names the product (`PRODUCT_NAME`) rather than the admin. */
  granted: boolean;
}

export interface ContestExpandedNoticeDeps extends LeagueMemberDeps {
  leagues: Pick<LeagueRepository, 'findById'>;
  memberships: LeagueMemberDeps['memberships'] & Pick<LeagueMembershipRepository, 'findByLeagueAndUser'>;
  users: LeagueMemberDeps['users'] & Pick<UserRepository, 'findById'>;
  email: Pick<EmailService, 'sendMany'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

export class ContestExpandedNotices {
  constructor(private readonly deps: ContestExpandedNoticeDeps) {}

  /** The expansion has already been written, so a failure is logged rather than thrown. */
  async tellExpanded(notice: ContestExpansionNotice): Promise<void> {
    const { contest, entriesPerContest, expandedById, granted } = notice;
    try {
      const league = await this.deps.leagues.findById(contest.leagueId);
      if (!league || !isActiveLeague(league)) return;
      const [commissionersByLeague, expander] = await Promise.all([
        activeCommissionersByLeague(this.deps, [league.id]),
        granted ? null : this.activeMember(league.id, expandedById),
      ]);
      // A root admin outside the league expanding as a commissioner would is named as the product too.
      const expandedBy = expander && formatPersonName(expander);
      const contestUrl = buildContestAdminUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
      const told = (commissionersByLeague.get(league.id) ?? []).filter((user) => user.id !== expandedById);
      await this.deps.email.sendMany('CONTEST_EXPANDED', told.map((user) => ({
        to: emailRecipientOf(user),
        about: { kind: EmailSubjectKind.CONTEST_ENTRIES_LIMIT, contestId: contest.id, entriesPerContest },
        league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
        data: {
          userName: formatPersonName(user),
          leagueName: league.name,
          contestName: contest.name,
          entriesPerContest,
          expandedBy,
          contestUrl,
        },
      })));
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.contestExpanded.failed',
        data: { leagueId: contest.leagueId, contestId: contest.id, entriesPerContest, error: errorMessage(error) },
      }, 'Failed to queue the contest expanded email');
    }
  }

  /** The person as an active member of the league with an active account; null when they are not one. */
  private async activeMember(leagueId: string, userId: string): Promise<User | null> {
    const [membership, user] = await Promise.all([
      this.deps.memberships.findByLeagueAndUser(leagueId, userId),
      this.deps.users.findById(userId),
    ]);
    return membership?.status === LeagueMembershipStatus.ACTIVE && user && isActiveAccount(user) ? user : null;
  }
}
