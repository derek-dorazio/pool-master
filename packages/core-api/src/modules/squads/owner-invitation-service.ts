/**
 * Squad owner invitations: an owner invites a co-owner or a replacement owner, and the invitee
 * accepts.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type {
  LeagueMembershipRepository,
  LeagueRepository,
  MembershipRepositories,
  MembershipTransaction,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  LeagueMembership,
  Squad,
  SquadOwnerInvitation,
  SquadOwnerInvitationStatus,
  User,
} from '@poolmaster/shared/domain';
import {
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  SquadOwnerInvitationStatus as SharedSquadOwnerInvitationStatus,
} from '@poolmaster/shared/domain';
import type {
  TeamOwnerInvitationDto,
  TeamOwnerInvitationPreviewResponse,
  ApiErrorCode,
} from '@poolmaster/shared/dto';
import {
  inactivateLeagueMemberUnit,
  LastCommissionerError,
  requireAnotherActiveCommissioner,
} from '../leagues/member-lifecycle';
import {
  emailRecipientOf,
  buildLeagueHomeUrl,
  buildSquadOwnerInviteUrl,
  formatUserName,
  type EmailService,
} from '../email';
import type { MemberJoinedNotices } from '../notifications/member-joined-notices';
import { errorMessage } from '../../core/error-message';

const DEFAULT_OWNER_INVITE_EXPIRY_DAYS = 7;

interface InviteOwnerInput {
  leagueId: string;
  squadId: string;
  actorUserId: string;
  actorIsRootAdmin?: boolean;
  email: string;
}

interface ReplaceOwnerInput extends InviteOwnerInput {
  targetUserId: string;
}

export interface SquadOwnerInvitationServiceDeps extends MembershipRepositories {
  users: UserRepository;
  leagues: Pick<LeagueRepository, 'findById'>;
  membershipTransaction: MembershipTransaction;
  /** Sends the co-owner invitation (#845 B4) and "you were added as a co-owner" (B5). */
  email: Pick<EmailService, 'send'>;
  /** Tells the league's commissioners someone joined the league as a co-owner. */
  memberJoined: Pick<MemberJoinedNotices, 'tellJoined'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/**
 * Owns squad owner invitations: inviting a co-owner, replacing an owner, revoking, previewing and
 * accepting.
 */
export class SquadOwnerInvitationService {
  private readonly invitationRepo: SquadOwnerInvitationRepository;
  private readonly membershipRepo: LeagueMembershipRepository;
  private readonly squadRepo: SquadRepository;
  private readonly squadMembershipRepo: SquadMembershipRepository;
  private readonly users: UserRepository;
  private readonly leagues: Pick<LeagueRepository, 'findById'>;
  private readonly membershipTransaction: MembershipTransaction;
  private readonly email: Pick<EmailService, 'send'>;
  private readonly memberJoined: Pick<MemberJoinedNotices, 'tellJoined'>;
  private readonly appBaseUrl: string;
  private readonly logger?: FastifyBaseLogger;

  constructor(deps: SquadOwnerInvitationServiceDeps) {
    this.invitationRepo = deps.squadOwnerInvitations;
    this.membershipRepo = deps.leagueMemberships;
    this.squadRepo = deps.squads;
    this.squadMembershipRepo = deps.squadMemberships;
    this.users = deps.users;
    this.leagues = deps.leagues;
    this.membershipTransaction = deps.membershipTransaction;
    this.email = deps.email;
    this.memberJoined = deps.memberJoined;
    this.appBaseUrl = deps.appBaseUrl;
    this.logger = deps.logger;
  }

  async listInvitationsForViewer(
    leagueId: string,
    actorUserId: string,
    actorIsRootAdmin: boolean,
  ): Promise<TeamOwnerInvitationDto[]> {
    const { isCommissioner, isRootAdmin, actorSquadMembership } = await this.requireActorContext(
      leagueId,
      actorUserId,
      actorIsRootAdmin,
    );
    const invitations = await this.invitationRepo.findByLeague(leagueId);
    const visibleInvitations = isRootAdmin || isCommissioner
      ? invitations
      : invitations.filter((invitation) => invitation.squadId === actorSquadMembership?.squadId);
    return this.mapInvitationDtos(leagueId, visibleInvitations);
  }

  async inviteOwner(input: InviteOwnerInput): Promise<TeamOwnerInvitationDto> {
    const normalizedEmail = normalizeEmail(input.email);
    await this.requireActorCanManageSquad(
      input.leagueId,
      input.squadId,
      input.actorUserId,
      input.actorIsRootAdmin ?? false,
    );
    await this.requireActiveLeague(input.leagueId);
    const squad = await this.requireActiveSquad(input.leagueId, input.squadId);

    const duplicate = await this.invitationRepo.findPendingByLeagueAndEmail(
      input.leagueId,
      normalizedEmail,
    );
    if (duplicate) {
      throw new SquadOwnerInvitationOperationError(
        'A pending co-owner invitation already exists for this email in the league',
        'SQUAD_OWNER_INVITATION_DUPLICATE',
      );
    }

    const existingUser = await this.findUserByEmail(normalizedEmail);
    await this.rejectIfCurrentLeagueMember(input.leagueId, existingUser?.id);

    // One transaction, so a failure part way never leaves an existing account back in the league
    // with no team, or seated on the team while the invitation is still pending.
    const { invitation, joined } = await this.membershipTransaction.run(async (repos) => {
      const created = await repos.squadOwnerInvitations.create({
        leagueId: input.leagueId,
        squadId: input.squadId,
        email: normalizedEmail,
        inviteCode: generateInviteCode(),
        status: SharedSquadOwnerInvitationStatus.PENDING,
        invitedBy: input.actorUserId,
        expiresAt: buildDefaultExpiry(),
      });

      if (!existingUser) {
        return { invitation: created, joined: null };
      }
      const joined = await this.provisionOwnerOnSquad(repos, input.leagueId, input.squadId, existingUser.id);
      return {
        invitation: await repos.squadOwnerInvitations.update(created.id, {
          status: SharedSquadOwnerInvitationStatus.ACCEPTED,
          acceptedAt: new Date(),
          acceptedBy: existingUser.id,
        }),
        joined,
      };
    });

    await this.emailInvitee(invitation, squad, input.actorUserId, existingUser);
    if (joined) await this.memberJoined.tellJoined(joined);
    // The team as read above: the reply shows its name and icon, which nothing here changes.
    return toInvitationDto(invitation, squad);
  }

  async replaceOwner(input: ReplaceOwnerInput): Promise<TeamOwnerInvitationDto> {
    const normalizedEmail = normalizeEmail(input.email);
    const context = await this.requireActorCanManageSquad(
      input.leagueId,
      input.squadId,
      input.actorUserId,
      input.actorIsRootAdmin ?? false,
    );
    await this.requireActiveLeague(input.leagueId);
    const squad = await this.requireActiveSquad(input.leagueId, input.squadId);

    if (input.actorUserId === input.targetUserId) {
      throw new SquadOwnerInvitationOperationError(
        'You cannot replace yourself as an owner',
        'SQUAD_OWNER_REPLACE_SELF_FORBIDDEN',
      );
    }

    const targetMembership = await this.squadMembershipRepo.findBySquadAndUser(
      input.squadId,
      input.targetUserId,
    );
    if (!targetMembership || targetMembership.status !== SquadMembershipStatus.ACTIVE) {
      throw new SquadOwnerInvitationNotFoundError(
        `Active owner not found for user ${input.targetUserId}`,
      );
    }

    // A commissioner or root admin may hand a team's only owner seat to someone new, so an
    // abandoned team can change hands. An owner replaces a co-owner, which needs two.
    const actorRunsLeague = context.isRootAdmin || context.isCommissioner;
    const activeOwners = await this.squadMembershipRepo.findBySquad(input.squadId);
    if (activeOwners.length < 2 && !actorRunsLeague) {
      throw new SquadOwnerInvitationOperationError(
        'Replacing an owner needs at least two active owners',
        'SQUAD_OWNER_REPLACE_REQUIRES_MULTIPLE_OWNERS',
      );
    }

    if (!context.isRootAdmin && !context.isCommissioner && context.actorSquadMembership?.userId !== input.actorUserId) {
      throw new SquadOwnerInvitationOperationError(
        'Only an active co-owner can replace another owner',
        'SQUAD_OWNER_REPLACE_FORBIDDEN',
      );
    }

    const duplicate = await this.invitationRepo.findPendingByLeagueAndEmail(
      input.leagueId,
      normalizedEmail,
    );
    if (duplicate) {
      throw new SquadOwnerInvitationOperationError(
        'A pending co-owner invitation already exists for this email in the league',
        'SQUAD_OWNER_INVITATION_DUPLICATE',
      );
    }

    const existingUser = await this.findUserByEmail(normalizedEmail);
    await this.rejectIfCurrentLeagueMember(input.leagueId, existingUser?.id);
    await this.requireAnotherActiveCommissioner(input.leagueId, input.targetUserId);

    // One transaction, so a failure part way never leaves the outgoing owner removed with no
    // invitation for their replacement, or the team inactive while it is being handed on.
    const { invitation, joined } = await this.membershipTransaction.run(async (repos) => {
      const created = await repos.squadOwnerInvitations.create({
        leagueId: input.leagueId,
        squadId: input.squadId,
        email: normalizedEmail,
        inviteCode: generateInviteCode(),
        status: SharedSquadOwnerInvitationStatus.PENDING,
        invitedBy: input.actorUserId,
        expiresAt: buildDefaultExpiry(),
        replacementForUserId: input.targetUserId,
      });

      // A user belongs to a league only while they own a team in it, so losing their seat ends
      // their league membership too — the same unit `SquadService.removeOwner` uses.
      await inactivateLeagueMemberUnit({
        leagueId: input.leagueId,
        userId: input.targetUserId,
        membershipRepo: repos.leagueMemberships,
        squadRepo: repos.squads,
        squadMembershipRepo: repos.squadMemberships,
      });
      // Replacing a sole owner leaves the team ownerless until the replacement accepts, and the
      // unit above inactivates an ownerless team. It is being handed on, not closed, so it stays
      // active and keeps its entries and its pending invitations, this one included.
      if (activeOwners.length < 2) {
        await repos.squads.update(input.squadId, { isActive: true });
      }

      if (!existingUser) {
        return { invitation: created, joined: null };
      }
      const joined = await this.provisionOwnerOnSquad(repos, input.leagueId, input.squadId, existingUser.id);
      return {
        invitation: await repos.squadOwnerInvitations.update(created.id, {
          status: SharedSquadOwnerInvitationStatus.ACCEPTED,
          acceptedAt: new Date(),
          acceptedBy: existingUser.id,
        }),
        joined,
      };
    });

    await this.emailInvitee(invitation, squad, input.actorUserId, existingUser);
    if (joined) await this.memberJoined.tellJoined(joined);
    // The team as read above: the reply shows its name and icon, which nothing here changes.
    return toInvitationDto(invitation, squad);
  }

  /**
   * Tells the invitee, once the invitation is committed: an address with no account gets the
   * invitation to accept (B4), and an account seated on the squad straight away is told it was
   * added (B5). The invitation stands if the email can't be queued, and the invite link on the
   * squad's owners panel still works, so a failure is logged rather than thrown.
   */
  private async emailInvitee(
    invitation: SquadOwnerInvitation,
    squad: Squad,
    actorUserId: string,
    addedUser: User | null,
  ): Promise<void> {
    try {
      const [league, inviter, owners] = await Promise.all([
        this.leagues.findById(invitation.leagueId),
        this.users.findById(actorUserId),
        this.squadMembershipRepo.findBySquad(squad.id),
      ]);
      if (!league || !inviter) {
        throw new Error(league ? `Inviter not found: ${actorUserId}` : `League not found: ${invitation.leagueId}`);
      }
      const emailLeague = { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan };
      const inviterName = formatUserName(inviter);
      // Replacing a squad's sole owner leaves the invitee as its only owner, not a co-owner.
      const soleOwner = owners.every((owner) => owner.userId === addedUser?.id);
      if (addedUser) {
        await this.email.send('SQUAD_OWNER_ADDED', {
          to: emailRecipientOf(addedUser),
          about: invitation.id,
          league: emailLeague,
          data: {
            userName: formatUserName(addedUser),
            inviterName,
            squadName: squad.name,
            leagueName: league.name,
            leagueCode: league.leagueCode,
            leagueHomeUrl: buildLeagueHomeUrl(this.appBaseUrl, league.leagueCode),
            soleOwner,
          },
        });
        return;
      }
      await this.email.send('SQUAD_OWNER_INVITE', {
        to: { email: invitation.email },
        about: `${invitation.id}:${invitation.inviteCode}`,
        league: emailLeague,
        data: {
          recipientEmail: invitation.email,
          inviterName,
          squadName: squad.name,
          leagueName: league.name,
          leagueCode: league.leagueCode,
          inviteUrl: buildSquadOwnerInviteUrl(this.appBaseUrl, invitation.inviteCode),
          expiresAt: invitation.expiresAt,
          soleOwner,
        },
      });
    } catch (error) {
      this.logger?.error({
        action: 'squadOwnerInvitation.email.failed',
        data: {
          invitationId: invitation.id,
          leagueId: invitation.leagueId,
          error: errorMessage(error),
        },
      }, 'Failed to queue the co-owner email');
    }
  }

  async revokeInvitation(
    leagueId: string,
    invitationId: string,
    actorUserId: string,
    actorIsRootAdmin = false,
  ): Promise<TeamOwnerInvitationDto> {
    const invitation = await this.invitationRepo.findById(invitationId);
    if (!invitation || invitation.leagueId !== leagueId) {
      throw new SquadOwnerInvitationNotFoundError(`Co-owner invitation not found: ${invitationId}`);
    }
    await this.requireActorCanManageSquad(
      leagueId,
      invitation.squadId,
      actorUserId,
      actorIsRootAdmin,
    );
    if (invitation.status !== SharedSquadOwnerInvitationStatus.PENDING) {
      throw new SquadOwnerInvitationOperationError(
        'Only pending co-owner invitations can be revoked',
        'SQUAD_OWNER_INVITATION_NOT_PENDING',
      );
    }
    const updated = await this.invitationRepo.update(invitation.id, {
      status: SharedSquadOwnerInvitationStatus.REVOKED,
    });
    return this.mapInvitationDto(updated);
  }

  async getInvitationPreview(inviteCode: string): Promise<TeamOwnerInvitationPreviewResponse['invitation']> {
    const invitation = await this.invitationRepo.findByCode(inviteCode);
    if (!invitation) {
      throw new SquadOwnerInvitationNotFoundError(`Co-owner invitation not found: ${inviteCode}`);
    }
    const squad = await this.squadRepo.findById(invitation.squadId);
    const league = await this.leagues.findById(invitation.leagueId);
    if (!squad || !league) {
      throw new SquadOwnerInvitationOperationError(
        'This invitation is no longer available',
        'SQUAD_OWNER_INVITATION_TARGET_MISSING',
      );
    }
    return {
      inviteCode: invitation.inviteCode,
      status: invitation.status,
      league: {
        id: league.id,
        leagueCode: league.leagueCode,
        name: league.name,
      },
      team: {
        id: squad.id,
        name: squad.name,
        iconKey: squad.iconKey,
      },
      roleAfterAccept: LeagueRole.MEMBER,
    };
  }

  /**
   * Validates a pending invitation for the register-and-accept flow, and returns the email the
   * new account must use (#217).
   *
   * Separate from `acceptInvitation` because the caller has no account yet, so there is no
   * `userId` to key acceptance on. The route validates first, registers with the email this
   * returns, then calls `acceptInvitation` with the new user's id.
   *
   * It refuses an email that already has an account, because that case never produces a pending
   * invitation: `inviteOwner` provisions an existing user immediately and marks the invitation
   * ACCEPTED. Reaching here with one means the account was created between the invite and the
   * acceptance, and the right answer is "sign in and accept", not "register again".
   */
  async requireInvitationForRegistration(inviteCode: string): Promise<{
    invitation: SquadOwnerInvitation;
    email: string;
  }> {
    const { invitation } = await this.requirePendingInvitation(inviteCode);
    const existingUser = await this.findUserByEmail(invitation.email);
    if (existingUser) {
      throw new SquadOwnerInvitationOperationError(
        'An account already exists for this invitation. Sign in to accept it.',
        'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS',
      );
    }

    // The invited address, not one supplied by the caller. A squad-owner invitation grants league
    // membership, so a forwarded link must not let a different person register into the league.
    return { invitation, email: invitation.email };
  }

  /**
   * The PENDING-and-unexpired check, shared by both acceptance paths. It also refuses a team that
   * has gone inactive since the invitation was sent. Every path that inactivates a team revokes
   * its pending invitations (#529), so this is the backstop: accepting one must never revive an
   * inactive team (#488). Answers the invitation with its team.
   */
  private async requirePendingInvitation(inviteCode: string): Promise<{ invitation: SquadOwnerInvitation; squad: Squad }> {
    const invitation = await this.invitationRepo.findByCode(inviteCode);
    if (!invitation) {
      throw new SquadOwnerInvitationNotFoundError(`Co-owner invitation not found: ${inviteCode}`);
    }
    if (invitation.status !== SharedSquadOwnerInvitationStatus.PENDING) {
      throw new SquadOwnerInvitationOperationError(
        `Invitation is ${invitation.status.toLowerCase()}`,
        mapInvitationStatusCode(invitation.status),
      );
    }
    if (invitation.expiresAt && new Date() > invitation.expiresAt) {
      const expired = await this.invitationRepo.update(invitation.id, {
        status: SharedSquadOwnerInvitationStatus.EXPIRED,
      });
      throw new SquadOwnerInvitationOperationError(
        'Invitation has expired',
        mapInvitationStatusCode(expired.status),
      );
    }
    await this.requireActiveLeague(invitation.leagueId);
    const squad = await this.requireActiveSquad(
      invitation.leagueId,
      invitation.squadId,
      'This invitation is no longer active, so it cannot be accepted.',
    );
    return { invitation, squad };
  }

  async acceptInvitation(inviteCode: string, userId: string): Promise<TeamOwnerInvitationDto> {
    const { invitation, squad } = await this.requirePendingInvitation(inviteCode);

    await this.rejectIfCurrentLeagueMember(invitation.leagueId, userId);
    // The invitation is for the address it was sent to; a forwarded code must not admit someone
    // else. Registration enforces the same by creating the account with the invited email.
    const user = await this.users.findById(userId);
    if (normalizeEmail(user?.email ?? '') !== normalizeEmail(invitation.email)) {
      throw new SquadOwnerInvitationOperationError(
        'This invitation was sent to a different email address. Sign in with that address to accept it.',
        'SQUAD_OWNER_INVITATION_EMAIL_MISMATCH',
      );
    }
    // One transaction, so the user is seated on the team exactly when the invitation is accepted.
    const { accepted, joined } = await this.membershipTransaction.run(async (repos) => ({
      joined: await this.provisionOwnerOnSquad(repos, invitation.leagueId, invitation.squadId, userId),
      accepted: await repos.squadOwnerInvitations.update(invitation.id, {
        status: SharedSquadOwnerInvitationStatus.ACCEPTED,
        acceptedAt: new Date(),
        acceptedBy: userId,
      }),
    }));
    await this.memberJoined.tellJoined(joined);
    // The team as read above: seating an owner leaves its name and icon as they were.
    return toInvitationDto(accepted, squad);
  }

  /** The shared last-commissioner rule, raised as this module's operation error. */
  private async requireAnotherActiveCommissioner(leagueId: string, targetUserId: string) {
    try {
      await requireAnotherActiveCommissioner({
        leagueId,
        targetUserId,
        membershipRepo: this.membershipRepo,
      });
    } catch (err) {
      if (err instanceof LastCommissionerError) {
        throw new SquadOwnerInvitationOperationError(err.message, err.code);
      }
      throw err;
    }
  }

  private async requireActiveLeagueMembership(leagueId: string, userId: string) {
    const membership = await this.membershipRepo.findByLeagueAndUser(leagueId, userId);
    if (!membership || membership.status !== LeagueMembershipStatus.ACTIVE) {
      throw new SquadOwnerInvitationOperationError(
        'You must be an active league member to manage co-owners',
        'LEAGUE_MEMBERSHIP_REQUIRED',
      );
    }
    return membership;
  }

  private async requireActorContext(
    leagueId: string,
    actorUserId: string,
    actorIsRootAdmin: boolean,
  ) {
    if (actorIsRootAdmin) {
      const membership = await this.membershipRepo.findByLeagueAndUser(leagueId, actorUserId);
      const isActiveMember = membership?.status === LeagueMembershipStatus.ACTIVE;
      return {
        membership: isActiveMember ? membership : null,
        isCommissioner: isActiveMember ? membership.role === LeagueRole.COMMISSIONER : false,
        isRootAdmin: true,
        actorSquadMembership: null,
      };
    }

    const membership = await this.requireActiveLeagueMembership(leagueId, actorUserId);
    const isCommissioner = membership.role === LeagueRole.COMMISSIONER;
    const actorSquadMembership = isCommissioner
      ? null
      : await this.squadMembershipRepo.findByLeagueAndUser(leagueId, actorUserId);
    if (!isCommissioner && (!actorSquadMembership || actorSquadMembership.status !== SquadMembershipStatus.ACTIVE)) {
      throw new SquadOwnerInvitationOperationError(
        'You must be an active owner to manage co-owners',
        'SQUAD_OWNER_REQUIRED',
      );
    }
    return { membership, isCommissioner, isRootAdmin: false, actorSquadMembership };
  }

  private async requireActorCanManageSquad(
    leagueId: string,
    squadId: string,
    actorUserId: string,
    actorIsRootAdmin: boolean,
  ) {
    const context = await this.requireActorContext(leagueId, actorUserId, actorIsRootAdmin);
    if (context.isRootAdmin) {
      await this.requireActiveSquad(leagueId, squadId);
      return context;
    }
    if (context.isCommissioner) {
      return context;
    }
    if (context.actorSquadMembership?.squadId !== squadId) {
      throw new SquadOwnerInvitationOperationError(
        'You may only manage your own co-owners',
        'SQUAD_OWNER_SCOPE_FORBIDDEN',
      );
    }
    return context;
  }

  /** An inactive league is read-only, so it neither issues nor honours owner invitations. */
  private async requireActiveLeague(leagueId: string) {
    const league = await this.leagues.findById(leagueId);
    if (league && !league.isActive) {
      throw new SquadOwnerInvitationOperationError(
        'This league is inactive. Reactivate it before inviting or adding co-owners.',
        'LEAGUE_INACTIVE',
      );
    }
  }

  private async requireActiveSquad(
    leagueId: string,
    squadId: string,
    inactiveMessage = 'Co-owner invites need an active membership in the league',
  ) {
    const squad = await this.squadRepo.findById(squadId);
    if (!squad || squad.leagueId !== leagueId) {
      throw new SquadOwnerInvitationNotFoundError(`Squad not found: ${squadId}`);
    }
    if (!squad.isActive) {
      throw new SquadOwnerInvitationOperationError(
        inactiveMessage,
        'SQUAD_INACTIVE',
      );
    }
    return squad;
  }

  private async findUserByEmail(email: string) {
    // #202 step 3.6 — through the port. `findByEmail` existed for exactly this.
    return this.users.findByEmail(email);
  }

  private async rejectIfCurrentLeagueMember(leagueId: string, userId?: string) {
    if (!userId) {
      return;
    }
    // Fresh, not the task's membership cache (#1438): someone removed on another task moments ago
    // can be invited back at once.
    const existingMembership = await this.membershipRepo.findByLeagueAndUser(leagueId, userId, { fresh: true });
    if (existingMembership?.status === LeagueMembershipStatus.ACTIVE) {
      throw new SquadOwnerInvitationOperationError(
        'That email already belongs to a current league member',
        'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT',
      );
    }
  }

  /** Seats `userId` on the squad, bringing them into the league; returns their league membership. */
  private async provisionOwnerOnSquad(
    repos: MembershipRepositories,
    leagueId: string,
    squadId: string,
    userId: string,
  ): Promise<LeagueMembership> {
    const existingMembership = await repos.leagueMemberships.findByLeagueAndUser(leagueId, userId);
    if (existingMembership?.status === LeagueMembershipStatus.ACTIVE) {
      throw new SquadOwnerInvitationOperationError(
        'That user already belongs to this league',
        'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT',
      );
    }
    const membership = existingMembership
      ? await repos.leagueMemberships.update(existingMembership.id, {
        role: LeagueRole.MEMBER,
        status: LeagueMembershipStatus.ACTIVE,
        joinedAt: new Date(),
      })
      : await repos.leagueMemberships.create({
        leagueId,
        userId,
        role: LeagueRole.MEMBER,
        status: LeagueMembershipStatus.ACTIVE,
        joinedAt: new Date(),
      });

    const squadMembership = await repos.squadMemberships.findByLeagueAndUser(leagueId, userId);
    if (squadMembership) {
      if (squadMembership.status === SquadMembershipStatus.ACTIVE && squadMembership.squadId !== squadId) {
        throw new SquadOwnerInvitationOperationError(
          'That user is already a member of this league',
          'SQUAD_OWNER_INVITATION_SQUAD_CONFLICT',
        );
      }
      if (squadMembership.status === SquadMembershipStatus.ACTIVE) {
        return membership;
      }
      await repos.squadMemberships.update(squadMembership.id, {
        squadId,
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date(),
      });
    } else {
      await repos.squadMemberships.create({
        squadId,
        leagueId,
        userId,
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date(),
      });
    }
    return membership;
  }

  /** One read of the league's squads for the whole list, not one per invitation (#1182). */
  private async mapInvitationDtos(
    leagueId: string,
    invitations: SquadOwnerInvitation[],
  ): Promise<TeamOwnerInvitationDto[]> {
    if (invitations.length === 0) {
      return [];
    }
    const squads = new Map((await this.squadRepo.findByLeague(leagueId, true)).map((squad) => [squad.id, squad]));
    return invitations.map((invitation) => toInvitationDto(invitation, squads.get(invitation.squadId)));
  }

  private async mapInvitationDto(
    invitation: SquadOwnerInvitation,
  ): Promise<TeamOwnerInvitationDto> {
    return toInvitationDto(invitation, (await this.squadRepo.findById(invitation.squadId)) ?? undefined);
  }
}

function toInvitationDto(
  invitation: SquadOwnerInvitation,
  squad: Squad | undefined,
): TeamOwnerInvitationDto {
  if (!squad) {
    throw new SquadOwnerInvitationOperationError(
      'This invitation is no longer available',
      'SQUAD_OWNER_INVITATION_TARGET_MISSING',
    );
  }
  return {
    id: invitation.id,
    leagueId: invitation.leagueId,
    squadId: invitation.squadId,
    email: invitation.email,
    inviteCode: invitation.inviteCode,
    status: invitation.status,
    invitedBy: invitation.invitedBy,
    acceptedBy: invitation.acceptedBy ?? null,
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    expiresAt: invitation.expiresAt?.toISOString() ?? null,
    replacementForUserId: invitation.replacementForUserId ?? null,
    createdAt: invitation.createdAt.toISOString(),
    updatedAt: invitation.updatedAt.toISOString(),
    team: {
      id: squad.id,
      name: squad.name,
      iconKey: squad.iconKey,
    },
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function buildDefaultExpiry(): Date {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + DEFAULT_OWNER_INVITE_EXPIRY_DAYS);
  return expiresAt;
}

function generateInviteCode(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

function mapInvitationStatusCode(status: SquadOwnerInvitationStatus): ApiErrorCode {
  switch (status) {
    case SharedSquadOwnerInvitationStatus.ACCEPTED:
      return 'SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED';
    case SharedSquadOwnerInvitationStatus.REVOKED:
      return 'SQUAD_OWNER_INVITATION_REVOKED';
    case SharedSquadOwnerInvitationStatus.EXPIRED:
      return 'SQUAD_OWNER_INVITATION_EXPIRED';
    case SharedSquadOwnerInvitationStatus.PENDING:
      return 'SQUAD_OWNER_INVITATION_INVALID';
  }
}

export class SquadOwnerInvitationNotFoundError extends Error {}

export class SquadOwnerInvitationOperationError extends Error {
  code: ApiErrorCode;

  constructor(message: string, code: ApiErrorCode = 'SQUAD_OWNER_INVITATION_INVALID') {
    super(message);
    this.code = code;
  }
}
