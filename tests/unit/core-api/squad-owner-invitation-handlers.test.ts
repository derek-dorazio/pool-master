/**
 * The team-owner invitation route handlers (#1482), called with a stand-in invitation service:
 * how each invitation outcome becomes an HTTP answer, and the order register-and-accept runs in,
 * which decides whether a bad invite code can leave an orphaned account behind. The invitation
 * rules themselves are the service's and are covered by its own use-case tests.
 */
import { createSessionCookies } from '../../../packages/core-api/src/core/session-cookies';
import { expect } from '@jest/globals';
import { AuthService } from '../../../packages/core-api/src/modules/auth/auth-service';
import { SignInRateLimit } from '../../../packages/core-api/src/modules/auth/sign-in-rate-limit';
import { createRegisterAndAcceptOwnerInvitationHandler, createSquadOwnerInvitationHandlers } from '../../../packages/core-api/src/modules/squads/owner-invitation-handler';
import {
  SquadOwnerInvitationService,
} from '../../../packages/core-api/src/modules/squads/owner-invitation-service';
import type { AuthUser } from '../../../packages/core-api/src/plugins/auth-guard';
import { CodedError, InvitationState, LeagueRole } from '@poolmaster/shared/domain';
import { buildSquad, buildSquadOwnerInvitation, buildTeamOwnerInvitationDto, buildUser } from '../../factories';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { ownerActor, rootAdminActor } from '../../support/squad-actors';
import type { SquadActor } from '../../../packages/core-api/src/modules/squads/squad-actor';
import { stubInstance } from '../../support/stub-instance';
import { TEST_SIGN_IN_LIMITS } from '../../support/system-config';

const boom = new Error('database down');
const invitation = buildTeamOwnerInvitationDto({ id: 'invitation-1' });
const preview = { inviteCode: 'OWNER123', status: InvitationState.PENDING, canAccept: true, league: { id: 'league-1', leagueCode: 'OFFICE', name: 'Office Pool' }, team: invitation.team, roleAfterAccept: LeagueRole.MEMBER };
const invitedUser = buildUser({ id: 'user-new', email: 'invited@example.com', username: 'newbie' });
const tokens = { accessToken: 'access', refreshToken: 'refresh', csrfToken: 'csrf', accessTokenSeconds: 900, refreshTokenSeconds: 604_800, sessionId: 'session-1' };
const actor = authUser('actor-1');
const admin = authUser('admin', { isRootAdmin: true });
// What the team gates hand the handlers (#2410) on the routes they guard.
const actorOf = (user: AuthUser | null): SquadActor | undefined => {
  if (!user) return undefined;
  return user.isRootAdmin ? rootAdminActor(user.userId) : ownerActor(user.userId, 'squad-1');
};

const checkedInvitation = { invitation: buildSquadOwnerInvitation({ id: 'invitation-1' }), squad: buildSquad({ id: 'squad-1' }) };

function invitationService(overrides: Partial<SquadOwnerInvitationService> = {}) {
  const defaults = {
    listInvitationsForViewer: jest.fn((..._args: unknown[]) => Promise.resolve({ invitations: [invitation], sendRefusal: null })),
    inviteOwner: jest.fn((..._args: unknown[]) => Promise.resolve(invitation)),
    replaceOwner: jest.fn((..._args: unknown[]) => Promise.resolve(invitation)),
    revokeInvitation: jest.fn((..._args: unknown[]) => Promise.resolve(invitation)),
    getInvitationPreview: jest.fn((..._args: unknown[]) => Promise.resolve(preview)),
    acceptInvitation: jest.fn((..._args: unknown[]) => Promise.resolve(invitation)),
    acceptForRegisteredInvitee: jest.fn((..._args: unknown[]) => Promise.resolve(invitation)),
    requireInvitationForRegistration: jest.fn((..._args: unknown[]) => Promise.resolve({ ...checkedInvitation, email: 'invited@example.com' })),
  } satisfies Partial<SquadOwnerInvitationService>;
  return Object.assign(defaults, overrides);
}
function authOver(register: AuthService['register'] = () => Promise.resolve({ user: invitedUser, tokens })) {
  const fake = { register: jest.fn(register) };
  return { fake, service: stubInstance(AuthService, fake) };
}
const handlersOver = (fake = invitationService()) =>
  createSquadOwnerInvitationHandlers(stubInstance(SquadOwnerInvitationService, fake));
const registerOver = (fake: ReturnType<typeof invitationService>, auth: AuthService) =>
  createRegisterAndAcceptOwnerInvitationHandler(stubInstance(SquadOwnerInvitationService, fake), { authService: auth, signInRateLimit: new SignInRateLimit({ now: () => new Date(), ...TEST_SIGN_IN_LIMITS }), sessionCookies: createSessionCookies('test') });

const operations = {
  listOwnerInvitations: { method: 'listInvitationsForViewer', request: (user: AuthUser | null = actor) => stubRequest({ params: { id: 'league-1' }, authUser: user ?? undefined , squadActor: actorOf(user) }) },
  inviteOwner: { method: 'inviteOwner', request: (user: AuthUser | null = actor) => stubRequest({ params: { id: 'league-1', squadId: 'squad-1' }, body: { email: 'a@example.test' }, authUser: user ?? undefined , squadActor: actorOf(user) }) },
  replaceOwner: { method: 'replaceOwner', request: (user: AuthUser | null = actor) => stubRequest({ params: { id: 'league-1', squadId: 'squad-1', userId: 'user-2' }, body: { email: 'b@example.test' }, authUser: user ?? undefined , squadActor: actorOf(user) }) },
  revokeOwnerInvitation: { method: 'revokeInvitation', request: (user: AuthUser | null = actor) => stubRequest({ params: { id: 'league-1', invitationId: 'invitation-1' }, authUser: user ?? undefined , squadActor: actorOf(user) }) },
  acceptInvitation: { method: 'acceptInvitation', request: (user: AuthUser | null = actor) => stubRequest({ body: { inviteCode: 'owner-code' }, authUser: user ?? undefined }) },
  getInvitationPreview: { method: 'getInvitationPreview', request: () => stubRequest({ params: { inviteCode: 'owner-code' } }) },
} as const;
type Operation = keyof typeof operations;
const names = Object.keys(operations) as Operation[];
const signedIn = names.filter((name): name is Exclude<Operation, 'getInvitationPreview'> => name !== 'getInvitationPreview');

const registerBody = {
  inviteCode: 'owner-code', username: 'newbie', password: 'Sup3rSecret!', firstName: 'New', lastName: 'Owner', timezone: 'America/Phoenix', locale: 'en-US',
};

describe('team-owner invitation handlers: success', () => {
  it('answers each invitation action with its success status and the invitation', async () => {
    const handlers = handlersOver();

    const replies = await Promise.all(names.map((name) => callHandler(handlers[name], operations[name].request())));

    expect(replies.map((reply) => reply.statusCode)).toEqual([200, 201, 201, 200, 201, 200]);
    expect(replies[0]?.body).toEqual({ invitations: [invitation], sendRefusal: null });
    expect(replies[4]?.body).toEqual({ invitation });
    expect(replies[5]?.body).toEqual({ invitation: preview });
  });

  it('passes the league, team, owner, address and the actor its team gate resolved on to the service', async () => {
    const fake = invitationService();
    const handlers = handlersOver(fake);

    await callHandler(handlers.listOwnerInvitations, operations.listOwnerInvitations.request(admin));
    await callHandler(handlers.inviteOwner, operations.inviteOwner.request());
    await callHandler(handlers.replaceOwner, operations.replaceOwner.request(admin));
    await callHandler(handlers.revokeOwnerInvitation, operations.revokeOwnerInvitation.request());
    await callHandler(handlers.acceptInvitation, operations.acceptInvitation.request());

    expect(fake.listInvitationsForViewer).toHaveBeenCalledWith('league-1', rootAdminActor('admin'));
    expect(fake.inviteOwner).toHaveBeenCalledWith({ leagueId: 'league-1', squadId: 'squad-1', actor: ownerActor('actor-1', 'squad-1'), email: 'a@example.test' });
    expect(fake.replaceOwner).toHaveBeenCalledWith({
      leagueId: 'league-1', squadId: 'squad-1', targetUserId: 'user-2', actor: rootAdminActor('admin'), email: 'b@example.test',
    });
    expect(fake.revokeInvitation).toHaveBeenCalledWith('league-1', 'invitation-1');
    expect(fake.acceptInvitation).toHaveBeenCalledWith('owner-code', 'actor-1');
  });
});

describe('team-owner invitation handlers: refusals', () => {
  it.each(names)('%s passes on an unknown invitation\'s SQUAD_OWNER_INVITATION_NOT_FOUND', async (handler) => {
    const { method, request } = operations[handler];
    const handlers = handlersOver(invitationService({ [method]: () => Promise.reject(new CodedError('SQUAD_OWNER_INVITATION_NOT_FOUND', 'nope')) }));

    await expect(callHandler(handlers[handler], request())).rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_NOT_FOUND' });
  });

  it.each(names)('%s passes on a refused invitation with the service\'s code', async (handler) => {
    const { method, request } = operations[handler];
    const handlers = handlersOver(invitationService({ [method]: () => Promise.reject(new CodedError('SQUAD_OWNER_INVITATION_EXPIRED', 'Expired')) }));

    await expect(callHandler(handlers[handler], request())).rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_EXPIRED' });
  });

  it.each(names)('%s passes an unexpected failure on to the global error handler', async (handler) => {
    const { method, request } = operations[handler];
    const handlers = handlersOver(invitationService({ [method]: () => Promise.reject(boom) }));

    await expect(callHandler(handlers[handler], request())).rejects.toBe(boom);
  });

  const gated: readonly Operation[] = ['listOwnerInvitations', 'inviteOwner', 'replaceOwner', 'revokeOwnerInvitation'];

  it.each(signedIn.filter((name) => !gated.includes(name)))('%s lets an unauthenticated request\'s 401 reach the global error handler, calling no service', async (handler) => {
    const fake = invitationService();
    const { method, request } = operations[handler];

    await expect(callHandler(handlersOver(fake)[handler], request(null))).rejects.toMatchObject({ statusCode: 401, code: 'AUTH_SESSION_REQUIRED' });
    expect(fake[method]).not.toHaveBeenCalled();
  });

  it.each(gated)('%s refuses to run without the actor its team scope resolves, calling no service', async (handler) => {
    const fake = invitationService();
    const { method, request } = operations[handler];

    await expect(callHandler(handlersOver(fake)[handler], request(null))).rejects.toThrow(/No team scope resolved an actor/);
    expect(fake[method]).not.toHaveBeenCalled();
  });
});

describe('team-owner invitation handlers: register and accept', () => {
  it('registers the invitee under the INVITED email with the browser\'s time zone and locale, accepts the invitation, sets session cookies and answers 201', async () => {
    const fake = invitationService();
    const auth = authOver();

    const reply = await callHandler(registerOver(fake, auth.service), stubRequest({ body: registerBody }));

    expect(auth.fake.register).toHaveBeenCalledWith('newbie', 'invited@example.com', 'Sup3rSecret!', 'New', 'Owner', { timezone: 'America/Phoenix', locale: 'en-US' });
    expect(fake.acceptForRegisteredInvitee).toHaveBeenCalledWith(checkedInvitation, 'user-new');
    expect(reply).toMatchObject({ statusCode: 201, body: { user: { id: 'user-new' }, tokens: { accessToken: 'access' } } });
    expect(reply.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringContaining('access')]));
  });

  it('creates no account when the invite code is invalid, passing on SQUAD_OWNER_INVITATION_NOT_FOUND', async () => {
    const auth = authOver();
    const fake = invitationService({ requireInvitationForRegistration: () => Promise.reject(new CodedError('SQUAD_OWNER_INVITATION_NOT_FOUND', 'unknown code')) });

    await expect(callHandler(registerOver(fake, auth.service), stubRequest({ body: registerBody })))
      .rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_NOT_FOUND' });
    expect(auth.fake.register).not.toHaveBeenCalled();
  });

  it('passes a registration refusal on to the error handler, and accepts nothing', async () => {
    const fake = invitationService();
    const taken = new CodedError('ACCOUNT_USERNAME_TAKEN', 'Username already taken', { field: 'username' });
    const auth = authOver(() => Promise.reject(taken));

    await expect(callHandler(registerOver(fake, auth.service), stubRequest({ body: registerBody })))
      .rejects.toBe(taken);
    expect(fake.acceptForRegisteredInvitee).not.toHaveBeenCalled();
  });

  it('logs the account and the invitation\'s id, never its code, and passes on the refusal when the account was created but joining the team then failed', async () => {
    const fake = invitationService({ acceptForRegisteredInvitee: () => Promise.reject(new CodedError('SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT', 'Already in the league')) });
    const request = stubRequest({ body: registerBody });

    await expect(callHandler(registerOver(fake, authOver().service), request))
      .rejects.toMatchObject({ code: 'SQUAD_OWNER_INVITATION_LEAGUE_MEMBER_CONFLICT' });
    expect(request.log.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'squadOwnerInvitationRoute.registerAndAccept.provisioningFailed', data: { userId: 'user-new', invitationId: 'invitation-1' } }),
      expect.any(String),
    );
    expect(JSON.stringify(jest.mocked(request.log.error).mock.calls)).not.toContain('owner-code');
  });
});
