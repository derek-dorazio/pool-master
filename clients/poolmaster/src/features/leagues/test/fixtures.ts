import { LeagueChangeRefusal, LeagueIconKey, LeagueMembershipStatus, LeagueRole, SquadChangeRefusal, SquadStatus, TeamIconKey, LeagueStatus } from '@poolmaster/contract';
import type { AcceptInvitationResponse, UserDto, MemberUserDto, GenerateInviteLinkResponse, InvitationPreviewResponse, LeagueContextResponse, LeagueDto, LeagueInvitationDto, LeagueListResponse, LeagueMembershipDto, LeagueResponse, SquadDto, SquadListResponse, SquadResponse, SuccessResponse } from '@/lib/api';
import { buildPlanEntitlements } from '@/features/plans/test/fixtures';

export type CurrentUser = UserDto;
export type MemberUser = MemberUserDto;
export type LeagueSquadMember = NonNullable<SquadDto['members']>[number];
export type InvitationPreview = InvitationPreviewResponse['invitation'];
export type AcceptedLeagueMembership = LeagueMembershipDto;
export type GeneratedInviteLink = LeagueInvitationDto;

// #202 — one fixture shape, because there is one `LeagueDto`. This was a summary fixture and a
// detail fixture that extended it, carrying `memberType`, `leagueRelationship` and `isRootAdmin`
// — the viewer context that A8 moved off the entity.
type LeagueFixture = Pick<
  LeagueDto,
  | 'id'
  | 'leagueCode'
  | 'name'
  | 'description'
  | 'status'
  | 'iconKey'
  | 'createdAt'
  | 'cupName'
  | 'platformPointsProfileId'
  | 'platformChampionshipProfileId'
  | 'hallOfLameVisible'
  | 'planEntitlements'
  | 'planRenewsAt'
  | 'giftEndsAt'
  | 'eventEmailDelivery'
  | 'championshipSwitch'
  | 'cupsSwitch'
>;

type CurrentUserFixture = Pick<
  CurrentUser,
  | 'id'
  | 'email'
  | 'username'
  | 'firstName'
  | 'lastName'
  | 'status'
  | 'name'
  | 'isRootAdmin'
  | 'accountLimit'
  | 'canInactivate'
  | 'canReactivate'
  | 'canDelete'
  | 'displayTimeZone'
  | 'displayLocale'
  | 'createdAt'
>;

type LeagueSquadFixture = Pick<
  SquadDto,
  | 'id'
  | 'leagueId'
  | 'name'
  | 'iconKey'
  | 'status'
  | 'memberCount'
  | 'createdAt'
  | 'updatedAt'
  | 'members'
>;

type LeagueSquadMemberFixture = Pick<
  LeagueSquadMember,
  | 'id'
  | 'squadId'
  | 'leagueId'
  | 'userId'
  | 'user'
  | 'leagueRole'
  | 'canPromote'
  | 'canDemote'
  | 'status'
  | 'joinedAt'
  | 'createdAt'
  | 'updatedAt'
>;

type InvitationPreviewFixture = Pick<
  InvitationPreview,
  'inviteCode' | 'status' | 'canAccept' | 'league'
>;

type AcceptedLeagueMembershipFixture = Pick<
  AcceptedLeagueMembership,
  | 'id'
  | 'leagueId'
  | 'userId'
  | 'user'
  | 'role'
  | 'status'
  | 'joinedAt'
  | 'createdAt'
  | 'updatedAt'
>;

type GeneratedInviteLinkFixture = Pick<
  GeneratedInviteLink,
  | 'id'
  | 'leagueId'
  | 'inviteCode'
  | 'inviteType'
  | 'status'
  | 'canAccept'
  | 'canResend'
  | 'canRevoke'
  | 'currentUses'
  | 'invitedBy'
  | 'emailStatus'
  | 'emailSkipReason'
  | 'hasEmailProblem'
  | 'createdAt'
  | 'updatedAt'
>;

const baseCurrentUser: CurrentUserFixture = {
  id: 'user-1',
  email: 'commissioner@example.com',
  username: 'commissioner@example.com',
  firstName: 'Casey',
  lastName: 'Commissioner',
  status: 'ACTIVE',
  name: 'Casey Commissioner',
  isRootAdmin: false,
  accountLimit: null,
  canInactivate: true,
  canReactivate: false,
  canDelete: false,
  displayTimeZone: 'America/New_York',
  displayLocale: 'en-US',
  createdAt: '2026-04-15T00:00:00.000Z',
};

const baseLeague: LeagueFixture = {
  id: 'league-1',
  leagueCode: 'BIGDAWGS',
  name: 'Big Dawgs',
  description: 'A test league',
  status: LeagueStatus.ACTIVE,
  iconKey: LeagueIconKey.TROPHY,
  createdAt: '2026-04-15T00:00:00.000Z',
  cupName: 'Big Dawgs Cup',
  platformPointsProfileId: 'a0000000-0000-4000-8000-000000000001',
  platformChampionshipProfileId: 'b0000000-0000-4000-8000-000000000001',
  hallOfLameVisible: true,
  planEntitlements: buildPlanEntitlements(),
  planRenewsAt: '2027-04-24T00:00:00.000Z',
  giftEndsAt: '2027-04-24T00:00:00.000Z',
  eventEmailDelivery: 'PER_EVENT',
  championshipSwitch: 'ON',
  cupsSwitch: 'ON',
};

const baseSquadMember: LeagueSquadMemberFixture = {
  id: 'team-membership-1',
  squadId: 'team-1',
  leagueId: 'league-1',
  userId: 'user-1',
  user: { id: baseCurrentUser.id, name: baseCurrentUser.name },
  leagueRole: LeagueRole.MEMBER,
  canPromote: true,
  canDemote: false,
  status: 'ACTIVE',
  joinedAt: '2026-04-15T00:00:00.000Z',
  createdAt: '2026-04-15T00:00:00.000Z',
  updatedAt: '2026-04-15T00:00:00.000Z',
};

const baseLeagueSquad: LeagueSquadFixture = {
  id: 'team-1',
  leagueId: 'league-1',
  name: 'Casey Crushers',
  iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
  status: SquadStatus.ACTIVE,
  memberCount: 1,
  createdAt: '2026-04-15T00:00:00.000Z',
  updatedAt: '2026-04-15T00:00:00.000Z',
  members: [baseSquadMember],
};

const baseInvitationPreview: InvitationPreviewFixture = {
  inviteCode: 'LEAGUE123',
  status: 'ACTIVE',
  canAccept: true,
  league: {
    id: 'league-1',
    leagueCode: 'BIGDAWGS',
    name: 'Big Dawgs',
  },
};

const baseAcceptedMembership: AcceptedLeagueMembershipFixture = {
  id: 'membership-1',
  leagueId: 'league-1',
  userId: 'user-1',
  user: { id: baseCurrentUser.id, name: baseCurrentUser.name },
  role: LeagueRole.MEMBER,
  status: 'ACTIVE',
  joinedAt: '2026-04-16T00:00:00.000Z',
  createdAt: '2026-04-16T00:00:00.000Z',
  updatedAt: '2026-04-16T00:00:00.000Z',
};

const baseGeneratedInviteLink: GeneratedInviteLinkFixture = {
  id: 'invite-1',
  leagueId: 'league-1',
  inviteCode: 'invite-abc',
  inviteType: 'LINK',
  status: 'ACTIVE',
  canAccept: true,
  canResend: false,
  canRevoke: true,
  currentUses: 0,
  invitedBy: 'user-1',
  emailStatus: null,
  emailSkipReason: null,
  hasEmailProblem: false,
  createdAt: '2026-04-16T00:00:00.000Z',
  updatedAt: '2026-04-16T00:00:00.000Z',
};

export function apiSuccess<TData>(data: TData): { data: TData } {
  return { data };
}

export function buildLeague(overrides: Partial<LeagueDto> = {}): LeagueDto {
  return {
    ...baseLeague,
    ...overrides,
  };
}

/**
 * #202 (A8) — the viewer's membership, which used to be a `leagueRelationship` block on the
 * league. `buildLeagueMembership()` is a commissioner because that is what the league fixtures
 * assumed; a member or a non-member is an override or its absence.
 */
export function buildLeagueMembership(
  overrides: Partial<LeagueMembershipDto> = {},
): LeagueMembershipDto {
  return {
    ...baseAcceptedMembership,
    role: LeagueRole.COMMISSIONER,
    ...overrides,
  };
}

/** Another member as a member list carries them: id and name only, never their account. */
export function buildMemberUser(overrides: Partial<MemberUser> = {}): MemberUser {
  return { id: baseCurrentUser.id, name: baseCurrentUser.name, ...overrides };
}

/** A user as the API sends it: its `name` follows the first and last name given, as the API's would. */
export function buildCurrentUser(overrides: Partial<CurrentUser> = {}): CurrentUser {
  const firstName = overrides.firstName ?? baseCurrentUser.firstName;
  const lastName = overrides.lastName ?? baseCurrentUser.lastName;
  return {
    ...baseCurrentUser,
    name: `${firstName} ${lastName}`.trim(),
    ...overrides,
  };
}

export function buildLeagueSquadMember(
  overrides: Partial<LeagueSquadMember> = {},
): LeagueSquadMember {
  return {
    ...baseSquadMember,
    ...overrides,
  };
}

export function buildLeagueSquad(overrides: Partial<SquadDto> = {}): SquadDto {
  return {
    ...baseLeagueSquad,
    changeRefusal: overrides.status === SquadStatus.INACTIVE ? SquadChangeRefusal.SQUAD_INACTIVE : null,
    hasCommissioner: (overrides.members ?? baseLeagueSquad.members).some((owner) => owner.leagueRole === LeagueRole.COMMISSIONER),
    ...overrides,
  };
}

export function buildInvitationPreview(
  overrides: Partial<InvitationPreview> = {},
): InvitationPreview {
  return {
    ...baseInvitationPreview,
    ...overrides,
  };
}

export function buildAcceptedLeagueMembership(
  overrides: Partial<AcceptedLeagueMembership> = {},
): AcceptedLeagueMembership {
  return {
    ...baseAcceptedMembership,
    ...overrides,
  };
}

export function buildGeneratedInviteLink(
  overrides: Partial<GeneratedInviteLink> = {},
): GeneratedInviteLink {
  return {
    ...baseGeneratedInviteLink,
    ...overrides,
  };
}

export function listLeaguesData(
  leagues: LeagueDto[],
  memberships: LeagueMembershipDto[] = [],
): LeagueListResponse {
  // The server's lists (#3169), as a fixture default: the leagues the viewer runs, those the selector offers, and the active ones they run.
  const runs = new Set(memberships.filter(isActiveCommissionerMembership).map((membership) => membership.leagueId));
  const ids = (keep: (league: LeagueDto) => boolean) => leagues.filter(keep).map((league) => league.id);
  const running = ids((league) => runs.has(league.id) && league.status === LeagueStatus.ACTIVE);
  return {
    leagues,
    memberships,
    commissionerLeagueIds: ids((league) => runs.has(league.id)),
    offeredLeagueIds: ids((league) => league.status === LeagueStatus.ACTIVE || runs.has(league.id)),
    runningLeagueIds: running,
    runsOnlyInactiveLeagues: runs.size > 0 && running.length === 0,
  };
}

/** The server's answer for an active commissioner membership, as a fixture default. */
function isActiveCommissionerMembership(membership: LeagueMembershipDto | null): boolean {
  return membership?.status === LeagueMembershipStatus.ACTIVE && membership.role === LeagueRole.COMMISSIONER;
}

/** What the server answers from the league's status (#4382), for a viewer who is a member of it. */
function leagueStateAnswers(league: LeagueDto, managesLeague: boolean) {
  const isActive = league.status === LeagueStatus.ACTIVE;
  return {
    changeRefusal: isActive ? null : LeagueChangeRefusal.LEAGUE_INACTIVE,
    canLeave: isActive,
    canActivate: managesLeague && !isActive,
    canDelete: managesLeague && !isActive,
  };
}

/**
 * #202 (A8) — the league-context read. It returns the league together with the viewer's own
 * edges in it, once, so nothing downstream repeats them.
 */
export function getLeagueByCodeData(
  league: LeagueDto,
  context: {
    membership?: LeagueMembershipDto | null;
    squadMembership?: LeagueSquadMember | null;
    squadName?: string | null;
    /** Defaults to what the server answers for the membership: an active commissioner manages. */
    managesLeague?: boolean;
    /** Defaults to what the server answers: an active commissioner membership sees the guide. */
    seesSetupGuide?: boolean;
  } = {},
): LeagueContextResponse {
  const squadMembership = context.squadMembership ?? null;
  const membership = context.membership ?? buildLeagueMembership({ leagueId: league.id });
  const managesLeague = context.managesLeague ?? isActiveCommissionerMembership(membership);
  return {
    league,
    membership,
    squadMembership,
    managesLeague,
    seesSetupGuide: context.seesSetupGuide ?? isActiveCommissionerMembership(membership),
    squadName: squadMembership ? context.squadName ?? 'My Team' : null,
    ...leagueStateAnswers(league, managesLeague),
  };
}

/**
 * #215 — creating a league returns the league context, not a bare league. Creating a league
 * also creates the creator's COMMISSIONER membership, so the 201 carries the same shape the
 * two league reads carry. A test that needs the creator's default squad passes it in.
 */
export function createLeagueData(
  league: LeagueDto,
  context: { membership?: LeagueMembershipDto | null } = {},
): LeagueContextResponse {
  const membership = context.membership ?? buildLeagueMembership({ leagueId: league.id });
  return {
    league,
    membership,
    squadMembership: null,
    managesLeague: isActiveCommissionerMembership(membership),
    seesSetupGuide: isActiveCommissionerMembership(membership),
    squadName: null,
    ...leagueStateAnswers(league, isActiveCommissionerMembership(membership)),
  };
}

export function updateLeagueDetailsData(
  league: LeagueDto,
): LeagueResponse {
  return { league };
}

export function inactivateLeagueData(
  league: LeagueDto,
): LeagueResponse {
  return { league };
}

export function activateLeagueData(
  league: LeagueDto,
): LeagueResponse {
  return { league };
}

export function deleteLeagueData(): SuccessResponse {
  return { success: true };
}

export function listLeagueSquadsData(
  squads: SquadDto[],
): SquadListResponse {
  return { squads };
}

/**
 * A `getLeagueSquad` mock implementation over a league's squads (#1165): the one asked for, or
 * the API's 404 when it is not among them.
 */
export function getLeagueSquadFrom(squads: SquadDto[]) {
  return ({ path }: { path: { squadId: string } }) => {
    const squad = squads.find((candidate) => candidate.id === path.squadId);
    return squad
      ? apiSuccess({ squad })
      : { error: { error: { code: 'SQUAD_NOT_FOUND', kind: 'NOT_FOUND', message: 'Squad not found' } }, status: 404 };
  };
}

export function updateLeagueSquadData(
  squad: SquadDto,
): SquadResponse {
  return { squad };
}

export function generateInviteLinkData(
  invitation: LeagueInvitationDto,
): GenerateInviteLinkResponse {
  return { invitation };
}

export function getInvitationPreviewData(
  invitation: InvitationPreview,
): InvitationPreviewResponse {
  return { invitation };
}

export function acceptInvitationData(
  membership: AcceptedLeagueMembership,
): AcceptInvitationResponse {
  return { membership, league: { name: 'Big Dawgs' } };
}
