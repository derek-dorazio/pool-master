import type {
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import type { FastifyBaseLogger } from 'fastify';
import { isActiveSquadMembership, SquadStatus, type SquadMembership } from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';

/**
 * What ending a seat does to a team its last owner leaves: INACTIVATE_TEAM, or KEEP_TEAM when the
 * team is being handed on to a new owner and stays active with none until they accept.
 */
export type WhenLastOwnerLeaves = 'INACTIVATE_TEAM' | 'KEEP_TEAM';

interface EndSeatInput {
  leagueId: string;
  userId: string;
  squadRepo: Pick<SquadRepository, 'inactivateIfOwnerless'>;
  squadMembershipRepo: Pick<SquadMembershipRepository, 'findByLeagueAndUser' | 'inactivate'>;
  whenLastOwnerLeaves: WhenLastOwnerLeaves;
  logger?: FastifyBaseLogger;
}

/**
 * Ends a league member's ownership of their team, and inactivates the team when no owner is left
 * on it, unless told to keep it. One of the two functions that write a seat (#3024): the seat
 * first, under the team's row lock, then the team's move, which reads the team's seats behind the
 * same lock, so a seat begun at the same moment is either counted or waits and finds the team
 * inactive. Returns the id of the team it inactivated, or null. A caller that leaves that team
 * inactive closes its pending invitations with `revokePendingOwnerInvitations`.
 */
export async function endSeat(input: EndSeatInput): Promise<string | null> {
  input.logger?.debug({
    action: 'squadMembership.deactivateForLeagueMember.enter',
    data: { leagueId: input.leagueId, userId: input.userId },
  }, 'Deactivating squad membership for league member');
  const membership = await input.squadMembershipRepo.findByLeagueAndUser(input.leagueId, input.userId);
  if (!isActiveSquadMembership(membership)) {
    input.logger?.warn({
      action: 'squadMembership.deactivateForLeagueMember.skipped',
      data: {
        leagueId: input.leagueId,
        userId: input.userId,
        reason: membership ? `status:${membership.status}` : 'membership_missing',
      },
    }, 'Skipped squad membership deactivation');
    return null;
  }

  // Only while still ACTIVE: of two removals of one owner at once, the second ends nothing.
  if (!(await input.squadMembershipRepo.inactivate(membership)).seat) {
    input.logger?.warn({
      action: 'squadMembership.deactivateForLeagueMember.skipped',
      data: { leagueId: input.leagueId, userId: input.userId, reason: 'inactivated_meanwhile' },
    }, 'Skipped squad membership deactivation');
    return null;
  }

  if (input.whenLastOwnerLeaves === 'INACTIVATE_TEAM' && await input.squadRepo.inactivateIfOwnerless(membership.squadId)) {
    input.logger?.info({
      action: 'squadMembership.deactivateForLeagueMember.squadInactivated',
      data: { leagueId: input.leagueId, userId: input.userId, squadId: membership.squadId },
    }, 'Inactivated squad after final owner left');
    return membership.squadId;
  }
  input.logger?.info({
    action: 'squadMembership.deactivateForLeagueMember.success',
    data: { leagueId: input.leagueId, userId: input.userId, squadId: membership.squadId },
  }, 'Deactivated squad membership for league member');
  return null;
}

/**
 * What seating an owner does with a team that is inactive behind its row lock: ACTIVATE it (an
 * owner coming back brings it back), or REFUSE with SQUAD_INACTIVE, writing nothing (an invitation
 * onto a team a commissioner has ended).
 */
type IfTeamInactive = 'ACTIVATE' | 'REFUSE';

interface SeatOwnerInput {
  leagueId: string;
  squadId: string;
  userId: string;
  now: Date;
  /** The user's one seat in the league, if they have one: an INACTIVE one is moved, not duplicated. */
  existingSeat: SquadMembership | null;
  ifTeamInactive: IfTeamInactive;
  squadRepo: Pick<SquadRepository, 'activate'>;
  squadMembershipRepo: Pick<SquadMembershipRepository, 'create' | 'reactivate' | 'reseat'>;
}

/**
 * Seats `userId` on the team: a new seat, their INACTIVE seat on it again, or their INACTIVE seat
 * on another team of the league moved onto it. The other of the two functions that write a seat
 * (#3024): the seat writer takes the team's row lock and answers the team's status as the lock read
 * it, and only an INACTIVE team is moved or refused here, so an ordinary seat adds one statement.
 *
 * Answers the seat, or null when a guarded move lost (another request seated or ended it first).
 */
export async function seatOwner(input: SeatOwnerInput): Promise<SquadMembership | null> {
  const { existingSeat } = input;
  const written = !existingSeat
    ? await input.squadMembershipRepo.create({ squadId: input.squadId, leagueId: input.leagueId, userId: input.userId, joinedAt: input.now })
    : existingSeat.squadId === input.squadId
      ? await input.squadMembershipRepo.reactivate(existingSeat, input.now)
      : await input.squadMembershipRepo.reseat(existingSeat, input.squadId, input.now);
  // Only a seat actually written brings its team back: a guarded move that lost seated nobody.
  if (written.seat !== null && written.squadStatus === SquadStatus.INACTIVE) {
    // Thrown inside the unit of work, so the seat just written rolls back with it.
    if (input.ifTeamInactive === 'REFUSE') throw new SquadInactiveError();
    await input.squadRepo.activate(input.squadId);
  }
  return written.seat;
}

/** An owner cannot be seated on a team that is inactive. */
class SquadInactiveError extends Error {
  readonly code: ApiErrorCode = 'SQUAD_INACTIVE';
  readonly statusCode = 400;

  constructor() {
    super('This team is inactive, so no owner can be added to it.');
    this.name = 'SquadInactiveError';
  }
}

/**
 * Revokes a team's pending co-owner invitations. An inactive team's invitations can no longer be
 * accepted, and a pending one still blocks its address from an invitation to any other team in the
 * league, so every path that leaves a team inactive closes them (#529).
 */
export async function revokePendingOwnerInvitations(input: {
  leagueId: string;
  squadId: string;
  ownerInvitationRepo: Pick<SquadOwnerInvitationRepository, 'revokePendingBySquad'>;
  logger?: FastifyBaseLogger;
}): Promise<void> {
  const revoked = await input.ownerInvitationRepo.revokePendingBySquad(input.squadId);
  input.logger?.info({
    action: 'squadOwnerInvitation.revokePendingForSquad.success',
    data: { leagueId: input.leagueId, squadId: input.squadId, revoked },
  }, 'Revoked pending co-owner invitations for an inactive squad');
}
