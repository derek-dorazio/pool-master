import type { FastifyBaseLogger } from 'fastify';
import type {
  LeagueMembershipRepository,
  SquadMembershipRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { endSeat, type WhenLastOwnerLeaves } from '../squads/owner-membership';
import type { ApiErrorCode } from '@poolmaster/contract';

interface InactivateLeagueMemberUnitInput {
  leagueId: string;
  userId: string;
  membershipRepo: LeagueMembershipRepository;
  squadRepo?: SquadRepository;
  squadMembershipRepo?: SquadMembershipRepository;
  /** KEEP_TEAM when the member's seat is being handed on: their team stays active with no owner. */
  whenLastOwnerLeaves: WhenLastOwnerLeaves;
  logger?: FastifyBaseLogger;
}

/**
 * Ends a user's membership of a league, and their squad membership within it.
 *
 * **It does not touch the user's account (#218).** This used to check whether the league being
 * left was the user's last one and, if so, set the account inactive and revoke every refresh
 * token they held. That let a *relationship* ending mutate the *object's* lifecycle, which is the
 * category error this epic exists to undo — and it made the intended recovery path impossible:
 * `login` refuses an inactive account, accepting an invitation requires a session, and only a
 * root admin can re-enable, so a member removed from their only league was locked out and could
 * not be re-invited.
 *
 * Account state belongs to the user (self-service disable) and to a root admin. A commissioner
 * manages league and squad membership and has no business deciding whether someone can sign in.
 * A user with no leagues signs in fine and lands on the welcome page's empty state.
 *
 * Returns the team it inactivated because the user was its last owner, if any; that team's pending
 * invitations are the caller's to revoke, since a hand-over to a new owner keeps the team.
 */
export async function inactivateLeagueMemberUnit(
  input: InactivateLeagueMemberUnitInput,
): Promise<{ inactivatedSquadId: string | null }> {
  input.logger?.debug({
    action: 'leagueMemberLifecycle.inactivate.enter',
    data: { leagueId: input.leagueId, userId: input.userId },
  }, 'Inactivating league member unit');
  const membership = await input.membershipRepo.findByLeagueAndUser(input.leagueId, input.userId);
  if (!membership || membership.status !== LeagueMembershipStatus.ACTIVE) {
    input.logger?.warn({
      action: 'leagueMemberLifecycle.inactivate.skipped',
      data: {
        leagueId: input.leagueId,
        userId: input.userId,
        reason: membership ? `status:${membership.status}` : 'membership_missing',
      },
    }, 'Skipped league member inactivation');
    return { inactivatedSquadId: null };
  }

  // Only while still ACTIVE: of two removals of one member at once, the second ends nothing.
  if (!(await input.membershipRepo.inactivate(membership.id))) {
    input.logger?.warn({
      action: 'leagueMemberLifecycle.inactivate.skipped',
      data: { leagueId: input.leagueId, userId: input.userId, reason: 'inactivated_meanwhile' },
    }, 'Skipped league member inactivation');
    return { inactivatedSquadId: null };
  }

  let inactivatedSquadId: string | null = null;
  if (input.squadRepo && input.squadMembershipRepo) {
    inactivatedSquadId = await endSeat({
      leagueId: input.leagueId,
      userId: input.userId,
      squadRepo: input.squadRepo,
      squadMembershipRepo: input.squadMembershipRepo,
      whenLastOwnerLeaves: input.whenLastOwnerLeaves,
      logger: input.logger,
    });
  }

  input.logger?.info({
    action: 'leagueMemberLifecycle.inactivate.success',
    data: { leagueId: input.leagueId, userId: input.userId },
  }, 'Ended league and squad membership');
  return { inactivatedSquadId };
}

/**
 * Refuses a write that would leave a league with no active commissioner (#218): `leavingUserIds`
 * are the members the write demotes or removes, and it is refused when they include an active
 * commissioner and no other active commissioner stays.
 *
 * The one home of the rule (#2409). It runs inside the write's own transaction, through that
 * transaction's membership repository: it takes the league's row lock before it reads the
 * commissioners, so two commissioners demoting each other at the same moment take turns and the
 * second is refused, instead of both passing and leaving the league with none. Role changes,
 * member removal (leaving included), team inactivation, co-owner removal and owner replacement
 * all call it.
 */
export async function requireCommissionerLeft(input: {
  leagueId: string;
  leavingUserIds: readonly string[];
  /** The write's transaction's repository. */
  leagueMemberships: Pick<LeagueMembershipRepository, 'lockLeague' | 'findByLeague'>;
  logger?: FastifyBaseLogger;
}): Promise<void> {
  await input.leagueMemberships.lockLeague(input.leagueId);
  const leaving = new Set(input.leavingUserIds);
  // findByLeague answers ACTIVE memberships only, read fresh through the transaction.
  const commissioners = (await input.leagueMemberships.findByLeague(input.leagueId))
    .filter((membership) => membership.role === LeagueRole.COMMISSIONER);
  if (!commissioners.some((membership) => leaving.has(membership.userId))) return;
  if (commissioners.some((membership) => !leaving.has(membership.userId))) return;
  input.logger?.warn({
    action: 'leagueMemberLifecycle.ensureCommissioner.missingReplacement',
    data: { leagueId: input.leagueId, leavingUserIds: [...leaving] },
  }, 'Rejected operation because it would remove the last active commissioner');
  throw new LastCommissionerError();
}

/** Thrown when an operation would leave a league with no active commissioner. */
class LastCommissionerError extends Error {
  readonly code: ApiErrorCode = 'LEAGUE_LAST_COMMISSIONER_REQUIRED';
  readonly statusCode = 400;

  constructor() {
    super('Appoint another active commissioner before removing or demoting the last commissioner.');
    this.name = 'LastCommissionerError';
  }
}
