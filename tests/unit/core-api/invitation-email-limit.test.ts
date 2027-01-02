/**
 * The most invitation emails a league may send in one US Eastern day (#4628), as the email service
 * that records them counts and refuses by it, and as the league and co-owner invitation services
 * ask it before they write anything.
 */
import { expect } from '@jest/globals';
import { EmailTemplateKey, INVITATION_EMAILS_PER_LEAGUE_DAY_MAX, InvitationStatus, InviteType, LeagueRole } from '@poolmaster/shared/domain';
import { InvitationService } from '../../../packages/core-api/src/modules/leagues/invitation-service';
import { createEmailService, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { SquadOwnerInvitationService } from '../../../packages/core-api/src/modules/squads/owner-invitation-service';
import { TEST_PLAN_ENTITLEMENTS, TEST_UNSUBSCRIBE } from '../../support/email-service';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions } from '../../support/in-memory-email-messages';
import { inMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { calledVia, viaMemberRequest } from '../../support/in-memory-background-jobs';
import { commissionerActor } from '../../support/squad-actors';
import { testDomainEvents } from '../../support/domain-events';

/** An email service whose league has had `recorded` invitation emails counted, and every count it was asked for. */
function emailServiceCounting(recorded: number, now = new Date()) {
  const counted: { leagueId: string; templateKeys: readonly EmailTemplateKey[]; since: Date }[] = [];
  const outbox = inMemoryEmailMessages();
  const emailMessages = { ...outbox, countRecordedByLeagueSince: (query: (typeof counted)[number]) => {
    counted.push(query);
    return Promise.resolve(recorded);
  } };
  const service = createEmailService({ emailTemplateDefinitions, emailMessages, emailSuppressions: inMemoryEmailSuppressions(), emailOptOuts: inMemoryEmailOptOuts() }, {
    now: () => now,
    unsubscribe: TEST_UNSUBSCRIBE,
    providerName: 'smtp',
    readConfig: () => EMAIL_SETTINGS.defaults('prod'),
    planEntitlements: TEST_PLAN_ENTITLEMENTS,
    senderAddress: 'noreply@poolmaster.test',
  });
  return { service, counted, outbox };
}

describe('the day\'s invitation emails of one league', () => {
  it('lets a send take the league to the limit, and refuses one past it with how many are left', async () => {
    const { service } = emailServiceCounting(INVITATION_EMAILS_PER_LEAGUE_DAY_MAX - 3);

    await expect(service.requireInvitationEmailsLeft('league-1', 3)).resolves.toBeUndefined();
    await expect(service.requireInvitationEmailsLeft('league-1', 4)).rejects.toMatchObject({ code: 'LEAGUE_INVITATION_DAILY_LIMIT_REACHED', details: { leftToday: 3 } });
  });

  it.each([
    [INVITATION_EMAILS_PER_LEAGUE_DAY_MAX - 1, null],
    [INVITATION_EMAILS_PER_LEAGUE_DAY_MAX, 'DAILY_LIMIT_REACHED'],
    [INVITATION_EMAILS_PER_LEAGUE_DAY_MAX + 1, 'DAILY_LIMIT_REACHED'],
  ])('with %i recorded today, states beforehand that the refusal is %s', async (recorded, refusal) => {
    await expect(emailServiceCounting(recorded).service.invitationSendRefusal('league-1')).resolves.toBe(refusal);
  });

  it.each([
    ['just before midnight in US Eastern', '2026-07-02T03:59:00.000Z', '2026-07-01T04:00:00.000Z'],
    ['just after midnight in US Eastern', '2026-07-02T04:00:00.000Z', '2026-07-02T04:00:00.000Z'],
    ['in winter, when US Eastern is five hours behind', '2026-12-02T04:59:00.000Z', '2026-12-01T05:00:00.000Z'],
  ])('counts league and co-owner invitations since the US Eastern day began: %s', async (_when, now, since) => {
    const { service, counted } = emailServiceCounting(0, new Date(now));

    await service.invitationSendRefusal('league-1');

    expect(counted).toEqual([{ leagueId: 'league-1', templateKeys: expect.arrayContaining([EmailTemplateKey.LEAGUE_MEMBER_INVITE, EmailTemplateKey.SQUAD_OWNER_INVITE]), since: new Date(since) }]);
    expect(counted[0]?.templateKeys).toHaveLength(2);
  });
});

/** A league of a commissioner and a member with a team each, whose day has `left` invitation emails left. */
function leagueWithLeft(left: number) {
  const world = inMemoryLeagueWorld();
  const league = world.addLeague({ name: 'Office Pool', leagueCode: 'OFFICE' });
  const commissioner = world.addUser({ firstName: 'Casey', lastName: 'Commish' });
  const member = world.addUser({ firstName: 'Olive', lastName: 'Owner' });
  world.addMember({ league, user: commissioner, role: LeagueRole.COMMISSIONER });
  const { squad } = world.addMember({ league, user: member });
  const { service: email, outbox } = emailServiceCounting(INVITATION_EMAILS_PER_LEAGUE_DAY_MAX - left);
  const shared = { now: () => new Date(), squads: world.squads, squadMemberships: world.squadMemberships, users: world.users, leagues: world.leagues, email, domainEvents: testDomainEvents(), appBaseUrl: 'https://app.example.test' };
  const invitations = calledVia(new InvitationService({ ...shared, invitations: world.leagueInvitations, memberships: world.memberships, contests: { findOpenByLeague: () => Promise.resolve([]) } }), viaMemberRequest);
  const ownerInvitations = calledVia(new SquadOwnerInvitationService({ ...shared, squadOwnerInvitations: world.ownerInvitations, leagueMemberships: world.memberships }), viaMemberRequest);
  return { world, league, commissioner, member, squad, outbox, invitations, ownerInvitations };
}
const LIMIT_REACHED = { code: 'LEAGUE_INVITATION_DAILY_LIMIT_REACHED' };

describe('sending invitations once the day\'s emails run out', () => {
  it('refuses a paste with one new address more than is left, whole, and sends the same paste when a member in it leaves it within what is left', async () => {
    const { world, league, commissioner, member, outbox, invitations } = leagueWithLeft(2);
    const send = (emails: string[]) => invitations.sendEmailInvitations({ leagueId: league.id, invitedBy: commissioner.id, emails });

    await expect(send(['a@example.com', 'b@example.com', 'c@example.com'])).rejects.toMatchObject({ ...LIMIT_REACHED, details: { leftToday: 2 } });
    expect([world.tables.leagueInvitations.rows.size, outbox.rows.length]).toEqual([0, 0]);

    const answer = await send(['a@example.com', 'b@example.com', member.email]);
    expect([answer.sent.length, answer.skippedMembers]).toEqual([2, [member.email]]);
  });

  it('refuses a resend, keeping the code the invitee already has', async () => {
    const { world, league, commissioner, outbox, invitations } = leagueWithLeft(0);
    const waiting = world.tables.leagueInvitations.insert({ leagueId: league.id, email: 'a@example.com', inviteCode: 'FIRST', inviteType: InviteType.EMAIL, status: InvitationStatus.PENDING, maxUses: 1, currentUses: 0, invitedBy: commissioner.id, expiresAt: new Date(Date.now() + 60_000) });

    await expect(invitations.resendEmailInvitation(league.id, waiting.id, commissioner.id)).rejects.toMatchObject(LIMIT_REACHED);

    expect(world.tables.leagueInvitations.rows.get(waiting.id)?.inviteCode).toBe('FIRST');
    expect(outbox.rows).toEqual([]);
  });

  it('refuses a co-owner invitation and an owner\'s replacement, writing nothing, and the co-owner list states why beforehand', async () => {
    const { world, league, commissioner, member, squad, outbox, ownerInvitations } = leagueWithLeft(0);
    const input = { leagueId: league.id, squadId: squad.id, actor: commissionerActor(commissioner.id), email: 'new@example.com' };

    await expect(ownerInvitations.inviteOwner(input)).rejects.toMatchObject(LIMIT_REACHED);
    await expect(ownerInvitations.replaceOwner({ ...input, targetUserId: member.id })).rejects.toMatchObject(LIMIT_REACHED);

    expect([world.tables.ownerInvitations.rows.size, outbox.rows.length]).toEqual([0, 0]);
    await expect(ownerInvitations.listInvitationsForViewer(league.id, commissionerActor(commissioner.id))).resolves.toMatchObject({ sendRefusal: 'DAILY_LIMIT_REACHED' });
  });
});
