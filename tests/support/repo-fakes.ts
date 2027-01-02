/**
 * One fake per repository port (#208).
 *
 * Before this, every test file that needed a port double wrote its own factory: 50 of them
 * across 13 files, each an object literal of `jest.fn()`s spread with `...overrides`. Adding
 * one method to a port meant editing every fake of it — three consecutive commits in #202
 * paid that, editing 7, 5 and 10 fakes to add one method each.
 *
 * A port is a single interface. Its test double should be too.
 *
 * ## Defaults
 *
 * Every method is a `jest.fn()` with a NEUTRAL resolved default, so a test that does not
 * care about a call does not have to stub it:
 *
 *   - single-row reads (`findById`, `findByCode`, `findByLeagueAndUser`, …) → `null`
 *   - collection reads (`findAll`, `findByLeague`, `findBySquad`, …) → `[]`
 *   - `countActiveByLeagues` → an empty `Map`
 *   - `create` / `update` / `resolve` → echo the input back with id and timestamps, which
 *     is more useful than `undefined` and is what the richest local factories already did
 *   - `delete` → `undefined`
 *   - the entry port's `create` and `delete` return a result, so theirs are the write going
 *     through: `{ status: 'created', entry }` and `{ status: 'deleted' }`
 *
 * A test that needs a specific value passes it in `overrides`, exactly as the local
 * factories took them, so migrating a call site is usually deleting the factory and
 * changing an import.
 *
 * **Each default is chosen from the method's declared RETURN TYPE, not its name.** Three of
 * these were wrong in the first draft because they were guessed from the name:
 * `LeagueInvitationRepository.findByEmail`, `SportLeagueParticipantProviderMappingRepository
 * .findByProvider` and a `findByContestConfiguration` on a since-deleted port all return a
 * single row despite reading like collections. The first of those made every
 * email look like an existing invitation and turned bulk member import into a silent
 * no-op — a test caught it; the other two had no test and were found by checking every
 * default against its port signature.
 *
 * ## Keeping these honest
 *
 * The return type is the port itself and the object literal is returned WITHOUT a cast, so a
 * fake missing a method is a compile error under `npm run typecheck:tests`. That gate (added
 * in #206) is what makes this file safe to rely on; before it, an out-of-date fake was
 * invisible until CI.
 *
 * Do not add `as SomeRepository` to these returns. The first draft of this file had them and
 * they silently suppressed exactly the check this file exists to provide: deleting a method
 * from a builder produced zero type errors. They were never needed — the literals satisfy the
 * ports on their own.
 *
 * Do NOT put assertions or test-specific data here. This is scaffolding — the behaviour
 * under test belongs in the test.
 */
import type { EntryWithSquadReads } from '../../packages/core-api/src/modules/contest-entries';
import type { RosterPickReads } from '../../packages/core-api/src/modules/contest-entry-picks';
import type {
  ContestCreate,
  ContestEntryCreate,
  ContestSetupRepository,
  ContestConfigurationRepository,
  ContestEntryPickRepository,
  ContestEntrySlotStandingRepository,
  ContestEntryRepository,
  ContestEntryStandingRepository,
  ContestRepository,
  ContestSquaresRepository,
  LeagueInvitationRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  SportLeagueParticipantProviderMappingRepository,
  SportLeagueParticipantRepository,
  SportEventParticipantRepository,
  SportEventRepository,
  SportLeagueRepository,
  SportRepository,
  SeatOnSquad,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadRepository,
  EmailChangeUndoTokenRepository,
  PasswordResetTokenRepository,
  RefreshTokenRepository,
  UserCredentialsRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type { ContestConfiguration, ContestEntry, ContestRow, ContestStatusSource, ContestWithCoverage, ContestWithDraw, OpenContestWindow, ContestWithSport, ListedContest, LeagueInvitation, SquadOwnerInvitation } from '@poolmaster/shared/domain';
import { InvitationStatus, LeagueMembershipStatus, LeagueRole, SquadMembershipStatus, SquadOwnerInvitationStatus, SquadStatus, LeagueStatus, type UserStatusMove } from '@poolmaster/shared/domain';
import type { UserDeleteDependencyCounts } from '../../packages/core-api/src/modules/users/user-lifecycle';
import type { UserDependents } from '../../packages/core-api/src/modules/users/user-service';

/** Echoes a create input back with the fields a repository would have assigned. */
function echoCreate(idPrefix: string) {
  let sequence = 0;
  return jest.fn().mockImplementation(async (input: Record<string, unknown>) => {
    sequence += 1;
    return {
      id: `${idPrefix}-${sequence}`,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      ...input,
    };
  });
}

/** The row `echoCreate` would answer, plus the columns the adapter writes itself, such as an initial status. */
function echoRowsIn(idPrefix: string, written: Record<string, unknown>) {
  let sequence = 0;
  return (input: Record<string, unknown>) => {
    sequence += 1;
    return {
      id: `${idPrefix}-${sequence}`,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      ...input,
      ...written,
    };
  };
}

/** `echoCreate` with the columns the adapter writes itself. */
function echoCreateIn(idPrefix: string, written: Record<string, unknown>) {
  const row = echoRowsIn(idPrefix, written);
  return jest.fn().mockImplementation(async (input: Record<string, unknown>) => row(input));
}

/** A seat create's fake: the row it creates, on a team its lock read ACTIVE. */
function seatWritten(idPrefix: string, written: Record<string, unknown>) {
  const row = echoRowsIn(idPrefix, written);
  return jest.fn().mockImplementation(async (input: Record<string, unknown>) => ({ seat: row(input), squadStatus: SquadStatus.ACTIVE }));
}

/** A row named by id with what a change wrote. */
function echoed(id: string, written: Record<string, unknown>) {
  return { id, createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'), ...written };
}

/** Echoes each input of a batch create back as `echoCreate` does one, in order. */
function echoCreateMany(idPrefix: string) {
  const create = echoCreate(idPrefix);
  return jest.fn().mockImplementation(async (inputs: readonly Record<string, unknown>[]) => Promise.all(inputs.map((input): unknown => create(input))));
}

/** A named change's fake: answers the row it names with what the change writes, as the adapter does. */
function echoChange(change: (...args: never[]) => Record<string, unknown>) {
  return jest.fn().mockImplementation(async (id: string, ...args: never[]) => ({
    id,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...change(...args),
  }));
}

/** Echoes an update back as the id plus the patch, which is what callers read. */
function echoUpdate() {
  return jest.fn().mockImplementation(async (id: string, updates: Record<string, unknown>) => ({
    id,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...updates,
  }));
}

const one = () => jest.fn().mockResolvedValue(null);
const many = () => jest.fn().mockResolvedValue([]);

const FAKE_LEADERBOARD_TIME = new Date('2026-01-01T00:00:00.000Z');
/** How many leaderboard key reads the fakes have answered: each one's results moment. */
let leaderboardKeyReads = 0;
const nothing = () => jest.fn().mockResolvedValue(undefined);

export function fakeUserRepo(overrides: Partial<UserRepository> = {}): UserRepository {
  return {
    findById: one(),
    findByIds: many(),
    findByEmail: one(),
    findActiveRootAdmins: many(),
    findActiveByLeague: many(),
    findActiveCommissioners: many(),
    findActiveCommissionersAnd: many(),
    findActiveMembersAmong: many(),
    findByIdentifier: one(),
    findHolderOtherThan: one(),
    create: echoCreate('user'),
    editProfile: echoUpdate(),
    setPreferences: echoUpdate(),
    setRootAdmin: echoChange((isRootAdmin: boolean) => ({ isRootAdmin })),
    moveStatus: echoChange((move: UserStatusMove) => ({ status: move.to })),
    recordSignIn: jest.fn().mockResolvedValue(undefined),
    restoreEmail: jest.fn().mockResolvedValue(true),
    lockForSessionChange: nothing(),
    holdActor: jest.fn().mockResolvedValue(true),
    lockActiveRootAdmins: many(),
    holdForDelete: jest.fn().mockResolvedValue('HELD'),
    deleteHeld: nothing(),
    findAllForCustomers: many(),
    ...overrides,
  };
}

/** What still names an account under delete (`UserDependents`): nothing, until a test says how many. */
export function fakeUserDependents({ leagueCount = 0, squadMembershipCount = 0, createdSquadCount = 0 }: Partial<UserDeleteDependencyCounts> = {}): UserDependents {
  return {
    leagueMemberships: { countOfUser: async () => leagueCount },
    squadMemberships: { countOfUser: async () => squadMembershipCount },
    squads: { countCreatedBy: async () => createdSquadCount },
  };
}

/** A refresh-token store that holds no token and revokes none, until a test scripts otherwise. */
export function fakeRefreshTokenRepo(overrides: Partial<RefreshTokenRepository> = {}): RefreshTokenRepository {
  return {
    findByTokenHash: one(),
    issue: nothing(),
    rotate: jest.fn().mockResolvedValue(true),
    revokeByTokenHash: jest.fn().mockResolvedValue(0),
    revokeSession: jest.fn().mockResolvedValue(0),
    revokeAllOfUser: jest.fn().mockResolvedValue(0),
    deleteAllOfUser: nothing(),
    deleteBatchExpiredBefore: jest.fn().mockResolvedValue(0),
    ...overrides,
  };
}

/** A password-reset link store with no links, whose issue answers a fixed id. */
export function fakePasswordResetTokenRepo(overrides: Partial<PasswordResetTokenRepository> = {}): PasswordResetTokenRepository {
  return {
    countIssuedSince: jest.fn().mockResolvedValue(0),
    deleteIssuedBefore: nothing(),
    cancelOpen: jest.fn().mockResolvedValue(0),
    issue: jest.fn().mockResolvedValue({ id: 'reset-token-1' }),
    deleteAllOfUser: nothing(),
    isLive: jest.fn().mockResolvedValue(false),
    claim: one(),
    ...overrides,
  };
}

/** An undo-link store with no live link. */
export function fakeEmailChangeUndoTokenRepo(overrides: Partial<EmailChangeUndoTokenRepository> = {}): EmailChangeUndoTokenRepository {
  return {
    issue: nothing(),
    findLive: one(),
    claim: one(),
    cancelIssuedFrom: nothing(),
    ...overrides,
  };
}

/** A credentials store that knows no user. */
export function fakeUserCredentialsRepo(overrides: Partial<UserCredentialsRepository> = {}): UserCredentialsRepository {
  return {
    findByUserId: one(),
    setPasswordHash: nothing(),
    replacePasswordHash: nothing(),
    ...overrides,
  };
}

export function fakeLeagueRepo(overrides: Partial<LeagueRepository> = {}): LeagueRepository {
  return {
    findById: one(),
    findByIds: many(),
    findNames: many(),
    findByCode: one(),
    findPage: many(),
    findByUser: many(),
    create: echoCreate('league'),
    lockForYearClose: jest.fn().mockResolvedValue(true),
    holdForDelete: jest.fn().mockResolvedValue(true),
    deleteHeld: nothing(),
    findAllForCustomers: many(),
    replaceDetails: echoUpdate(),
    replaceCupSettings: echoUpdate(),
    inactivate: echoChange(() => ({ status: LeagueStatus.INACTIVE })),
    activate: echoChange(() => ({ status: LeagueStatus.ACTIVE })),
    changePlan: jest.fn().mockImplementation(async (id: string, change: { toPlan: string }) => ({ id, plan: change.toPlan })),
    extendPlanRenewal: jest.fn().mockImplementation(async (id: string, change: { renewsAt: Date }) => ({ id, planRenewsAt: change.renewsAt })),
    extendRunningPlanRenewals: jest.fn().mockResolvedValue(0),
    findPlansEndingBetween: many(),
    findWithPlanEndingBetween: one(),
    hasEndedPlans: jest.fn().mockResolvedValue(false),
    moveEndedPlansToFree: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
}

export function fakeLeagueMembershipRepo(
  overrides: Partial<LeagueMembershipRepository> = {},
): LeagueMembershipRepository {
  return {
    findByLeague: many(),
    findByLeagueAndUsers: many(),
    findCommissioners: many(),
    findCommissionersOfLeagues: many(),
    findCommissionerNames: many(),
    findLeaguesOfActiveMembers: many(),
    countOfUser: jest.fn().mockResolvedValue(0),
    lockLeague: nothing(),
    findByUser: many(),
    countActiveByLeagues: jest.fn().mockResolvedValue(new Map()),
    findByLeagueAndUser: one(),
    findMembersJoinedBetween: many(),
    findLeagueMembersJoinedBetween: many(),
    countMemberJoinsBefore: jest.fn().mockResolvedValue(0),
    create: echoCreate('league-membership'),
    changeRole: echoChange((role: LeagueRole) => ({ role })),
    rejoinAsMember: echoChange((joinedAt: Date) => ({ role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE, joinedAt })),
    inactivate: echoChange(() => ({ status: LeagueMembershipStatus.INACTIVE })),
    ...overrides,
  };
}

export function fakeSquadRepo(overrides: Partial<SquadRepository> = {}): SquadRepository {
  return {
    findById: one(),
    findByIds: many(),
    findNames: jest.fn().mockResolvedValue(new Map()),
    findAllOfLeague: many(),
    findNameWithOwners: one(),
    findActiveNames: many(),
    findWithSeatsById: one(),
    findAllWithSeatsOfLeague: many(),
    countCreatedBy: jest.fn().mockResolvedValue(0),
    countActiveByLeague: jest.fn().mockResolvedValue(0),
    create: echoCreateIn('squad', { status: SquadStatus.ACTIVE }),
    editDetails: echoUpdate(),
    // The guarded moves answer whether the team moved; the fake's team always does.
    activate: jest.fn().mockResolvedValue(true),
    inactivateIfOwnerless: jest.fn().mockResolvedValue(true),
    holdForDelete: jest.fn().mockResolvedValue(true),
    deleteHeld: nothing(),
    lockAllOfLeagueForDelete: nothing(),
    deleteAllOfLeague: nothing(),
    ...overrides,
  };
}

export function fakeSquadMembershipRepo(
  overrides: Partial<SquadMembershipRepository> = {},
): SquadMembershipRepository {
  return {
    findBySquad: many(),
    findBySquads: many(),
    countOfUser: jest.fn().mockResolvedValue(0),
    findBySquadAndUser: one(),
    findByLeagueAndUser: one(),
    findByLeagueAndUserWithSquadName: one(),
    findByLeagueUsersWithSquadName: many(),
    // Each seat writer answers the seat with its team's status as the team's lock read it: ACTIVE here.
    create: seatWritten('squad-membership', { status: SquadMembershipStatus.ACTIVE }),
    reactivate: jest.fn().mockImplementation(async (seat: SeatOnSquad, joinedAt: Date) =>
      ({ seat: echoed(seat.id, { squadId: seat.squadId, status: SquadMembershipStatus.ACTIVE, joinedAt }), squadStatus: SquadStatus.ACTIVE })),
    reseat: jest.fn().mockImplementation(async (seat: { id: string }, squadId: string, joinedAt: Date) =>
      ({ seat: echoed(seat.id, { squadId, status: SquadMembershipStatus.ACTIVE, joinedAt }), squadStatus: SquadStatus.ACTIVE })),
    inactivate: jest.fn().mockImplementation(async (seat: SeatOnSquad) =>
      ({ seat: echoed(seat.id, { squadId: seat.squadId, status: SquadMembershipStatus.INACTIVE }), squadStatus: SquadStatus.ACTIVE })),
    ...overrides,
  };
}

export function fakeSquadOwnerInvitationRepo(
  overrides: Partial<SquadOwnerInvitationRepository> = {},
): SquadOwnerInvitationRepository {
  // A status move applies to the invitation `findById` answers, only while it reads PENDING.
  const movePending = (to: SquadOwnerInvitationStatus) =>
    jest.fn(async (id: string, acceptance?: { acceptedBy: string; acceptedAt: Date }): Promise<SquadOwnerInvitation | null> => {
      const invitation: SquadOwnerInvitation | null = await repo.findById(id);
      return invitation?.status === SquadOwnerInvitationStatus.PENDING ? { ...invitation, ...acceptance, status: to } : null;
    });
  const repo: SquadOwnerInvitationRepository = {
    findById: one(),
    findByLeague: many(),
    findBySquad: many(),
    findByCode: one(),
    findPendingByLeagueAndEmail: one(),
    revokePendingBySquad: jest.fn().mockResolvedValue(0),
    create: echoCreate('squad-owner-invitation'),
    revokePending: movePending(SquadOwnerInvitationStatus.REVOKED),
    acceptPending: movePending(SquadOwnerInvitationStatus.ACCEPTED),
    ...overrides,
  };
  return repo;
}

/**
 * A league or invitation service's deps with the team repositories its join writes through: the
 * `squads` and `squadMemberships` given, or neutral fakes that take the joiner's team.
 */
export function withTeamRepos<D extends object>(
  deps: D & { squads?: SquadRepository; squadMemberships?: SquadMembershipRepository },
): Omit<D, 'squads' | 'squadMemberships'> & { squads: SquadRepository; squadMemberships: SquadMembershipRepository } {
  const { squads = fakeSquadRepo(), squadMemberships = fakeSquadMembershipRepo(), ...rest } = deps;
  return { ...rest, squads, squadMemberships };
}

/**
 * `recordUse` defaults to the database's rule worked on the fake's own `findById` (by the given
 * invitation's id) and `update`:
 * no use for a missing, non-PENDING or used-up invitation, and the last use marks it ACCEPTED.
 */
export function fakeLeagueInvitationRepo(
  overrides: Partial<LeagueInvitationRepository> = {},
): LeagueInvitationRepository {
  const repo: LeagueInvitationRepository = {
    findById: one(),
    findOutstandingByLeague: many(),
    findByCode: one(),
    findPendingByEmails: many(),
    create: echoCreateIn('league-invitation', { sender: null }),
    createMany: echoCreateMany('league-invitation'),
    // A status move applies to the invitation `findById` answers, only while it reads PENDING.
    revokePending: jest.fn(async (id: string) => {
      const invitation = await repo.findById(id);
      return invitation?.status === InvitationStatus.PENDING ? { ...invitation, status: InvitationStatus.REVOKED } : null;
    }),
    renewPending: jest.fn(async (id: string, terms: { inviteCode: string; expiresAt: Date }) => {
      const invitation = await repo.findById(id);
      return invitation?.status === InvitationStatus.PENDING ? { ...invitation, ...terms, sender: null } : null;
    }),
    recordUse: jest.fn(async (seen: LeagueInvitation, use: { acceptedBy: string; acceptedAt: Date }) => {
      const invitation = await repo.findById(seen.id);
      if (!invitation || invitation.status !== InvitationStatus.PENDING) return null;
      const limited = invitation.maxUses > 0;
      if (limited && invitation.currentUses >= invitation.maxUses) return null;
      const currentUses = invitation.currentUses + 1;
      const lastUse = limited && currentUses >= invitation.maxUses;
      return { ...invitation, ...use, currentUses, ...(lastUse ? { status: InvitationStatus.ACCEPTED } : {}) };
    }),
    ...overrides,
  };
  return repo;
}

const noCounts = () => jest.fn().mockResolvedValue(new Map());

export function fakeSportRepo(overrides: Partial<SportRepository> = {}): SportRepository {
  return {
    findById: one(),
    findBySport: one(),
    findAll: many(),
    ...overrides,
  };
}

export function fakeSportLeagueRepo(overrides: Partial<SportLeagueRepository> = {}): SportLeagueRepository {
  return {
    existsById: jest.fn().mockResolvedValue(false),
    findSettings: one(),
    findNames: jest.fn().mockResolvedValue(new Map()),
    findSyncRows: many(),
    findSyncedRows: many(),
    findOverviewRows: many(),
    findPageLeague: one(),
    findIdsWithSyncRuns: jest.fn().mockResolvedValue(new Set()),
    findSyncedReading: many(),
    findSyncedEventsProviderLeagueIds: jest.fn().mockResolvedValue(new Map()),
    findSyncedProviderLeagueIds: many(),
    findFeedLeague: one(),
    findDefinitions: one(),
    findReleaseSettings: one(),
    findLockSettings: one(),
    findEventDefaults: one(),
    findCurrentSeason: one(),
    findPlayerTierProfileId: one(),
    findAll: many(),
    edit: echoUpdate(),
    setActive: jest.fn().mockImplementation(async (id: string, isActive: boolean) => ({ id, isActive })),
    lockForDelete: jest.fn().mockResolvedValue(true),
    delete: nothing(),
    findRatingSettings: one(),
    findRatedPositions: jest.fn().mockResolvedValue(new Map()),
    setSyncProviders: jest.fn().mockResolvedValue(undefined),
    ensureMapping: jest.fn().mockResolvedValue('mapping-made'),
    findMappingsSyncing: jest.fn().mockResolvedValue(new Map()),
    findEventsProviderLeagueIds: jest.fn().mockResolvedValue(new Map()),
    countNamingTierProfiles: jest.fn().mockResolvedValue(new Map()),
    findPricingProfile: jest.fn().mockResolvedValue('STANDARD'),
    countNamingScoringProfiles: jest.fn().mockResolvedValue(new Map()),
    countNamingRatingProfiles: jest.fn().mockResolvedValue(new Map()),
    countNamingLockProfiles: jest.fn().mockResolvedValue(new Map()),
    findAddresses: jest.fn().mockResolvedValue(new Map()),
    findMappingIdsSyncing: many(),
    findExistingIds: many(),
    findActiveNames: many(),
    ...overrides,
  };
}

export function fakeSportEventRepo(overrides: Partial<SportEventRepository> = {}): SportEventRepository {
  return {
    existsById: jest.fn().mockResolvedValue(false),
    findRowById: one(),
    findRowsByIds: many(),
    findScoringFamily: one(),
    findWithMatchFormats: one(),
    findAllWithMatchFormats: many(),
    findPlay: one(),
    findPlays: many(),
    findNoticeEvents: many(),
    findSport: one(),
    findSlotsInPlayOrder: many(),
    findFeedReference: one(),
    findNames: many(),
    findContestEvents: many(),
    findWithRoundCounts: many(),
    findSyncDetail: one(),
    findSyncDetails: many(),
    findBracketSyncTarget: one(),
    findDraftToWarn: one(),
    findLiveScoreTarget: one(),
    findFieldSyncTarget: one(),
    findLinks: many(),
    findSlotsNotOver: many(),
    findIdsByProviderRefs: many(),
    findSyncedByProviderRefs: many(),
    findSyncedByIds: many(),
    findIdsAtProviderId: many(),
    findIdsOfSportLeague: many(),
    findIdsNamedByEventsProvider: many(),
    findReadBy: many(),
    addMissingProviderIds: jest.fn().mockResolvedValue(0),
    deleteProviderRefs: async () => undefined,
    findCoveredAtProvider: many(),
    findFieldFeedIds: async () => new Map(),
    findFeedScope: async () => null,
    findPlayerSetDue: many(),
    findDraftsWithSlotStartingWithin: many(),
    findPreviousEditionIds: many(),
    createMany: echoCreateMany('sport-event'),
    edit: nothing(),
    moveStatus: many(),
    delete: nothing(),
    countParticipants: noCounts(),
    countUntieredActiveParticipants: jest.fn().mockResolvedValue(0),
    countUnpricedActiveParticipants: jest.fn().mockResolvedValue(0),
    countTiers: noCounts(),
    findSlots: noCounts(),
    findSlotStartTiming: jest.fn().mockResolvedValue(null),
    findHandEntryState: jest.fn().mockResolvedValue(null),
    markResultsChanged: jest.fn().mockResolvedValue(undefined),
    markFieldChanged: jest.fn().mockResolvedValue(undefined),
    markScheduleChanged: jest.fn().mockResolvedValue(undefined),
    findIdsFielding: jest.fn().mockResolvedValue([]),
    findIdsPlayingIn: jest.fn().mockResolvedValue([]),
    findNameShape: jest.fn().mockResolvedValue(null),
    writeFacts: one(),
    findEmptyTierNumbers: jest.fn().mockResolvedValue([]),
    findHeldDrafts: many(),
    countBySportLeagues: noCounts(),
    summarizeByProviders: noCounts(),
    findNotifiedEventsByProviderId: many(),
    findNotifiedEventsOfGames: many(),
    findIdsWithContestsAtCutoff: many(),
    lockForWrite: nothing(),
    findAutoReleaseCandidates: many(),
    recordAutoReleaseCheck: nothing(),
    findAutoReleaseCheck: jest.fn().mockResolvedValue(null),
    ...overrides,
  };
}

export function fakeSportEventParticipantRepo(
  overrides: Partial<SportEventParticipantRepository> = {},
): SportEventParticipantRepository {
  return {
    findById: one(),
    findPickedRows: many(),
    findHighestStartedRound: jest.fn().mockResolvedValue(null),
    findSportEventIdOf: one(),
    countByParticipant: jest.fn().mockResolvedValue(0),
    findOnField: one(),
    findFieldRowStatus: one(),
    findByIds: many(),
    findBySportEvent: many(),
    findPlayersBySportEvent: many(),
    findPlayersBySportEvents: many(),
    findPlayerFieldForEvent: many(),
    findBySportEvents: many(),
    hasField: jest.fn().mockResolvedValue(false),
    isSeated: jest.fn().mockResolvedValue(false),
    findSeatedTeams: jest.fn().mockResolvedValue(null),
    findFieldForEvent: many(),
    findFieldsForEvents: many(),
    findSlotField: many(),
    findScoringFields: many(),
    findScoringPlayers: many(),
    findRoundProgress: many(),
    findBracketTeams: many(),
    findFieldTeams: many(),
    findFieldRow: one(),
    countDistinctParticipants: jest.fn().mockResolvedValue(0),
    findPickSheetRows: many(),
    findCheapestOpenRows: many(),
    findDrawRows: many(),
    createMany: nothing(),
    updateMany: nothing(),
    delete: nothing(),
    deleteMany: nothing(),
    findRowLinks: many(),
    writePlayerRows: nothing(),
    findTeamRows: many(),
    findTeamRowsWithFeedIds: many(),
    findRowsOfParticipants: many(),
    writeFedField: jest.fn().mockResolvedValue(new Map()),
    ...overrides,
  };
}

export function fakeParticipantRepo(
  overrides: Partial<SportLeagueParticipantRepository> = {},
): SportLeagueParticipantRepository {
  return {
    findById: one(),
    findByIds: many(),
    findBySportLeague: many(),
    findForLeaguePage: many(),
    updateRankings: nothing(),
    countBySportLeagues: noCounts(),
    edit: echoUpdate(),
    writeFacts: nothing(),
    findIdsInLeague: jest.fn().mockResolvedValue(new Set()),
    findNamesInOrder: many(),
    lockForDelete: jest.fn().mockResolvedValue(true),
    delete: nothing(),
    lockForFacts: nothing(),
    refreshFedParticipants: nothing(),
    addFedParticipants: nothing(),
    ...overrides,
  };
}

export function fakeParticipantProviderMappingRepo(
  overrides: Partial<SportLeagueParticipantProviderMappingRepository> = {},
): SportLeagueParticipantProviderMappingRepository {
  return {
    // findByProvider is a single row per the port; findByParticipant is a collection.
    findByParticipant: many(),
    findShownIdsOfLeague: jest.fn().mockResolvedValue(new Map()),
    findShownIds: jest.fn().mockResolvedValue(new Map()),
    findByExternalIdsOnEvent: many(),
    findByExternalIdsInLeague: many(),
    findOfKindInLeague: jest.fn().mockResolvedValue(new Map()),
    findByProviderAndSportLeague: many(),
    hasMapping: jest.fn().mockResolvedValue(false),
    findTeamFeedIds: jest.fn().mockResolvedValue(new Map()),
    findEveryTeamFeedId: jest.fn().mockResolvedValue([]),
    bind: echoCreate('participant-provider-mapping'),
    findFedMappings: many(),
    findWithoutIdAtProviders: many(),
    findTeamsOfFeedIds: many(),
    addMissingProviderIds: jest.fn().mockResolvedValue(0),
    findFeedIdsInLeague: jest.fn().mockResolvedValue([]),
    findFeedIdOfEach: jest.fn().mockResolvedValue(new Map()),
    ...overrides,
  };
}

export function fakeContestRepo(overrides: Partial<ContestRepository> = {}): ContestRepository {
  const repo: Omit<ContestRepository, 'findRowById' | 'findStatusSourceById' | 'findWithCoverageById' | 'findWithDrawById' | 'findRowsByIds' | 'findWithDrawByIds'> & Partial<ContestRepository> = {
    // The deepest read: every shallower one answers from it, below.
    findWithSportById: one(),
    countActiveByLeagues: jest.fn().mockResolvedValue(new Map()),
    hasAnyInLeague: jest.fn().mockResolvedValue(false),
    findSquadsHoldingEntries: jest.fn().mockResolvedValue(new Map()),
    // Each contest asked about, with results newer on every read: a fake service computes every
    // board it reads, as the in-memory world's does (#3114).
    findLeaderboardInputVersions: jest.fn(async (contestIds: readonly string[]) => contestIds.map((contestId) => ({
      contestId, contestUpdatedAt: FAKE_LEADERBOARD_TIME, entryCount: 0, latestEntryUpdatedAt: null, latestEntrySlotUpdatedAt: null, latestTeamUpdatedAt: null, sportLeagueUpdatedAt: FAKE_LEADERBOARD_TIME,
      latestStandingUpdatedAt: new Date((leaderboardKeyReads += 1)), events: [],
    }))),
    findOpenWindowsByLeague: many(),
    findCurrentEnteredBySquad: many(),
    findCurrentByLeague: many(),
    findRunningShapesByLeague: many(),
    findOpenByLeague: many(),
    findSportLeagueIdsByYear: many(),
    findSportLeagueIdsOfEveryYear: jest.fn().mockResolvedValue(new Map()),
    findBySportEvent: many(),
    findCoveringEvent: many(),
    findLiveIdsOnEvent: many(),
    findSquaresOnGames: many(),
    countCancellationReach: jest.fn().mockResolvedValue({ pickContestCount: 0, pickCount: 0, squaresContestCount: 0 }),
    findDueOnSeasonSlot: many(),
    countDueOnSeasonSlot: jest.fn().mockResolvedValue(0),
    countCoveringSeasonSlot: jest.fn().mockResolvedValue({ contests: 0, leagues: 0 }),
    countOnEvent: jest.fn().mockResolvedValue({ contests: 0, leagues: 0 }),
    countFinishingWithSeasonSlot: jest.fn().mockResolvedValue({ settles: { contests: 0, leagues: 0 }, finishes: { contests: 0, leagues: 0 } }),
    findBySportEvents: many(),
    findDraftsLockingBy: many(),
    findLeagueDraftsLockingBy: many(),
    findLeagueContestsOnSportEvents: many(),
    findLeagueCompletedOneEventContests: many(),
    findSweepstakesDueForDraw: many(),
    findReminderCheckIdsDue: many(),
    findReminderCheckDue: one(),
    scheduleReminderCheck: nothing(),
    recheckRemindersOnEvent: nothing(),
    recheckRemindersOfOpenContests: nothing(),
    create: createdContest(echoCreate('contest')),
    replaceCoveredSlots: jest.fn().mockResolvedValue({ status: 'replaced' }),
    moveStatus: jest.fn().mockImplementation(async (ids: readonly string[]) => [...ids]),
    delete: nothing(),
    deleteAbandonedDraftsBatch: many(),
    findUnfinishedRankedContests: many(),
    findRankedWeeksPastRemoval: jest.fn().mockResolvedValue(new Set()),
    lockRankedContestsOfWeek: nothing(),
    ...overrides,
  };
  const each = <C>(read: (id: string) => Promise<C | null>) => jest.fn(async (ids: readonly string[]) => (await Promise.all(ids.map(read))).flatMap((contest) => (contest === null ? [] : [contest])));
  // Each shallower read answers what it reads of the contest `findWithSportById` gives, unless a test stubs it.
  const findRowById = repo.findRowById ?? jest.fn(async (id: string) => rowOf(await repo.findWithSportById(id)));
  const findWithDrawById = repo.findWithDrawById ?? jest.fn(async (id: string) => withDrawOf(await repo.findWithSportById(id)));
  return {
    findWithCoverageById: jest.fn(async (id: string) => withCoverageOf(await repo.findWithSportById(id))),
    findStatusSourceById: jest.fn(async (id: string) => statusSourceOf(await repo.findWithSportById(id))),
    findRowsByIds: each((id) => findRowById(id)),
    findWithDrawByIds: each((id) => findWithDrawById(id)),
    ...repo,
    findRowById,
    findWithDrawById,
  };
}

/** The contest as `findRowById` reads it: its own columns, nothing joined. */
export function rowOf(contest: ContestRow | null): ContestRow | null {
  if (contest === null) return null;
  const { id, leagueId, name, status, contestType, typeDefinition, openedAt, endsAt, sportLeagueSeasonId, championshipYear, createdAt, updatedAt } = contest;
  return { id, leagueId, name, status, contestType, typeDefinition, openedAt, endsAt, sportLeagueSeasonId, championshipYear, createdAt, updatedAt };
}

/** The contest as `findWithCoverageById` reads it: its own row and its covered slots. */
export function withCoverageOf(contest: ContestWithCoverage | null): ContestWithCoverage | null {
  const row = rowOf(contest);
  if (contest === null || row === null) return null;
  const { sportEventIds, coveredSlotDefinitionIds, coveredSeasonSlotIds, coveredSlots } = contest;
  return { ...row, sportEventIds, coveredSlotDefinitionIds, coveredSeasonSlotIds, coveredSlots };
}

/** The contest as `findWithDrawById` reads it: with its coverage, league status, draw and squares Game. */
export function withDrawOf(contest: ContestWithDraw | null): ContestWithDraw | null {
  const covered = withCoverageOf(contest);
  if (contest === null || covered === null) return null;
  const { leagueStatus, drawnAt, squaresGame } = contest;
  return { ...covered, leagueStatus, drawnAt, squaresGame };
}

/** The contest as `findStatusSourceById` reads it: its type, draw and squares Game, and its covered slots' times. */
export function statusSourceOf(contest: ContestWithDraw | null): ContestStatusSource | null {
  if (contest === null) return null;
  const { typeDefinition, drawnAt, squaresGame } = contest;
  const coveredSlots = contest.coveredSlots.map(({ seasonSlotId, sportEventId, status: slotStatus, startsAt, locksAt, playOrder }) => ({ seasonSlotId, sportEventId, status: slotStatus, startsAt, locksAt, playOrder }));
  return { typeDefinition, drawnAt, squaresGame, coveredSlots };
}

/** The contest as `findCurrentByLeague` reads it for the league's list: what a row shows, and its slots' own facts. */
export function listedOf(contest: ContestWithSport): ListedContest {
  const { contestType, leagueId, championshipYear, typeDefinition, sport, sportUrlSegment, seasonName, sportLeagueName, coverageMode } = contest;
  return {
    ...openWindowOf(contest), contestType, leagueId, championshipYear, typeDefinition, sport, sportUrlSegment, seasonName, sportLeagueName, coverageMode,
    coveredSlots: contest.coveredSlots.map(({ seasonSlotId, sportEventId, status: slotStatus, startsAt, locksAt, slotKind, weekNumber, playOrder }) => ({ seasonSlotId, sportEventId, status: slotStatus, startsAt, locksAt, slotKind, weekNumber, playOrder })),
  };
}

/** The contest as `findOpenWindowsByLeague` reads it: its name, and what decides whether it takes entries now. */
export function openWindowOf(contest: ContestWithDraw): OpenContestWindow {
  const { id, name, status, typeDefinition, leagueStatus, drawnAt, squaresGame, sportEventIds, coveredSlots } = contest;
  return {
    id, name, status, typeDefinition, leagueStatus, drawnAt, squaresGame, sportEventIds,
    coveredSlots: coveredSlots.map(({ seasonSlotId, sportEventId, status: slotStatus, locksAt }) => ({ seasonSlotId, sportEventId, status: slotStatus, locksAt })),
  };
}

/** The entries as `EntriesWithSquads` answers them, each with its team's name. */
export function fakeEntriesWithSquads(overrides: Partial<EntryWithSquadReads> = {}): EntryWithSquadReads {
  return {
    findByIdWithSquad: one(),
    findOnRosterBoard: many(),
    findOnRosterBoards: many(),
    findSubmittedWithSquad: many(),
    findSubmittedForSlot: many(),
    findSubmittedByContestsWithSquad: many(),
    findNamesByContestWithSquad: many(),
    findSummariesListedTo: many(),
    findSummariesOfAll: many(),
    findSummariesOnGrid: many(),
    ...overrides,
  };
}

export function fakeContestEntryRepo(
  overrides: Partial<ContestEntryRepository> = {},
): ContestEntryRepository {
  return {
    findById: one(),
    findByContest: many(),
    findToDeal: many(),
    findToRemind: many(),
    findOnRosterBoards: many(),
    findSubmitted: many(),
    findSubmittedOfSlot: many(),
    findSubmittedOfContests: many(),
    findNamesByContest: many(),
    findNameInContest: one(),
    findListedTo: many(),
    findListedOnGrid: many(),
    findEntrants: many(),
    findEntrantsOfSlot: many(),
    findWithTiebreakerGuessOnSlot: many(),
    isEntryOfSquad: jest.fn().mockResolvedValue(false),
    holdsABox: jest.fn().mockResolvedValue(false),
    findIdsByContestAndSquad: many(),
    findBySquadAndContests: many(),
    countAllOfContest: jest.fn().mockResolvedValue(0),
    countNeverSubmitted: jest.fn().mockResolvedValue(0),
    countByContests: jest.fn().mockResolvedValue(new Map()),
    lockLeagueAndEnteredTeams: jest.fn().mockResolvedValue(true),
    create: createdEntry(echoCreate('contest-entry')),
    edit: echoUpdate(),
    delete: jest.fn().mockResolvedValue({ status: 'deleted' }),
    ...overrides,
  };
}

/**
 * Wraps an echoing create in the entry port's result, as an entry written to an undrawn contest.
 * The echo carries no event rows: the adapter derives them from the contest, which this fake
 * cannot see; a test that reads them passes its own `create`.
 */
/** Wraps an echoed contest in the created result `create` answers with when the season has room. */
function createdContest(create: (input: ContestCreate) => Promise<ContestRow>): ContestRepository['create'] {
  return jest.fn(async (input: ContestCreate) => ({ status: 'created' as const, contest: await create(input) }));
}

function createdEntry(create: (input: ContestEntryCreate) => Promise<Omit<ContestEntry, 'events'>>): ContestEntryRepository['create'] {
  return jest.fn(async (input: ContestEntryCreate) => ({ status: 'created' as const, entry: { events: [], ...(await create(input)) } }));
}

type RosterPickFake = RosterPickReads & Pick<ContestEntryPickRepository, 'countByEntriesInEvent'>;

/** Picks as `RosterPicks` answers them, and their counts. Read-only: a pick is only ever inserted through ContestEntryPickService. */
export function fakeRosterPicks(
  overrides: Partial<RosterPickFake> = {},
): RosterPickFake {
  const repo: RosterPickReads & Partial<RosterPickFake> = {
    findByEntriesAndEvents: many(),
    findByEntriesWithParticipant: many(),
    findByEntriesInEvent: many(),
    // A room's picks are one event's, whoever reads the rows they name.
    findInRoom: (entryIds, sportEventId, pool) => repo.findByEntriesInEvent(entryIds, sportEventId, pool),
    ...overrides,
  };
  // One event's counts, by default those of the picks the fake's own pick read answers there,
  // read without counting as a call to it, so a test's pick read and its counts never disagree.
  const countByEntriesInEvent = jest.fn(async (entryIds: readonly string[], sportEventId: string, pool: Parameters<ContestEntryPickRepository['countByEntriesInEvent']>[2]) => {
    const read = repo.findByEntriesInEvent;
    const answer: RosterPickReads['findByEntriesInEvent'] | undefined = jest.isMockFunction(read) ? read.getMockImplementation() : read;
    const counts = new Map<string, number>();
    for (const pick of (await answer?.(entryIds, sportEventId, pool)) ?? []) {
      if (entryIds.includes(pick.entryId)) counts.set(pick.entryId, (counts.get(pick.entryId) ?? 0) + 1);
    }
    return counts;
  });
  return { countByEntriesInEvent, ...repo };
}

export function fakeContestEntryStandingRepo(
  overrides: Partial<ContestEntryStandingRepository> = {},
): ContestEntryStandingRepository {
  return {
    findByContest: many(),
    findWinnersByContests: many(),
    findSettledChampions: many(),
    findOfEntry: one(),
    findPlacesOfEntries: many(),
    findSettledChampionOfEntry: one(),
    findSettledSurvivorSeasonOfEntry: one(),
    findSettledSurvivorStandings: many(),
    countFinishedPlacesOfSquad: jest.fn().mockResolvedValue(0),
    upsertMany: nothing(),
    ...overrides,
  };
}

export function fakeContestEntrySlotStandingRepo(
  overrides: Partial<ContestEntrySlotStandingRepository> = {},
): ContestEntrySlotStandingRepository {
  return {
    findByContest: many(),
    findByContests: many(),
    sumByEntryOfContest: many(),
    findOfContestInSlots: many(),
    findSlotsSettled: jest.fn().mockResolvedValue(new Set<string>()),
    findSettledGameSlots: many(),
    findSettledSurvivorWeeks: many(),
    findSettledSurvivorOutcomeOfEntry: one(),
    findOfEntryInSlot: one(),
    findSettledPicksOfEntry: many(),
    findSettledSeasonTeamPicksOfEntry: many(),
    upsertMany: nothing(),
    saveSettledSlots: nothing(),
    findSlotRevisions: many(),
    saveSettledRevisions: nothing(),
    ...overrides,
  };
}

export function fakeContestConfigurationRepo(
  overrides: Partial<ContestConfigurationRepository> = {},
): ContestConfigurationRepository {
  const findForEditByContest: ContestConfigurationRepository['findForEditByContest'] = overrides.findForEditByContest ?? one();
  return {
    // Each part is that of the configuration `findForEditByContest` answers, unless a test stubs the part's own read.
    ...configurationPartsOf((contestId) => findForEditByContest(contestId)),
    editSettings: echoUpdate(),
    ...overrides,
    findForEditByContest,
  };
}

/**
 * The reads of a configuration's parts (#3987), each answering its part of the whole configuration
 * `whole` gives and nothing beside it, so a caller given a part it did not ask for fails its test.
 */
export function configurationPartsOf(
  whole: (contestId: string) => Promise<ContestConfiguration | null>,
): Omit<ContestConfigurationRepository, 'findForEditByContest' | 'editSettings'> {
  const eachOf = async (contestIds: readonly string[]) => (await Promise.all([...new Set(contestIds)].map(async (contestId) => ({ contestId, configuration: await whole(contestId) }))))
    .flatMap(({ contestId, configuration }) => (configuration === null ? [] : [{ ...configuration, contestId }]));
  /** One part of the whole, read for one contest and for several by contest id. */
  const partOf = <Part>(part: (configuration: ContestConfiguration) => Part) => ({
    one: async (contestId: string): Promise<Part | null> => {
      const configuration = await whole(contestId);
      return configuration === null ? null : part(configuration);
    },
    several: async (contestIds: readonly string[]): Promise<Map<string, Part>> => new Map((await eachOf(contestIds)).map((configuration) => [configuration.contestId, part(configuration)])),
  });
  const scoringSetup = partOf(({ rules, scoring, tiebreaker }) => ({ rules, scoring, tiebreaker }));
  const rosterScoring = partOf(({ rules, coverageMode, scoring, tiebreaker }) => ({ rules, coverageMode, scoring, tiebreaker }));
  const bracketScoring = partOf(({ scoring, tiebreaker }) => ({ scoring, tiebreaker }));
  return {
    findRulesByContest: async (contestId) => (await whole(contestId))?.rules ?? null,
    findRulesByContests: async (contestIds) => new Map((await eachOf(contestIds)).map(({ contestId, rules }) => [contestId, rules])),
    findPickSetupByContest: async (contestId) => {
      const configuration = await whole(contestId);
      return configuration === null ? null : { rules: configuration.rules, coverageMode: configuration.coverageMode, tiebreaker: configuration.tiebreaker };
    },
    findGamePickRulesByContest: partOf(({ rules, tiebreaker }) => ({ rules, tiebreaker })).one,
    findRosterRulesByContest: partOf(({ rules, coverageMode }) => ({ rules, coverageMode })).one,
    findScoringSetupByContest: scoringSetup.one,
    findScoringSetupByContests: scoringSetup.several,
    findRosterScoringByContest: rosterScoring.one,
    findRosterScoringByContests: rosterScoring.several,
    findBracketScoringByContest: bracketScoring.one,
    findBracketScoringByContests: bracketScoring.several,
    findScoringDefinitionByContest: async (contestId) => (await whole(contestId))?.scoring.scoringDefinition ?? null,
    findTiebreakerByContest: async (contestId) => (await whole(contestId))?.tiebreaker ?? null,
    findTiebreakersByContests: async (contestIds) => new Map((await eachOf(contestIds)).flatMap(({ contestId, tiebreaker }) => (tiebreaker === null ? [] : [[contestId, tiebreaker] as const]))),
    findEntryLimitByContest: async (contestId) => {
      const configuration = await whole(contestId);
      return configuration === null ? null : { maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null };
    },
    findSummarySettingsByContest: async (contestId) => {
      const configuration = await whole(contestId);
      return configuration === null ? null : { rules: configuration.rules, scoring: configuration.scoring, maxEntriesPerSquad: configuration.maxEntriesPerSquad ?? null };
    },
    findEntryLimitsByContests: async (contestIds) => new Map((await eachOf(contestIds)).map(({ contestId, maxEntriesPerSquad }) => [contestId, { maxEntriesPerSquad: maxEntriesPerSquad ?? null }])),
  };
}

export function fakeContestSetupRepo(
  overrides: Partial<ContestSetupRepository> = {},
): ContestSetupRepository {
  return {
    countSetupsOfSportLeague: jest.fn().mockResolvedValue(0),
    countSetups: jest.fn().mockResolvedValue({ contestSetupCount: 0, rosterSetupCount: 0 }),
    findSlotDefinitionIdsOfSetups: jest.fn().mockResolvedValue(new Set()),
    findSlotDefinitionIdsOfTieredSetups: jest.fn().mockResolvedValue([]),
    findPlayerPickLeagueIdsOf: jest.fn().mockResolvedValue(new Set()),
    findSetupById: one(),
    findSetupsByIds: many(),
    findContestTypesOfSetups: async () => new Map(),
    hasSetupPickingPlayers: async () => false,
    findPlayerPickLeagueIds: async () => new Set(),
    findSetupsOfSportLeague: many(),
    findSetupCatalogEntries: many(),
    findActiveSetupsOfLeagues: many(),
    findDefaultSetupsListing: many(),
    findSetupChoicesCovering: many(),
    editSetup: echoUpdate(),
    setupHasContests: async () => false,
    ...overrides,
  };
}


export function fakeSquaresRepo(overrides: Partial<ContestSquaresRepository> = {}): ContestSquaresRepository {
  return {
    findSquares: many(),
    countSquares: async () => 0,
    findSquareAt: one(),
    claim: jest.fn().mockResolvedValue('claimed'),
    clear: jest.fn().mockResolvedValue('cleared'),
    findDraw: one(),
    recordDraw: jest.fn().mockResolvedValue([]),
    findDueForAutoDraw: many(),
    findWinners: many(),
    replaceWinners: nothing(),
    ...overrides,
  };
}
