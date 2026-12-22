/**
 * InvitationService — email invitations, invite links, and invitation acceptance.
 */

import type { Clock } from '../../core/clock';
import type {
  ContestRepository,
  EmailMessageState,
  InvitationEmailTransaction,
  LeagueInvitationRepository,
  LeagueJoinTransaction,
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  League,
  LeagueInvitation,
  LeagueMembership,
  TeamIconKey,
} from '@poolmaster/shared/domain';
import type { FastifyBaseLogger } from 'fastify';
import { isActiveLeague,
  EmailSubjectKind,
  assertNever,
  formatPersonName,
  InvitationState,
  InvitationStatus,
  invitationStateOf,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
  itemAt,
} from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { answeringAsRepeat } from '../../core/pending-invitation-race';
import { ensureDefaultSquadForLeagueMember } from '../squads/default-squad';
import { chosenSquadName, editSquadDetails } from '../squads/squad-name';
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
import type { ApiErrorCode } from '@poolmaster/contract';
import { DomainEventType, type DomainEvents } from '../domain-events';
import { errorMessage } from '../../core/error-message';
import {
  acceptRefusalOf,
  daysAfter,
  freshInviteTerms,
  inviteEmailRefusal,
  InvitationRefusal,
  newInviteCode,
  normalizeInviteEmail,
} from '../invitations/invitation-lifecycle';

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
/** A league's outstanding invitations, newest first, the join link to share, and when both were read. */
export interface OutstandingInvitations {
  invitations: InvitationWithEmailState[];
  joinLinkId: string | null;
  asOf: Date;
}

export interface InvitationWithEmailState {
  invitation: LeagueInvitation;
  emailState: EmailMessageState | null;
}

export interface SendInvitationsResult {
  sent: InvitationWithEmailState[];
  skippedMembers: string[];
  skippedDuplicates: string[];
}

/** The team a joiner chose on the join page (#3131); each part left out keeps the team's own. */
export interface JoiningTeamChoice {
  name?: string;
  iconKey?: TeamIconKey;
}

export interface InvitationPreview {
  inviteCode: string;
  /** Where it stands now, expiry included (#2411). */
  status: InvitationState;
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

const DEFAULT_INVITER_NAME = 'League commissioner';

/**
 * Everything InvitationService reads and writes (#211). It replaced a nine-parameter positional
 * constructor, where a dependency added mid-list silently shifted every argument after it.
 */
export interface InvitationServiceDeps {
  now: Clock;
  invitations: LeagueInvitationRepository;
  memberships: LeagueMembershipRepository;
  leagues: LeagueRepository;
  /** Writes a joiner's membership, team and the invitation's use together (#2405). */
  joins: LeagueJoinTransaction;
  users: UserRepository;
  /** The league's open contests, listed in the welcome email. */
  contests: Pick<ContestRepository, 'findOpenByLeague'>;
  /** A join's follow-ups (#3446): its commissioners' at-once email, queued in the join's transaction. */
  domainEvents: Pick<DomainEvents, 'collectEach'>;
  /** The joiner's team, named in the welcome email. */
  squadMemberships: Pick<SquadMembershipRepository, 'findByLeagueAndUserWithSquadName'>;
  email: EmailService;
  /**
   * Writes new email invitations and their invite emails together (#1357), so the two are never
   * written apart.
   */
  invitationEmails: InvitationEmailTransaction;
  logger?: FastifyBaseLogger;
  appBaseUrl?: string;
}

/** Owns league invitations: email invitations, invite links and accepting them. */
export class InvitationService {
  private readonly logger?: FastifyBaseLogger;
  private readonly appBaseUrl: string;

  constructor(private readonly deps: InvitationServiceDeps) {
    this.logger = deps.logger;
    this.appBaseUrl = deps.appBaseUrl ?? 'http://localhost:5173';
  }

  /**
   * Creates email invitations, skipping existing members and pending duplicates. The same paste
   * sent twice at once invites each address once: the losing request answers as a repeat (#2870).
   */
  async sendEmailInvitations(input: SendInvitationsInput): Promise<SendInvitationsResult> {
    return answeringAsRepeat(() => this.sendEmailInvitationsOnce(input));
  }

  private async sendEmailInvitationsOnce(input: SendInvitationsInput): Promise<SendInvitationsResult> {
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
    const normalised = input.emails.map(normalizeInviteEmail);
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
    const now = this.deps.now();
    const addresses = [...toInvite];
    const invitations = addresses.map((email): Omit<LeagueInvitation, 'createdAt' | 'updatedAt' | 'status'> & { email: string } => ({
      id: randomUUID(),
      leagueId: input.leagueId,
      email,
      ...freshInviteTerms(now),
      inviteType: InviteType.EMAIL,
      maxUses: 1,
      currentUses: 0,
      invitedBy: input.invitedBy,
    }));
    const { created, emailStates } = await this.createInvitationsWithEmails(invitations, invitations.map((invitation) => ({
      invitationId: invitation.id,
      email: invitation.email,
      inviterName,
      league: { id: input.leagueId, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      inviteCode: invitation.inviteCode,
      expiresAt: invitation.expiresAt ?? now,
      message: input.message,
    })));
    const sent = created.map((invitation, index): InvitationWithEmailState => ({ invitation, emailState: itemAt(emailStates, index, 'email state') }));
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
    invitations: readonly Omit<LeagueInvitation, 'createdAt' | 'updatedAt' | 'status'>[],
    invites: readonly LeagueInvitationEmail[],
  ): Promise<{ created: LeagueInvitation[]; emailStates: (EmailMessageState | null)[] }> {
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
    const queued = await this.deps.email.send('LEAGUE_MEMBER_INVITE', this.inviteEmail(input));
    return { status: queued.status, skipReason: queued.skipReason };
  }

  private inviteEmail(input: LeagueInvitationEmail): EmailSendInput<'LEAGUE_MEMBER_INVITE'> {
    return {
      to: { email: input.email },
      about: { kind: EmailSubjectKind.LEAGUE_INVITATION_CODE, leagueInvitationId: input.invitationId, inviteCode: input.inviteCode },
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
    if (isActiveLeague(league)) {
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

  /** The inviter by the one person-name rule; an inviter whose account is gone signs as the league's commissioner. */
  private async resolveInviterName(userId: string): Promise<string> {
    const user = await this.deps.users.findById(userId);
    return user ? formatPersonName(user) : DEFAULT_INVITER_NAME;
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
    const expiresAt = input.expiresInDays ? daysAfter(this.deps.now(), input.expiresInDays) : undefined;
    const invitation = await this.deps.invitations.create({
      leagueId: input.leagueId,
      inviteCode: newInviteCode(),
      inviteType: InviteType.LINK,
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
   * The league's outstanding invitations, newest first (#221): every PENDING one, past its expiry
   * or not. An invite is outstanding until it is accepted or cancelled; an expired email invite is
   * listed so the commissioner can resend it, and the DTO answers its state (#2411) as of `asOf`.
   * It names the join link to share (#3140): the newest join link still usable at `asOf`. Older ones
   * keep working until they are cancelled, and are listed with the rest.
   */
  async listOutstandingInvitations(leagueId: string): Promise<OutstandingInvitations> {
    this.logger?.debug({
      action: 'leagueInvitation.listOutstanding.enter',
      data: { leagueId },
    }, 'Listing outstanding league invitations');
    const invitations = await this.deps.invitations.findOutstandingByLeague(leagueId);
    const emailInvitationIds = invitations
      .filter((invitation) => invitation.inviteType === InviteType.EMAIL)
      .map((invitation) => invitation.id);
    const emailStates = await this.deps.email.latestInviteStateByInvitation(emailInvitationIds);
    this.logger?.info({
      action: 'leagueInvitation.listOutstanding.success',
      data: { leagueId, invitationCount: invitations.length },
    }, 'Listed outstanding league invitations');
    const asOf = this.deps.now();
    const joinLink = invitations.find((invitation) => invitation.inviteType === InviteType.LINK
      && invitationStateOf(invitation, asOf) === InvitationState.PENDING);
    return {
      invitations: invitations.map((invitation) => ({
        invitation,
        emailState: emailStates.get(invitation.id) ?? null,
      })),
      joinLinkId: joinLink?.id ?? null,
      asOf,
    };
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
      throw notResendableError();
    }
    const [league, inviterName] = await Promise.all([
      this.deps.leagues.findById(leagueId),
      this.resolveInviterName(resentBy),
    ]);
    // The commissioner guard has found the league already; its name and code are the email's sender.
    if (!league) throw new LeagueNotFoundError(leagueId);
    this.requireActiveLeague(league, 'resend');
    const terms = freshInviteTerms(this.deps.now());
    // Renewed only while still PENDING (#2981): an acceptance or revoke that committed since the
    // read above wins, and this resend is refused as a resend of a settled invitation is.
    const renewed = await this.deps.invitations.renewPending(invitation.id, terms);
    if (!renewed) {
      this.logger?.warn({
        action: 'leagueInvitation.resend.settledMeanwhile',
        data: { leagueId, invitationId },
      }, 'Cannot resend an invitation accepted or cancelled since it was read');
      throw notResendableError();
    }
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
      expiresAt: terms.expiresAt,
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
      throw notCancellableError();
    }
    // Revoked only while still PENDING (#2981): an acceptance that committed since the read above
    // wins, and this revoke is refused as a revoke of an accepted invitation is.
    if (!(await this.deps.invitations.revokePending(invitation.id))) {
      this.logger?.warn({
        action: 'leagueInvitation.revoke.settledMeanwhile',
        data: { leagueId, invitationId: invitation.id },
      }, 'Cannot cancel an invitation accepted or cancelled since it was read');
      throw notCancellableError();
    }
    this.logger?.info({
      action: 'leagueInvitation.revoke.success',
      data: { leagueId, invitationId: invitation.id },
    }, 'Revoked league invite link');
  }

  /**
   * Accepts an invitation by code, creating or reactivating a MEMBER membership. The joiner's
   * chosen team name and icon, when sent, are written in the same transaction as the join (#3131):
   * a name another team holds refuses the whole join, so it never half-succeeds.
   */
  async acceptInvitation(
    inviteCode: string,
    userId: string,
    team: JoiningTeamChoice = {},
  ): Promise<LeagueMembership> {
    const now = this.deps.now();
    const chosenName = chosenSquadName(team.name);
    this.logger?.debug({
      action: 'leagueInvitation.accept.enter',
      data: {
        userId,
        inviteCodeLength: inviteCode.length,
        hasTeamName: chosenName !== undefined,
        hasTeamIconKey: team.iconKey !== undefined,
      },
    }, 'Accepting league invitation');
    const invitation = await this.deps.invitations.findByCode(inviteCode);
    if (!invitation) {
      this.logger?.warn({
        action: 'leagueInvitation.accept.notFound',
        data: { userId, inviteCodeLength: inviteCode.length },
      }, 'Cannot accept missing invitation');
      throw new InvitationNotFoundError(inviteCode);
    }
    // An emailed invitation is for one person; anyone may use a shared link, which is what it is for.
    const invitedEmail = invitation.inviteType === InviteType.EMAIL ? invitation.email ?? null : null;
    const refusal = acceptRefusalOf(
      { ...invitation, uses: { max: invitation.maxUses, current: invitation.currentUses } },
      now,
    ) ?? (invitedEmail === null
      ? null
      : inviteEmailRefusal(invitedEmail, (await this.deps.users.findById(userId))?.email));
    if (refusal) {
      this.logger?.warn({
        action: 'leagueInvitation.accept.refused',
        data: { userId, invitationId: invitation.id, refusal },
      }, 'Cannot accept league invitation');
      throw refusedInvitationError(refusal);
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
    // one taker. The welcome email follows the commit, never a join that rolled back; the
    // commissioners' joined notice is a job the join writes in its own transaction (#3446).
    const followUps = await this.deps.domainEvents.collectEach([{ type: DomainEventType.LEAGUE_MEMBER_JOINED, leagueId: invitation.leagueId, userId }], (event) => event.userId);
    const { membership, used } = await this.deps.joins.run(async (repos) => {
      // The league's row lock first, then the membership read behind it (#2948): of two joins of
      // one person sent at once (a link twice, or a link and a co-owner invitation, which takes
      // the same lock), the second waits here and finds them a member, as a join sent again
      // afterwards does, instead of reactivating a former member twice. Fresh, not the task's
      // membership cache (#1438): a member who left on another task moments ago may rejoin.
      await repos.leagueMemberships.lockLeague(invitation.leagueId);
      const existingMembership = await repos.leagueMemberships.findByLeagueAndUser(
        invitation.leagueId,
        userId,
        { fresh: true },
      );
      if (existingMembership?.status === LeagueMembershipStatus.ACTIVE) {
        this.logger?.warn({
          action: 'leagueInvitation.accept.alreadyMember',
          data: { userId, invitationId: invitation.id, leagueId: invitation.leagueId },
        }, 'Cannot accept invitation for existing active member');
        throw new InvitationInvalidError(
          'You are already a member of this league',
          'LEAGUE_ALREADY_MEMBER',
        );
      }
      // Only a one-person emailed invite records who accepted it; a shared link keeps no acceptor (#2411).
      const acceptance = invitation.inviteType === InviteType.EMAIL ? { acceptedBy: userId, acceptedAt: now } : null;
      const used = await repos.leagueInvitations.recordUse(invitation, acceptance);
      if (!used) {
        // Another request settled it since the read above: a revoke, or the uses it had left
        // taken (its last use also marks it ACCEPTED, which is still "used up" to this caller) (#2981).
        const current = await repos.leagueInvitations.findById(invitation.id);
        const settled = current?.status === InvitationStatus.REVOKED || !current
          ? InvitationRefusal.REVOKED
          : InvitationRefusal.EXHAUSTED;
        this.logger?.warn({
          action: 'leagueInvitation.accept.settledMeanwhile',
          data: { userId, invitationId: invitation.id, refusal: settled },
        }, 'Cannot accept invitation another request settled');
        throw refusedInvitationError(settled);
      }
      const membership = existingMembership
        ? await repos.leagueMemberships.rejoinAsMember(existingMembership.id, now) ?? alreadyMemberError()
        : await repos.leagueMemberships.create({
            leagueId: invitation.leagueId,
            userId,
            role: LeagueRole.MEMBER,
            joinedAt: now,
          });
      const squad = await ensureDefaultSquadForLeagueMember({
        now: now,
        leagueId: invitation.leagueId,
        userId,
        squadRepo: repos.squads,
        squadMembershipRepo: repos.squadMemberships,
        owner: joiner,
        chosen: { name: chosenName, iconKey: team.iconKey },
        logger: this.logger,
      });
      // A team made just now already carries the choice; one reused or reactivated is edited here.
      const renames = chosenName !== undefined && chosenName !== squad.name;
      const changesIcon = team.iconKey !== undefined && team.iconKey !== squad.iconKey;
      if (renames || changesIcon) {
        // Refused inside the transaction, so a taken name rolls back the join itself (#3131).
        await editSquadDetails(repos.squads, squad.id, {
          ...(renames ? { name: chosenName } : {}),
          ...(changesIcon ? { iconKey: team.iconKey } : {}),
        });
      }
      return { membership, used };
    }, ({ membership: joined }) => followUps.jobsFor([joined.userId]));
    followUps.queued();
    await this.deliverLeagueJoinSuccessEmail({
      invitationId: invitation.id,
      league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
      userId,
    });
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
        about: { kind: EmailSubjectKind.LEAGUE_INVITATION, leagueInvitationId: input.invitationId },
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
    return { to: emailRecipientOf(user), name: formatPersonName(user) };
  }

  private async resolveUserTeamName(leagueId: string, userId: string): Promise<string | undefined> {
    const squadMembership = await this.deps.squadMemberships.findByLeagueAndUserWithSquadName(leagueId, userId);
    return squadMembership?.squadName;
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
      status: invitationStateOf(invitation, this.deps.now()),
      league: {
        id: league.id,
        leagueCode: league.leagueCode,
        name: league.name,
      },
    };
    this.logger?.info({
      action: 'leagueInvitation.preview.success',
      data: { invitationId: invitation.id, leagueId: league.id, status: preview.status },
    }, 'Loaded league invitation preview');
    return preview;
  }
}

/** Not yet accepted or cancelled. An invite past its expiry is still outstanding, so it can be resent. */
function isOutstanding(invitation: LeagueInvitation): boolean {
  return invitation.status === InvitationStatus.PENDING;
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

  constructor(reason: string, code: ApiErrorCode) {
    super(reason);
    this.name = 'InvitationInvalidError';
    this.code = code;
  }
}

/** A former member's membership that was ACTIVE by the time of the write: they are a member already. */
function alreadyMemberError(): never {
  throw new InvitationInvalidError('You are already a member of this league', 'LEAGUE_ALREADY_MEMBER');
}

/** Resend refused: the invitation is no longer an outstanding email invitation. */
function notResendableError(): InvitationInvalidError {
  return new InvitationInvalidError('Only an outstanding email invitation can be resent.', 'LEAGUE_INVITATION_NOT_RESENDABLE');
}

/** Cancel refused: the invitation is no longer outstanding. */
function notCancellableError(): InvitationInvalidError {
  return new InvitationInvalidError('Only an outstanding invitation can be cancelled.', 'LEAGUE_INVITATION_NOT_CANCELLABLE');
}

/** A refusal from the shared accept guard, as this module's error. */
function refusedInvitationError(refusal: InvitationRefusal): InvitationInvalidError {
  switch (refusal) {
    case InvitationRefusal.ACCEPTED:
      return new InvitationInvalidError('Invitation is accepted', 'LEAGUE_INVITATION_ALREADY_ACCEPTED');
    case InvitationRefusal.REVOKED:
      return new InvitationInvalidError('Invitation is revoked', 'LEAGUE_INVITATION_REVOKED');
    case InvitationRefusal.EXPIRED:
      return new InvitationInvalidError('Invitation has expired', 'LEAGUE_INVITATION_EXPIRED');
    case InvitationRefusal.EXHAUSTED:
      return new InvitationInvalidError('Invitation has reached maximum uses', 'LEAGUE_INVITATION_EXHAUSTED');
    case InvitationRefusal.EMAIL_MISMATCH:
      return new InvitationInvalidError(
        'This invitation was sent to a different email address. Sign in with that address to accept it.',
        'LEAGUE_INVITATION_EMAIL_MISMATCH',
      );
    default:
      return assertNever(refusal, 'invitation refusal');
  }
}
