/**
 * Prisma adapter for the LeagueSetupGuideRepository port (#2705): the league's two setup guide
 * timestamps and whether the rows (members, contests, favorites, invitations) its other steps ask about exist.
 */

import type { LeagueSetupFacts, LeagueSetupGuideRepository } from '@poolmaster/shared/db';
import { InviteType, LeagueMembershipStatus } from '@poolmaster/shared/domain';
import type { RepositoryClient } from '../core/repository-client';
import { updateLeaguesWhere } from './prisma-league-repository';

export class PrismaLeagueSetupGuideRepository implements LeagueSetupGuideRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  /**
   * Two reads: the league with enough rows to know a member joined, a contest and a favorite exist
   * (two, one and one, never all), then which kinds of invitation it has.
   */
  async readFacts(leagueId: string): Promise<LeagueSetupFacts | null> {
    const league = await this.prisma.league.findUnique({
      relationLoadStrategy: 'join',
      where: { id: leagueId },
      select: {
        status: true,
        setupGuideReviewedAt: true,
        setupGuideDismissedAt: true,
        setupGuideChampionshipsChosenAt: true,
        memberships: { where: { status: LeagueMembershipStatus.ACTIVE }, select: { id: true }, take: 2 },
        contests: { select: { id: true }, take: 1 },
        favoriteSportLeagues: { select: { sportLeagueId: true }, take: 1 },
      },
    });
    if (!league) return null;
    const kinds = await this.prisma.leagueInvitation.groupBy({ by: ['inviteType'], where: { leagueId } });
    const hasInvitation = (type: InviteType) => kinds.some((kind) => kind.inviteType === type);
    return {
      status: league.status,
      hasMemberBeyondFirst: league.memberships.length > 1,
      hasEmailInvitation: hasInvitation(InviteType.EMAIL),
      hasJoinLink: hasInvitation(InviteType.LINK),
      hasContest: league.contests.length > 0,
      hasFavorite: league.favoriteSportLeagues.length > 0,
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
