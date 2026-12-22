import type { MembershipRepositories, MembershipTransaction } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { LeagueMembershipCache } from '../core/league-membership-cache';
import { forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { PrismaLeagueMembershipRepository } from './prisma-league-membership-repository';
import { PrismaSquadMembershipRepository } from './prisma-squad-membership-repository';
import { PrismaSquadOwnerInvitationRepository } from './prisma-squad-owner-invitation-repository';
import { PrismaSquadRepository } from './prisma-squad-repository';
import type { RepositoryClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/**
 * Binds the membership repositories to one Prisma interactive transaction per `run`. The
 * request's remembered league and team memberships, and teams, are forgotten again once it has
 * committed (#1176, #1200, #1355): a read made during the transaction, outside it, saw the rows
 * before the write. The task's league membership cache (#1438) keeps nothing read while the
 * transaction runs, so a read of the rows before it committed is not kept; the league
 * memberships it writes are forgotten there as each is written.
 */
export class PrismaMembershipTransaction implements MembershipTransaction {
  constructor(
    private readonly prisma: RepositoryClient,
    private readonly cache: LeagueMembershipCache,
    private readonly locks: RowLocks,
  ) {}

  async run<T>(work: (repos: MembershipRepositories) => Promise<T>, jobsOf?: (result: T) => readonly BackgroundJobRequest[]): Promise<T> {
    const run = () => this.cache.writing(() => this.prisma.$transaction(async (tx) => {
      const result = await work({
        leagueMemberships: new PrismaLeagueMembershipRepository(tx, this.cache, this.locks),
        squads: new PrismaSquadRepository(tx, this.locks),
        squadMemberships: new PrismaSquadMembershipRepository(tx, this.locks),
        squadOwnerInvitations: new PrismaSquadOwnerInvitationRepository(tx),
      });
      // The jobs the outcome sets off, in its transaction (#3446).
      if (jobsOf) await insertBackgroundJobs(tx, jobsOf(result));
      return result;
    }));
    return forgettingReads([ReadMemoKey.leagueMembership, ReadMemoKey.squad, ReadMemoKey.squadMembership], run);
  }
}
