import type { EmailMessageState } from '@poolmaster/shared/db';
import type { LeagueInvitation, LeagueMembership, User } from '@poolmaster/shared/domain';
import { InvitationState, InviteType, invitationStateOf } from '@poolmaster/shared/domain';
import type { LeagueInvitationDto, LeagueMembershipDto, ListLeagueInvitationsResponse } from '@poolmaster/shared/dto';
import { toMemberUserDto } from './users.mapper';

/**
 * The User↔League edge → DTO.
 *
 * #202 step 3.4 — takes the member, because the edge embeds them. It embeds them by id and name
 * only (`MemberUserDto`): a member list never carries another member's email or settings.
 *
 * The return type is declared. It was inferred, which meant the shape was held together only
 * by the serializer dropping unknown fields: `LeagueMembershipDto` was a registered component
 * with nothing type-checked against it, so a field added to the schema or dropped from here
 * compiled either way.
 */
export function mapLeagueMembershipToDto(
  membership: LeagueMembership,
  user: User,
): LeagueMembershipDto {
  return {
    id: membership.id,
    leagueId: membership.leagueId,
    userId: membership.userId,
    role: membership.role,
    status: membership.status,
    joinedAt: membership.joinedAt.toISOString(),
    createdAt: membership.createdAt.toISOString(),
    updatedAt: membership.updatedAt.toISOString(),
    user: toMemberUserDto(user),
  };
}

/**
 * A league invitation → DTO, with where its latest invite email stands (null for a join link).
 * Email and join-link invitations share the one shape.
 */
export function mapLeagueInvitationToDto(
  invitation: LeagueInvitation,
  emailState: EmailMessageState | null,
  now: Date,
): LeagueInvitationDto {
  return {
    id: invitation.id,
    leagueId: invitation.leagueId,
    email: invitation.email ?? null,
    inviteCode: invitation.inviteCode,
    inviteType: invitation.inviteType,
    // Where it stands as it is read, expiry included (#2411): the web app shows this, never the clock.
    status: invitationStateOf(invitation, now),
    maxUses: invitation.maxUses,
    currentUses: invitation.currentUses,
    invitedBy: invitation.invitedBy,
    expiresAt: invitation.expiresAt?.toISOString() ?? null,
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    acceptedBy: invitation.acceptedBy ?? null,
    emailStatus: emailState?.status ?? null,
    emailSkipReason: emailState?.skipReason ?? null,
    createdAt: invitation.createdAt.toISOString(),
    updatedAt: invitation.updatedAt.toISOString(),
  };
}

/**
 * A league's outstanding invitations → the list response, newest first as read, with the join
 * link the Invite people card shows (#3140): the newest join link still usable. Older ones keep
 * working until they are cancelled, and are listed with the rest.
 */
export function mapLeagueInvitationListToDto(
  outstanding: readonly { invitation: LeagueInvitation; emailState: EmailMessageState | null }[],
  now: Date,
): ListLeagueInvitationsResponse {
  const invitations = outstanding.map(({ invitation, emailState }) => mapLeagueInvitationToDto(invitation, emailState, now));
  const joinLink = invitations.find((invitation) => invitation.inviteType === InviteType.LINK && invitation.status === InvitationState.PENDING);
  return { invitations, joinLinkId: joinLink?.id ?? null };
}
