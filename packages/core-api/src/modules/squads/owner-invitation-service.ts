import type { Clock } from '../../core/clock';
import type {
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  BackgroundJobRequest,
  InvitationState,
  LeagueMembership,
  Squad,
  SquadOwnerInvitation,
  User,
} from '@poolmaster/shared/domain';
import {
  isActiveSquadMembership,
  isActiveMembership,
  EmailSubjectKind,
  formatPersonName,
  assertNever,
  canAcceptInvitation,
  canRevokeInvitation,
  invitationStateOf,
  InviteType,
  isActiveSquad,
  LeagueRole,
  SquadOwnerInvitationStatus as SharedSquadOwnerInvitationStatus,
} from '@poolmaster/shared/domain';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { TeamOwnerInvitationDto, TeamOwnerInvitationPreviewResponse } from '@poolmaster/shared/dto';
import {
  inactivateLeagueMemberUnit,
  requireCommissionerLeft,
} from '../leagues/member-lifecycle';
import {
  emailRecipientOf,
  buildLeagueHomeUrl,
  buildSquadOwnerInviteUrl,
  type EmailService,
} from '../email';
import { DomainEventType, type DomainEvents, type JobsForBatchWrite } from '../domain-events';
import { answeringAsRepeat } from '../../core/pending-invitation-race';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import { SquadActorRole, type SquadActor } from './squad-actor';
import { seatOwner } from './owner-membership';
import {
  acceptRefusalOf,
  type GuardedInvitation,
  freshInviteTerms,
  inviteEmailRefusal,
  InvitationRefusal,
  normalizeInviteEmail,
} from '../invitations/invitation-lifecycle';
import { isLeagueReadOnly } from '../leagues/league-read-only';

/** A pending, unexpired co-owner invitation with its active team, as `requirePendingInvitation` checked it. */
export interface PendingOwnerInvitation {
  invitation: SquadOwnerInvitation;
  squad: Squad;
}

interface InviteOwnerInput {
  leagueId: string;
  squadId: string;
  /** Who is acting, as the route's team gate resolved them (access rule A7, #2410). */
  actor: SquadActor;
  email: string;
}

interface ReplaceOwnerInput extends InviteOwnerInput {
  targetUserId: string;
}

export interface SquadOwnerInvitationServiceDeps {
  now: Clock;
  leagueMemberships: Pick<LeagueMembershipRepository, 'findCommissioners' | 'lockLeague' | 'findByLeagueAndUser' | 'create' | 'rejoinAsMember' | 'inactivate'>;
  squads: Pick<SquadRepository, 'findById' | 'findByIds' | 'activate' | 'inactivateIfOwnerless'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquad' | 'findBySquadAndUser' | 'findByLeagueAndUser' | 'create' | 'reactivate' | 'reseat' | 'inactivate'>;
  squadOwnerInvitations: Pick<SquadOwnerInvitationRepository, 'findById' | 'findByLeague' | 'findBySquad' | 'findByCode' | 'findPendingByLeagueAndEmail' | 'create' | 'revokePending' | 'acceptPending'>;
  users: Pick<UserRepository, 'findById' | 'findByEmail'>;
  leagues: Pick<LeagueRepository, 'findById'>;
  /** Sends the co-owner invitation (#845 B4) and "you were added as a co-owner" (B5). */
  email: Pick<EmailService, 'send'>;
  /** A join's follow-ups (#3446): its commissioners' at-once email, written with the membership that joins. */
  domainEvents: Pick<DomainEvents, 'collectEach'>;
  appBaseUrl: string;
}

/**
 * Owns squad owner invitations: inviting a co-owner, replacing an owner, revoking, previewing and
 * accepting.
 */
export class SquadOwnerInvitationService {
  private readonly invitationRepo: Pick<SquadOwnerInvitationRepository, 'findById' | 'findByLeague' | 'findBySquad' | 'findByCode' | 'findPendingByLeagueAndEmail' | 'create' | 'revokePending' | 'acceptPending'>;
  private readonly membershipRepo: Pick<LeagueMembershipRepository, 'findCommissioners' | 'lockLeague' | 'findByLeagueAndUser' | 'create' | 'rejoinAsMember' | 'inactivate'>;
  private readonly squadRepo: Pick<SquadRepository, 'findById' | 'findByIds' | 'activate' | 'inactivateIfOwnerless'>;
  private readonly squadMembershipRepo: Pick<SquadMembershipRepository, 'findBySquad' | 'findBySquadAndUser' | 'findByLeagueAndUser' | 'create' | 'reactivate' | 'reseat' | 'inactivate'>;
  private readonly users: Pick<UserRepository, 'findById' | 'findByEmail'>;
  private readonly leagues: Pick<LeagueRepository, 'findById'>;
  private readonly email: Pick<EmailService, 'send'>;
  private readonly domainEvents: Pick<DomainEvents, 'collectEach'>;
  private readonly appBaseUrl: string;
  private readonly now: Clock;

  constructor(deps: SquadOwnerInvitationServiceDeps) {
    this.now = deps.now;
    this.invitationRepo = deps.squadOwnerInvitations;
    this.membershipRepo = deps.leagueMemberships;
    this.squadRepo = deps.squads;
    this.squadMembershipRepo = deps.squadMemberships;
    this.users = deps.users;
    this.leagues = deps.leagues;
    this.email = deps.email;
    this.domainEvents = deps.domainEvents;
    this.appBaseUrl = deps.appBaseUrl;
  }

  /** The league's co-owner invitations the actor sees: every team's, or an owner their own team's. */
  async listInvitationsForViewer(leagueId: string, actor: SquadActor): Promise<TeamOwnerInvitationDto[]> {
    const invitations = actor.role === SquadActorRole.OWNER
      ? await this.invitationRepo.findBySquad(actor.squadId)
      : await this.invitationRepo.findByLeague(leagueId);
    return this.mapInvitationDtos(invitations);
  }

  /**
   * Invites a co-owner. The same invitation sent twice at once writes one: the losing request
   * answers as a repeat, SQUAD_OWNER_INVITATION_DUPLICATE (#2870).
   */
  async inviteOwner(input: InviteOwnerInput): Promise<TeamOwnerInvitationDto> {
    return answeringAsRepeat(() => this.inviteOwnerOnce(input));
  }

  private async inviteOwnerOnce(input: InviteOwnerInput): Promise<TeamOwnerInvitationDto> {
    const now = this.now();
    const normalizedEmail = normalizeInviteEmail(input.email);
    const actorUserId = input.actor.userId;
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

    // An account that is already a member is refused later in this unit of work, under the league's
    // row lock (`provisionOwnerOnSquad`), not read here first as well: that one read is the
    // check, and it sees a member the same invitation sent at the same moment just seated (#2896).
    const existingUser = await this.findUserByEmail(normalizedEmail);

    // One unit of work, the request's, so a failure part way never leaves an existing account back in the league
    // with no team, or seated on the team while the invitation is still pending. An existing
    // account is seated first and its invitation written already accepted, in one write (#2685:
    // writing it pending and then accepting it put the route over the per-request query budget).
    const followUps = await this.joinFollowUps(input.leagueId, existingUser?.id);
    // An existing account is seated now, so the league's row lock comes first: of the same
    // invitation sent twice at once, the second waits here, then finds the account a member in
    // `provisionOwnerOnSquad` and is refused as a repeat is (#2896). An address with no account
    // writes a pending invitation instead.
    if (existingUser) await this.membershipRepo.lockLeague(input.leagueId);
    if (existingUser) await this.provisionOwnerOnSquad(input.leagueId, input.squadId, existingUser.id, followUps.jobsFor([existingUser.id]));
    const invitation = await this.invitationRepo.create({
      leagueId: input.leagueId,
      squadId: input.squadId,
      email: normalizedEmail,
      ...freshInviteTerms(now),
      invitedBy: actorUserId,
      ...(existingUser
        ? { status: SharedSquadOwnerInvitationStatus.ACCEPTED, acceptedAt: now, acceptedBy: existingUser.id }
        : { status: SharedSquadOwnerInvitationStatus.PENDING }),
    });
    followUps.queued();

    await this.emailInvitee(invitation, squad, actorUserId, existingUser);
    // The team as read above: the reply shows its name and icon, which nothing here changes.
    return toInvitationDto(invitation, squad, this.now());
  }

  /**
   * Hands an owner's seat to someone new. The same replacement sent twice at once replaces the
   * owner once: the losing request answers as a repeat, 404 as the owner is gone (#2870).
   */
  async replaceOwner(input: ReplaceOwnerInput): Promise<TeamOwnerInvitationDto> {
    return answeringAsRepeat(() => this.replaceOwnerOnce(input));
  }

  private async replaceOwnerOnce(input: ReplaceOwnerInput): Promise<TeamOwnerInvitationDto> {
    const now = this.now();
    const normalizedEmail = normalizeInviteEmail(input.email);
    const actorUserId = input.actor.userId;
    await this.requireActiveLeague(input.leagueId);
    const squad = await this.requireActiveSquad(input.leagueId, input.squadId);

    if (actorUserId === input.targetUserId) {
      throw new SquadOwnerInvitationOperationError(
        'You cannot replace yourself as an owner',
        'SQUAD_OWNER_REPLACE_SELF_FORBIDDEN',
      );
    }

    const targetMembership = await this.squadMembershipRepo.findBySquadAndUser(
      input.squadId,
      input.targetUserId,
    );
    if (!isActiveSquadMembership(targetMembership)) {
      throw new SquadOwnerInvitationNotFoundError(
        `Active owner not found for user ${input.targetUserId}`,
      );
    }

    // A commissioner or root admin may hand a team's only owner seat to someone new, so an
    // abandoned team can change hands. An owner replaces a co-owner: the route lets in only the
    // team's active owners and those who run the league, and the target is another active owner,
    // so an owner acting here always leaves the team at least one.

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
    // One unit of work, the request's, so a failure part way never leaves the outgoing owner removed with no
    // invitation for their replacement, or the team inactive while it is being handed on.
    const followUps = await this.joinFollowUps(input.leagueId, existingUser?.id);
    // Takes the league's row lock first, so a replacement already under way commits before this
    // one reads on.
    await requireCommissionerLeft({
      leagueId: input.leagueId,
      leavingUserIds: [input.targetUserId],
      leagueMemberships: this.membershipRepo,
    });
    // The outgoing owner's seat is read again behind that lock: the same replacement sent twice
    // at once both passed the check above, and the second finds the owner gone here (#2870),
    // whatever address it names, as it does when sent again afterwards.
    const seat = await this.squadMembershipRepo.findBySquadAndUser(input.squadId, input.targetUserId);
    if (!isActiveSquadMembership(seat)) {
      throw new SquadOwnerInvitationNotFoundError(`Active owner not found for user ${input.targetUserId}`);
    }
    const created = await this.invitationRepo.create({
      leagueId: input.leagueId,
      squadId: input.squadId,
      email: normalizedEmail,
      ...freshInviteTerms(now),
      status: SharedSquadOwnerInvitationStatus.PENDING,
      invitedBy: actorUserId,
      replacementForUserId: input.targetUserId,
    });

    // A user belongs to a league only while they own a team in it, so losing their seat ends
    // their league membership too — the same unit `SquadService.removeOwner` uses.
    await inactivateLeagueMemberUnit({
      leagueId: input.leagueId,
      userId: input.targetUserId,
      membershipRepo: this.membershipRepo,
      squadRepo: this.squadRepo,
      squadMembershipRepo: this.squadMembershipRepo,
      // Replacing a sole owner leaves the team ownerless until the replacement accepts. It is
      // being handed on, not closed, so it stays active and keeps its entries and its pending
      // invitations, this one included.
      whenLastOwnerLeaves: 'KEEP_TEAM',
    });

    if (existingUser) await this.provisionOwnerOnSquad(input.leagueId, input.squadId, existingUser.id, followUps.jobsFor([existingUser.id]));
    const invitation = existingUser ? await acceptJustCreated(this.invitationRepo, created.id, existingUser.id, now) : created;
    followUps.queued();

    await this.emailInvitee(invitation, squad, actorUserId, existingUser);
    // The team as read above: the reply shows its name and icon, which nothing here changes.
    return toInvitationDto(invitation, squad, now);
  }

  /**
   * Tells the invitee, in the invitation's own unit of work: an address with no account gets the
   * invitation to accept (B4), and an account seated on the squad straight away is told it was
   * added (B5). The email is a row in the same transaction, so a failure throws and the invitation
   * rolls back with it, and the inviter is told (#3646): on Postgres a failed write inside the
   * transaction aborts it, so catching one would answer success for an invitation never saved.
   */
  private async emailInvitee(
    invitation: SquadOwnerInvitation,
    squad: Squad,
    actorUserId: string,
    addedUser: User | null,
  ): Promise<void> {
    const [league, inviter, owners] = await Promise.all([
      this.leagues.findById(invitation.leagueId),
      this.users.findById(actorUserId),
      this.squadMembershipRepo.findBySquad(squad.id),
    ]);
    if (!league || !inviter) {
      throw new Error(league ? `Inviter not found: ${actorUserId}` : `League not found: ${invitation.leagueId}`);
    }
    const emailLeague = { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan };
    const inviterName = formatPersonName(inviter);
    // Replacing a squad's sole owner leaves the invitee as its only owner, not a co-owner.
    const soleOwner = owners.every((owner) => owner.userId === addedUser?.id);
    if (addedUser) {
      await this.email.send('SQUAD_OWNER_ADDED', {
        to: emailRecipientOf(addedUser),
        about: { kind: EmailSubjectKind.OWNER_INVITATION, squadOwnerInvitationId: invitation.id },
        league: emailLeague,
        data: {
          userName: formatPersonName(addedUser),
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
      about: { kind: EmailSubjectKind.OWNER_INVITATION_CODE, squadOwnerInvitationId: invitation.id, inviteCode: invitation.inviteCode },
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
  }

  /** Revokes a pending invitation; its route's gate admitted the actor to its team (A7, #2410). */
  async revokeInvitation(leagueId: string, invitationId: string): Promise<TeamOwnerInvitationDto> {
    // The gate read the invitation to find its team; this read is the service's own existence and
    // pending check, so the service stands without the gate (a second, cheap primary-key read).
    const invitation = await this.invitationRepo.findById(invitationId);
    if (!invitation || invitation.leagueId !== leagueId) {
      throw new SquadOwnerInvitationNotFoundError(`Co-owner invitation not found: ${invitationId}`);
    }
    if (!canRevokeInvitation(ownerInvitationState(invitation, this.now()))) {
      throw new SquadOwnerInvitationOperationError(
        'Only pending co-owner invitations can be revoked',
        'SQUAD_OWNER_INVITATION_NOT_PENDING',
      );
    }
    // Revoked only while still PENDING (#2981): an accept that committed since the read above wins,
    // and this revoke is refused as a revoke of an accepted invitation is.
    const revoked = await this.invitationRepo.revokePending(invitation.id);
    if (!revoked) {
      throw new SquadOwnerInvitationOperationError(
        'Only pending co-owner invitations can be revoked',
        'SQUAD_OWNER_INVITATION_NOT_PENDING',
      );
    }
    return this.mapInvitationDto(revoked);
  }

  /**
   * What someone holding a co-owner invite code sees before they accept: the team, its league and
   * whether the invitation can still be used. Needs no sign-in.
   * Don't use for: an invitation to a league. Use `InvitationService.getInvitationPreview`.
   */
  async getInvitationPreview(inviteCode: string): Promise<TeamOwnerInvitationPreviewResponse['invitation']> {
    const invitation = await this.invitationRepo.findByCode(inviteCode);
    if (!invitation) {
      throw new SquadOwnerInvitationNotFoundError(`Co-owner invitation not found: ${inviteCode}`);
    }
    const squad = await this.squadRepo.findById(invitation.squadId);
    const league = await this.leagues.findById(invitation.leagueId);
    // An invitation's team and league are foreign keys that refuse a delete while it stands (a
    // team's hard delete removes its invitations first), so a missing one is a broken row.
    if (!squad || !league) {
      throw new Error(`Co-owner invitation ${invitation.id} names a team or league that does not exist.`);
    }
    // Where it stands as it is read, expiry included (#2411).
    const status = ownerInvitationState(invitation, this.now());
    return {
      inviteCode: invitation.inviteCode,
      status,
      canAccept: canAcceptInvitation(status),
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
  async requireInvitationForRegistration(inviteCode: string): Promise<PendingOwnerInvitation & { email: string }> {
    const { invitation, squad } = await this.requirePendingInvitation(inviteCode);
    const existingUser = await this.findUserByEmail(invitation.email);
    if (existingUser) {
      throw new SquadOwnerInvitationOperationError(
        'An account already exists for this invitation. Sign in to accept it.',
        'SQUAD_OWNER_INVITATION_ACCOUNT_EXISTS',
      );
    }

    // The invited address, not one supplied by the caller. A squad-owner invitation grants league
    // membership, so a forwarded link must not let a different person register into the league.
    return { invitation, squad, email: invitation.email };
  }

  /**
   * The PENDING-and-unexpired check, shared by both acceptance paths. It also refuses a team that
   * has gone inactive since the invitation was sent. Every path that inactivates a team revokes
   * its pending invitations (#529), so this is the backstop: accepting one must never revive an
   * inactive team (#488). Answers the invitation with its team.
   */
  private async requirePendingInvitation(inviteCode: string): Promise<PendingOwnerInvitation> {
    const invitation = await this.invitationRepo.findByCode(inviteCode);
    if (!invitation) {
      throw new SquadOwnerInvitationNotFoundError(`Co-owner invitation not found: ${inviteCode}`);
    }
    // A co-owner invitation is for one person, so it has no use count to run out of.
    const refusal = acceptRefusalOf(guardedOwnerInvitation(invitation), this.now());
    if (refusal) {
      throw refusedInvitationError(refusal);
    }
    await this.requireActiveLeague(invitation.leagueId);
    const squad = await this.requireActiveSquad(
      invitation.leagueId,
      invitation.squadId,
      'This invitation is no longer active, so it cannot be accepted.',
    );
    return { invitation, squad };
  }

  /**
   * Makes the signed-in user a co-owner of the team that invited them, and so a member of its
   * league. Refused when the invitation was sent to another email address.
   * Don't use for: an account registered from the invitation. Use `acceptForRegisteredInvitee`.
   */
  async acceptInvitation(inviteCode: string, userId: string): Promise<TeamOwnerInvitationDto> {
    const pending = await this.requirePendingInvitation(inviteCode);

    // The invitation is for the address it was sent to; a forwarded code must not admit someone
    // else. Registration enforces the same by creating the account with the invited email.
    const user = await this.users.findById(userId);
    const emailRefusal = inviteEmailRefusal(pending.invitation.email, user?.email);
    if (emailRefusal) {
      throw refusedInvitationError(emailRefusal);
    }
    return this.acceptPending(pending, userId);
  }

  /**
   * Accepts, for the account just registered with its invited address, the invitation that
   * `requireInvitationForRegistration` checked before the account was made: not looked up by its
   * code again, since the read behind the league's lock below catches any change in between.
   * Don't use for: a user who already had an account. Use `acceptInvitation`.
   */
  async acceptForRegisteredInvitee(pending: PendingOwnerInvitation, userId: string): Promise<TeamOwnerInvitationDto> {
    return this.acceptPending(pending, userId);
  }

  private async acceptPending({ invitation, squad }: PendingOwnerInvitation, userId: string): Promise<TeamOwnerInvitationDto> {
    const now = this.now();
    // An account already a member is refused under the league's row lock
    // (`provisionOwnerOnSquad`), not read here first as well (#2926).
    // One unit of work, the request's, so the user is seated on the team exactly when the invitation is accepted.
    const followUps = await this.joinFollowUps(invitation.leagueId, userId);
    const acceptSeated = async (): Promise<SquadOwnerInvitation> => {
      // The league's row lock first, then the invitation read again behind it: of the same accept
      // sent twice at once, both passed the pending check above, and the second waits here and
      // finds the invitation accepted, as an accept sent again afterwards does (#2926).
      await this.membershipRepo.lockLeague(invitation.leagueId);
      const current = await this.invitationRepo.findById(invitation.id);
      const refusal = current ? acceptRefusalOf(guardedOwnerInvitation(current), now) : InvitationRefusal.REVOKED;
      if (refusal) throw refusedInvitationError(refusal);
      await this.provisionOwnerOnSquad(invitation.leagueId, invitation.squadId, userId, followUps.jobsFor([userId]));
      // Accepted only while still PENDING (#2981): a revoke takes no league lock, so one that
      // committed since the read above wins, and this accept rolls back with nobody seated.
      const accepted = await this.invitationRepo.acceptPending(invitation.id, { acceptedBy: userId, acceptedAt: now });
      if (!accepted) {
        const settled = await this.invitationRepo.findById(invitation.id);
        throw refusedInvitationError((settled && acceptRefusalOf(guardedOwnerInvitation(settled), now)) ?? InvitationRefusal.REVOKED);
      }
      return accepted;
    };
    const accepted = await acceptSeated().catch((error: unknown) => {
      // A second accept of this invitation waits on the lock and is refused by the re-read, so it
      // never gets here. A league invite link accepted at the same moment can: that join takes
      // no league lock and may insert this user's membership or team row first (#2869, #2948).
      // Answer as the league member check does.
      const taken = takenKeyOf(error);
      if (taken === UniqueKey.LEAGUE_MEMBERSHIP || taken === UniqueKey.SQUAD_MEMBERSHIP) throw leagueMemberConflictError();
      throw error;
    });
    followUps.queued();
    // The team as read above: seating an owner leaves its name and icon as they were.
    return toInvitationDto(accepted, squad, this.now());
  }

  /** An inactive league is read-only, so it neither issues nor honours owner invitations. */
  private async requireActiveLeague(leagueId: string) {
    const league = await this.leagues.findById(leagueId);
    if (league && isLeagueReadOnly(league)) {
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
    if (!isActiveSquad(squad)) {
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
    if (isActiveMembership(existingMembership)) {
      throw new SquadOwnerInvitationOperationError(
        'That email already belongs to a current league member',
        'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT',
      );
    }
  }

  /**
   * A join's follow-ups (#3446), collected before its write: the commissioners' at-once email, which
   * the membership write queues when the account joins. None when no account joins.
   */
  private async joinFollowUps(leagueId: string, userId: string | undefined): Promise<JobsForBatchWrite> {
    return this.domainEvents.collectEach(userId === undefined ? [] : [{ type: DomainEventType.LEAGUE_MEMBER_JOINED, leagueId, userId, leagueInvitationId: null }], (event) => event.userId);
  }

  /** Seats `userId` on the squad, bringing them into the league; returns their league membership. */
  private async provisionOwnerOnSquad(
    leagueId: string,
    squadId: string,
    userId: string,
    joinJobs: readonly BackgroundJobRequest[],
  ): Promise<LeagueMembership> {
    const now = this.now();
    const existingMembership = await this.membershipRepo.findByLeagueAndUser(leagueId, userId, { fresh: true });
    if (isActiveMembership(existingMembership)) {
      throw leagueMemberConflictError();
    }
    // Only while still INACTIVE: one that is ACTIVE by the time of the write is a member already,
    // answered as the check above answers one.
    const membership = existingMembership
      ? await this.membershipRepo.rejoinAsMember(existingMembership, now, joinJobs) ?? alreadyMember()
      : await this.membershipRepo.create({
        leagueId,
        userId,
        role: LeagueRole.MEMBER,
        joinedAt: now,
      }, joinJobs);

    const squadMembership = await this.squadMembershipRepo.findByLeagueAndUser(leagueId, userId);
    // The user was no active league member a moment ago, and an active squad membership comes
    // only with an active league membership (`domain-model-conventions-rules.md` §12).
    if (isActiveSquadMembership(squadMembership) && squadMembership.squadId !== squadId) {
      throw new Error(`User ${userId} holds an active team in league ${leagueId} without an active league membership.`);
    }
    if (isActiveSquadMembership(squadMembership)) {
      return membership;
    }
    // The team is read again behind its row lock: a commissioner who ended it since the check
    // before this unit of work wins, and nobody is seated on an inactive team (#3024).
    const seat = await seatOwner({
      leagueId,
      squadId,
      userId,
      now,
      existingSeat: squadMembership,
      ifTeamInactive: 'REFUSE',
      squadRepo: this.squadRepo,
      squadMembershipRepo: this.squadMembershipRepo,
    });
    if (!seat) alreadyMember();
    return membership;
  }

  /** The invitations, each with its team, the teams they name in one read (#1182). */
  private async mapInvitationDtos(
    invitations: SquadOwnerInvitation[],
  ): Promise<TeamOwnerInvitationDto[]> {
    if (invitations.length === 0) {
      return [];
    }
    const squads = new Map((await this.squadRepo.findByIds(invitations.map((invitation) => invitation.squadId))).map((squad) => [squad.id, squad]));
    const now = this.now();
    return invitations.map((invitation) => toInvitationDto(invitation, squads.get(invitation.squadId), now));
  }

  private async mapInvitationDto(
    invitation: SquadOwnerInvitation,
  ): Promise<TeamOwnerInvitationDto> {
    return toInvitationDto(invitation, (await this.squadRepo.findById(invitation.squadId)) ?? undefined, this.now());
  }
}

/** The refusal of an owner invitation for someone who already belongs to the league. */
function leagueMemberConflictError(): SquadOwnerInvitationOperationError {
  return new SquadOwnerInvitationOperationError('That user already belongs to this league', 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT');
}

/** An owner invitation as the shared lifecycle reads it: always sent to one person, never a link. */
function guardedOwnerInvitation({ status, expiresAt }: SquadOwnerInvitation): GuardedInvitation {
  return { status, expiresAt, inviteType: InviteType.EMAIL };
}

function ownerInvitationState(invitation: SquadOwnerInvitation, now: Date): InvitationState {
  return invitationStateOf(guardedOwnerInvitation(invitation), now);
}

function toInvitationDto(
  invitation: SquadOwnerInvitation,
  squad: Squad | undefined,
  now: Date,
): TeamOwnerInvitationDto {
  // As in the preview: the invitation's team is a foreign key, so a missing one is a broken row.
  if (!squad) {
    throw new Error(`Co-owner invitation ${invitation.id} names a team that does not exist.`);
  }
  // Where it stands as it is read, expiry included (#2411).
  const status = ownerInvitationState(invitation, now);
  return {
    id: invitation.id,
    leagueId: invitation.leagueId,
    squadId: invitation.squadId,
    email: invitation.email,
    inviteCode: invitation.inviteCode,
    status,
    canRevoke: canRevokeInvitation(status),
    invitedBy: invitation.invitedBy,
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

/** A membership read INACTIVE that was ACTIVE by the time of the write: the user is a member already. */
function alreadyMember(): never {
  throw leagueMemberConflictError();
}

/** Accepts the invitation this unit of work just wrote PENDING, which nothing else can have moved yet. */
async function acceptJustCreated(
  invitations: Pick<SquadOwnerInvitationRepository, 'acceptPending'>,
  invitationId: string,
  acceptedBy: string,
  acceptedAt: Date,
): Promise<SquadOwnerInvitation> {
  const accepted = await invitations.acceptPending(invitationId, { acceptedBy, acceptedAt });
  if (!accepted) throw new Error(`Co-owner invitation ${invitationId} was written PENDING in this unit of work but is no longer PENDING.`);
  return accepted;
}

/** A refusal from the shared accept guard, as this module's error. */
function refusedInvitationError(refusal: InvitationRefusal): SquadOwnerInvitationOperationError {
  switch (refusal) {
    case InvitationRefusal.ACCEPTED:
      return new SquadOwnerInvitationOperationError('Invitation is accepted', 'SQUAD_OWNER_INVITATION_ALREADY_ACCEPTED');
    case InvitationRefusal.REVOKED:
      return new SquadOwnerInvitationOperationError('Invitation is revoked', 'SQUAD_OWNER_INVITATION_REVOKED');
    case InvitationRefusal.EXPIRED:
      return new SquadOwnerInvitationOperationError('Invitation has expired', 'SQUAD_OWNER_INVITATION_EXPIRED');
    case InvitationRefusal.EMAIL_MISMATCH:
      return new SquadOwnerInvitationOperationError(
        'This invitation was sent to a different email address. Sign in with that address to accept it.',
        'SQUAD_OWNER_INVITATION_EMAIL_MISMATCH',
      );
    // A co-owner invitation carries no use count, so the guard never answers EXHAUSTED for one:
    // reaching here is a broken invariant (a 500), not a refusal a caller can get.
    case InvitationRefusal.EXHAUSTED:
      throw new Error(`The accept guard answered EXHAUSTED for a co-owner invitation, which carries no use count.`);
    default:
      return assertNever(refusal, 'invitation refusal');
  }
}

class SquadOwnerInvitationNotFoundError extends Error {
  readonly code: ApiErrorCode = 'SQUAD_OWNER_INVITATION_NOT_FOUND';
  readonly statusCode = 404;
}

class SquadOwnerInvitationOperationError extends Error {
  code: ApiErrorCode;
  readonly statusCode = 400;

  constructor(message: string, code: ApiErrorCode) {
    super(message);
    this.code = code;
  }
}
