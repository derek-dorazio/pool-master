import { LeagueStatus,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
} from '@poolmaster/shared/domain';
import {
  callersSquadInLeague,
  existingLeagueFromPath,
  invitationSquadInPath,
  leagueFromCodeInPath,
  leagueFromPath,
  leagueOfContest,
  leagueScope,
  requireWritableLeague,
  squadInPath,
  type LeagueResolver,
} from '../../../packages/core-api/src/modules/leagues/permissions';
import { AccessRole, type AccessScope } from '../../../packages/core-api/src/plugins/route-access';
import { commissionerActor, ownerActor, rootAdminActor } from '../../support/squad-actors';
import { buildContest, buildLeague, buildMembership } from '../../factories';
import {
  fakeContestRepo,
  fakeLeagueMembershipRepo,
  fakeLeagueRepo,
  fakeSquadMembershipRepo,
  fakeSquadRepo,
} from '../../support/repo-fakes';
import { requestLoggers } from '../../support/fake-logger';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';
import { buildTestFastify } from '../../support/test-fastify';
import { type FastifyReply, type FastifyRequest, type preHandlerAsyncHookHandler } from 'fastify';

/** The payload each reply double was sent, read back by the assertions. */
const sentPayloads = new WeakMap<FastifyReply, unknown>();

function createReply(): FastifyReply {
  const reply: FastifyReply = asFastifyReply({
    statusCode: 200,
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(payload?: unknown) {
      sentPayloads.set(reply, payload);
      return reply;
    },
  });
  return reply;
}

function payloadOf(reply: FastifyReply): unknown {
  return sentPayloads.get(reply);
}

/** Runs a check or a preHandler hook as Fastify does, bound to an app. */
async function runHook(hook: Check | preHandlerAsyncHookHandler, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await (hook as Check).call(APP, request, reply);
}

/** A check the auth guard runs for a route: its scope asked about its roles. */
type Check = (this: unknown, request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** The check the auth guard makes for a route declaring `roles` in `scope` (#3161). */
function checkOf(scope: AccessScope, roles: readonly AccessRole[]): Check {
  return (request, reply) => scope.authorize(roles, request, reply);
}

function memberOfLeague(membershipRepo: Parameters<typeof leagueScope>[0], leagueOf: LeagueResolver): Check {
  return checkOf(leagueScope(membershipRepo, leagueOf), [AccessRole.LEAGUE_MEMBER]);
}

function commissionerOfLeague(membershipRepo: Parameters<typeof leagueScope>[0]): Check {
  return checkOf(leagueScope(membershipRepo, leagueFromPath), [AccessRole.COMMISSIONER]);
}

function commissionerOfContest(contestRepo: Parameters<typeof leagueOfContest>[0], membershipRepo: Parameters<typeof leagueScope>[0]): Check {
  return checkOf(leagueScope(membershipRepo, leagueOfContest(contestRepo)), [AccessRole.COMMISSIONER]);
}

function actorForSquadInPath(...args: Parameters<typeof squadInPath>): Check {
  return checkOf(squadInPath(...args), [AccessRole.SQUAD_ACTOR]);
}

function actorForCallersSquad(...args: Parameters<typeof callersSquadInLeague>): Check {
  return checkOf(callersSquadInLeague(...args), [AccessRole.SQUAD_ACTOR]);
}

function actorForInvitationSquad(...args: Parameters<typeof invitationSquadInPath>): Check {
  return checkOf(invitationSquadInPath(...args), [AccessRole.SQUAD_ACTOR]);
}

const APP = buildTestFastify();

function expectReplyError(
  reply: FastifyReply,
  code: string,
  message: string,
) {
  expect(payloadOf(reply)).toEqual({
    error: {
      code,
      message,
    },
  });
}

describe('league permissions', () => {
  it('allows any member through the LEAGUE_MEMBER role with the league from the path', async () => {
    const membership = buildMembership({ role: LeagueRole.MEMBER });
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const hook = memberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
  });

  it('rejects non-members on the LEAGUE_MEMBER role with the league from the path', async () => {
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
    });
    const hook = memberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'outsider', email: 'outsider@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(403);
    expectReplyError(
      reply,
      'LEAGUE_MEMBERSHIP_REQUIRED',
      'You must be an active member of this league to perform this action',
    );
  });

  it('rejects inactive memberships on the LEAGUE_MEMBER role with the league from the path', async () => {
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest
        .fn()
        .mockResolvedValue(buildMembership({ status: LeagueMembershipStatus.INACTIVE })),
    });
    const hook = memberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
  });

  it('rejects requests without a user identity on the LEAGUE_MEMBER role with the league from the path', async () => {
    const repo = fakeLeagueMembershipRepo();
    const hook = memberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        headers: {},
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(401);
    expectReplyError(reply, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
  });

  it('fails as a fault (a 500), answering nothing, when the COMMISSIONER role is declared on a route with no league id', async () => {
    const repo = fakeLeagueMembershipRepo();
    const hook = commissionerOfLeague(repo);
    const reply = createReply();
    await expect(runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: {},
        method: 'GET',
        url: '/no-league',
        routeOptions: { url: '/no-league' },
        ...requestLoggers(),
      }),
      reply,
    )).rejects.toThrow('League scope used on GET /no-league, which has no :id');
    expect(payloadOf(reply)).toBeUndefined();
  });

  it('allows commissioners through the COMMISSIONER role', async () => {
    const membership = buildMembership({
      role: LeagueRole.COMMISSIONER,
    });
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const hook = commissionerOfLeague(repo);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
  });

  it('rejects regular members on the COMMISSIONER role', async () => {
    const membership = buildMembership({ role: LeagueRole.MEMBER });
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const hook = commissionerOfLeague(repo);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_PERMISSION_DENIED', 'You do not have permission for this action');
  });
});

/**
 * #193 — the contest-scoped gates resolve the contest's league from `:contestId` and read the
 * caller's membership there by query (access rule A12). `memberOfLeague` admits any
 * active member; `commissionerOfContest` admits only commissioners.
 */
describe('contest-scoped league permissions (#193)', () => {
  const contest = buildContest({ id: 'contest-1', leagueId: 'league-1' });

  async function runContestGate(
    gate: typeof commissionerOfContest,
    options: {
      membership?: ReturnType<typeof buildMembership> | null;
      contestFound?: boolean;
      authUser?: { userId: string; isRootAdmin: boolean } | null;
      contestId?: string | null;
    } = {},
  ) {
    const findByLeagueAndUser = jest.fn().mockResolvedValue(options.membership ?? null);
    const findRowById = jest.fn().mockResolvedValue(options.contestFound === false ? null : contest);
    const hook = gate(fakeContestRepo({ findRowById }), fakeLeagueMembershipRepo({ findByLeagueAndUser }));
    const reply = createReply();
    const authUser = options.authUser === undefined
      ? { userId: 'user-1', isRootAdmin: false }
      : options.authUser;
    await runHook(
      hook,
      asFastifyRequest({
        authUser: authUser
          ? { ...authUser, email: `${authUser.userId}@integration.test`, sessionId: null }
          : undefined,
        params: options.contestId === null ? {} : { contestId: options.contestId ?? 'contest-1' },
        method: 'GET',
        url: '/no-contest',
        routeOptions: { url: '/no-contest' },
        ...requestLoggers(),
      }),
      reply,
    );
    return { reply, findRowById, findByLeagueAndUser };
  }

  // The member gate takes the league resolver; for these cases it resolves through the contest.
  const memberOfContestLeague: typeof commissionerOfContest = (contestRepo, membershipRepo) =>
    memberOfLeague(membershipRepo, leagueOfContest(contestRepo));

  describe('the LEAGUE_MEMBER role with the contest\'s league', () => {
    it('admits an active member who is not a commissioner, reading membership in the contest\'s league', async () => {
      const { reply, findRowById, findByLeagueAndUser } = await runContestGate(memberOfContestLeague, {
        membership: buildMembership({ role: LeagueRole.MEMBER }),
      });
      expect(reply.statusCode).toBe(200);
      expect(payloadOf(reply)).toBeUndefined();
      expect(findRowById).toHaveBeenCalledWith('contest-1');
      expect(findByLeagueAndUser).toHaveBeenCalledWith('league-1', 'user-1');
    });

    it('admits a commissioner', async () => {
      const { reply } = await runContestGate(memberOfContestLeague, {
        membership: buildMembership({ role: LeagueRole.COMMISSIONER }),
      });
      expect(reply.statusCode).toBe(200);
      expect(payloadOf(reply)).toBeUndefined();
    });

    it('rejects a caller with no membership in the contest\'s league with 403', async () => {
      const { reply } = await runContestGate(memberOfContestLeague, { membership: null });
      expect(reply.statusCode).toBe(403);
      expectReplyError(
        reply,
        'LEAGUE_MEMBERSHIP_REQUIRED',
        'You must be an active member of this league to perform this action',
      );
    });

    it('rejects an inactive membership with 403', async () => {
      const { reply } = await runContestGate(memberOfContestLeague, {
        membership: buildMembership({ status: LeagueMembershipStatus.INACTIVE }),
      });
      expect(reply.statusCode).toBe(403);
      expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
    });

    it('answers 404 for a contest that does not exist, before reading any membership', async () => {
      const { reply, findByLeagueAndUser } = await runContestGate(memberOfContestLeague, {
        contestFound: false,
      });
      expect(reply.statusCode).toBe(404);
      expectReplyError(reply, 'CONTEST_NOT_FOUND', 'Contest not found');
      expect(findByLeagueAndUser).not.toHaveBeenCalled();
    });

    it('rejects a request without a session with 401', async () => {
      const { reply, findRowById } = await runContestGate(memberOfContestLeague, { authUser: null });
      expect(reply.statusCode).toBe(401);
      expectReplyError(reply, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
      expect(findRowById).not.toHaveBeenCalled();
    });

    it('fails as a fault (a 500), reading no contest, when declared on a route with no contest id', async () => {
      await expect(runContestGate(memberOfContestLeague, { contestId: null })).rejects.toThrow('Contest scope used on GET /no-contest, which has no :contestId');
    });

    it('lets a root admin through without a membership (access rule A10)', async () => {
      const { reply, findByLeagueAndUser } = await runContestGate(memberOfContestLeague, {
        authUser: { userId: 'admin-1', isRootAdmin: true },
      });
      expect(reply.statusCode).toBe(200);
      expect(payloadOf(reply)).toBeUndefined();
      expect(findByLeagueAndUser).not.toHaveBeenCalled();
    });
  });

  describe('the COMMISSIONER role on the contest\'s league', () => {
    it('admits a commissioner of the contest\'s league', async () => {
      const { reply } = await runContestGate(commissionerOfContest, {
        membership: buildMembership({ role: LeagueRole.COMMISSIONER }),
      });
      expect(reply.statusCode).toBe(200);
      expect(payloadOf(reply)).toBeUndefined();
    });

    it('rejects an active member who is not a commissioner with 403', async () => {
      const { reply } = await runContestGate(commissionerOfContest, {
        membership: buildMembership({ role: LeagueRole.MEMBER }),
      });
      expect(reply.statusCode).toBe(403);
      expectReplyError(reply, 'LEAGUE_PERMISSION_DENIED', 'You do not have permission for this action');
    });

    it('rejects a non-member with 403', async () => {
      const { reply } = await runContestGate(commissionerOfContest, { membership: null });
      expect(reply.statusCode).toBe(403);
      expectReplyError(
        reply,
        'LEAGUE_MEMBERSHIP_REQUIRED',
        'You must be an active member of this league to perform this action',
      );
    });

    it('rejects an inactive commissioner with 403', async () => {
      const { reply } = await runContestGate(commissionerOfContest, {
        membership: buildMembership({
          role: LeagueRole.COMMISSIONER,
          status: LeagueMembershipStatus.INACTIVE,
        }),
      });
      expect(reply.statusCode).toBe(403);
      expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
    });
  });
});

/**
 * #292 — the squad gate: acting for a squad needs an active owner of it, the league's
 * commissioner (access rule A7), or a root admin. Both memberships must be ACTIVE, because an
 * inactive squad membership survives leaving the league.
 */
describe('the team-in-path scope (#292)', () => {
  async function runSquadGate(options: {
    leagueMembership?: ReturnType<typeof buildMembership> | null;
    squadMembershipStatus?: SquadMembershipStatus | null;
    squadLeagueId?: string | null;
    authUser?: { userId: string; isRootAdmin: boolean } | null;
  } = {}) {
    const squad = options.squadLeagueId === null
      ? null
      : { id: 'squad-1', leagueId: options.squadLeagueId ?? 'league-1' };
    const findById = jest.fn().mockResolvedValue(squad);
    const findBySquadAndUser = jest.fn().mockResolvedValue(
      options.squadMembershipStatus === null || options.squadMembershipStatus === undefined
        ? null
        : { squadId: 'squad-1', leagueId: 'league-1', userId: 'user-1', status: options.squadMembershipStatus },
    );
    const findByLeagueAndUser = jest.fn().mockResolvedValue(
      options.leagueMembership === undefined
        ? buildMembership({ role: LeagueRole.MEMBER })
        : options.leagueMembership,
    );
    const hook = actorForSquadInPath(
      fakeSquadRepo({ findById }),
      fakeSquadMembershipRepo({ findBySquadAndUser }),
      fakeLeagueMembershipRepo({ findByLeagueAndUser }),
    );
    const reply = createReply();
    const authUser = options.authUser === undefined
      ? { userId: 'user-1', isRootAdmin: false }
      : options.authUser;
    const request = asFastifyRequest({
      authUser: authUser
        ? { ...authUser, email: `${authUser.userId}@integration.test`, sessionId: null }
        : undefined,
      params: { id: 'league-1', squadId: 'squad-1' },
      ...requestLoggers(),
    });
    await runHook(hook, request, reply);
    return { reply, request, findById, findBySquadAndUser, findByLeagueAndUser };
  }

  it('admits an active owner of the squad who is an active league member, handing on an OWNER actor for that squad', async () => {
    const { reply, request, findBySquadAndUser } = await runSquadGate({ squadMembershipStatus: SquadMembershipStatus.ACTIVE });
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
    expect(findBySquadAndUser).toHaveBeenCalledWith('squad-1', 'user-1');
    expect(request.squadActor).toEqual(ownerActor('user-1', 'squad-1'));
  });

  it('refuses a league member who does not own the squad with 403 SQUAD_OWNER_REQUIRED, handing on no actor', async () => {
    const { reply, request } = await runSquadGate({ squadMembershipStatus: null });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'SQUAD_OWNER_REQUIRED', 'Only an active owner can do this');
    expect(request.squadActor).toBeUndefined();
  });

  it('refuses a former owner whose squad membership is inactive with 403', async () => {
    const { reply } = await runSquadGate({ squadMembershipStatus: SquadMembershipStatus.INACTIVE });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'SQUAD_OWNER_REQUIRED', 'Only an active owner can do this');
  });

  it('refuses an owner whose league membership is inactive with 403, before reading the squad membership', async () => {
    const { reply, findBySquadAndUser } = await runSquadGate({
      leagueMembership: buildMembership({ status: LeagueMembershipStatus.INACTIVE }),
      squadMembershipStatus: SquadMembershipStatus.ACTIVE,
    });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
    expect(findBySquadAndUser).not.toHaveBeenCalled();
  });

  it('refuses a caller with no league membership with 403', async () => {
    const { reply } = await runSquadGate({ leagueMembership: null, squadMembershipStatus: SquadMembershipStatus.ACTIVE });
    expect(reply.statusCode).toBe(403);
    expectReplyError(
      reply,
      'LEAGUE_MEMBERSHIP_REQUIRED',
      'You must be an active member of this league to perform this action',
    );
  });

  it('admits the league commissioner acting for a squad they do not own (access rule A7), handing on a COMMISSIONER actor', async () => {
    const { reply, request, findBySquadAndUser } = await runSquadGate({
      leagueMembership: buildMembership({ role: LeagueRole.COMMISSIONER }),
    });
    expect(reply.statusCode).toBe(200);
    expect(findBySquadAndUser).not.toHaveBeenCalled();
    expect(request.squadActor).toEqual(commissionerActor('user-1'));
  });

  it('admits a root admin without any membership (access rule A10), handing on a ROOT_ADMIN actor', async () => {
    const { reply, request, findByLeagueAndUser } = await runSquadGate({ authUser: { userId: 'admin-1', isRootAdmin: true } });
    expect(reply.statusCode).toBe(200);
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
    expect(request.squadActor).toEqual(rootAdminActor('admin-1'));
  });

  it('answers 404 for a squad in another league, so a path cannot pair one league with another\'s squad', async () => {
    const { reply, findByLeagueAndUser } = await runSquadGate({ squadLeagueId: 'league-2' });
    expect(reply.statusCode).toBe(404);
    expectReplyError(reply, 'SQUAD_NOT_FOUND', 'Squad not found: squad-1');
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
  });

  it('answers 404 for a squad that does not exist', async () => {
    const { reply } = await runSquadGate({ squadLeagueId: null });
    expect(reply.statusCode).toBe(404);
  });

  it('rejects a request without a session with 401, before reading the squad', async () => {
    const { reply, findById } = await runSquadGate({ authUser: null });
    expect(reply.statusCode).toBe(401);
    expectReplyError(reply, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    expect(findById).not.toHaveBeenCalled();
  });
});

describe('the caller\'s-team scope and the invitation\'s-team scope (#2410)', () => {
  async function runGate(options: {
    gate: 'league' | 'invitation';
    role?: LeagueRole | null;
    ownSquad?: { squadId: string; status: SquadMembershipStatus } | null;
    invitation?: { leagueId: string; squadId: string } | null;
    isRootAdmin?: boolean;
  }) {
    const findByLeagueAndUser = jest.fn().mockResolvedValue(
      options.role === null ? null : buildMembership({ role: options.role ?? LeagueRole.MEMBER }),
    );
    const findSquadMembership = jest.fn().mockResolvedValue(
      options.ownSquad === null ? null : { leagueId: 'league-1', userId: 'user-1', ...(options.ownSquad ?? { squadId: 'squad-1', status: SquadMembershipStatus.ACTIVE }) },
    );
    const findInvitation = jest.fn().mockResolvedValue(
      options.invitation === null ? null : { id: 'invitation-1', ...(options.invitation ?? { leagueId: 'league-1', squadId: 'squad-1' }) },
    );
    const squadMemberships = fakeSquadMembershipRepo({ findByLeagueAndUser: findSquadMembership });
    const memberships = fakeLeagueMembershipRepo({ findByLeagueAndUser });
    const hook = options.gate === 'league'
      ? actorForCallersSquad(squadMemberships, memberships)
      : actorForInvitationSquad({ findById: findInvitation }, squadMemberships, memberships);
    const reply = createReply();
    const request = asFastifyRequest({
      authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: options.isRootAdmin ?? false, sessionId: null },
      params: { id: 'league-1', invitationId: 'invitation-1' },
      ...requestLoggers(),
    });
    await runHook(hook, request, reply);
    return { reply, request, findByLeagueAndUser, findSquadMembership };
  }

  it('hands on an OWNER actor for the member\'s own active team where the path names no team', async () => {
    const { reply, request } = await runGate({ gate: 'league', ownSquad: { squadId: 'squad-7', status: SquadMembershipStatus.ACTIVE } });
    expect(reply.statusCode).toBe(200);
    expect(request.squadActor).toEqual(ownerActor('user-1', 'squad-7'));
  });

  it('hands on a COMMISSIONER actor without reading any team membership, and a ROOT_ADMIN actor without reading any membership', async () => {
    const commissioner = await runGate({ gate: 'league', role: LeagueRole.COMMISSIONER });
    const admin = await runGate({ gate: 'league', isRootAdmin: true });
    expect(commissioner.request.squadActor).toEqual(commissionerActor('user-1'));
    expect(commissioner.findSquadMembership).not.toHaveBeenCalled();
    expect(admin.request.squadActor).toEqual(rootAdminActor('user-1'));
    expect(admin.findByLeagueAndUser).not.toHaveBeenCalled();
  });

  it.each([
    ['owns no team', null],
    ['whose team membership has ended', { squadId: 'squad-1', status: SquadMembershipStatus.INACTIVE }],
  ])('refuses a member who %s with 403 SQUAD_OWNER_REQUIRED, handing on no actor', async (_case, ownSquad) => {
    const { reply, request } = await runGate({ gate: 'league', ownSquad });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'SQUAD_OWNER_REQUIRED', 'You must be an active owner of a team in this league');
    expect(request.squadActor).toBeUndefined();
  });

  it('refuses someone outside the league with 403 LEAGUE_MEMBERSHIP_REQUIRED', async () => {
    const { reply } = await runGate({ gate: 'league', role: null });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_REQUIRED', 'You must be an active member of this league to perform this action');
  });

  it('admits an owner to their own team\'s invitation and refuses another team\'s with 403 SQUAD_OWNER_SCOPE_FORBIDDEN', async () => {
    const own = await runGate({ gate: 'invitation' });
    const other = await runGate({ gate: 'invitation', invitation: { leagueId: 'league-1', squadId: 'squad-2' } });
    expect(own.reply.statusCode).toBe(200);
    expect(own.request.squadActor).toEqual(ownerActor('user-1', 'squad-1'));
    expect(other.reply.statusCode).toBe(403);
    expectReplyError(other.reply, 'SQUAD_OWNER_SCOPE_FORBIDDEN', 'You may only manage your own co-owners');
    expect(other.request.squadActor).toBeUndefined();
  });

  it('admits a commissioner to any team\'s invitation in their league', async () => {
    const { reply, request } = await runGate({ gate: 'invitation', role: LeagueRole.COMMISSIONER, invitation: { leagueId: 'league-1', squadId: 'squad-2' } });
    expect(reply.statusCode).toBe(200);
    expect(request.squadActor).toEqual(commissionerActor('user-1'));
  });

  it.each([
    ['does not exist', null],
    ['belongs to another league', { leagueId: 'league-2', squadId: 'squad-1' }],
  ])('answers 404 for an invitation that %s, before reading any membership, even for a root admin', async (_case, invitation) => {
    const { reply, findByLeagueAndUser } = await runGate({ gate: 'invitation', invitation, isRootAdmin: true });
    expect(reply.statusCode).toBe(404);
    expectReplyError(reply, 'SQUAD_OWNER_INVITATION_NOT_FOUND', 'Co-owner invitation not found: invitation-1');
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
  });
});

describe('existingLeagueFromPath', () => {
  async function runLeagueGate(options: { leagueExists: boolean; isRootAdmin?: boolean }) {
    const findById = jest.fn().mockResolvedValue(options.leagueExists ? buildLeague({ id: 'league-1' }) : null);
    const findByLeagueAndUser = jest.fn().mockResolvedValue(buildMembership({ role: LeagueRole.MEMBER }));
    const hook = memberOfLeague(
      fakeLeagueMembershipRepo({ findByLeagueAndUser }),
      existingLeagueFromPath(fakeLeagueRepo({ findById })),
    );
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: options.isRootAdmin ?? false, sessionId: null },
        params: { id: 'league-1' },
        ...requestLoggers(),
      }),
      reply,
    );
    return { reply, findById, findByLeagueAndUser };
  }

  it('lets a member through when the league exists', async () => {
    const { reply, findById } = await runLeagueGate({ leagueExists: true });
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
    expect(findById).toHaveBeenCalledWith('league-1');
  });

  it('answers 404 LEAGUE_NOT_FOUND for a missing league before reading any membership', async () => {
    const { reply, findByLeagueAndUser } = await runLeagueGate({ leagueExists: false });
    expect(reply.statusCode).toBe(404);
    expectReplyError(reply, 'LEAGUE_NOT_FOUND', 'League not found');
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
  });

  it('answers 404 to a root admin too, rather than letting the bypass skip the existence check', async () => {
    const { reply } = await runLeagueGate({ leagueExists: false, isRootAdmin: true });
    expect(reply.statusCode).toBe(404);
  });
});

describe('the LEAGUE_MEMBER role with the league named by :leagueCode (#2825)', () => {
  async function runCodeGate(options: { membership: 'active' | 'inactive' | 'none'; leagueExists?: boolean; isRootAdmin?: boolean }) {
    const findByCode = jest.fn().mockResolvedValue(options.leagueExists === false ? null : { id: 'league-1' });
    const membership = options.membership === 'none'
      ? null
      : buildMembership({ role: LeagueRole.MEMBER, status: options.membership === 'active' ? LeagueMembershipStatus.ACTIVE : LeagueMembershipStatus.INACTIVE });
    const findByLeagueAndUser = jest.fn().mockResolvedValue(membership);
    const hook = memberOfLeague(fakeLeagueMembershipRepo({ findByLeagueAndUser }), leagueFromCodeInPath(findByCode));
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: options.isRootAdmin ?? false, sessionId: null },
        params: { leagueCode: 'abc123' },
        routeOptions: { url: '/api/v1/leagues/code/:leagueCode' },
        ...requestLoggers(),
      }),
      reply,
    );
    return { reply, findByCode, findByLeagueAndUser };
  }

  it('lets an active member of the league the code names through, looking the code up as given', async () => {
    const { reply, findByCode, findByLeagueAndUser } = await runCodeGate({ membership: 'active' });
    expect([reply.statusCode, payloadOf(reply)]).toEqual([200, undefined]);
    expect(findByCode).toHaveBeenCalledWith('abc123');
    expect(findByLeagueAndUser).toHaveBeenCalledWith('league-1', 'user-1');
  });

  it('refuses a caller from another league, who has no membership in this one, with 403 LEAGUE_MEMBERSHIP_REQUIRED', async () => {
    const { reply } = await runCodeGate({ membership: 'none' });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_REQUIRED', 'You must be an active member of this league to perform this action');
  });

  it('refuses a former member with 403 LEAGUE_MEMBERSHIP_INACTIVE', async () => {
    const { reply } = await runCodeGate({ membership: 'inactive' });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
  });

  it('answers 404 LEAGUE_NOT_FOUND for a code no league has, before reading any membership, to a root admin too', async () => {
    const { reply, findByLeagueAndUser } = await runCodeGate({ membership: 'active', leagueExists: false, isRootAdmin: true });
    expect(reply.statusCode).toBe(404);
    expectReplyError(reply, 'LEAGUE_NOT_FOUND', 'League not found');
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
  });

  it('lets a root admin with no membership through', async () => {
    const { reply } = await runCodeGate({ membership: 'none', isRootAdmin: true });
    expect([reply.statusCode, payloadOf(reply)]).toEqual([200, undefined]);
  });
});

describe('requireWritableLeague with the league from the path', () => {
  async function runWriteGate(options: { leagueActive: boolean; signedIn?: boolean }) {
    const findById = jest.fn().mockResolvedValue(buildLeague({ id: 'league-1', status: options.leagueActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE }));
    const hook = requireWritableLeague(fakeLeagueRepo({ findById }), leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        ...(options.signedIn === false ? {} : { authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null } }),
        params: { id: 'league-1' },
        routeOptions: { url: '/api/v1/leagues/:id/members/me' },
        ...requestLoggers(),
      }),
      reply,
    );
    return { reply, findById };
  }

  it('refuses a write in an inactive league with 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', async () => {
    const { reply } = await runWriteGate({ leagueActive: false });
    expect(reply.statusCode).toBe(400);
    expectReplyError(reply, 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', 'Inactive leagues are read-only outside lifecycle actions');
  });

  it('lets a write in an active league through', async () => {
    const { reply } = await runWriteGate({ leagueActive: true });
    expect([reply.statusCode, payloadOf(reply)]).toEqual([200, undefined]);
  });

  it('leaves a caller with no session to the access gate, reading nothing', async () => {
    const { reply, findById } = await runWriteGate({ leagueActive: false, signedIn: false });
    expect([reply.statusCode, payloadOf(reply), findById.mock.calls.length]).toEqual([200, undefined, 0]);
  });
});
