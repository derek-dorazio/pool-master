/**
 * Prisma adapter for the LeagueSetupGuideRepository port (#2705): the league's two setup guide
 * timestamps and whether the rows (members, favorites, invitations) its other steps ask about exist.
 */

import type { LeagueSetupFacts, LeagueSetupGuideRepository } from '@poolmaster/shared/db';
import { InviteType, LeagueMembershipStatus } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import { updateLeaguesWhere } from './prisma-league-repository';

export class PrismaLeagueSetupGuideRepository implements LeagueSetupGuideRepository {
  constructor(private readonly prisma: ClientFor<'leagues'>) {}

  /**
   * Two reads: the league with enough rows to know a member joined and a favorite exists
   * (two and one, never all), then which kinds of invitation it has.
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
        favoriteSportLeagues: { where: { sportLeague: { isActive: true } }, select: { sportLeagueId: true }, take: 1 },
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
