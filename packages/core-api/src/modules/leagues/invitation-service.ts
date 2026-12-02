/**
 * InvitationService — email invitations, invite links, and invitation acceptance.
 */

import type {
  ContestRepository,
  EmailMessageState,
  InvitationEmailTransaction,
  LeagueInvitationRepository,
  LeagueJoinTransaction,
  LeagueMembershipRepository,
  LeagueRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  League,
  LeagueInvitation,
  LeagueMembership,
} from '@poolmaster/shared/domain';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import {
  InvitationStatus,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
} from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { ensureDefaultSquadForLeagueMember } from '../squads/default-squad';
import { LeagueNotFoundError } from './service';
import {
  emailRecipientOf,
  type EmailRecipient,
  buildContestUrl,
  buildLeagueHomeUrl,
  buildLeagueInviteUrl,
  type EmailLeague,
  type EmailSendInput,
  type EmailService,
} from '../email';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import type { MemberJoinedNotices } from '../notifications/member-joined-notices';
import { errorMessage } from '../../core/error-message';

export interface SendInvitationsInput {
  leagueId: string;
  emails: string[];
  invitedBy: string;
  message?: string;
}

export interface GenerateInviteLinkInput {
  leagueId: string;
  invitedBy: string;
  expiresInDays?: number;
  maxUses?: number;
}

/** An invitation and where its latest invite email stands; null for a join link. */
export interface InvitationWithEmailState {
  invitation: LeagueInvitation;
  emailState: EmailMessageState | null;
}

export interface SendInvitationsResult {
  sent: InvitationWithEmailState[];
  skippedMembers: string[];
  skippedDuplicates: string[];
}

export interface InvitationPreview {
  inviteCode: string;
  status: InvitationStatus;
  league: {
    id: string;
    leagueCode: string;
    name: string;
  };
}

/** One invite email to queue: the invitation, who sent it, and the league it is to. */
interface LeagueInvitationEmail {
  invitationId: string;
  email: string;
  inviterName: string;
  league: EmailLeague;
  inviteCode: string;
  expiresAt: Date;
  message?: string;
}

const DEFAULT_INVITE_EXPIRY_DAYS = 7;
const DEFAULT_INVITER_NAME = 'League commissioner';

/**
 * Everything InvitationService reads and writes (#211). It replaced a nine-parameter positional
 * constructor, where a dependency added mid-list silently shifted every argument after it.
 */
interface InvitationServiceBaseDeps {
  invitations: LeagueInvitationRepository;
  memberships: LeagueMembershipRepository;
  leagues: LeagueRepository;
  /** Writes a joiner's membership, team and the invitation's use together (#2405). */
  joins: LeagueJoinTransaction;
  users: UserRepository;
  /** The league's open contests, listed in the welcome email. */
  contests: Pick<ContestRepository, 'findOpenByLeague'>;
  /** Tells the league's commissioners someone joined. */
  memberJoined: Pick<MemberJoinedNotices, 'tellJoined'>;
  prisma?: PrismaClient;
  logger?: FastifyBaseLogger;
  appBaseUrl?: string;
}

/**
 * With an email service comes the transaction that writes new email invitations and their invite
 * emails together (#1357), so a service that can email can never write the two apart.
 */
export type InvitationServiceDeps = InvitationServiceBaseDeps & (
  | { email: EmailService; invitationEmails: InvitationEmailTransaction }
  | { email?: undefined; invitationEmails?: undefined }
);

/** Owns league invitations: email invitations, invite links and accepting them. */
export class InvitationService {
  private readonly logger?: FastifyBaseLogger;
  private readonly appBaseUrl: string;

  constructor(private readonly deps: InvitationServiceDeps) {
    this.logger = deps.logger;
    this.appBaseUrl = deps.appBaseUrl ?? 'http://localhost:5173';
  }

  /** Creates email invitations, skipping existing members and pending duplicates. */
  async sendEmailInvitations(input: SendInvitationsInput): Promise<SendInvitationsResult> {
    this.logger?.debug({
      action: 'leagueInvitation.sendEmail.enter',
      data: {
        leagueId: input.leagueId,
        invitedBy: input.invitedBy,
        emailCount: input.emails.length,
      },
    }, 'Sending league email invitations');
    const [league, inviterName, memberEmails] = await Promise.all([
      this.deps.leagues.findById(input.leagueId),
      this.resolveInviterName(input.invitedBy),
      this.findActiveMemberEmails(input.leagueId),
    ]);
    // The commissioner guard has found the league already; its name and code are the email's sender.
    if (!league) throw new LeagueNotFoundError(input.leagueId);
    this.requireActiveLeague(league, 'sendEmail');
    const skippedMembers: string[] = [];
    const skippedDuplicates: string[] = [];
    const normalised = input.emails.map((email) => email.toLowerCase().trim());
    // One read of the pending invitations for the whole paste (#1173), not one per address.
    const pending = new Set((await this.deps.invitations.findPendingByEmails(
      input.leagueId,
      [...new Set(normalised.filter((email) => !memberEmails.has(email)))],
    )).map((invitation) => invitation.email));
    const toInvite = new Set<string>();
    for (const email of normalised) {
      if (memberEmails.has(email)) {
        this.logger?.warn({
          action: 'leagueInvitation.sendEmail.skippedMember',
          data: { leagueId: input.leagueId, invitedBy: input.invitedBy },
        }, 'Skipped invitation for existing member email');
        skippedMembers.push(email);
      } else if (pending.has(email) || toInvite.has(email)) {
        // An address given twice is invited once: the second finds the first's invitation pending.
        this.logger?.warn({
          action: 'leagueInvitation.sendEmail.skippedDuplicate',
          data: { leagueId: input.leagueId, invitedBy: input.invitedBy },
        }, 'Skipped duplicate pending invitation');
        skippedDuplicates.push(email);
      } else {
        toInvite.add(email);
      }
    }
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + DEFAULT_INVITE_EXPIRY_DAYS);
    const addresses = [...toInvite];
    const invitations = addresses.map((email): Omit<LeagueInvitation, 'createdAt' | 'updatedAt'> => ({
      id: randomUUID(),
      leagueId: input.leagueId,
      email,
      inviteCode: generateInviteCode(),
      inviteType: InviteType.EMAIL,
      status: InvitationStatus.PENDING,
      maxUses: 1,
      currentUses: 0,
      invitedBy: input.invitedBy,
      expiresAt,
    }));
    const { created, emailStates } = await this.createInvitationsWithEmails(invitations, invitations.map((invitation, index) => ({
      invitationId: invitation.id,
      email: addresses[index],
      inviterName,
      league: { id: input.leagueId, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      inviteCode: invitation.inviteCode,
      expiresAt,
      message: input.message,
    })));
    const sent = created.map((invitation, index): InvitationWithEmailState => ({ invitation, emailState: emailStates[index] }));
    this.logger?.info({
      action: 'leagueInvitation.sendEmail.success',
      data: {
        leagueId: input.leagueId,
        invitedBy: input.invitedBy,
        sentCount: sent.length,
        skippedMemberCount: skippedMembers.length,
        skippedDuplicateCount: skippedDuplicates.length,
      },
    }, 'Processed league email invitations');
    return { sent, skippedMembers, skippedDuplicates };
  }

  /**
   * Writes the paste's invitations and queues their invite emails in one batch (#1173), in one
   * transaction (#1357): when the emails cannot be written, neither are the invitations, so the
   * same paste again invites everyone instead of skipping them as pending. Answers each email's
   * status, in order.
   */
  private async createInvitationsWithEmails(
    invitations: readonly Omit<LeagueInvitation, 'createdAt' | 'updatedAt'>[],
    invites: readonly LeagueInvitationEmail[],
  ): Promise<{ created: LeagueInvitation[]; emailStates: (EmailMessageState | null)[] }> {
    if (!this.deps.email) {
      this.logger?.debug({
        action: 'leagueInvitation.emailDelivery.skipped',
        data: { invitationCount: invites.length },
      }, 'No email service configured for league invitation');
      return { created: await this.deps.invitations.createMany(invitations), emailStates: invites.map(() => null) };
    }
    const writes = this.deps.invitationEmails;
    let created: LeagueInvitation[] = [];
    const states = await this.deps.email.sendMany('LEAGUE_MEMBER_INVITE', invites.map((invite) => this.inviteEmail(invite)), (records) =>
      writes.run(async ({ invitations: invitationWrites, emails }) => {
        created = await invitationWrites.createMany(invitations);
        return emails.recordMany(records);
      }));
    // sendMany writes through `record` whenever it has inputs; if it ever returned early instead,
    // the invitations would be missing with no error, so that fails here.
    if (created.length !== invitations.length) {
      throw new Error(`Wrote ${created.length} of ${invitations.length} email invitations: their emails were not recorded`);
    }
    return { created, emailStates: states.map(({ status, skipReason }) => ({ status, skipReason })) };
  }

  /**
   * Queues the invite email in the outbox and returns its status. A new invite code is a new
   * email, so a resend is queued again while a repeated request for the same code is not.
   */
  private async queueLeagueInvitationEmail(input: LeagueInvitationEmail): Promise<EmailMessageState | null> {
    if (!this.deps.email) {
      this.logger?.debug({
        action: 'leagueInvitation.emailDelivery.skipped',
        data: { invitationId: input.invitationId },
      }, 'No email service configured for league invitation');
      return null;
    }
    const queued = await this.deps.email.send('LEAGUE_MEMBER_INVITE', this.inviteEmail(input));
    return { status: queued.status, skipReason: queued.skipReason };
  }

  private inviteEmail(input: LeagueInvitationEmail): EmailSendInput<'LEAGUE_MEMBER_INVITE'> {
    return {
      to: { email: input.email },
      about: `${input.invitationId}:${input.inviteCode}`,
      league: input.league,
      refs: { invitationId: input.invitationId },
      data: {
        recipientEmail: input.email,
        inviterName: input.inviterName,
        leagueName: input.league.name,
        leagueCode: input.league.leagueCode,
        inviteUrl: buildLeagueInviteUrl(this.appBaseUrl, input.inviteCode),
        message: input.message,
        expiresAt: input.expiresAt,
      },
    };
  }

  /**
   * Lower-cased emails of the league's ACTIVE members: a removed member can be invited back, a
   * current one is skipped.
   */
  private async findActiveMemberEmails(leagueId: string): Promise<Set<string>> {
    const users = await this.deps.users.findActiveByLeague(leagueId);
    return new Set(users.map((user) => user.email.toLowerCase().trim()));
  }

  /** An inactive league is read-only, so it neither issues nor honours invitations. */
  private requireActiveLeague(league: League, operation: string): void {
    if (league.isActive) {
      return;
    }
    this.logger?.warn({
      action: `leagueInvitation.${operation}.leagueInactive`,
      data: { leagueId: league.id },
    }, 'Rejected invitation operation for inactive league');
    throw new InvitationInvalidError(
      'This league is inactive. Reactivate it before inviting or adding members.',
      'LEAGUE_INACTIVE',
    );
  }

  private async resolveInviterName(userId: string): Promise<string> {
    const user = await this.deps.users.findById(userId);
    if (!user) return DEFAULT_INVITER_NAME;
    const fullName = [user.firstName, user.lastName]
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
    return fullName || user.username || user.email || DEFAULT_INVITER_NAME;
  }

  /** Generates a shareable invite link for the league. */
  async generateInviteLink(input: GenerateInviteLinkInput): Promise<LeagueInvitation> {
    this.logger?.debug({
      action: 'leagueInvitation.generateLink.enter',
      data: {
        leagueId: input.leagueId,
        invitedBy: input.invitedBy,
        expiresInDays: input.expiresInDays ?? null,
        maxUses: input.maxUses ?? 0,
      },
    }, 'Generating league invite link');
    const league = await this.deps.leagues.findById(input.leagueId);
    if (league) {
      this.requireActiveLeague(league, 'generateLink');
    }
    const expiresAt = input.expiresInDays
      ? (() => {
          const d = new Date();
          d.setDate(d.getDate() + input.expiresInDays);
          return d;
        })()
      : undefined;
    const invitation = await this.deps.invitations.create({
      leagueId: input.leagueId,
      inviteCode: generateInviteCode(),
      inviteType: InviteType.LINK,
      status: InvitationStatus.PENDING,
      maxUses: input.maxUses ?? 0, // 0 = unlimited
      currentUses: 0,
      invitedBy: input.invitedBy,
      expiresAt,
    });
    this.logger?.info({
      action: 'leagueInvitation.generateLink.success',
      data: {
        invitationId: invitation.id,
        leagueId: input.leagueId,
        maxUses: invitation.maxUses,
      },
    }, 'Generated league invite link');
    return invitation;
  }

  /**
   * The league's outstanding invitations, newest first (#221): every PENDING invitation, plus
   * email invites that went EXPIRED unaccepted. An invite is outstanding until it is accepted or
   * cancelled; an expired email invite is listed so the commissioner can resend it.
   */
  async listOutstandingInvitations(leagueId: string): Promise<InvitationWithEmailState[]> {
    this.logger?.debug({
      action: 'leagueInvitation.listOutstanding.enter',
      data: { leagueId },
    }, 'Listing outstanding league invitations');
    const invitations = await this.deps.invitations.findOutstandingByLeague(leagueId);
    const emailInvitationIds = invitations
      .filter((invitation) => invitation.inviteType === InviteType.EMAIL)
      .map((invitation) => invitation.id);
    const emailStates = this.deps.email
      ? await this.deps.email.latestInviteStateByInvitation(emailInvitationIds)
      : new Map<string, EmailMessageState>();
    this.logger?.info({
      action: 'leagueInvitation.listOutstanding.success',
      data: { leagueId, invitationCount: invitations.length },
    }, 'Listed outstanding league invitations');
    return invitations.map((invitation) => ({
      invitation,
      emailState: emailStates.get(invitation.id) ?? null,
    }));
  }

  /**
   * Resends an outstanding email invitation (#221): a new invite code, so the old link stops
   * working, a fresh expiry, and the invitation email sent again. Join links cannot be resent.
   */
  async resendEmailInvitation(
    leagueId: string,
    invitationId: string,
    resentBy: string,
  ): Promise<InvitationWithEmailState> {
    this.logger?.debug({
      action: 'leagueInvitation.resend.enter',
      data: { leagueId, invitationId, resentBy },
    }, 'Resending league email invitation');
    const invitation = await this.deps.invitations.findById(invitationId);
    if (!invitation || invitation.leagueId !== leagueId) {
      this.logger?.warn({
        action: 'leagueInvitation.resend.notFound',
        data: { leagueId, invitationId },
      }, 'Cannot resend missing league invitation');
      throw new InvitationNotFoundError(invitationId);
    }
    if (invitation.inviteType !== InviteType.EMAIL || !invitation.email || !isOutstanding(invitation)) {
      this.logger?.warn({
        action: 'leagueInvitation.resend.notResendable',
        data: {
          leagueId,
          invitationId,
          inviteType: invitation.inviteType,
          status: invitation.status,
        },
      }, 'Cannot resend a join link or a settled invitation');
      throw new InvitationInvalidError(
        'Only an outstanding email invitation can be resent.',
        'LEAGUE_INVITATION_NOT_RESENDABLE',
      );
    }
    const [league, inviterName] = await Promise.all([
      this.deps.leagues.findById(leagueId),
      this.resolveInviterName(resentBy),
    ]);
    // The commissioner guard has found the league already; its name and code are the email's sender.
    if (!league) throw new LeagueNotFoundError(leagueId);
    this.requireActiveLeague(league, 'resend');
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + DEFAULT_INVITE_EXPIRY_DAYS);
    const renewed = await this.deps.invitations.update(invitation.id, {
      inviteCode: generateInviteCode(),
      status: InvitationStatus.PENDING,
      expiresAt,
    });
    const emailState = await this.queueLeagueInvitationEmail({
      invitationId: renewed.id,
      email: invitation.email,
      inviterName,
      league: {
        id: leagueId,
        name: league.name,
        leagueCode: league.leagueCode,
        plan: league.plan,
      },
      inviteCode: renewed.inviteCode,
      expiresAt,
    });
    this.logger?.info({
      action: 'leagueInvitation.resend.success',
      data: { leagueId, invitationId, resentBy },
    }, 'Resent league email invitation');
    return { invitation: renewed, emailState };
  }

  /** Cancels an invitation by code: a join link or an email invite (#221). It can no longer be accepted. */
  async revokeInviteLink(leagueId: string, inviteCode: string): Promise<void> {
    this.logger?.debug({
      action: 'leagueInvitation.revoke.enter',
      data: { leagueId, inviteCodeLength: inviteCode.length },
    }, 'Revoking league invite link');
    const invitation = await this.deps.invitations.findByCode(inviteCode);
    if (!invitation || invitation.leagueId !== leagueId) {
      this.logger?.warn({
        action: 'leagueInvitation.revoke.notFound',
        data: { leagueId, inviteCodeLength: inviteCode.length },
      }, 'Cannot revoke missing league invite link');
      throw new InvitationNotFoundError(inviteCode);
    }
    if (!isOutstanding(invitation)) {
      this.logger?.warn({
        action: 'leagueInvitation.revoke.notCancellable',
        data: { leagueId, invitationId: invitation.id, status: invitation.status },
      }, 'Cannot cancel an invitation that is already accepted or cancelled');
      throw new InvitationInvalidError(
        'Only an outstanding invitation can be cancelled.',
        'LEAGUE_INVITATION_NOT_CANCELLABLE',
      );
    }
    await this.deps.invitations.update(invitation.id, {
      status: InvitationStatus.REVOKED,
    });
    this.logger?.info({
      action: 'leagueInvitation.revoke.success',
      data: { leagueId, invitationId: invitation.id },
    }, 'Revoked league invite link');
  }

  /** Accepts an invitation by code, creating or reactivating a MEMBER membership. */
  async acceptInvitation(inviteCode: string, userId: string): Promise<LeagueMembership> {
    this.logger?.debug({
      action: 'leagueInvitation.accept.enter',
      data: { userId, inviteCodeLength: inviteCode.length },
    }, 'Accepting league invitation');
    const invitation = await this.deps.invitations.findByCode(inviteCode);
    if (!invitation) {
      this.logger?.warn({
        action: 'leagueInvitation.accept.notFound',
        data: { userId, inviteCodeLength: inviteCode.length },
      }, 'Cannot accept missing invitation');
      throw new InvitationNotFoundError(inviteCode);
    }
    if (invitation.status !== InvitationStatus.PENDING) {
      this.logger?.warn({
        action: 'leagueInvitation.accept.invalidStatus',
        data: {
          userId,
          invitationId: invitation.id,
          status: invitation.status,
        },
      }, 'Cannot accept invitation in non-pending status');
      throw new InvitationInvalidError(
        `Invitation is ${invitation.status.toLowerCase()}`,
        mapInvitationStatusCode(invitation.status),
      );
    }
    if (invitation.expiresAt && new Date() > invitation.expiresAt) {
      await this.deps.invitations.update(invitation.id, { status: InvitationStatus.EXPIRED });
      this.logger?.warn({
        action: 'leagueInvitation.accept.expired',
        data: { userId, invitationId: invitation.id },
      }, 'Cannot accept expired invitation');
      throw new InvitationInvalidError('Invitation has expired', 'LEAGUE_INVITATION_EXPIRED');
    }
    if (invitation.maxUses > 0 && invitation.currentUses >= invitation.maxUses) {
      this.logger?.warn({
        action: 'leagueInvitation.accept.exhausted',
        data: { userId, invitationId: invitation.id },
      }, 'Cannot accept exhausted invitation');
      throw new InvitationInvalidError(
        'Invitation has reached maximum uses',
        'LEAGUE_INVITATION_EXHAUSTED',
      );
    }
    if (invitation.inviteType === InviteType.EMAIL && invitation.email) {
      // An email invitation is for one person: a forwarded code must not let someone else in.
      // Anyone may use a LINK invitation, which is what it is for.
      const user = await this.deps.users.findById(userId);
      if (user?.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) {
        this.logger?.warn({
          action: 'leagueInvitation.accept.emailMismatch',
          data: { userId, invitationId: invitation.id },
        }, 'Cannot accept email invitation sent to a different address');
        throw new InvitationInvalidError(
          'This invitation was sent to a different email address. Sign in with that address to accept it.',
          'LEAGUE_INVITATION_EMAIL_MISMATCH',
        );
      }
    }
    // Fresh, not the task's membership cache (#1438): a member who left on another task moments
    // ago must be able to rejoin, not be told they are already a member.
    const existingMembership = await this.deps.memberships.findByLeagueAndUser(
      invitation.leagueId,
      userId,
      { fresh: true },
    );
    if (existingMembership) {
      if (existingMembership.status === LeagueMembershipStatus.ACTIVE) {
        this.logger?.warn({
          action: 'leagueInvitation.accept.alreadyMember',
          data: { userId, invitationId: invitation.id, leagueId: invitation.leagueId },
        }, 'Cannot accept invitation for existing active member');
        throw new InvitationInvalidError(
          'You are already a member of this league',
          'LEAGUE_ALREADY_MEMBER',
        );
      }
    }
    const league = await this.deps.leagues.findById(invitation.leagueId);
    if (!league) {
      this.logger?.warn({
        action: 'leagueInvitation.accept.leagueMissing',
        data: { userId, invitationId: invitation.id, leagueId: invitation.leagueId },
      }, 'Cannot accept invitation for missing league');
      throw new InvitationInvalidError('League no longer exists', 'LEAGUE_NOT_FOUND');
    }
    this.requireActiveLeague(league, 'accept');
    // Read outside the transaction, so the request's read of the joiner is shared (#2405).
    const joiner = await this.deps.users.findById(userId);
    // One transaction (#2405): the membership, the team and the use land together, and the use is
    // counted by the database, so a failed team step counts nothing and a link's last use goes to
    // one taker. The emails and the joined notice follow the commit, never a join that rolled back.
    const { membership, used } = await this.deps.joins.run(async (repos) => {
      const used = await repos.leagueInvitations.recordUse(invitation, { acceptedBy: userId, acceptedAt: new Date() });
      if (!used) {
        this.logger?.warn({
          action: 'leagueInvitation.accept.exhausted',
          data: { userId, invitationId: invitation.id },
        }, 'Cannot accept invitation another join used up');
        throw new InvitationInvalidError('Invitation has reached maximum uses', 'LEAGUE_INVITATION_EXHAUSTED');
      }
      const membership = existingMembership
        ? await repos.leagueMemberships.update(existingMembership.id, {
            role: LeagueRole.MEMBER,
            status: LeagueMembershipStatus.ACTIVE,
            joinedAt: new Date(),
          })
        : await repos.leagueMemberships.create({
            leagueId: invitation.leagueId,
            userId,
            role: LeagueRole.MEMBER,
            status: LeagueMembershipStatus.ACTIVE,
            joinedAt: new Date(),
          });
      await ensureDefaultSquadForLeagueMember({
        leagueId: invitation.leagueId,
        userId,
        squadRepo: repos.squads,
        squadMembershipRepo: repos.squadMemberships,
        owner: joiner,
        logger: this.logger,
      });
      return { membership, used };
    });
    await this.deliverLeagueJoinSuccessEmail({
      invitationId: invitation.id,
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      userId,
    });
    await this.deps.memberJoined.tellJoined(membership);
    this.logger?.info({
      action: 'leagueInvitation.accept.success',
      data: {
        userId,
        invitationId: invitation.id,
        leagueId: invitation.leagueId,
        membershipId: membership.id,
        currentUses: used.currentUses,
        markedAccepted: used.status === InvitationStatus.ACCEPTED,
      },
    }, 'Accepted league invitation');
    return membership;
  }

  private async deliverLeagueJoinSuccessEmail(input: {
    invitationId: string;
    league: EmailLeague;
    userId: string;
  }): Promise<void> {
    if (!this.deps.email || !this.deps.prisma) {
      this.logger?.debug({
        action: 'leagueInvitation.joinSuccessEmail.skipped',
        data: { invitationId: input.invitationId, leagueId: input.league.id },
      }, 'Skipped league join success email because dependencies are unavailable');
      return;
    }
    const [recipient, teamName, openContests] = await Promise.all([
      this.resolveRecipientUser(input.userId),
      this.resolveUserTeamName(input.league.id, input.userId),
      this.resolveOpenContests(input.invitationId, input.league),
    ]);
    if (!recipient) {
      this.logger?.warn({
        action: 'leagueInvitation.joinSuccessEmail.recipientMissing',
        data: {
          invitationId: input.invitationId,
          leagueId: input.league.id,
          userId: input.userId,
        },
      }, 'Skipped league join success email because recipient user was not found');
      return;
    }
    const templateKey = 'LEAGUE_JOIN_SUCCESS';
    try {
      await this.deps.email.send(templateKey, {
        to: recipient.to,
        about: input.invitationId,
        league: input.league,
        refs: { invitationId: input.invitationId },
        data: {
          userName: recipient.name,
          leagueName: input.league.name,
          leagueCode: input.league.leagueCode,
          teamName,
          leagueHomeUrl: buildLeagueHomeUrl(this.appBaseUrl, input.league.leagueCode),
          openContests,
        },
      });
      this.logger?.info({
        action: 'leagueInvitation.joinSuccessEmail.success',
        data: {
          invitationId: input.invitationId,
          leagueId: input.league.id,
          templateKey,
        },
      }, 'Queued league join success email');
    } catch (err) {
      this.logger?.error({
        action: 'leagueInvitation.joinSuccessEmail.failure',
        data: {
          invitationId: input.invitationId,
          leagueId: input.league.id,
          templateKey,
          error: errorMessage(err),
        },
      }, 'Failed to queue league join success email');
    }
  }

  /**
   * The league's open contests for the welcome email, linked. The member has already joined, so a
   * failed lookup is logged and the welcome goes without them rather than failing the join.
   */
  private async resolveOpenContests(invitationId: string, league: EmailLeague): Promise<Array<{ name: string; url: string }>> {
    try {
      return (await this.deps.contests.findOpenByLeague(league.id))
        .map((contest) => ({ name: contest.name, url: buildContestUrl(this.appBaseUrl, league.leagueCode, contest.id) }));
    } catch (err) {
      this.logger?.error({
        action: 'leagueInvitation.joinSuccessEmail.openContestsFailed',
        data: { invitationId, leagueId: league.id, error: errorMessage(err) },
      }, 'Failed to look up open contests for the league join success email; sending it without them');
      return [];
    }
  }

  private async resolveRecipientUser(
    userId: string,
  ): Promise<{ to: EmailRecipient; name: string } | null> {
    const user = await this.deps.users.findById(userId);
    if (!user) return null;
    const fullName = [user.firstName, user.lastName]
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
    return {
      to: emailRecipientOf(user),
      name: fullName || user.username || user.email,
    };
  }

  private async resolveUserTeamName(leagueId: string, userId: string): Promise<string | undefined> {
    if (!this.deps.prisma) return undefined;
    const squadMembership = await this.deps.prisma.squadMembership.findFirst({
      where: { leagueId, userId },
      select: {
        squad: {
          select: { name: true },
        },
      },
    });
    return squadMembership?.squad.name;
  }


  async getInvitationPreview(inviteCode: string): Promise<InvitationPreview> {
    this.logger?.debug({
      action: 'leagueInvitation.preview.enter',
      data: { inviteCodeLength: inviteCode.length },
    }, 'Loading league invitation preview');
    const invitation = await this.deps.invitations.findByCode(inviteCode);
    if (!invitation) {
      this.logger?.warn({
        action: 'leagueInvitation.preview.notFound',
        data: { inviteCodeLength: inviteCode.length },
      }, 'Cannot preview missing invitation');
      throw new InvitationNotFoundError(inviteCode);
    }

    const league = await this.deps.leagues.findById(invitation.leagueId);
    if (!league) {
      this.logger?.warn({
        action: 'leagueInvitation.preview.leagueMissing',
        data: { invitationId: invitation.id, leagueId: invitation.leagueId },
      }, 'Cannot preview invitation for missing league');
      throw new InvitationInvalidError('League no longer exists', 'LEAGUE_NOT_FOUND');
    }

    const preview = {
      inviteCode: invitation.inviteCode,
      status: invitation.status,
      league: {
        id: league.id,
        leagueCode: league.leagueCode,
        name: league.name,
      },
    };
    this.logger?.info({
      action: 'leagueInvitation.preview.success',
      data: { invitationId: invitation.id, leagueId: league.id, status: invitation.status },
    }, 'Loaded league invitation preview');
    return preview;
  }
}

/** Not yet accepted or cancelled. An email invite that expired unaccepted is still outstanding. */
function isOutstanding(invitation: LeagueInvitation): boolean {
  return invitation.status === InvitationStatus.PENDING
    || (invitation.status === InvitationStatus.EXPIRED && invitation.inviteType === InviteType.EMAIL);
}

/** Generates a short, URL-safe invite code. */
function generateInviteCode(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

export class InvitationNotFoundError extends Error {
  readonly code: ApiErrorCode = 'LEAGUE_INVITATION_NOT_FOUND';
  readonly statusCode = 404;

  constructor(code: string) {
    super(`Invitation not found: ${code}`);
    this.name = 'InvitationNotFoundError';
  }
}

export class InvitationInvalidError extends Error {
  code: ApiErrorCode;

  constructor(reason: string, code: ApiErrorCode = 'LEAGUE_INVITATION_INVALID') {
    super(reason);
    this.name = 'InvitationInvalidError';
    this.code = code;
  }
}

function mapInvitationStatusCode(status: InvitationStatus): ApiErrorCode {
  switch (status) {
    case InvitationStatus.ACCEPTED:
      return 'LEAGUE_INVITATION_ALREADY_ACCEPTED';
    case InvitationStatus.REVOKED:
      return 'LEAGUE_INVITATION_REVOKED';
    case InvitationStatus.EXPIRED:
      return 'LEAGUE_INVITATION_EXPIRED';
    case InvitationStatus.PENDING:
      return 'LEAGUE_INVITATION_INVALID';
  }
}
