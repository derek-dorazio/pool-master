import type { PrismaClient } from '@prisma/client';
import type { LeagueJoinRepositories, LeagueJoinTransaction } from '@poolmaster/shared/db';
import type { LeagueMembershipCache } from '../core/league-membership-cache';
import { leagueMembershipCache } from '../core/wiring';
import { forgetReads, forgettingReads, ReadMemoKey } from '../core/request-read-memo';
import { PrismaLeagueInvitationRepository } from './prisma-league-invitation-repository';
import { PrismaLeagueMembershipRepository } from './prisma-league-membership-repository';
import { createLeagueRow } from './prisma-league-repository';
import { PrismaSquadMembershipRepository } from './prisma-squad-membership-repository';
import { PrismaSquadRepository } from './prisma-squad-repository';

/**
 * Binds the league-join repositories to one Prisma interactive transaction per `run` (#2405). As
 * with `PrismaMembershipTransaction`, the request's remembered memberships and teams are
 * forgotten once it has committed, and the task's league membership cache keeps nothing read
 * while it runs. Remembered leagues are forgotten only when the run created one: accepting an
 * invitation writes no league row, so the league the request already read still holds.
 */
export class PrismaLeagueJoinTransaction implements LeagueJoinTransaction {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly cache: LeagueMembershipCache = leagueMembershipCache,
  ) {}

  async run<T>(work: (repos: LeagueJoinRepositories) => Promise<T>): Promise<T> {
    const created = { league: false };
    const run = () => this.cache.writing(() => this.prisma.$transaction(async (tx) => work({
      leagues: {
        create: (league) => {
          created.league = true;
          return createLeagueRow(tx, league);
        },
      },
      leagueMemberships: new PrismaLeagueMembershipRepository(tx, this.cache),
      squads: new PrismaSquadRepository(tx),
      squadMemberships: new PrismaSquadMembershipRepository(tx),
      leagueInvitations: new PrismaLeagueInvitationRepository(tx),
    })));
    try {
      return await forgettingReads([ReadMemoKey.leagueMembership, ReadMemoKey.squad, ReadMemoKey.squadMembership], run);
    } finally {
      if (created.league) forgetReads(ReadMemoKey.league);
    }
  }
}
