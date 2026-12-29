import type { LeagueMembershipRepository, UserRepository } from '@poolmaster/shared/db';
import type { LeagueMembershipDto } from '@poolmaster/shared/dto';
import { mapLeagueMembershipToDto } from '../../mappers/leagues-extra.mapper';

/**
 * The league member roster (#202 step 3.4).
 *
 * It composes the two ports the roster needs and returns the canonical membership edge with the
 * canonical `UserDto` embedded.
 *
 * `UserRepository.findActiveByLeague` is the scoped peer read access rules A4 and A6 require: the
 * league join IS the scope, so there is no way to call it unscoped.
 */
export class MemberDirectoryService {
  constructor(
    private readonly memberships: Pick<LeagueMembershipRepository, 'findByLeague'>,
    private readonly users: Pick<UserRepository, 'findActiveByLeague'>,
  ) {}

  /**
   * The league's active members with their user details, in the order they joined, for the Members
   * page.
   */
  async listMembers(leagueId: string): Promise<LeagueMembershipDto[]> {
    const [memberships, users] = await Promise.all([
      this.memberships.findByLeague(leagueId),
      this.users.findActiveByLeague(leagueId),
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));

    // Both reads are ACTIVE memberships only, and memberships come in join order.
    return memberships.flatMap((membership) => {
      const user = userById.get(membership.userId);
      // Both sides come from the same join, so a membership without a user cannot occur;
      // flatMap rather than map keeps that impossible case from needing a fabricated user.
      return user ? [mapLeagueMembershipToDto(membership, user)] : [];
    });
  }
}
