import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { MemberJoinedAtOnceJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/member-joined-job';
import { expect } from '@jest/globals';
import {
  BackgroundJobType,
  LeagueStatus,
  ContestStatus,
  InvitationStatus,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  type Contest,
  type League,
  type User,
  SquadStatus,
} from '@poolmaster/shared/domain';
import {
  InvitationInvalidError,
  InvitationNotFoundError,
  InvitationService,
} from '../../../packages/core-api/src/modules/leagues/invitation-service';
import type {
  MailDeliveryMessage,
  MailDeliveryProvider,
} from '../../../packages/core-api/src/modules/email/mail-delivery';
import { MemberJoinedNotices } from '../../../packages/core-api/src/modules/notifications/member-joined-notices';
import { inMemoryLeagueWorld, type InMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { expectDefined } from '../../support/expect-defined';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { inMemoryEmailMessages, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { buildContest } from '../../factories';

/**
 * League invitation use cases — invite by email, invite link, revoke, preview, accept — against
 * the in-memory league world, asserting the memberships, squads and invitation states each one
 * leaves behind.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function recordingMail(options: { failFor?: string } = {}) {
  const sent: MailDeliveryMessage[] = [];
  const provider: MailDeliveryProvider = {
    providerName: 'smtp',
    send: async (message) => {
      if (options.failFor && message.to === options.failFor) {
        throw new Error('SMTP refused recipient');
      }
      sent.push(message);
      return { provider: 'smtp' };
    },
  };
  return { provider, sent };
}

function setup(options: {
  mail?: MailDeliveryProvider;
  outbox?: InMemoryEmailMessages;
  appBaseUrl?: string;
  contests?: Contest[];
  contestsFail?: boolean;
} = {}) {
  const world = inMemoryLeagueWorld();
  const commissioner = world.addUser({ firstName: 'Casey', lastName: 'Commish' });
  const league = world.addLeague({ name: 'Office Pool', leagueCode: 'OFFICE' });
  world.addMember({ league, user: commissioner, role: LeagueRole.COMMISSIONER });
  const outbox = options.outbox ?? inMemoryEmailMessages();
  // The service always has an email service (#2637); a test about something else gets a quiet one.
  const email = emailServiceOver(options.mail ?? recordingMail().provider, outbox);
  const appBaseUrl = options.appBaseUrl ?? 'http://localhost:5173';

  const service = calledVia(new InvitationService({ now: () => new Date(),
    invitations: world.leagueInvitations,
    memberships: world.memberships,
    leagues: world.leagues,
    joins: world.joins,
    users: world.users,
    contests: {
      findOpenByLeague: async (leagueId: string) => {
        if (options.contestsFail) throw new Error('contest lookup timed out');
        return (options.contests ?? [])
          .filter((contest) => contest.leagueId === leagueId && contest.status === ContestStatus.OPEN)
          .map(({ id, name }) => ({ id, name }));
      },
    },
    domainEvents: testDomainEvents(),
    email,
    invitationEmails: world.invitationEmails(outbox),
    squadMemberships: world.squadMemberships,
    ...(options.appBaseUrl ? { appBaseUrl: options.appBaseUrl } : {}),
  }), viaMemberRequest);
  const notices = new MemberJoinedNotices({
    memberships: world.memberships,
    leagues: world.leagues,
    squadMemberships: world.squadMemberships,
    users: world.users,
    email,
    appBaseUrl,
  });
  /** Runs the at-once joined email jobs the joins queued (#3446), as the job runner does. */
  const runJoinedJobs = async () => {
    for (const job of world.queuedJobs.filter((queued) => queued.type === BackgroundJobType.LEAGUE_MEMBER_JOINED_EMAIL)) {
      const { leagueId, userId } = MemberJoinedAtOnceJobPayloadSchema.parse(job.payload);
      await notices.tellJoined(leagueId, userId);
    }
  };
  return { world, commissioner, league, service, runJoinedJobs };
}

function seedInvitation(
  world: InMemoryLeagueWorld,
  league: League,
  invitedBy: User,
  overrides: Partial<Parameters<InMemoryLeagueWorld['tables']['leagueInvitations']['insert']>[0]> = {},
) {
  return world.tables.leagueInvitations.insert({
    leagueId: league.id,
    email: 'invitee@example.com',
    inviteCode: `code${world.tables.leagueInvitations.rows.size + 1}`,
    inviteType: InviteType.EMAIL,
    status: InvitationStatus.PENDING,
    maxUses: 1,
    currentUses: 0,
    invitedBy: invitedBy.id,
    expiresAt: new Date(Date.now() + DAY_MS),
    ...overrides,
  });
}

describe('InvitationService — inviting by email', () => {
  it('creates one single-use PENDING invitation per address, normalised to lower case, expiring in seven days', async () => {
    const { commissioner, league, service } = setup();
    const before = Date.now();

    const result = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['  Alex@Example.com ', 'blair@example.com'],
      invitedBy: commissioner.id,
    });

    expect(result.sent.map(({ invitation }) => invitation.email)).toEqual(['alex@example.com', 'blair@example.com']);
    for (const { invitation } of result.sent) {
      expect(invitation).toMatchObject({
        inviteType: InviteType.EMAIL,
        status: InvitationStatus.PENDING,
        maxUses: 1,
        currentUses: 0,
      });
      expect(invitation.inviteCode).toMatch(/^[0-9a-f]{12}$/);
      const expiresIn = expectDefined(invitation.expiresAt).getTime() - before;
      expect(expiresIn).toBeGreaterThan(7 * DAY_MS - 60_000);
      expect(expiresIn).toBeLessThan(7 * DAY_MS + 60 * 60 * 1000 + 60_000);
    }
  });

  it('skips an address with a pending invitation, including the same address twice in one batch in different case', async () => {
    const { world, commissioner, league, service } = setup();
    seedInvitation(world, league, commissioner, { email: 'pending@example.com' });

    const result = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['pending@example.com', 'new@example.com', 'NEW@example.com'],
      invitedBy: commissioner.id,
    });

    expect(result.sent.map(({ invitation }) => invitation.email)).toEqual(['new@example.com']);
    expect(result.skippedDuplicates).toEqual(['pending@example.com', 'new@example.com']);
  });

  it('skips an address that belongs to an active member and reports it in skippedMembers instead of inviting them', async () => {
    const { world, commissioner, league, service } = setup();
    const member = world.addUser({ email: 'member@example.com' });
    world.addMember({ league, user: member });

    const result = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['Member@Example.com', 'outsider@example.com'],
      invitedBy: commissioner.id,
    });

    expect(result.skippedMembers).toEqual(['member@example.com']);
    expect(result.sent.map(({ invitation }) => invitation.email)).toEqual(['outsider@example.com']);
  });

  it('invites a removed member again, because only active members are skipped', async () => {
    const { world, commissioner, league, service } = setup();
    const former = world.addUser({ email: 'former@example.com' });
    const { membership } = world.addMember({ league, user: former });
    world.tables.memberships.patch(membership.id, { status: LeagueMembershipStatus.INACTIVE });

    const result = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['former@example.com'],
      invitedBy: commissioner.id,
    });

    expect(result.sent).toHaveLength(1);
    expect(result.skippedMembers).toEqual([]);
  });

  it('re-invites an address whose earlier invitation was revoked', async () => {
    const { world, commissioner, league, service } = setup();
    seedInvitation(world, league, commissioner, { email: 'again@example.com', status: InvitationStatus.REVOKED });

    const result = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['again@example.com'],
      invitedBy: commissioner.id,
    });

    expect(result.sent).toHaveLength(1);
  });

  it('emails each invitee a link to /invite/<code> on the app base URL, signed with the inviter\'s full name', async () => {
    const mail = recordingMail();
    const { commissioner, league, service } = setup({ mail: mail.provider, appBaseUrl: 'https://pool.example.com///' });

    const { sent } = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['alex@example.com'],
      invitedBy: commissioner.id,
      message: 'Join us for the Masters',
    });

    await deliverQueuedEmail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({
      to: 'alex@example.com',
      metadata: { templateKey: 'LEAGUE_MEMBER_INVITE', invitationId: sent[0].invitation.id },
    });
    expect(mail.sent[0].text).toContain(`https://pool.example.com/invite/${sent[0].invitation.inviteCode}`);
    expect(mail.sent[0].text).toContain('Casey Commish');
    expect(mail.sent[0].text).toContain('Office Pool');
    expect(mail.sent[0].text).toContain('Join us for the Masters');
  });

  it.each([
    ['username when the inviter has no name', { firstName: ' ', lastName: '' }, 'casey-handle'],
    ['email when the inviter has neither name nor username', { firstName: '', lastName: '', username: '' }, 'casey@example.com'],
  ])('signs the invitation with the %s', async (_case, overrides, expected) => {
    const mail = recordingMail();
    const { world, league, service } = setup({ mail: mail.provider });
    const inviter = world.addUser({ username: 'casey-handle', email: 'casey@example.com', ...overrides });

    await service.sendEmailInvitations({ leagueId: league.id, emails: ['x@example.com'], invitedBy: inviter.id });
    await deliverQueuedEmail();

    expect(mail.sent[0].text).toContain(expected);
  });

  it('signs the invitation "League commissioner" when the inviter account cannot be found', async () => {
    const mail = recordingMail();
    const { league, service } = setup({ mail: mail.provider });

    await service.sendEmailInvitations({ leagueId: league.id, emails: ['x@example.com'], invitedBy: 'gone-user' });

    await deliverQueuedEmail();
    expect(mail.sent[0].text).toContain('League commissioner');
  });

  it('keeps the stored invitation when the mail provider refuses its email, which waits in the outbox for a retry', async () => {
    const mail = recordingMail({ failFor: 'bounce@example.com' });
    const { world, commissioner, league, service } = setup({ mail: mail.provider });

    const result = await service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['bounce@example.com'],
      invitedBy: commissioner.id,
    });
    await deliverQueuedEmail();

    const [stored] = world.tables.leagueInvitations.where(() => true);
    expect(result.sent).toEqual([{ invitation: stored, emailState: { status: 'QUEUED', skipReason: undefined } }]);
    expect(mail.sent).toHaveLength(0);
  });

  it('creates none of the paste\'s invitations when their emails cannot be queued, so the same paste again invites and emails everyone', async () => {
    const mail = recordingMail();
    const outbox = inMemoryEmailMessages();
    const { world, commissioner, league, service } = setup({ mail: mail.provider, outbox });
    const paste = { leagueId: league.id, emails: ['alice@example.com', 'bob@example.com'], invitedBy: commissioner.id };
    const recordMany = jest.spyOn(outbox, 'recordMany').mockRejectedValueOnce(new Error('database unavailable'));

    await expect(service.sendEmailInvitations(paste)).rejects.toThrow('database unavailable');
    expect(world.tables.leagueInvitations.where(() => true)).toEqual([]);

    recordMany.mockRestore();
    const again = await service.sendEmailInvitations(paste);
    await deliverQueuedEmail();

    expect(again.skippedDuplicates).toEqual([]);
    expect(again.sent.map(({ invitation, emailState }) => [invitation.email, emailState?.status]))
      .toEqual([['alice@example.com', 'QUEUED'], ['bob@example.com', 'QUEUED']]);
    expect(world.tables.leagueInvitations.where(() => true).map((row) => row.email)).toEqual(['alice@example.com', 'bob@example.com']);
    expect(mail.sent.map((message) => message.to).sort()).toEqual(['alice@example.com', 'bob@example.com']);
  });
});

describe('InvitationService — invite links', () => {
  it('creates an unlimited, non-expiring LINK invitation when no limits are given', async () => {
    const { commissioner, league, service } = setup();

    const link = await service.generateInviteLink({ leagueId: league.id, invitedBy: commissioner.id });

    expect(link).toMatchObject({ inviteType: InviteType.LINK, maxUses: 0, status: InvitationStatus.PENDING });
    expect(link.expiresAt).toBeUndefined();
    expect(link.email).toBeUndefined();
  });

  it('sets the use limit and an expiry the given number of days out', async () => {
    const { commissioner, league, service } = setup();
    const before = Date.now();

    const link = await service.generateInviteLink({
      leagueId: league.id,
      invitedBy: commissioner.id,
      expiresInDays: 3,
      maxUses: 5,
    });

    expect(link.maxUses).toBe(5);
    expect(expectDefined(link.expiresAt).getTime() - before).toBeGreaterThan(3 * DAY_MS - 60 * 60 * 1000 - 60_000);
    expect(expectDefined(link.expiresAt).getTime() - before).toBeLessThan(3 * DAY_MS + 60 * 60 * 1000 + 60_000);
  });

  it('lets several people join through one link until its use limit, then marks it ACCEPTED and refuses the next', async () => {
    const { world, commissioner, league, service } = setup();
    const link = await service.generateInviteLink({ leagueId: league.id, invitedBy: commissioner.id, maxUses: 2 });
    const [first, second, third] = [world.addUser(), world.addUser(), world.addUser()];

    await service.acceptInvitation(link.inviteCode, first.id);
    expect(world.tables.leagueInvitations.get(link.id)).toMatchObject({ currentUses: 1, status: InvitationStatus.PENDING });
    await service.acceptInvitation(link.inviteCode, second.id);
    expect(world.tables.leagueInvitations.get(link.id)).toMatchObject({ currentUses: 2, status: InvitationStatus.ACCEPTED });

    await expect(service.acceptInvitation(link.inviteCode, third.id))
      .rejects.toMatchObject({ code: 'LEAGUE_INVITATION_ALREADY_ACCEPTED' });
    expect(world.membershipOf(league.id, third.id)).toBeNull();
  });

  it('keeps an unlimited link PENDING however many people join through it', async () => {
    const { world, commissioner, league, service } = setup();
    const link = await service.generateInviteLink({ leagueId: league.id, invitedBy: commissioner.id });

    for (let index = 0; index < 3; index += 1) {
      await service.acceptInvitation(link.inviteCode, world.addUser().id);
    }

    expect(world.tables.leagueInvitations.get(link.id)).toMatchObject({ currentUses: 3, status: InvitationStatus.PENDING });
  });

  it('refuses a link whose uses are already exhausted with LEAGUE_INVITATION_EXHAUSTED', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { inviteType: InviteType.LINK, maxUses: 2, currentUses: 2 });

    await expect(service.acceptInvitation(invitation.inviteCode, world.addUser().id))
      .rejects.toMatchObject({ code: 'LEAGUE_INVITATION_EXHAUSTED' });
  });
});

describe('InvitationService — revoking', () => {
  it('revokes a pending invitation so it can no longer be accepted', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner);

    await service.revokeInviteLink(league.id, invitation.inviteCode);

    expect(world.tables.leagueInvitations.get(invitation.id)?.status).toBe(InvitationStatus.REVOKED);
    await expect(service.acceptInvitation(invitation.inviteCode, world.addUser().id))
      .rejects.toMatchObject({ code: 'LEAGUE_INVITATION_REVOKED' });
  });

  it('refuses to revoke another league\'s invitation as not found, leaving it pending', async () => {
    const { world, commissioner, service } = setup();
    const otherLeague = world.addLeague();
    const invitation = seedInvitation(world, otherLeague, commissioner);
    const ownLeague = world.addLeague();

    await expect(service.revokeInviteLink(ownLeague.id, invitation.inviteCode)).rejects.toBeInstanceOf(InvitationNotFoundError);
    expect(world.tables.leagueInvitations.get(invitation.id)?.status).toBe(InvitationStatus.PENDING);
  });

  it('refuses to revoke an unknown code as not found', async () => {
    const { league, service } = setup();
    await expect(service.revokeInviteLink(league.id, 'unknown')).rejects.toThrow('Invitation not found: unknown');
  });
});

describe('InvitationService — accepting', () => {
  it('makes a newcomer an ACTIVE MEMBER with a team of their own and marks the email invitation ACCEPTED by them', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner);
    const newcomer = world.addUser({ firstName: 'Nia', lastName: 'New', email: 'invitee@example.com' });

    const membership = await service.acceptInvitation(invitation.inviteCode, newcomer.id);

    expect(membership).toMatchObject({ role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE });
    expect(world.squadMembershipOf(league.id, newcomer.id)?.status).toBe(SquadMembershipStatus.ACTIVE);
    expect(world.tables.leagueInvitations.get(invitation.id)).toMatchObject({
      status: InvitationStatus.ACCEPTED,
      currentUses: 1,
      acceptedBy: newcomer.id,
    });
  });

  it('refuses an active member with LEAGUE_ALREADY_MEMBER without consuming a use of the invitation', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { inviteType: InviteType.LINK, maxUses: 0 });

    await expect(service.acceptInvitation(invitation.inviteCode, commissioner.id))
      .rejects.toMatchObject({ code: 'LEAGUE_ALREADY_MEMBER' });
    expect(world.tables.leagueInvitations.get(invitation.id)?.currentUses).toBe(0);
    expect(world.membershipOf(league.id, commissioner.id)?.role).toBe(LeagueRole.COMMISSIONER);
  });

  it('brings a removed member back as an ACTIVE MEMBER on their original, reactivated team, dated by this join on both memberships', async () => {
    const { world, commissioner, league, service } = setup();
    const former = world.addUser({ email: 'invitee@example.com' });
    const { membership, squad } = world.addMember({ league, user: former, role: LeagueRole.COMMISSIONER });
    world.tables.memberships.patch(membership.id, { status: LeagueMembershipStatus.INACTIVE });
    const formerSquadMembership = expectDefined(world.squadMembershipOf(league.id, former.id));
    world.tables.squadMemberships.patch(formerSquadMembership.id, { status: SquadMembershipStatus.INACTIVE });
    world.tables.squads.patch(squad.id, { status: SquadStatus.INACTIVE });
    const firstJoin = new Date('2024-03-01T12:00:00.000Z');
    world.tables.memberships.patch(membership.id, { joinedAt: firstJoin });
    world.tables.squadMemberships.patch(formerSquadMembership.id, { joinedAt: firstJoin });
    const invitation = seedInvitation(world, league, commissioner);

    const rejoined = await service.acceptInvitation(invitation.inviteCode, former.id);

    expect(rejoined.id).toBe(membership.id);
    expect(world.membershipOf(league.id, former.id)).toMatchObject({
      role: LeagueRole.MEMBER,
      status: LeagueMembershipStatus.ACTIVE,
    });
    expect(world.squadMembershipOf(league.id, former.id)).toMatchObject({
      squadId: squad.id,
      status: SquadMembershipStatus.ACTIVE,
    });
    expect(world.tables.squads.get(squad.id)?.status).toBe(SquadStatus.ACTIVE);
    // The latest join (#2408): the commissioners' join email counts a rejoin as today's join.
    expect(world.membershipOf(league.id, former.id)?.joinedAt.getTime()).toBeGreaterThan(firstJoin.getTime());
    expect(world.squadMembershipOf(league.id, former.id)?.joinedAt.getTime()).toBeGreaterThan(firstJoin.getTime());
  });

  it('refuses a past-expiry invitation with LEAGUE_INVITATION_EXPIRED every time, and writes nothing to it', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { expiresAt: new Date(Date.now() - 1000) });
    const user = world.addUser();

    await expect(service.acceptInvitation(invitation.inviteCode, user.id))
      .rejects.toMatchObject({ code: 'LEAGUE_INVITATION_EXPIRED', message: 'Invitation has expired' });
    expect(world.tables.leagueInvitations.get(invitation.id)?.status).toBe(InvitationStatus.PENDING);
    await expect(service.acceptInvitation(invitation.inviteCode, user.id))
      .rejects.toMatchObject({ code: 'LEAGUE_INVITATION_EXPIRED', message: 'Invitation has expired' });
    expect(world.membershipOf(league.id, user.id)).toBeNull();
  });

  it('refuses an already-accepted invitation with LEAGUE_INVITATION_ALREADY_ACCEPTED', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { status: InvitationStatus.ACCEPTED });

    const attempt = service.acceptInvitation(invitation.inviteCode, world.addUser().id);

    await expect(attempt).rejects.toBeInstanceOf(InvitationInvalidError);
    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_ALREADY_ACCEPTED' });
  });

  it('refuses an unknown invite code with InvitationNotFoundError', async () => {
    const { world, service } = setup();
    await expect(service.acceptInvitation('nope', world.addUser().id)).rejects.toBeInstanceOf(InvitationNotFoundError);
  });

  it('refuses an invitation whose league no longer exists with LEAGUE_NOT_FOUND and creates no membership', async () => {
    const { world, commissioner, service } = setup();
    const doomed = world.addLeague();
    const invitation = seedInvitation(world, doomed, commissioner);
    world.tables.leagues.remove(doomed.id);
    const user = world.addUser({ email: 'invitee@example.com' });

    await expect(service.acceptInvitation(invitation.inviteCode, user.id))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
    expect(world.membershipOf(doomed.id, user.id)).toBeNull();
  });

  it('emails the new member a welcome naming their team and linking to the league home', async () => {
    const mail = recordingMail();
    const { world, commissioner, league, service } = setup({ mail: mail.provider });
    const invitation = seedInvitation(world, league, commissioner, { email: 'nia@example.com' });
    const newcomer = world.addUser({ firstName: 'Nia', lastName: 'New', email: 'nia@example.com' });

    await service.acceptInvitation(invitation.inviteCode, newcomer.id);

    await deliverQueuedEmail();
    const welcomes = mail.sent.filter((message) => message.to === 'nia@example.com');
    expect(welcomes).toHaveLength(1);
    expect(welcomes[0]).toMatchObject({ metadata: { templateKey: 'LEAGUE_JOIN_SUCCESS' } });
    expect(welcomes[0].text).toContain('Nia New');
    expect(welcomes[0].text).toContain('/league/OFFICE');
  });

  it("lists the league's open contests in the welcome, each linking to its page, leaving out drafts, closed contests and other leagues'", async () => {
    const mail = recordingMail();
    const contests: Contest[] = [];
    const { world, commissioner, league, service } = setup({ mail: mail.provider, appBaseUrl: 'https://app.example.test', contests });
    const other = world.addLeague();
    contests.push(
      buildContest({ id: 'masters', leagueId: league.id, name: 'Masters Pick 6', status: ContestStatus.OPEN }),
      buildContest({ id: 'draft', leagueId: league.id, name: 'Draft Pool', status: ContestStatus.DRAFT }),
      buildContest({ id: 'live', leagueId: league.id, name: 'Live Pool', status: ContestStatus.ACTIVE }),
      buildContest({ id: 'derby', leagueId: league.id, name: 'Derby Squares', status: ContestStatus.OPEN }),
      buildContest({ id: 'elsewhere', leagueId: other.id, name: 'Elsewhere Pool', status: ContestStatus.OPEN }),
    );
    const invitation = seedInvitation(world, league, commissioner, { email: 'nia@example.com' });
    const newcomer = world.addUser({ firstName: 'Nia', lastName: 'New', email: 'nia@example.com' });

    await service.acceptInvitation(invitation.inviteCode, newcomer.id);

    await deliverQueuedEmail();
    const text = expectDefined(mail.sent.find((message) => message.to === 'nia@example.com')).text;
    expect(text).toContain([
      'Open for entries:',
      'Masters Pick 6: https://app.example.test/league/OFFICE/contests/masters',
      'Derby Squares: https://app.example.test/league/OFFICE/contests/derby',
    ].join('\n'));
    expect(text).not.toContain('Draft Pool');
    expect(text).not.toContain('Live Pool');
    expect(text).not.toContain('Elsewhere Pool');
  });

  it('leaves the open contests out of the welcome when the league has none', async () => {
    const mail = recordingMail();
    const { world, commissioner, league, service } = setup({ mail: mail.provider });
    const invitation = seedInvitation(world, league, commissioner, { email: 'nia@example.com' });
    const newcomer = world.addUser({ email: 'nia@example.com' });

    await service.acceptInvitation(invitation.inviteCode, newcomer.id);

    await deliverQueuedEmail();
    expect(expectDefined(mail.sent.find((message) => message.to === 'nia@example.com')).text).not.toContain('Open for entries');
  });

  it('still completes the join when the welcome email fails to send', async () => {
    const mail = recordingMail({ failFor: 'nia@example.com' });
    const { world, commissioner, league, service } = setup({ mail: mail.provider });
    const invitation = seedInvitation(world, league, commissioner, { email: 'nia@example.com' });
    const newcomer = world.addUser({ email: 'nia@example.com' });

    await expect(service.acceptInvitation(invitation.inviteCode, newcomer.id)).resolves.toMatchObject({
      status: LeagueMembershipStatus.ACTIVE,
    });
    expect(world.tables.leagueInvitations.get(invitation.id)?.status).toBe(InvitationStatus.ACCEPTED);
  });

  it('still completes the join, and sends the welcome without open contests, when looking up the contests fails', async () => {
    const mail = recordingMail();
    const { world, commissioner, league, service } = setup({ mail: mail.provider, contestsFail: true });
    const invitation = seedInvitation(world, league, commissioner, { email: 'nia@example.com' });
    const newcomer = world.addUser({ email: 'nia@example.com' });

    await expect(service.acceptInvitation(invitation.inviteCode, newcomer.id)).resolves.toMatchObject({
      status: LeagueMembershipStatus.ACTIVE,
    });

    await deliverQueuedEmail();
    const welcomes = mail.sent.filter((message) => message.to === 'nia@example.com');
    expect(welcomes).toHaveLength(1);
    expect(expectDefined(welcomes[0]).text).not.toContain('Open for entries');
  });

  it("tells the league's commissioners at once who joined, as which squad, how many members the league has now, and links Members and owners", async () => {
    const mail = recordingMail();
    const { world, commissioner, league, service, runJoinedJobs } = setup({ mail: mail.provider, appBaseUrl: 'https://app.example.test' });
    const invitation = seedInvitation(world, league, commissioner, { email: 'nia@example.com' });
    const newcomer = world.addUser({ firstName: 'Nia', lastName: 'New', email: 'nia@example.com' });

    await service.acceptInvitation(invitation.inviteCode, newcomer.id);
    await runJoinedJobs();

    await deliverQueuedEmail();
    const told = mail.sent.filter((message) => message.metadata.templateKey === 'LEAGUE_MEMBER_JOINED');
    expect(told.map((message) => message.to)).toEqual([commissioner.email]);
    const squadName = expectDefined(world.tables.squads.get(expectDefined(world.squadMembershipOf(league.id, newcomer.id)).squadId)).name;
    expect(told[0]).toMatchObject({ subject: 'Nia New joined Office Pool' });
    expect(told[0].text).toContain(`Nia New joined Office Pool as ${squadName}.`);
    expect(told[0].text).toContain('The league has 2 members now.');
    expect(told[0].text).toContain('Members and owners: https://app.example.test/league/OFFICE/admin/teams');
  });

  it('tells the commissioners at once of only the first three people to join on a day, leaving the fourth for the next day', async () => {
    const mail = recordingMail();
    const { world, commissioner, league, service, runJoinedJobs } = setup({ mail: mail.provider });
    const link = seedInvitation(world, league, commissioner, { inviteType: InviteType.LINK, email: undefined, maxUses: 0 });
    const joiners = ['Ann', 'Ben', 'Cal', 'Dee'].map((firstName) => world.addUser({ firstName, lastName: 'Joiner' }));

    for (const joiner of joiners) await service.acceptInvitation(link.inviteCode, joiner.id);
    await runJoinedJobs();

    await deliverQueuedEmail();
    expect(mail.sent
      .filter((message) => message.metadata.templateKey === 'LEAGUE_MEMBER_JOINED')
      .map((message) => message.subject)).toEqual([
      'Ann Joiner joined Office Pool',
      'Ben Joiner joined Office Pool',
      'Cal Joiner joined Office Pool',
    ]);
  });
});

describe('InvitationService — who may accept, and inactive leagues', () => {
  it('refuses an email invitation accepted by an account with a different email, with LEAGUE_INVITATION_EMAIL_MISMATCH', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { email: 'invitee@example.com' });
    const forwardedTo = world.addUser({ email: 'someone-else@example.com' });

    await expect(service.acceptInvitation(invitation.inviteCode, forwardedTo.id))
      .rejects.toMatchObject({ code: 'LEAGUE_INVITATION_EMAIL_MISMATCH' });
    expect(world.membershipOf(league.id, forwardedTo.id)).toBeNull();
    expect(world.tables.leagueInvitations.get(invitation.id)).toMatchObject({
      status: InvitationStatus.PENDING,
      currentUses: 0,
    });
  });

  it('accepts an email invitation when the account email differs only in case', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { email: 'invitee@example.com' });
    const invitee = world.addUser({ email: 'Invitee@Example.com' });

    await expect(service.acceptInvitation(invitation.inviteCode, invitee.id))
      .resolves.toMatchObject({ status: LeagueMembershipStatus.ACTIVE });
  });

  it('lets anyone holding a LINK invitation join, whatever their email', async () => {
    const { world, commissioner, league, service } = setup();
    const link = await service.generateInviteLink({ leagueId: league.id, invitedBy: commissioner.id });
    const anyone = world.addUser({ email: 'anyone@example.com' });

    await expect(service.acceptInvitation(link.inviteCode, anyone.id))
      .resolves.toMatchObject({ status: LeagueMembershipStatus.ACTIVE });
  });

  it('refuses to send email invitations for an inactive league with LEAGUE_INACTIVE, recording none', async () => {
    const { world, commissioner, league, service } = setup();
    world.tables.leagues.patch(league.id, { status: LeagueStatus.INACTIVE });

    await expect(service.sendEmailInvitations({
      leagueId: league.id,
      emails: ['alex@example.com'],
      invitedBy: commissioner.id,
    })).rejects.toMatchObject({ code: 'LEAGUE_INACTIVE' });
    expect(world.tables.leagueInvitations.where(() => true)).toEqual([]);
  });

  it('refuses to create an invite link for an inactive league with LEAGUE_INACTIVE', async () => {
    const { world, commissioner, league, service } = setup();
    world.tables.leagues.patch(league.id, { status: LeagueStatus.INACTIVE });

    await expect(service.generateInviteLink({ leagueId: league.id, invitedBy: commissioner.id }))
      .rejects.toMatchObject({ code: 'LEAGUE_INACTIVE' });
    expect(world.tables.leagueInvitations.where(() => true)).toEqual([]);
  });

  it('refuses to resend an email invitation for an inactive league with LEAGUE_INACTIVE, sending nothing and keeping its code', async () => {
    const mail = recordingMail();
    const { world, commissioner, league, service } = setup({ mail: mail.provider });
    const invitation = seedInvitation(world, league, commissioner, { email: 'invitee@example.com' });
    world.tables.leagues.patch(league.id, { status: LeagueStatus.INACTIVE });

    await expect(service.resendEmailInvitation(league.id, invitation.id, commissioner.id))
      .rejects.toMatchObject({ code: 'LEAGUE_INACTIVE' });
    await deliverQueuedEmail();
    expect(mail.sent).toEqual([]);
    expect(world.tables.leagueInvitations.get(invitation.id)?.inviteCode).toBe(invitation.inviteCode);
  });

  it('refuses to accept an invitation into an inactive league with LEAGUE_INACTIVE, creating no membership', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { inviteType: InviteType.LINK, maxUses: 0 });
    world.tables.leagues.patch(league.id, { status: LeagueStatus.INACTIVE });
    const newcomer = world.addUser();

    await expect(service.acceptInvitation(invitation.inviteCode, newcomer.id))
      .rejects.toMatchObject({ code: 'LEAGUE_INACTIVE' });
    expect(world.membershipOf(league.id, newcomer.id)).toBeNull();
    expect(world.tables.leagueInvitations.get(invitation.id)?.currentUses).toBe(0);
  });
});

describe('InvitationService — preview', () => {
  it('shows the invitation status and the league it is for, without needing an account', async () => {
    const { world, commissioner, league, service } = setup();
    const invitation = seedInvitation(world, league, commissioner, { status: InvitationStatus.REVOKED });

    await expect(service.getInvitationPreview(invitation.inviteCode)).resolves.toEqual({
      inviteCode: invitation.inviteCode,
      status: InvitationStatus.REVOKED,
      league: { id: league.id, leagueCode: 'OFFICE', name: 'Office Pool' },
    });
  });

  it('refuses an unknown code as not found and a deleted league as LEAGUE_NOT_FOUND', async () => {
    const { world, commissioner, service } = setup();
    const doomed = world.addLeague();
    const invitation = seedInvitation(world, doomed, commissioner);
    world.tables.leagues.remove(doomed.id);

    await expect(service.getInvitationPreview('nope')).rejects.toBeInstanceOf(InvitationNotFoundError);
    await expect(service.getInvitationPreview(invitation.inviteCode)).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });
});
