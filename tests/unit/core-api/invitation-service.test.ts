import { testDomainEvents } from '../../support/domain-events';
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { takenKeyError } from '../../support/unique-key-taken';
import { UniqueKey } from '../../../packages/core-api/src/core/unique-key-taken';
import { expect } from '@jest/globals';
import {
  InvitationService,
  type InvitationServiceDeps,
} from '../../../packages/core-api/src/modules/leagues/invitation-service';
import type {
  LeagueInvitationRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SquadMembershipRepository,
  SquadRepository,
} from '@poolmaster/shared/db';
import {
  InvitationStatus,
  InviteType,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  TeamIconKey,
  SquadStatus,
} from '@poolmaster/shared/domain';
import { buildInvitation, buildLeague, buildMembership, buildSquad, buildUser } from '../../factories';
import {
  fakeLeagueInvitationRepo,
  fakeLeagueMembershipRepo,
  fakeLeagueRepo,
  fakeSquadMembershipRepo,
  fakeSquadRepo,
  fakeUserRepo,
  withTeamRepos,
} from '../../support/repo-fakes';
import { mockFn } from '../../support/mock-fn';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { fakeLogger } from '../../support/fake-logger';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { inMemoryEmailMessages } from '../../support/in-memory-email-messages';

/** An email service over an outbox of its own. */
function withEmail(mail: MailDeliveryProvider) {
  return { email: emailServiceOver(mail, inMemoryEmailMessages()) };
}

/** A quiet mail delivery: every send succeeds, for a test about something other than its email. */
const QUIET_MAIL: MailDeliveryProvider = { providerName: 'smtp', send: async () => ({ provider: 'smtp', messageId: 'quiet' }) };

/** The joiner's team, as the welcome email names it. */
const JOINERS_TEAM: Pick<SquadMembershipRepository, 'findByLeagueAndUserWithSquadName'> = {
  findByLeagueAndUserWithSquadName: async (leagueId, userId) => ({
    id: 'joiner-squad-membership', squadId: 'joiner-squad', leagueId, userId, status: SquadMembershipStatus.ACTIVE,
    joinedAt: new Date(), createdAt: new Date(), updatedAt: new Date(), squadName: 'User One',
  }),
};

/**
 * The service's deps as the routes wire them: the team repositories, the joiner's team, and an
 * email service over a quiet outbox when the test names none (#2637: the service always has one).
 */
function invitationDeps(
  deps: Omit<InvitationServiceDeps, 'email' | 'squads' | 'squadMemberships'>
    & Partial<Pick<InvitationServiceDeps, 'email'>>
    & { squads?: SquadRepository; squadMemberships?: SquadMembershipRepository },
): InvitationServiceDeps {
  const { email, ...rest } = deps;
  return {
    ...withTeamRepos(rest),
    // The joiner's team as the welcome email names it, unless the test brings its own seats.
    ...(deps.squadMemberships === undefined ? { squadMemberships: fakeSquadMembershipRepo(JOINERS_TEAM) } : {}),
    email: email ?? withEmail(QUIET_MAIL).email,
  };
}

/** A league with no open contests, for the welcome email's list. */
const NO_CONTESTS = { findOpenByLeague: async () => [] };

function createMockInvitationRepo(
  overrides: Partial<LeagueInvitationRepository> = {},
): LeagueInvitationRepository {
  const { findByCode } = overrides;
  return fakeLeagueInvitationRepo({
    // The invitation a test looks up by code is the one its use is counted on.
    findById: mockFn<LeagueInvitationRepository['findById']>(async (id) => (findByCode ? findByCode(id) : null)),
    create: mockFn<LeagueInvitationRepository['create']>(async (input) => ({
      ...input,
      sender: null,
      status: InvitationStatus.PENDING,
      id: 'new-invite-id',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    createMany: mockFn<LeagueInvitationRepository['createMany']>(async (inputs) => inputs.map((input) => ({
      ...input,
      sender: null,
      status: InvitationStatus.PENDING,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))),
    ...overrides,
  });
}

function createMockMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return fakeLeagueMembershipRepo({
    create: mockFn<LeagueMembershipRepository['create']>(async (input) => ({
      ...input,
      status: LeagueMembershipStatus.ACTIVE,
      id: 'new-membership-id',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    ...overrides,
  });
}

function createMockLeagueRepo(overrides: Partial<LeagueRepository> = {}): LeagueRepository {
  return fakeLeagueRepo({
    findById: jest.fn().mockResolvedValue(buildLeague({ id: 'league-1' })),
    create: jest.fn().mockResolvedValue(buildLeague()),
    ...overrides,
  });
}

function createMockSquadRepo(overrides: Partial<SquadRepository> = {}): SquadRepository {
  return fakeSquadRepo({
    create: mockFn<SquadRepository['create']>(async (input) => ({
      ...input,
      status: SquadStatus.ACTIVE,
      id: 'new-squad-id',
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    ...overrides,
  });
}

function createMockSquadMembershipRepo(
  overrides: Partial<SquadMembershipRepository> = {},
): SquadMembershipRepository {
  return fakeSquadMembershipRepo({
    findByLeagueAndUserWithSquadName: JOINERS_TEAM.findByLeagueAndUserWithSquadName,
    create: mockFn<SquadMembershipRepository['create']>(async (input) => ({
      seat: {
        ...input,
        status: SquadMembershipStatus.ACTIVE,
        id: 'new-squad-membership-id',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      squadStatus: SquadStatus.ACTIVE,
    })),
    ...overrides,
  });
}

function createProvisioningUsers() {
  return fakeUserRepo({
    findById: jest.fn().mockResolvedValue(buildUser({
      firstName: 'User',
      lastName: 'One',
      username: 'user.one',
      email: 'invitee@example.com',
    })),
  });
}


describe('InvitationService', () => {
  describe('sendEmailInvitations', () => {
    it('creates the invitations for every email in one write, after one read of the pending ones', async () => {
      const invitationRepo = createMockInvitationRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      const result = await service.sendEmailInvitations({
        leagueId: 'league-1',
        emails: ['alice@example.com', 'bob@example.com'],
        invitedBy: 'owner-1',
      });
      expect(result.sent).toHaveLength(2);
      expect(invitationRepo.findPendingByEmails).toHaveBeenCalledTimes(1);
      expect(invitationRepo.findPendingByEmails).toHaveBeenCalledWith('league-1', ['alice@example.com', 'bob@example.com']);
      expect(jest.mocked(invitationRepo.createMany).mock.calls.map(([rows]) => rows.map((row) => row.email)))
        .toEqual([['alice@example.com', 'bob@example.com']]);
      expect(invitationRepo.create).not.toHaveBeenCalled();
    });

    it('pool-master-7ij sends themed invite emails after invitation records are created', async () => {
      const invitationRepo = createMockInvitationRepo();
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const outbox = inMemoryEmailMessages();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo({
          findById: jest.fn().mockResolvedValue(buildLeague({
            id: 'league-1',
            name: 'Mathworks',
            leagueCode: 'MATHWORKS',
          })),
        }),
        email: emailServiceOver(mailDelivery, outbox),
        appBaseUrl: 'https://app.primetimecommissioner.com/',
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      const result = await service.sendEmailInvitations({
        leagueId: 'league-1',
        emails: ['Alice@Example.com'],
        invitedBy: 'owner-1',
        message: 'Join us for the office pool.',
      });

      expect(result.sent).toHaveLength(1);
      expect(result.sent[0].emailState?.status).toBe('QUEUED');
      await deliverQueuedEmail();
      expect(mailDelivery.send).toHaveBeenCalledTimes(1);
      expect(mailDelivery.send).toHaveBeenCalledWith(expect.objectContaining({
        to: 'alice@example.com',
        subject: 'User One invited you to Mathworks',
        from: { name: 'Mathworks', address: 'mathworks@poolmaster.test' },
        metadata: expect.objectContaining({
          templateKey: 'LEAGUE_MEMBER_INVITE',
          leagueId: 'league-1',
          invitationId: result.sent[0].invitation.id,
        }) as unknown,
      }), expect.any(AbortSignal));
      const sentMessage = mailDelivery.send.mock.calls[0][0];
      expect(sentMessage.text).toContain('Join league: https://app.primetimecommissioner.com/invite/');
      expect(sentMessage.text).toContain('Message from User One: Join us for the office pool.');
      expect(sentMessage.html).toContain('Primetime Commissioner');
      expect(sentMessage.html).toContain('The ultimate game-day contest manager');
    });

    it('still creates the invitation when the transport refuses its email, leaving the email queued for a retry', async () => {
      const invitationRepo = createMockInvitationRepo();
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: jest.fn().mockRejectedValue(new Error('SES rejected request')),
      };
      const outbox = inMemoryEmailMessages();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        email: emailServiceOver(mailDelivery, outbox),
        appBaseUrl: 'https://app.primetimecommissioner.com',
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      const result = await service.sendEmailInvitations({
        leagueId: 'league-1',
        emails: ['alice@example.com'],
        invitedBy: 'owner-1',
      });
      await deliverQueuedEmail();

      expect(result.sent.map((sent) => sent.invitation.email)).toEqual(['alice@example.com']);
      expect(mailDelivery.send).toHaveBeenCalledTimes(1);
      expect(outbox.rows).toEqual([expect.objectContaining({
        invitationId: result.sent[0].invitation.id,
        status: 'QUEUED',
        attempts: 1,
        lastError: 'SES rejected request',
      })]);
    });

    it('writes the invitations in one write and then their invite emails, each email naming its invitation', async () => {
      const invitationRepo = createMockInvitationRepo();
      const ownOutbox = inMemoryEmailMessages();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        email: emailServiceOver({ providerName: 'smtp', send: jest.fn() }, ownOutbox),
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      const result = await service.sendEmailInvitations({
        leagueId: 'league-1',
        emails: ['alice@example.com', 'bob@example.com'],
        invitedBy: 'owner-1',
      });

      expect(jest.mocked(invitationRepo.createMany).mock.calls.map(([rows]) => rows.map((row) => row.email)))
        .toEqual([['alice@example.com', 'bob@example.com']]);
      expect(ownOutbox.rows.map((row) => [row.recipientEmail, row.invitationId]))
        .toEqual(result.sent.map(({ invitation }) => [invitation.email, invitation.id]));
    });

    it('refuses to invite into a league that does not exist, creating nothing, since its name and code are the email\'s sender', async () => {
      const invitationRepo = createMockInvitationRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo({ findById: jest.fn().mockResolvedValue(null) }),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.sendEmailInvitations({
        leagueId: 'missing-league',
        emails: ['alice@example.com'],
        invitedBy: 'owner-1',
      })).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
      expect(invitationRepo.create).not.toHaveBeenCalled();
    });

    it('skips emails with existing pending invitations', async () => {
      const invitationRepo = createMockInvitationRepo({
        findPendingByEmails: jest.fn().mockImplementation(async (_leagueId: string, emails: readonly string[]) =>
          emails.filter((email) => email === 'existing@example.com').map((email) => buildInvitation({ email }))),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      const result = await service.sendEmailInvitations({
        leagueId: 'league-1',
        emails: ['existing@example.com', 'new@example.com'],
        invitedBy: 'owner-1',
      });
      expect(result.sent).toHaveLength(1);
      expect(result.skippedDuplicates).toContain('existing@example.com');
    });

    it('normalises email addresses to lowercase', async () => {
      const invitationRepo = createMockInvitationRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await service.sendEmailInvitations({
        leagueId: 'league-1',
        emails: ['ALICE@Example.COM'],
        invitedBy: 'owner-1',
      });
      expect(jest.mocked(invitationRepo.createMany).mock.calls[0][0].map((row) => row.email)).toEqual(['alice@example.com']);
    });
  });

  describe('generateInviteLink', () => {
    it('creates a LINK-type invitation', async () => {
      const invitationRepo = createMockInvitationRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await service.generateInviteLink({
        leagueId: 'league-1',
        invitedBy: 'owner-1',
        maxUses: 10,
      });
      expect(invitationRepo.create).toHaveBeenCalledTimes(1);
      expect(invitationRepo.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ inviteType: InviteType.LINK, maxUses: 10 }));
    });

    it('sets unlimited uses when maxUses is not provided', async () => {
      const invitationRepo = createMockInvitationRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await service.generateInviteLink({
        leagueId: 'league-1',
        invitedBy: 'owner-1',
      });
      expect(invitationRepo.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ maxUses: 0 }));
    });

    it('makes a link that expires the given number of days ahead, logging its days and uses', async () => {
      const invitationRepo = createMockInvitationRepo();
      const logger = fakeLogger();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
        logger,
      })), viaMemberRequest);
      const before = Date.now();

      await service.generateInviteLink({ leagueId: 'league-1', invitedBy: 'owner-1', expiresInDays: 3 });

      const { expiresAt } = jest.mocked(invitationRepo.create).mock.calls[0][0];
      expect(expiresAt?.getTime()).toBeGreaterThanOrEqual(before + 3 * 24 * 60 * 60 * 1000);
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'leagueInvitation.generateLink.enter', data: expect.objectContaining({ expiresInDays: 3, maxUses: 0 }) }),
        expect.any(String),
      );
    });

    it('logs a link with no expiry or use limit as null days and unlimited uses, and makes it even when the league is not found', async () => {
      const invitationRepo = createMockInvitationRepo();
      const logger = fakeLogger();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo({ findById: jest.fn().mockResolvedValue(null) }),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
        logger,
      })), viaMemberRequest);

      await service.generateInviteLink({ leagueId: 'league-1', invitedBy: 'owner-1', maxUses: 4 });

      expect(invitationRepo.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ expiresAt: undefined, maxUses: 4 }));
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ expiresInDays: null, maxUses: 4 }) }),
        expect.any(String),
      );
    });
  });

  describe('listOutstandingInvitations', () => {
    it('lists the outstanding invitations the repository answers, in its order', async () => {
      const pendingEmail = buildInvitation({ status: InvitationStatus.PENDING });
      const pendingLink = buildInvitation({ inviteType: InviteType.LINK, email: undefined, maxUses: 0 });
      const expiredEmail = buildInvitation({ expiresAt: new Date('2020-01-01T00:00:00Z') });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: createMockInvitationRepo({
          findOutstandingByLeague: jest.fn().mockResolvedValue([pendingEmail, pendingLink, expiredEmail]),
        }),
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      const listed = await service.listOutstandingInvitations('league-1');

      expect(listed.invitations.map(({ invitation }) => invitation.id)).toEqual([
        pendingEmail.id,
        pendingLink.id,
        expiredEmail.id,
      ]);
    });
  });

  describe('listOutstandingInvitations: the join link to share (#3140)', () => {
    const asOf = new Date('2026-02-01T00:00:00.000Z');
    function listing(invitations: ReturnType<typeof buildInvitation>[]) {
      return calledVia(new InvitationService(invitationDeps({ now: () => asOf,
        invitations: createMockInvitationRepo({ findOutstandingByLeague: jest.fn().mockResolvedValue(invitations) }),
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest).listOutstandingInvitations('league-1');
    }

    it('names the newest join link still usable, passing over an expired newer one and an email invite, as of the read', async () => {
      const expiredLink = buildInvitation({ id: 'link-expired', inviteType: InviteType.LINK, email: undefined, expiresAt: new Date('2026-01-20T00:00:00.000Z') });
      const email = buildInvitation({ id: 'email-1' });
      const working = buildInvitation({ id: 'link-working', inviteType: InviteType.LINK, email: undefined, expiresAt: undefined });
      const older = buildInvitation({ id: 'link-older', inviteType: InviteType.LINK, email: undefined, expiresAt: undefined });

      const listed = await listing([expiredLink, email, working, older]);

      expect(listed.joinLinkId).toBe('link-working');
      expect(listed.asOf).toEqual(asOf);
    });

    it('names no join link when the league has no usable one', async () => {
      expect((await listing([buildInvitation({ id: 'email-1' })])).joinLinkId).toBeNull();
    });
  });

  describe('resendEmailInvitation', () => {
    function createResendService(
      invitation: ReturnType<typeof buildInvitation> | null,
      mailDelivery?: MailDeliveryProvider,
    ) {
      const invitationRepo = createMockInvitationRepo({
        findById: jest.fn().mockResolvedValue(invitation),
      });
      const service = calledVia(new InvitationService({
        ...invitationDeps({ now: () => new Date(),
          invitations: invitationRepo,
          memberships: createMockMembershipRepo(),
          leagues: createMockLeagueRepo({
            findById: jest.fn().mockResolvedValue(buildLeague({
              id: 'league-1',
              name: 'Mathworks',
              leagueCode: 'MATHWORKS',
            })),
          }),
          users: createProvisioningUsers(),
          contests: NO_CONTESTS,
          domainEvents: testDomainEvents(),
          appBaseUrl: 'https://app.example.com',
        }),
        ...(mailDelivery ? withEmail(mailDelivery) : {}),
      }), viaMemberRequest);
      return { invitationRepo, service };
    }

    it('gives an email invite a new code and a fresh 7-day expiry, and emails the new link to the same address', async () => {
      const invitation = buildInvitation({ id: 'invite-1', inviteCode: 'oldcode', email: 'alice@example.com' });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const { invitationRepo, service } = createResendService(invitation, mailDelivery);
      const before = Date.now();

      const { invitation: renewed, emailState } = await service.resendEmailInvitation('league-1', 'invite-1', 'owner-1');
      await deliverQueuedEmail();

      expect(emailState?.status).toBe('QUEUED');
      const update = jest.mocked(invitationRepo.renewPending).mock.calls[0][1];
      expect(update.inviteCode).toBeDefined();
      expect(update.inviteCode).not.toBe('oldcode');
      const expiryDays = (update.expiresAt.getTime() - before) / (24 * 60 * 60 * 1000);
      expect(expiryDays).toBeGreaterThan(6.9);
      expect(expiryDays).toBeLessThan(7.1);
      expect(renewed.inviteCode).toBe(update.inviteCode);
      expect(mailDelivery.send).toHaveBeenCalledTimes(1);
      const sent = mailDelivery.send.mock.calls[0][0];
      expect(sent.to).toBe('alice@example.com');
      expect(sent.text).toContain(`https://app.example.com/invite/${update.inviteCode}`);
      expect(sent.text).not.toContain('oldcode');
    });

    it('renews an email invite past its expiry with a fresh expiry, so it reads as pending again', async () => {
      const { invitationRepo, service } = createResendService(
        buildInvitation({ id: 'invite-1', expiresAt: new Date('2020-01-01T00:00:00Z') }),
      );

      await service.resendEmailInvitation('league-1', 'invite-1', 'owner-1');

      const update = jest.mocked(invitationRepo.renewPending).mock.calls[0][1];
      expect(update.expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(update).not.toHaveProperty('status');
    });

    it('writes only the new code and expiry when another commissioner resends an invite, so it keeps its first sender', async () => {
      const { invitationRepo, service } = createResendService(buildInvitation({ id: 'invite-1', invitedBy: 'owner-1' }));

      await service.resendEmailInvitation('league-1', 'invite-1', 'owner-2');

      expect(invitationRepo.renewPending).toHaveBeenCalledWith('invite-1', { inviteCode: expect.any(String), expiresAt: expect.any(Date) });
    });

    it('refuses to resend a join link, and changes nothing', async () => {
      const { invitationRepo, service } = createResendService(
        buildInvitation({ id: 'link-1', inviteType: InviteType.LINK, email: undefined }),
      );

      await expect(service.resendEmailInvitation('league-1', 'link-1', 'owner-1')).rejects.toMatchObject({
        code: 'LEAGUE_INVITATION_NOT_RESENDABLE',
      });
      expect(invitationRepo.renewPending).not.toHaveBeenCalled();
    });

    it.each([InvitationStatus.ACCEPTED, InvitationStatus.REVOKED])(
      'refuses to resend an email invite that is %s, and changes nothing',
      async (status) => {
        const { invitationRepo, service } = createResendService(buildInvitation({ id: 'invite-1', status }));

        await expect(service.resendEmailInvitation('league-1', 'invite-1', 'owner-1')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_NOT_RESENDABLE' });
        expect(invitationRepo.renewPending).not.toHaveBeenCalled();
      },
    );

    it('refuses a resend with LEAGUE_INVITATION_NOT_RESENDABLE and queues no email when the invitation was settled after it was read', async () => {
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const { invitationRepo, service } = createResendService(buildInvitation({ id: 'invite-1' }), mailDelivery);
      jest.mocked(invitationRepo.renewPending).mockResolvedValue(null);

      await expect(service.resendEmailInvitation('league-1', 'invite-1', 'owner-1')).rejects.toMatchObject({
        code: 'LEAGUE_INVITATION_NOT_RESENDABLE',
      });
      await deliverQueuedEmail();
      expect(mailDelivery.send).not.toHaveBeenCalled();
    });

    it('reports an invitation from another league as not found', async () => {
      const { service } = createResendService(buildInvitation({ id: 'invite-1', leagueId: 'other-league' }));

      await expect(service.resendEmailInvitation('league-1', 'invite-1', 'owner-1')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_NOT_FOUND' });
    });

    it('queues a new email for each resend, since each one carries a new link', async () => {
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const { service } = createResendService(buildInvitation({ id: 'invite-1', email: 'alice@example.com' }), mailDelivery);

      await service.resendEmailInvitation('league-1', 'invite-1', 'owner-1');
      await service.resendEmailInvitation('league-1', 'invite-1', 'owner-1');
      await deliverQueuedEmail();

      expect(mailDelivery.send).toHaveBeenCalledTimes(2);
    });
  });

  describe('revokeInviteLink', () => {
    it('sets invitation status to REVOKED', async () => {
      const invitation = buildInvitation({ leagueId: 'league-1', inviteCode: 'abc123' });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await service.revokeInviteLink('league-1', 'abc123');
      expect(invitationRepo.revokePending).toHaveBeenCalledWith(invitation.id);
    });

    it.each([InvitationStatus.ACCEPTED, InvitationStatus.REVOKED])(
      'refuses to cancel an invitation that is already %s and leaves it unchanged',
      async (status) => {
        const invitation = buildInvitation({ leagueId: 'league-1', inviteCode: 'abc123', status });
        const invitationRepo = createMockInvitationRepo({
          findByCode: jest.fn().mockResolvedValue(invitation),
        });
        const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
          invitations: invitationRepo,
          memberships: createMockMembershipRepo(),
          leagues: createMockLeagueRepo(),
          users: fakeUserRepo(),
          contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
        })), viaMemberRequest);
        await expect(service.revokeInviteLink('league-1', 'abc123')).rejects.toMatchObject({
          code: 'LEAGUE_INVITATION_NOT_CANCELLABLE',
        });
        expect(invitationRepo.revokePending).not.toHaveBeenCalled();
      },
    );

    it('refuses a revoke with LEAGUE_INVITATION_NOT_CANCELLABLE when the invitation was accepted after it was read', async () => {
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(buildInvitation({ leagueId: 'league-1', inviteCode: 'abc123' })),
        revokePending: jest.fn().mockResolvedValue(null),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.revokeInviteLink('league-1', 'abc123')).rejects.toMatchObject({
        code: 'LEAGUE_INVITATION_NOT_CANCELLABLE',
      });
    });

    it('throws LEAGUE_INVITATION_NOT_FOUND for unknown code', async () => {
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: createMockInvitationRepo(),
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.revokeInviteLink('league-1', 'nope')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_NOT_FOUND' });
    });

    it('throws LEAGUE_INVITATION_NOT_FOUND when league does not match', async () => {
      const invitation = buildInvitation({ leagueId: 'other-league', inviteCode: 'abc123' });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.revokeInviteLink('league-1', 'abc123')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_NOT_FOUND' });
    });
  });

  describe('acceptInvitation', () => {
    it('creates a MEMBER membership on valid invitation', async () => {
      const invitation = buildInvitation({
        leagueId: 'league-1',
        inviteCode: 'valid-code',
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const membershipRepo = createMockMembershipRepo();
      const squadRepo = createMockSquadRepo();
      const squadMembershipRepo = createMockSquadMembershipRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await service.acceptInvitation('valid-code', 'new-user');
      expect(membershipRepo.create).toHaveBeenCalledTimes(1);
      expect(squadRepo.create).toHaveBeenCalledTimes(1);
      expect(squadMembershipRepo.create).toHaveBeenCalledTimes(1);
      expect(membershipRepo.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ role: LeagueRole.MEMBER, userId: 'new-user' }), [
        expect.objectContaining({ type: 'LEAGUE_MEMBER_JOINED_EMAIL', payload: { leagueId: 'league-1', userId: 'new-user' } }),
        expect.objectContaining({ type: 'LEAGUE_JOIN_SUCCESS_EMAIL', payload: { leagueInvitationId: invitation.id, userId: 'new-user' } }),
      ]);
      expect(invitationRepo.recordUse).toHaveBeenCalled();
    });

    describe('with the team the joiner chose', () => {
      function joining(squadRepo: SquadRepository) {
        const membershipRepo = createMockMembershipRepo();
        const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
          invitations: createMockInvitationRepo({
            findByCode: jest.fn().mockResolvedValue(buildInvitation({ leagueId: 'league-1', inviteCode: 'valid-code', expiresAt: new Date('2099-01-01') })),
          }),
          memberships: membershipRepo,
          leagues: createMockLeagueRepo(),
          squads: squadRepo,
          squadMemberships: createMockSquadMembershipRepo(),
          users: createProvisioningUsers(),
          contests: NO_CONTESTS,
          domainEvents: testDomainEvents(),
        })), viaMemberRequest);
        return { service, membershipRepo };
      }

      it('makes the new team with the chosen name and icon, trimming the name, with no edit after', async () => {
        const squadRepo = createMockSquadRepo();
        const { service } = joining(squadRepo);

        await service.acceptInvitation('valid-code', 'new-user', { name: '  Beer Bellies ', iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT });

        expect(squadRepo.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Beer Bellies', iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT }));
        expect(squadRepo.editDetails).not.toHaveBeenCalled();
      });

      function returning(squadRepoOverrides: Partial<SquadRepository> = {}) {
        const formerTeam = buildSquad({ id: 'former-squad', name: 'Old Name', iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD, status: SquadStatus.INACTIVE });
        const squadRepo = createMockSquadRepo({ findById: jest.fn().mockResolvedValue(formerTeam), ...squadRepoOverrides });
        const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
          invitations: createMockInvitationRepo({
            findByCode: jest.fn().mockResolvedValue(buildInvitation({ leagueId: 'league-1', inviteCode: 'valid-code', expiresAt: new Date('2099-01-01') })),
          }),
          memberships: createMockMembershipRepo(),
          leagues: createMockLeagueRepo(),
          squads: squadRepo,
          squadMemberships: createMockSquadMembershipRepo({
            findByLeagueAndUser: jest.fn().mockResolvedValue({ id: 'former-seat', squadId: 'former-squad', status: SquadMembershipStatus.INACTIVE }),
          }),
          users: createProvisioningUsers(),
          contests: NO_CONTESTS,
          domainEvents: testDomainEvents(),
        })), viaMemberRequest);
        return { service, squadRepo };
      }

      it('renames and re-icons the team a returning member had, which is reactivated rather than made', async () => {
        const { service, squadRepo } = returning();

        await service.acceptInvitation('valid-code', 'new-user', { name: 'Beer Bellies', iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT });

        expect(squadRepo.create).not.toHaveBeenCalled();
        expect(squadRepo.editDetails).toHaveBeenCalledWith('former-squad', { name: 'Beer Bellies', iconKey: TeamIconKey.TURBO_TURTLE_MIDNIGHT });
      });

      it('refuses a returning member\'s join with SQUAD_NAME_TAKEN, naming the join\'s own field teamName, when the league\'s name key refuses the name they chose for their old team', async () => {
        const { service, squadRepo } = returning({ editDetails: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.SQUAD_NAME)) });

        await expect(service.acceptInvitation('valid-code', 'new-user', { name: 'Taken' })).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN', details: { field: 'teamName' } });
        expect(squadRepo.editDetails).toHaveBeenCalledWith('former-squad', { name: 'Taken' });
      });

      it('writes nothing more to the team when neither a name nor a different icon is sent', async () => {
        const squadRepo = createMockSquadRepo();
        const { service } = joining(squadRepo);

        await service.acceptInvitation('valid-code', 'new-user', { iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD });

        expect(squadRepo.editDetails).not.toHaveBeenCalled();
      });

      it('refuses the join with SQUAD_NAME_TAKEN, naming the join\'s own field teamName, inside its transaction, when the league\'s name key refuses the chosen name', async () => {
        const squadRepo = createMockSquadRepo({ create: jest.fn().mockRejectedValue(await takenKeyError(UniqueKey.SQUAD_NAME)) });
        const { service } = joining(squadRepo);

        await expect(service.acceptInvitation('valid-code', 'new-user', { name: 'Taken' })).rejects.toMatchObject({ code: 'SQUAD_NAME_TAKEN', details: { field: 'teamName' } });
        expect(squadRepo.editDetails).not.toHaveBeenCalled();
      });

      it('refuses a name of only spaces with SQUAD_NAME_REQUIRED before writing anything', async () => {
        const squadRepo = createMockSquadRepo();
        const { service, membershipRepo } = joining(squadRepo);

        await expect(service.acceptInvitation('valid-code', 'new-user', { name: '   ' })).rejects.toMatchObject({ code: 'SQUAD_NAME_REQUIRED' });
        expect(membershipRepo.create).not.toHaveBeenCalled();
        expect(squadRepo.create).not.toHaveBeenCalled();
      });
    });

    it.each([
      ['revoked', { status: InvitationStatus.REVOKED }, 'LEAGUE_INVITATION_REVOKED'],
      ['used up', { status: InvitationStatus.PENDING, maxUses: 2, currentUses: 2 }, 'LEAGUE_INVITATION_EXHAUSTED'],
      ['deleted', null, 'LEAGUE_INVITATION_REVOKED'],
    ] as const)('refuses an accept whose invitation was %s after it was read with %s, and seats no one', async (_settled, current, code) => {
      const invitation = buildInvitation({ leagueId: 'league-1', inviteCode: 'valid-code', expiresAt: new Date('2099-01-01') });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
        findById: jest.fn().mockResolvedValue(current === null ? null : { ...invitation, ...current }),
        recordUse: jest.fn().mockResolvedValue(null),
      });
      const membershipRepo = createMockMembershipRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.acceptInvitation('valid-code', 'new-user')).rejects.toMatchObject({ code });
      expect(membershipRepo.create).not.toHaveBeenCalled();
    });

    it('sends the joiner the welcome naming their league code, team and league home when the join\'s welcome job runs', async () => {
      const invitation = buildInvitation({
        id: 'invite-1',
        leagueId: 'league-1',
        inviteCode: 'valid-code',
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({ leagueId: 'league-1', userId: 'new-user', status: LeagueMembershipStatus.ACTIVE })),
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: mockFn<MailDeliveryProvider['send']>(async () => ({ provider: 'smtp', messageId: 'mail-1' })),
      };
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo({
          findById: jest.fn().mockResolvedValue(buildLeague({
            id: 'league-1',
            name: 'Mathworks',
            leagueCode: 'MATHWORKS',
          })),
        }),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        ...withEmail(mailDelivery),
        appBaseUrl: 'https://app.primetimecommissioner.com',
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.sendJoinWelcome('invite-1', 'new-user')).resolves.toEqual({ changedCount: 1, result: { welcomes: 1 } });

      await deliverQueuedEmail();
      expect(mailDelivery.send).toHaveBeenCalledTimes(1);
      expect(mailDelivery.send).toHaveBeenCalledWith(expect.objectContaining({
        to: 'invitee@example.com',
        subject: 'Welcome to Mathworks',
        metadata: {
          templateKey: 'LEAGUE_JOIN_SUCCESS',
          leagueId: 'league-1',
          invitationId: 'invite-1',
        },
      }), expect.any(AbortSignal));
      const sentMessage = mailDelivery.send.mock.calls[0][0];
      expect(sentMessage.text).toContain('League code: MATHWORKS');
      expect(sentMessage.text).toContain("Playing as: User One");
      expect(sentMessage.text).toContain('Open league: https://app.primetimecommissioner.com/league/MATHWORKS');
      expect(sentMessage.html).toContain('Primetime Commissioner');
    });

    it('pool-master-d9x does not send duplicate success email for already-active members', async () => {
      const invitation = buildInvitation({
        id: 'invite-1',
        leagueId: 'league-1',
        inviteCode: 'valid-code',
        status: InvitationStatus.PENDING,
        // Still open, so the refusal is the membership's and not the invitation's.
        expiresAt: undefined,
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({
          leagueId: 'league-1',
          userId: 'existing-user',
          status: LeagueMembershipStatus.ACTIVE,
        })),
      });
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: jest.fn(),
      };
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: createMockInvitationRepo({ findByCode: jest.fn().mockResolvedValue(invitation) }),
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        ...withEmail(mailDelivery),
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.acceptInvitation('valid-code', 'existing-user')).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_MEMBER' });
      await deliverQueuedEmail();
      expect(mailDelivery.send).not.toHaveBeenCalled();
    });

    it('commits the join with no welcome written inside it, leaving the welcome to the job queued with the membership', async () => {
      const invitation = buildInvitation({
        id: 'invite-1',
        leagueId: 'league-1',
        inviteCode: 'valid-code',
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
      });
      const membershipRepo = createMockMembershipRepo();
      const mailDelivery = {
        providerName: 'smtp' as const,
        send: jest.fn(),
      };
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: createMockInvitationRepo({ findByCode: jest.fn().mockResolvedValue(invitation) }),
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        ...withEmail(mailDelivery),
        appBaseUrl: 'https://app.primetimecommissioner.com',
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.acceptInvitation('valid-code', 'new-user')).resolves.toMatchObject({
        membership: { id: 'new-membership-id' },
      });
      expect(membershipRepo.create).toHaveBeenCalledWith(expect.anything(), expect.arrayContaining([
        expect.objectContaining({ type: 'LEAGUE_JOIN_SUCCESS_EMAIL', payload: { leagueInvitationId: 'invite-1', userId: 'new-user' } }),
      ]));
      await deliverQueuedEmail();
      expect(mailDelivery.send).not.toHaveBeenCalled();
    });

    it('reactivates an inactive membership on valid invitation', async () => {
      const invitation = buildInvitation({
        leagueId: 'league-1',
        inviteCode: 'valid-code',
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const inactiveMembership = buildMembership({
        id: 'membership-1',
        leagueId: 'league-1',
        userId: 'returning-user',
        role: LeagueRole.MEMBER,
        status: LeagueMembershipStatus.INACTIVE,
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(inactiveMembership),
      });
      const squadRepo = createMockSquadRepo({
        findById: jest.fn().mockResolvedValue({
          id: 'existing-squad-id',
          leagueId: 'league-1',
          createdBy: 'returning-user',
          name: "Returning User",
          status: SquadStatus.ACTIVE,
          iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue({
          id: 'inactive-squad-membership-id',
          squadId: 'existing-squad-id',
          leagueId: 'league-1',
          userId: 'returning-user',
          status: SquadMembershipStatus.INACTIVE,
          joinedAt: new Date('2026-01-01'),
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        squads: squadRepo,
        squadMemberships: squadMembershipRepo,
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await service.acceptInvitation('valid-code', 'returning-user');

      expect(membershipRepo.create).not.toHaveBeenCalled();
      expect(membershipRepo.rejoinAsMember).toHaveBeenCalledWith(inactiveMembership, expect.any(Date), [
        expect.objectContaining({ type: 'LEAGUE_MEMBER_JOINED_EMAIL', payload: { leagueId: 'league-1', userId: 'returning-user' } }),
        expect.objectContaining({ type: 'LEAGUE_JOIN_SUCCESS_EMAIL', payload: { leagueInvitationId: invitation.id, userId: 'returning-user' } }),
      ]);
      expect(squadMembershipRepo.reactivate).toHaveBeenCalledWith(expect.objectContaining({ id: 'inactive-squad-membership-id' }), expect.any(Date));
    });

    it('refuses as already a member when another request rejoined the returning member first, writing no team seat', async () => {
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(buildInvitation({
          leagueId: 'league-1', inviteCode: 'valid-code', status: InvitationStatus.PENDING, expiresAt: new Date('2099-01-01'),
        })),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership({
          id: 'membership-1', leagueId: 'league-1', userId: 'returning-user', status: LeagueMembershipStatus.INACTIVE,
        })),
        rejoinAsMember: jest.fn().mockResolvedValue(null),
      });
      const squadMembershipRepo = createMockSquadMembershipRepo();
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: squadMembershipRepo,
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await expect(service.acceptInvitation('valid-code', 'returning-user')).rejects.toMatchObject({ code: 'LEAGUE_ALREADY_MEMBER' });
      expect(squadMembershipRepo.create).not.toHaveBeenCalled();
      expect(squadMembershipRepo.reactivate).not.toHaveBeenCalled();
    });

    it('throws LEAGUE_INVITATION_NOT_FOUND for unknown code', async () => {
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: createMockInvitationRepo(),
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.acceptInvitation('unknown', 'user-1')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_NOT_FOUND' });
    });

    it('refuses with its own code for already accepted invitation', async () => {
      const invitation = buildInvitation({ status: InvitationStatus.ACCEPTED });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.acceptInvitation('code', 'user-1')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_ALREADY_ACCEPTED' });
    });

    it('refuses with its own code for expired invitation', async () => {
      const invitation = buildInvitation({
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2020-01-01'),
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.acceptInvitation('code', 'user-1')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_EXPIRED' });
    });

    it('refuses someone already in the league with LEAGUE_ALREADY_MEMBER, offering them the way to it', async () => {
      const invitation = buildInvitation({
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(buildMembership()),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.acceptInvitation('code', 'user-1')).rejects.toMatchObject({
        code: 'LEAGUE_ALREADY_MEMBER',
        details: { offers: 'GO_TO_LEAGUE' },
      });
    });

    it('refuses with its own code when max uses exceeded', async () => {
      const invitation = buildInvitation({
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
        maxUses: 1,
        currentUses: 1,
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: createMockMembershipRepo(),
        leagues: createMockLeagueRepo(),
        users: fakeUserRepo(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);
      await expect(service.acceptInvitation('code', 'user-1')).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_EXHAUSTED' });
    });

    it('marks a single-use invitation as accepted after it is consumed', async () => {
      const invitation = buildInvitation({
        leagueId: 'league-1',
        status: InvitationStatus.PENDING,
        expiresAt: new Date('2099-01-01'),
        maxUses: 1,
        currentUses: 0,
      });
      const invitationRepo = createMockInvitationRepo({
        findByCode: jest.fn().mockResolvedValue(invitation),
      });
      const membershipRepo = createMockMembershipRepo({
        findByLeagueAndUser: jest.fn().mockResolvedValue(null),
        findByLeague: jest.fn().mockResolvedValue([]),
      });
      const service = calledVia(new InvitationService(invitationDeps({ now: () => new Date(),
        invitations: invitationRepo,
        memberships: membershipRepo,
        leagues: createMockLeagueRepo(),
        squads: createMockSquadRepo(),
        squadMemberships: createMockSquadMembershipRepo(),
        users: createProvisioningUsers(),
        contests: NO_CONTESTS,
        domainEvents: testDomainEvents(),
      })), viaMemberRequest);

      await service.acceptInvitation('code', 'user-1');

      expect(invitationRepo.recordUse).toHaveBeenCalledWith(invitation, { acceptedAt: expect.any(Date), acceptedBy: 'user-1' });
      await expect(jest.mocked(invitationRepo.recordUse).mock.results[0].value).resolves.toMatchObject({
        currentUses: 1,
        acceptedAt: expect.any(Date),
        acceptedBy: 'user-1',
        status: InvitationStatus.ACCEPTED,
      });
    });
  });
});
