import type { LeagueJoinRepositories, LeagueJoinTransaction } from '@poolmaster/shared/db';
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import { insertBackgroundJobs } from './prisma-background-job-repository';
import type { LeagueMembershipCache } from '../core/league-membership-cache';
import { forgetReads, forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { PrismaLeagueInvitationRepository } from './prisma-league-invitation-repository';
import { PrismaLeagueMembershipRepository } from './prisma-league-membership-repository';
import { createLeagueRow } from './prisma-league-repository';
import { PrismaSquadMembershipRepository } from './prisma-squad-membership-repository';
import { PrismaSquadRepository } from './prisma-squad-repository';
import type { RepositoryClient } from '../core/repository-client';
import type { RowLocks } from './row-locks';

/**
 * Binds the league-join repositories to one Prisma interactive transaction per `run` (#2405). As
 * with `PrismaMembershipTransaction`, the request's remembered memberships and teams are
 * forgotten once it has committed, and the task's league membership cache keeps nothing read
 * while it runs. Remembered leagues are forgotten only when the run created one: accepting an
 * invitation writes no league row, so the league the request already read still holds.
 */
export class PrismaLeagueJoinTransaction implements LeagueJoinTransaction {
  constructor(
    private readonly prisma: RepositoryClient,
    private readonly cache: LeagueMembershipCache,
    private readonly locks: RowLocks,
  ) {}

  async run<T>(work: (repos: LeagueJoinRepositories) => Promise<T>, jobsOf?: (result: T) => readonly BackgroundJobRequest[]): Promise<T> {
    const created = { league: false };
    const run = () => this.cache.writing(() => this.prisma.$transaction(async (tx) => {
      const result = await work({
        leagues: {
          create: (league) => {
            created.league = true;
            return createLeagueRow(tx, league);
          },
        },
        leagueMemberships: new PrismaLeagueMembershipRepository(tx, this.cache, this.locks),
        squads: new PrismaSquadRepository(tx, this.locks),
        squadMemberships: new PrismaSquadMembershipRepository(tx, this.locks),
        leagueInvitations: new PrismaLeagueInvitationRepository(tx),
      });
      // The jobs the outcome sets off, in its transaction (#3446).
      if (jobsOf) await insertBackgroundJobs(tx, jobsOf(result));
      return result;
    }));
    try {
      return await forgettingReads([ReadMemoKey.leagueMembership, ReadMemoKey.squad, ReadMemoKey.squadMembership], run);
    } finally {
      if (created.league) forgetReads(ReadMemoKey.league);
    }
  }
}
