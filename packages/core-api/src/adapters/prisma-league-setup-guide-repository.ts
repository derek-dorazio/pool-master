/**
 * Prisma adapter for the LeagueSetupGuideRepository port (#2705): the league's two setup guide
 * timestamps and the counts (members, contests, favorites, invitations) the guide's other steps are worked out from.
 */

import type { LeagueSetupFacts, LeagueSetupGuideRepository } from '@poolmaster/shared/db';
import { InviteType, LeagueMembershipStatus } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { updateLeaguesWhere } from './prisma-league-repository';

export class PrismaLeagueSetupGuideRepository implements LeagueSetupGuideRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  /** Two reads: the league with its member and contest counts, then its invitations counted by kind. */
  async readFacts(leagueId: string): Promise<LeagueSetupFacts | null> {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      select: {
        status: true,
        setupGuideReviewedAt: true,
        setupGuideDismissedAt: true,
        setupGuideChampionshipsChosenAt: true,
        _count: {
          select: {
            memberships: { where: { status: LeagueMembershipStatus.ACTIVE } },
            contests: true,
            favoriteSportLeagues: true,
          },
        },
      },
    });
    if (!league) return null;
    const invitations = await this.prisma.leagueInvitation.groupBy({
      by: ['inviteType'],
      where: { leagueId },
      _count: { _all: true },
    });
    const countOf = (type: InviteType) => invitations.find((group) => group.inviteType === type)?._count._all ?? 0;
    return {
      status: league.status,
      activeMemberCount: league._count.memberships,
      emailInvitationCount: countOf(InviteType.EMAIL),
      hasJoinLink: countOf(InviteType.LINK) > 0,
      hasContest: league._count.contests > 0,
      favoriteCount: league._count.favoriteSportLeagues,
      settingsReviewedAt: league.setupGuideReviewedAt,
      dismissedAt: league.setupGuideDismissedAt,
      championshipsChosenAt: league.setupGuideChampionshipsChosenAt,
    };
  }

  async markSettingsReviewed(leagueId: string, at: Date): Promise<void> {
    await updateLeaguesWhere(this.prisma, { id: leagueId, setupGuideReviewedAt: null }, { setupGuideReviewedAt: at });
  }

  async markDismissed(leagueId: string, at: Date): Promise<void> {
    await updateLeaguesWhere(this.prisma, { id: leagueId, setupGuideDismissedAt: null }, { setupGuideDismissedAt: at });
  }
}
