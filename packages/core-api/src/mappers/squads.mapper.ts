import { isActiveMembership, LeagueRole, type Squad, type SquadMembership, type User } from '@poolmaster/shared/domain';
import type { SquadDto, SquadMembershipDto, SquadSummaryDto } from '@poolmaster/shared/dto';
import { toMemberUserDto } from './users.mapper';
import { squadChangeRefusal } from '../modules/squads/squad-change-refusal';
import type { SquadDetails, SquadMemberDetails } from '../modules/squads/squad-details';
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
 * #1165 — takes the squad with its active owners, so the members, their count and whether one of
 * them is a commissioner (#4390) come from the same rows.
 */
export function toSquadDetailsDto(squad: SquadDetails): SquadDto {
  return {
    id: squad.id,
    leagueId: squad.leagueId,
    name: squad.name,
    iconKey: squad.iconKey,
    status: squad.status,
    memberCount: squad.members.length,
    hasCommissioner: squad.members.some(isCommissioner),
    changeRefusal: squadChangeRefusal(squad),
    createdAt: squad.createdAt.toISOString(),
    updatedAt: squad.updatedAt.toISOString(),
    members: squad.members.map(({ membership, user, leagueRole, leagueMembershipStatus }) => ({
      ...toSquadMembershipDto(membership, user),
      leagueRole,
      ...leagueRoleChanges(leagueRole === null || leagueMembershipStatus === null ? null : { role: leagueRole, status: leagueMembershipStatus }),
    })),
  };
}

/** Whether an owner is an active commissioner of the squad's league. */
function isCommissioner({ leagueRole, leagueMembershipStatus }: SquadMemberDetails): boolean {
  return leagueRole === LeagueRole.COMMISSIONER && leagueMembershipStatus !== null && isActiveMembership({ status: leagueMembershipStatus });
}

/** A squad as a list to pick from names it: its id and name, without its owners. */
export function toSquadSummary(squad: Squad): SquadSummaryDto {
  return { id: squad.id, name: squad.name };
}
