import {
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
} from '@poolmaster/shared/domain';
import {
  existingLeagueFromPath,
  requireCommissioner,
  requireCommissionerForContest,
  leagueFromPath,
  leagueOfCallerMembership,
  leagueOfContest,
  requireMemberOfLeague,
  requireManagerOfInvitationSquad,
  requireMemberOfSquad,
  requireOwnSquad,
  requireSquadActorInLeague,
  requireWritableLeague,
} from '../../../packages/core-api/src/modules/leagues/permissions';
import { commissionerActor, ownerActor, rootAdminActor } from '../../support/squad-actors';
import { buildContest, buildLeague, buildMembership } from '../../factories';
import {
  fakeContestRepo,
  fakeLeagueMembershipRepo,
  fakeLeagueRepo,
  fakeSquadMembershipRepo,
  fakeSquadRepo,
} from '../../support/repo-fakes';
import { fakeLogger } from '../../support/fake-logger';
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

/** Runs a preHandler hook as Fastify does, bound to an app. */
async function runHook(hook: preHandlerAsyncHookHandler, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await hook.call(APP, request, reply);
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
  it('allows any member through requireMemberOfLeague with the league from the path', async () => {
    const membership = buildMembership({ role: LeagueRole.MEMBER });
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const hook = requireMemberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        log: fakeLogger(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
  });

  it('rejects non-members on requireMemberOfLeague with the league from the path', async () => {
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(null),
    });
    const hook = requireMemberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'outsider', email: 'outsider@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        log: fakeLogger(),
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

  it('rejects inactive memberships on requireMemberOfLeague with the league from the path', async () => {
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest
        .fn()
        .mockResolvedValue(buildMembership({ status: LeagueMembershipStatus.INACTIVE })),
    });
    const hook = requireMemberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        log: fakeLogger(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
  });

  it('rejects requests without a user identity on requireMemberOfLeague with the league from the path', async () => {
    const repo = fakeLeagueMembershipRepo();
    const hook = requireMemberOfLeague(repo, leagueFromPath);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        headers: {},
        params: { id: 'league-1' },
        log: fakeLogger(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(401);
    expectReplyError(reply, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
  });

  it('rejects requests without a league id on requireCommissioner', async () => {
    const repo = fakeLeagueMembershipRepo();
    const hook = requireCommissioner(repo);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: {},
        log: fakeLogger(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(400);
    expectReplyError(reply, 'LEAGUE_ID_REQUIRED', 'League id is required');
  });

  it('allows commissioners through requireCommissioner', async () => {
    const membership = buildMembership({
      role: LeagueRole.COMMISSIONER,
    });
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const hook = requireCommissioner(repo);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        log: fakeLogger(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
  });

  it('rejects regular members on requireCommissioner', async () => {
    const membership = buildMembership({ role: LeagueRole.MEMBER });
    const repo = fakeLeagueMembershipRepo({
      findByLeagueAndUser: jest.fn().mockResolvedValue(membership),
    });
    const hook = requireCommissioner(repo);
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null },
        params: { id: 'league-1' },
        log: fakeLogger(),
      }),
      reply,
    );
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_PERMISSION_DENIED', 'You do not have permission for this action');
  });
});

/**
 * #193 — the contest-scoped gates resolve the contest's league from `:contestId` and read the
 * caller's membership there by query (access rule A12). `requireMemberOfLeague` admits any
 * active member; `requireCommissionerForContest` admits only commissioners.
 */
describe('contest-scoped league permissions (#193)', () => {
  const contest = buildContest({ id: 'contest-1', leagueId: 'league-1' });

  async function runContestGate(
    gate: typeof requireCommissionerForContest,
    options: {
      membership?: ReturnType<typeof buildMembership> | null;
      contestFound?: boolean;
      authUser?: { userId: string; isRootAdmin: boolean } | null;
      contestId?: string | null;
    } = {},
  ) {
    const findByLeagueAndUser = jest.fn().mockResolvedValue(options.membership ?? null);
    const findById = jest.fn().mockResolvedValue(options.contestFound === false ? null : contest);
    const hook = gate(fakeContestRepo({ findById }), fakeLeagueMembershipRepo({ findByLeagueAndUser }));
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
        log: fakeLogger(),
      }),
      reply,
    );
    return { reply, findById, findByLeagueAndUser };
  }

  // The member gate takes the league resolver; for these cases it resolves through the contest.
  const memberOfContestLeague: typeof requireCommissionerForContest = (contestRepo, membershipRepo) =>
    requireMemberOfLeague(membershipRepo, leagueOfContest(contestRepo));

  describe('requireMemberOfLeague with the contest\'s league', () => {
    it('admits an active member who is not a commissioner, reading membership in the contest\'s league', async () => {
      const { reply, findById, findByLeagueAndUser } = await runContestGate(memberOfContestLeague, {
        membership: buildMembership({ role: LeagueRole.MEMBER }),
      });
      expect(reply.statusCode).toBe(200);
      expect(payloadOf(reply)).toBeUndefined();
      expect(findById).toHaveBeenCalledWith('contest-1');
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
      const { reply, findById } = await runContestGate(memberOfContestLeague, { authUser: null });
      expect(reply.statusCode).toBe(401);
      expectReplyError(reply, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
      expect(findById).not.toHaveBeenCalled();
    });

    it('rejects a request without a contest id with 400', async () => {
      const { reply } = await runContestGate(memberOfContestLeague, { contestId: null });
      expect(reply.statusCode).toBe(400);
      expectReplyError(reply, 'CONTEST_ID_REQUIRED', 'Contest id is required');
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

  describe('requireCommissionerForContest', () => {
    it('admits a commissioner of the contest\'s league', async () => {
      const { reply } = await runContestGate(requireCommissionerForContest, {
        membership: buildMembership({ role: LeagueRole.COMMISSIONER }),
      });
      expect(reply.statusCode).toBe(200);
      expect(payloadOf(reply)).toBeUndefined();
    });

    it('rejects an active member who is not a commissioner with 403', async () => {
      const { reply } = await runContestGate(requireCommissionerForContest, {
        membership: buildMembership({ role: LeagueRole.MEMBER }),
      });
      expect(reply.statusCode).toBe(403);
      expectReplyError(reply, 'LEAGUE_PERMISSION_DENIED', 'You do not have permission for this action');
    });

    it('rejects a non-member with 403', async () => {
      const { reply } = await runContestGate(requireCommissionerForContest, { membership: null });
      expect(reply.statusCode).toBe(403);
      expectReplyError(
        reply,
        'LEAGUE_MEMBERSHIP_REQUIRED',
        'You must be an active member of this league to perform this action',
      );
    });

    it('rejects an inactive commissioner with 403', async () => {
      const { reply } = await runContestGate(requireCommissionerForContest, {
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
describe('requireMemberOfSquad (#292)', () => {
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
    const hook = requireMemberOfSquad(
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
      log: fakeLogger(),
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

describe('requireSquadActorInLeague and requireManagerOfInvitationSquad (#2410)', () => {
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
      ? requireSquadActorInLeague(squadMemberships, memberships)
      : requireManagerOfInvitationSquad({ findById: findInvitation }, squadMemberships, memberships);
    const reply = createReply();
    const request = asFastifyRequest({
      authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: options.isRootAdmin ?? false, sessionId: null },
      params: { id: 'league-1', invitationId: 'invitation-1' },
      log: fakeLogger(),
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
    const hook = requireMemberOfLeague(
      fakeLeagueMembershipRepo({ findByLeagueAndUser }),
      existingLeagueFromPath(fakeLeagueRepo({ findById })),
    );
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: options.isRootAdmin ?? false, sessionId: null },
        params: { id: 'league-1' },
        log: fakeLogger(),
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

describe('requireWritableLeague with the league of the caller\'s own membership', () => {
  async function runLeaveGate(options: { membership: 'active' | 'inactive' | 'none'; leagueActive: boolean; signedIn?: boolean }) {
    const findById = jest.fn().mockResolvedValue(buildLeague({ id: 'league-1', isActive: options.leagueActive }));
    const membership = options.membership === 'none'
      ? null
      : buildMembership({ role: LeagueRole.MEMBER, status: options.membership === 'active' ? LeagueMembershipStatus.ACTIVE : LeagueMembershipStatus.INACTIVE });
    const findByLeagueAndUser = jest.fn().mockResolvedValue(membership);
    const hook = requireWritableLeague(fakeLeagueRepo({ findById }), leagueOfCallerMembership(fakeLeagueMembershipRepo({ findByLeagueAndUser })));
    const reply = createReply();
    await runHook(
      hook,
      asFastifyRequest({
        ...(options.signedIn === false ? {} : { authUser: { userId: 'user-1', email: 'user-1@integration.test', isRootAdmin: false, sessionId: null } }),
        params: { id: 'league-1' },
        routeOptions: { url: '/api/v1/leagues/:id/members/me' },
        log: fakeLogger(),
      }),
      reply,
    );
    return { reply, findById, findByLeagueAndUser };
  }

  it('refuses an active member of an inactive league with 400 LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', async () => {
    const { reply } = await runLeaveGate({ membership: 'active', leagueActive: false });
    expect(reply.statusCode).toBe(400);
    expectReplyError(reply, 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', 'Inactive leagues are read-only outside lifecycle actions');
  });

  it('lets an active member of an active league through', async () => {
    const { reply } = await runLeaveGate({ membership: 'active', leagueActive: true });
    expect([reply.statusCode, payloadOf(reply)]).toEqual([200, undefined]);
  });

  it.each(['none', 'inactive'] as const)('leaves a caller with membership %s to the handler\'s own refusal, without reading the league', async (membership) => {
    const { reply, findById } = await runLeaveGate({ membership, leagueActive: false });
    expect([reply.statusCode, payloadOf(reply), findById.mock.calls.length]).toEqual([200, undefined, 0]);
  });

  it('leaves a caller with no session to the handler, reading nothing', async () => {
    const { reply, findByLeagueAndUser } = await runLeaveGate({ membership: 'active', leagueActive: false, signedIn: false });
    expect([reply.statusCode, payloadOf(reply), findByLeagueAndUser.mock.calls.length]).toEqual([200, undefined, 0]);
  });
});

describe('requireOwnSquad', () => {
  async function runOwnSquadGate(options: {
    contestExists?: boolean;
    leagueMembership?: ReturnType<typeof buildMembership> | null;
    squadMembershipStatus?: SquadMembershipStatus | null;
    authUser?: { userId: string; isRootAdmin: boolean } | null;
  } = {}) {
    const findContest = jest.fn().mockResolvedValue(
      options.contestExists === false ? null : buildContest({ id: 'contest-1', leagueId: 'league-1' }),
    );
    const findByLeagueAndUser = jest.fn().mockResolvedValue(
      options.leagueMembership === undefined
        ? buildMembership({ role: LeagueRole.MEMBER })
        : options.leagueMembership,
    );
    const findSquadMembership = jest.fn().mockResolvedValue(
      options.squadMembershipStatus === null
        ? null
        : {
          squadId: 'squad-1',
          leagueId: 'league-1',
          userId: 'user-1',
          status: options.squadMembershipStatus ?? SquadMembershipStatus.ACTIVE,
        },
    );
    const hook = requireOwnSquad(
      fakeLeagueMembershipRepo({ findByLeagueAndUser }),
      fakeSquadMembershipRepo({ findByLeagueAndUser: findSquadMembership }),
      leagueOfContest(fakeContestRepo({ findById: findContest })),
    );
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
        params: { contestId: 'contest-1' },
        log: fakeLogger(),
      }),
      reply,
    );
    return { reply, findContest, findByLeagueAndUser, findSquadMembership };
  }

  it('admits an active league member acting for their own active squad, found from the contest\'s league', async () => {
    const { reply, findSquadMembership } = await runOwnSquadGate();
    expect(reply.statusCode).toBe(200);
    expect(payloadOf(reply)).toBeUndefined();
    expect(findSquadMembership).toHaveBeenCalledWith('league-1', 'user-1');
  });

  it('refuses an active league member with no team with 403 SQUAD_MEMBERSHIP_REQUIRED', async () => {
    const { reply } = await runOwnSquadGate({ squadMembershipStatus: null });
    expect(reply.statusCode).toBe(403);
    expectReplyError(
      reply,
      'SQUAD_MEMBERSHIP_REQUIRED',
      'You must be an active member of this league to do this',
    );
  });

  it('refuses a member whose team membership has ended with 403 SQUAD_MEMBERSHIP_INACTIVE', async () => {
    const { reply } = await runOwnSquadGate({ squadMembershipStatus: SquadMembershipStatus.INACTIVE });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'SQUAD_MEMBERSHIP_INACTIVE', 'Your membership in this league has ended');
  });

  it('gives a commissioner with no team no bypass: the squad is the caller\'s own', async () => {
    const { reply } = await runOwnSquadGate({
      leagueMembership: buildMembership({ role: LeagueRole.COMMISSIONER }),
      squadMembershipStatus: null,
    });
    expect(reply.statusCode).toBe(403);
    expectReplyError(
      reply,
      'SQUAD_MEMBERSHIP_REQUIRED',
      'You must be an active member of this league to do this',
    );
  });

  it('refuses a caller outside the league with 403 LEAGUE_MEMBERSHIP_REQUIRED, before reading any squad membership', async () => {
    const { reply, findSquadMembership } = await runOwnSquadGate({ leagueMembership: null });
    expect(reply.statusCode).toBe(403);
    expectReplyError(
      reply,
      'LEAGUE_MEMBERSHIP_REQUIRED',
      'You must be an active member of this league to perform this action',
    );
    expect(findSquadMembership).not.toHaveBeenCalled();
  });

  it('refuses a caller whose league membership has ended with 403 LEAGUE_MEMBERSHIP_INACTIVE', async () => {
    const { reply, findSquadMembership } = await runOwnSquadGate({
      leagueMembership: buildMembership({ status: LeagueMembershipStatus.INACTIVE }),
    });
    expect(reply.statusCode).toBe(403);
    expectReplyError(reply, 'LEAGUE_MEMBERSHIP_INACTIVE', 'Your membership in this league is inactive');
    expect(findSquadMembership).not.toHaveBeenCalled();
  });

  it('answers 404 CONTEST_NOT_FOUND for a contest that does not exist', async () => {
    const { reply, findByLeagueAndUser } = await runOwnSquadGate({ contestExists: false });
    expect(reply.statusCode).toBe(404);
    expectReplyError(reply, 'CONTEST_NOT_FOUND', 'Contest not found');
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
  });

  it('passes a root admin through to the service without reading memberships (access rule A10)', async () => {
    const { reply, findByLeagueAndUser, findSquadMembership } = await runOwnSquadGate({
      authUser: { userId: 'admin-1', isRootAdmin: true },
    });
    expect(reply.statusCode).toBe(200);
    expect(findByLeagueAndUser).not.toHaveBeenCalled();
    expect(findSquadMembership).not.toHaveBeenCalled();
  });

  it('rejects a request without a session with 401, before reading the contest', async () => {
    const { reply, findContest } = await runOwnSquadGate({ authUser: null });
    expect(reply.statusCode).toBe(401);
    expectReplyError(reply, 'AUTH_SESSION_REQUIRED', 'Authenticated session required');
    expect(findContest).not.toHaveBeenCalled();
  });
});
