import type { Squad, SquadMembership, User } from '@poolmaster/shared/domain';
import type { SquadDto, SquadMembershipDto, SquadSummaryDto } from '@poolmaster/shared/dto';
import { toMemberUserDto } from './users.mapper';
import type { SquadDetails } from '../modules/squads/squad-details';
import { leagueRoleChanges } from '../modules/leagues/league-manager';

/**
 * #202 step 3.4 — takes the member rather than two loose name strings. The edge embeds the
 * member by id and name only (`MemberUserDto`), never another member's email or settings.
 */
export function toSquadMembershipDto(
  membership: SquadMembership,
  user: User,
): SquadMembershipDto {
  return {
    id: membership.id,
    squadId: membership.squadId,
    leagueId: membership.leagueId,
    userId: membership.userId,
    user: toMemberUserDto(user),
    status: membership.status,
    joinedAt: membership.joinedAt.toISOString(),
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
  };
}

/**
 * #202 step 3.4 — no viewer options bag. `teamRelationship` and `isRootAdmin` came off
 * `SquadDto` under access rule A8, and they were the only reason this took one.
 *
 * #1165 — takes the squad with its active owners, so the members and their count come from the same
 * rows. Whether one of them is a commissioner and why the team takes no changes are copied from the
 * details, which decide them.
 */
export function toSquadDetailsDto(squad: SquadDetails): SquadDto {
  return {
    id: squad.id,
    leagueId: squad.leagueId,
    name: squad.name,
    iconKey: squad.iconKey,
    status: squad.status,
    memberCount: squad.members.length,
    hasCommissioner: squad.hasCommissioner,
    changeRefusal: squad.changeRefusal,
    createdAt: squad.createdAt.toISOString(),
    updatedAt: squad.updatedAt.toISOString(),
    members: squad.members.map(({ membership, user, leagueRole, leagueMembershipStatus }) => ({
      ...toSquadMembershipDto(membership, user),
      leagueRole,
      ...leagueRoleChanges(leagueRole === null || leagueMembershipStatus === null ? null : { role: leagueRole, status: leagueMembershipStatus }),
    })),
  };
}

/** A squad as a list to pick from names it: its id and name, without its owners. */
export function toSquadSummary(squad: Squad): SquadSummaryDto {
  return { id: squad.id, name: squad.name };
}
