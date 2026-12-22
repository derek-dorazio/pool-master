/**
 * An in-memory league world: users, leagues, league and squad memberships, squads, and both
 * invitation kinds, behind the same ports the Prisma adapters implement.
 *
 * For service tests that assert what a use case leaves stored (who is a member, which squad is
 * active, which invitation was accepted) rather than which repository calls it made. Each read
 * mirrors its adapter's filter, because a fake that is more forgiving than the database hides
 * exactly the defects these tests are for:
 *
 *   - `memberships.findByLeague` / `findByUser` / `countActiveByLeagues` → ACTIVE rows only;
 *     `findByLeague` earliest joiner first
 *   - `memberships.findByLeagueAndUser` → any status (unique on league + user)
 *   - `leagues.findByUser` → leagues where the user holds an ACTIVE membership
 *   - `squads.findByLeague` → active squads unless `includeInactive`
 *   - `squadMemberships.findBySquad(s)` → ACTIVE rows
 *   - `users.findActiveByLeague` → users with an ACTIVE membership, as the port documents
 *   - `leagueInvitations.findByEmail` / `ownerInvitations.findPendingByLeagueAndEmail` → PENDING
 *
 * `transaction` stands in for `PrismaMembershipTransaction`, and `joins` for
 * `PrismaLeagueJoinTransaction`: it hands the work views of these
 * repositories and, if the work throws, restores every table to what it held when the work
 * began. A test makes a later write throw and asserts that the earlier ones did not stick.
 * While a transaction is open, a write through the world's own repositories rather than the
 * views throws, because against Postgres that write would commit even when the work rolls back.
 *
 * The Prisma adapters behind these ports are tested against Postgres in the integration suite.
 */

import { unexercised } from './unexercised';
import type {
  LeagueInvitationRepository,
  LeagueMembershipRepository,
  LeagueRepository,
  EmailMessageRepository,
  InvitationEmailTransaction,
  LeagueJoinTransaction,
  MembershipTransaction,
  SquadMembershipRepository,
  SquadOwnerInvitationRepository,
  SquadDetails,
  SquadRepository,
  UserRepository,
} from '@poolmaster/shared/db';
import type {
  DomainEntity,
  League,
  LeagueInvitation,
  LeagueMembership,
  Squad,
  SquadMembership,
  SquadOwnerInvitation,
  User,
} from '@poolmaster/shared/domain';
import { type BackgroundJobRequest, LEAGUE_INITIAL_STATUS, LeagueStatus, isActiveLeague, LEAGUE_INVITATION_INITIAL_STATUS, LEAGUE_MEMBERSHIP_INITIAL_STATUS, SQUAD_INITIAL_STATUS, SQUAD_MEMBERSHIP_INITIAL_STATUS, USER_INITIAL_STATUS, isActiveSquad } from '@poolmaster/shared/domain';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from './points-profiles';
import {
  EventEmailDelivery,
  LeagueFeatureSwitch,
  LeaguePlan,
  LeaguePlanChangeReason,
  planOnGiftExtended,
  InvitationStatus,
  LeagueIconKey,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
  SquadStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
} from '@poolmaster/shared/domain';
import { expectDefined } from './expect-defined';
import { takenKeyError } from './unique-key-taken';
import { UniqueKey } from '../../packages/core-api/src/core/unique-key-taken';

type NewRow<T extends DomainEntity> = Omit<T, 'id' | 'createdAt' | 'updatedAt'>;

class Table<T extends DomainEntity> {
  readonly rows = new Map<string, T>();
  private sequence = 0;

  constructor(private readonly prefix: string) {}

  /** Stores the row under `id` when the caller chose one, as an adapter writing a given id does. */
  insert(row: NewRow<T>, id?: string): T {
    this.sequence += 1;
    const now = new Date();
    const stored = { ...row, id: id ?? `${this.prefix}-${this.sequence}`, createdAt: now, updatedAt: now } as T;
    this.rows.set(stored.id, stored);
    return { ...stored };
  }

  patch(id: string, updates: Partial<T>): T {
    const current = this.rows.get(id);
    if (!current) {
      throw new Error(`${this.prefix} ${id} does not exist`);
    }
    const defined = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined),
    ) as Partial<T>;
    const next = { ...current, ...defined, id, updatedAt: new Date() };
    this.rows.set(id, next);
    return { ...next };
  }

  get(id: string): T | null {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }

  where(predicate: (row: T) => boolean): T[] {
    return [...this.rows.values()].filter(predicate).map((row) => ({ ...row }));
  }

  remove(id: string): void {
    this.rows.delete(id);
  }

  /** Rows are replaced on write, never mutated, so a copy of the map is a full snapshot. */
  snapshot(): () => void {
    const saved = new Map(this.rows);
    return () => {
      this.rows.clear();
      for (const [id, row] of saved) this.rows.set(id, row);
    };
  }
}

export interface InMemoryLeagueWorld {
  users: UserRepository;
  leagues: LeagueRepository;
  memberships: LeagueMembershipRepository;
  squads: SquadRepository;
  squadMemberships: SquadMembershipRepository;
  leagueInvitations: LeagueInvitationRepository;
  ownerInvitations: SquadOwnerInvitationRepository;
  /** One all-or-nothing unit over the tables above: a throw inside `run` rolls every table back. */
  transaction: MembershipTransaction;
  /** The jobs each committed `transaction` or `joins` run wrote, in order (#3446). */
  queuedJobs: readonly BackgroundJobRequest[];
  /** `PrismaLeagueJoinTransaction` over the tables above: a throw inside `run` rolls every table back. */
  joins: LeagueJoinTransaction;
  /**
   * `PrismaInvitationEmailTransaction` over these invitations and `emails`: a throw inside `run`
   * rolls the invitations back. The outbox is not rolled back, so a test fails its write.
   */
  invitationEmails(emails: Pick<EmailMessageRepository, 'recordMany'>): InvitationEmailTransaction;
  /** Every plan change logged, by `leagues.changePlan` or the move to Free, oldest first. */
  planChanges: Array<{ leagueId: string; fromPlan: LeaguePlan; toPlan: LeaguePlan; changeReason: LeaguePlanChangeReason; changedById: string | null }>;
  /** Every renewal date move the extend methods logged, oldest first. */
  planRenewalChanges: Array<{ leagueId: string; fromRenewsAt: Date; toRenewsAt: Date; changedById: string }>;
  tables: {
    users: Table<User>;
    leagues: Table<League>;
    memberships: Table<LeagueMembership>;
    squads: Table<Squad>;
    squadMemberships: Table<SquadMembership>;
    leagueInvitations: Table<LeagueInvitation>;
    ownerInvitations: Table<SquadOwnerInvitation>;
  };
  /** Seeds a user with a first and last name, so default-squad provisioning can name a team. */
  addUser(overrides?: Partial<NewRow<User>>): User;
  addLeague(overrides?: Partial<NewRow<League>>): League;
  /** Seeds an ACTIVE league membership, and an active squad the user owns alone unless `squadId` is given. */
  addMember(input: {
    league: League;
    user: User;
    role?: LeagueRole;
    squadId?: string;
  }): { membership: LeagueMembership; squad: Squad };
  membershipOf(leagueId: string, userId: string): LeagueMembership | null;
  squadMembershipOf(leagueId: string, userId: string): SquadMembership | null;
}

/** A new league's renewal date, as the database default sets it. */
function sixMonthsFromNow(): Date {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() + 6);
  return date;
}

export function inMemoryLeagueWorld(): InMemoryLeagueWorld {
  const users = new Table<User>('user');
  const leagues = new Table<League>('league');
  /** Every plan change, in the order made, as league_plan_changes keeps them. */
  const planChanges: InMemoryLeagueWorld['planChanges'] = [];
  const planRenewalChanges: InMemoryLeagueWorld['planRenewalChanges'] = [];
  const memberships = new Table<LeagueMembership>('membership');
  const squads = new Table<Squad>('squad');
  const squadMemberships = new Table<SquadMembership>('squad-membership');
  const leagueInvitations = new Table<LeagueInvitation>('league-invitation');
  const ownerInvitations = new Table<SquadOwnerInvitation>('owner-invitation');

  const isActiveMembership = (row: LeagueMembership) => row.status === LeagueMembershipStatus.ACTIVE;
  const isActiveSquadMembership = (row: SquadMembership) => row.status === SquadMembershipStatus.ACTIVE;
  const one = <T>(rows: T[]): T | null => rows[0] ?? null;
  /** As the adapters order people: last name, then first. */
  const byName = (left: User, right: User) => left.lastName.localeCompare(right.lastName) || left.firstName.localeCompare(right.firstName);
  const newestFirst = (left: DomainEntity, right: DomainEntity) => right.createdAt.getTime() - left.createdAt.getTime();

  const userRepo: UserRepository = {
    findById: async (id) => users.get(id),
    findByIds: unexercised('UserRepository.findByIds'),
    findByEmail: async (email) => one(users.where((row) => row.email === email)),
    findActiveRootAdmins: unexercised('UserRepository.findActiveRootAdmins'),
    holdActor: unexercised('UserRepository.holdActor'),
    findActiveByLeague: async (leagueId) => {
      const userIds = new Set(memberships.where((row) => row.leagueId === leagueId && isActiveMembership(row)).map((row) => row.userId));
      return users.where((row) => userIds.has(row.id)).sort(byName);
    },
    findActiveByLeagues: async (leagueIds, roles) => {
      const userIds = new Set(memberships
        .where((row) => leagueIds.includes(row.leagueId) && isActiveMembership(row) && (roles === undefined || roles.includes(row.role)))
        .map((row) => row.userId));
      return users.where((row) => userIds.has(row.id)).sort(byName);
    },
    findByIdentifier: unexercised('UserRepository.findByIdentifier'),
    findHolderOtherThan: unexercised('UserRepository.findHolderOtherThan'),
    create: async (row) => users.insert({ ...row, status: USER_INITIAL_STATUS }),
    // Account edits are outside the league world; no league use case writes a user.
    editProfile: async () => {
      throw new Error('in-memory league world does not model profile edits');
    },
    setPreferences: async () => {
      throw new Error('in-memory league world does not model preference edits');
    },
    setRootAdmin: async () => {
      throw new Error('in-memory league world does not model root admin changes');
    },
    moveStatus: async () => {
      throw new Error('in-memory league world does not model user status moves');
    },
    recordSignIn: async () => {
      throw new Error('in-memory league world does not model sign-ins');
    },
    restoreEmail: unexercised('UserRepository.restoreEmail'),
    lockForSessionChange: unexercised('UserRepository.lockForSessionChange'),
    lockActiveRootAdmins: unexercised('UserRepository.lockActiveRootAdmins'),
    holdForDelete: unexercised('UserRepository.holdForDelete'),
    deleteUserCascade: unexercised('UserRepository.deleteUserCascade'),
  };

  const leagueRepo: LeagueRepository = {
    findById: async (id) => leagues.get(id),
    findByIds: unexercised('LeagueRepository.findByIds'),
    deleteLeagueCascade: unexercised('LeagueRepository.deleteLeagueCascade'),
    findByCode: async (code) => one(leagues.where((row) => row.leagueCode === code)),
    findActive: unexercised('LeagueRepository.findActive'),
    findByUser: async (userId) => {
      const leagueIds = new Set(
        memberships.where((row) => row.userId === userId && isActiveMembership(row)).map((row) => row.leagueId),
      );
      return leagues.where((row) => leagueIds.has(row.id)).sort(newestFirst);
    },
    // The points profile starts Standard and the championship counts all contests, the Hall of Lame shown, the plan PREMIUM renewing in six
    // months and no sport league muted, as the database defaults have them.
    create: async (row) => leagues.insert({
      status: LEAGUE_INITIAL_STATUS,
      platformPointsProfileId: STANDARD_PROFILE.id,
      platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
      hallOfLameVisible: true,
      plan: LeaguePlan.PREMIUM,
      planRenewsAt: sixMonthsFromNow(),
        eventEmailDelivery: EventEmailDelivery.PER_EVENT,
        championshipSwitch: LeagueFeatureSwitch.ON,
        cupsSwitch: LeagueFeatureSwitch.ON,
      ...row,
    }),
    replaceDetails: async (id, details) => leagues.patch(id, details),
    // A move only from the status it starts from, as the adapter's guarded write does.
    inactivate: async (id) => leagues.get(id)?.status === LeagueStatus.ACTIVE ? leagues.patch(id, { status: LeagueStatus.INACTIVE }) : null,
    activate: async (id) => leagues.get(id)?.status === LeagueStatus.INACTIVE ? leagues.patch(id, { status: LeagueStatus.ACTIVE }) : null,
    changePlan: async (leagueId, change) => {
      if (leagues.get(leagueId)?.plan !== change.fromPlan) {
        return null;
      }
      planChanges.push({ leagueId, ...change, changeReason: LeaguePlanChangeReason.CHOSEN });
      return leagues.patch(leagueId, { plan: change.toPlan });
    },
    extendPlanRenewal: async (leagueId, change) => {
      const league = leagues.get(leagueId);
      if (!league) {
        return null;
      }
      const restored = planOnGiftExtended(league.plan, change.giftPlan);
      const datesLater = change.renewsAt > league.planRenewsAt;
      if (!datesLater && restored === null) {
        return league;
      }
      if (datesLater) {
        planRenewalChanges.push({ leagueId, fromRenewsAt: league.planRenewsAt, toRenewsAt: change.renewsAt, changedById: change.changedById });
      }
      if (restored !== null) {
        planChanges.push({ leagueId, fromPlan: league.plan, toPlan: restored, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: change.changedById });
      }
      return leagues.patch(leagueId, { ...(datesLater ? { planRenewsAt: change.renewsAt } : {}), ...(restored === null ? {} : { plan: restored }) });
    },
    extendRunningPlanRenewals: async (change) => {
      const running = leagues.where((row) => row.plan === change.giftPlan && row.planRenewsAt > change.now && row.planRenewsAt < change.renewsAt);
      for (const league of running) {
        planRenewalChanges.push({ leagueId: league.id, fromRenewsAt: league.planRenewsAt, toRenewsAt: change.renewsAt, changedById: change.changedById });
        leagues.patch(league.id, { planRenewsAt: change.renewsAt });
      }
      return running.length;
    },
    findPlansEndingBetween: async (after, through, leagueIds) => leagues
      .where((row) => (leagueIds === undefined || leagueIds.includes(row.id)) && isActiveLeague(row) && row.plan !== LeaguePlan.FREE && row.planRenewsAt > after && row.planRenewsAt <= through)
      .sort((left, right) => left.planRenewsAt.getTime() - right.planRenewsAt.getTime() || left.id.localeCompare(right.id)),
    hasEndedPlans: async (now) => leagues.where((row) => row.plan !== LeaguePlan.FREE && row.planRenewsAt <= now).length > 0,
    moveEndedPlansToFree: async (now) => leagues
      .where((row) => row.plan !== LeaguePlan.FREE && row.planRenewsAt <= now)
      .map((league) => {
        planChanges.push({ leagueId: league.id, fromPlan: league.plan, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null });
        leagues.patch(league.id, { plan: LeaguePlan.FREE });
        return { leagueId: league.id, fromPlan: league.plan };
      }),
  };

  const membershipRepo: LeagueMembershipRepository = {
    // One test at a time here: there is no other writer to wait for.
    lockLeague: async () => undefined,
    findByLeague: async (leagueId) =>
      memberships.where((row) => row.leagueId === leagueId && isActiveMembership(row))
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime()),
    findByLeagues: async (leagueIds, roles) =>
      memberships.where((row) => leagueIds.includes(row.leagueId) && isActiveMembership(row) && (roles === undefined || roles.includes(row.role)))
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime()),
    findByUser: async (userId) =>
      memberships.where((row) => row.userId === userId && isActiveMembership(row))
        .sort((a, b) => b.joinedAt.getTime() - a.joinedAt.getTime()),
    countActiveByLeagues: async (leagueIds) => {
      const counts = new Map<string, number>();
      for (const row of memberships.where((item) => leagueIds.includes(item.leagueId) && isActiveMembership(item))) {
        counts.set(row.leagueId, (counts.get(row.leagueId) ?? 0) + 1);
      }
      return counts;
    },
    findByLeagueAndUser: async (leagueId, userId) =>
      one(memberships.where((row) => row.leagueId === leagueId && row.userId === userId)),
    findActiveJoinedSince: async (since) => memberships
      .where((row) => isActiveMembership(row) && row.joinedAt >= since)
      .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime() || left.id.localeCompare(right.id)),
    create: async (row) => {
      if (memberships.where((item) => item.leagueId === row.leagueId && item.userId === row.userId).length) {
        throw new Error(`Unique constraint: membership for ${row.userId} in ${row.leagueId} exists`);
      }
      return memberships.insert({ ...row, status: LEAGUE_MEMBERSHIP_INITIAL_STATUS });
    },
    changeRole: async ({ id }, role) => memberships.get(id)?.status === LeagueMembershipStatus.ACTIVE
      ? memberships.patch(id, { role })
      : null,
    rejoinAsMember: async ({ id }, joinedAt) => memberships.get(id)?.status === LeagueMembershipStatus.INACTIVE
      ? memberships.patch(id, { role: LeagueRole.MEMBER, status: LeagueMembershipStatus.ACTIVE, joinedAt })
      : null,
    inactivate: async ({ id }) => memberships.get(id)?.status === LeagueMembershipStatus.ACTIVE
      ? memberships.patch(id, { status: LeagueMembershipStatus.INACTIVE })
      : null,
  };

  const squadDetails = (squad: Squad): SquadDetails => ({
    ...squad,
    members: squadMemberships.where((row) => row.squadId === squad.id)
      .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime())
      .flatMap((membership) => {
        const user = users.get(membership.userId);
        const seat = memberships
          .where((row) => row.leagueId === squad.leagueId && row.userId === membership.userId).at(0);
        return user ? [{ membership, user, leagueRole: seat?.role ?? null, leagueMembershipStatus: seat?.status ?? null }] : [];
      }),
  });

  // The adapter's citext name column: a name in another case is the same name (#3183).
  const squadNameTaken = (leagueId: string, name: string, exceptId: string | null) =>
    squads.where((row) => row.leagueId === leagueId && row.name.toLowerCase() === name.toLowerCase() && row.id !== exceptId).length > 0;
  const squadRepo: SquadRepository = {
    findById: async (id) => squads.get(id),
    findByLeague: async (leagueId, includeInactive = false) =>
      squads.where((row) => row.leagueId === leagueId && (includeInactive || isActiveSquad(row))),
    findDetailsById: async (id) => {
      const squad = squads.get(id);
      return squad ? squadDetails(squad) : null;
    },
    findDetailsByLeague: async (leagueId) => squads.where((row) => row.leagueId === leagueId).map(squadDetails),
    countActiveByLeague: unexercised('SquadRepository.countActiveByLeague'),
    // The adapter's @@unique([leagueId, name]), inactive teams included: a taken name is a taken key.
    create: async (row) => {
      if (squadNameTaken(row.leagueId, row.name, null)) throw await takenKeyError(UniqueKey.SQUAD_NAME);
      return squads.insert({ ...row, status: SQUAD_INITIAL_STATUS });
    },
    editDetails: async (id, details) => {
      const leagueId = squads.get(id)?.leagueId;
      if (details.name !== undefined && leagueId !== undefined && squadNameTaken(leagueId, details.name, id)) throw await takenKeyError(UniqueKey.SQUAD_NAME);
      return squads.patch(id, details);
    },
    // The adapter's guarded moves; the world runs one request at a time, so it needs no lock.
    activate: async (id) => {
      if (squads.get(id)?.status !== SquadStatus.INACTIVE) return false;
      squads.patch(id, { status: SquadStatus.ACTIVE });
      return true;
    },
    inactivateIfOwnerless: async (id) => {
      if (squads.get(id)?.status !== SquadStatus.ACTIVE) return false;
      if (squadMemberships.where((row) => row.squadId === id && isActiveSquadMembership(row)).length > 0) return false;
      squads.patch(id, { status: SquadStatus.INACTIVE });
      return true;
    },
    // The world holds no contests, so there is no contest row to lock.
    lockEnteredContests: async () => undefined,
    deleteSquadCascade: unexercised('SquadRepository.deleteSquadCascade'),
  };

  const squadMembershipRepo: SquadMembershipRepository = {
    findBySquad: async (squadId) =>
      squadMemberships.where((row) => row.squadId === squadId && isActiveSquadMembership(row))
        .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime()),
    findBySquads: unexercised('SquadMembershipRepository.findBySquads'),
    findBySquadAndUser: async (squadId, userId) =>
      one(squadMemberships.where((row) => row.squadId === squadId && row.userId === userId)),
    findByLeagueAndUser: async (leagueId, userId) =>
      one(squadMemberships.where((row) => row.leagueId === leagueId && row.userId === userId)),
    findByLeagueAndUserWithSquadName: async (leagueId, userId) => {
      const membership = one(squadMemberships.where((row) => row.leagueId === leagueId && row.userId === userId));
      const squad = membership ? squads.get(membership.squadId) : null;
      return membership && squad ? { ...membership, squadName: squad.name } : null;
    },
    findByLeagueUsersWithSquadName: async (people) =>
      squadMemberships.where((row) => people.some(({ leagueId, userId }) => row.leagueId === leagueId && row.userId === userId))
        .flatMap((row) => {
          const squad = squads.get(row.squadId);
          return squad ? [{ ...row, squadName: squad.name }] : [];
        }),
    create: async (row) => {
      if (squadMemberships.where((item) => item.leagueId === row.leagueId && item.userId === row.userId).length) {
        throw new Error(`Unique constraint: squad membership for ${row.userId} in ${row.leagueId} exists`);
      }
      const squadStatus = expectDefined(squads.get(row.squadId)).status;
      return { seat: squadMemberships.insert({ ...row, status: SQUAD_MEMBERSHIP_INITIAL_STATUS }), squadStatus };
    },
    // The adapter's guarded seat moves: each answers the status of the team the seat ends up on.
    reactivate: async (seat, joinedAt) => ({
      seat: squadMemberships.get(seat.id)?.status === SquadMembershipStatus.INACTIVE && squadMemberships.get(seat.id)?.squadId === seat.squadId
        ? squadMemberships.patch(seat.id, { status: SquadMembershipStatus.ACTIVE, joinedAt })
        : null,
      squadStatus: squads.get(seat.squadId)?.status ?? null,
    }),
    reseat: async (seat, squadId, joinedAt) => ({
      seat: squadMemberships.get(seat.id)?.status === SquadMembershipStatus.INACTIVE
        ? squadMemberships.patch(seat.id, { squadId, status: SquadMembershipStatus.ACTIVE, joinedAt })
        : null,
      squadStatus: squads.get(squadId)?.status ?? null,
    }),
    inactivate: async (seat) => ({
      seat: squadMemberships.get(seat.id)?.status === SquadMembershipStatus.ACTIVE && squadMemberships.get(seat.id)?.squadId === seat.squadId
        ? squadMemberships.patch(seat.id, { status: SquadMembershipStatus.INACTIVE })
        : null,
      squadStatus: squads.get(seat.squadId)?.status ?? null,
    }),
  };

  const leagueInvitationRepo: LeagueInvitationRepository = {
    findById: async (id) => leagueInvitations.get(id),
    findOutstandingByLeague: unexercised('LeagueInvitationRepository.findOutstandingByLeague'),
    findByCode: async (code) => one(leagueInvitations.where((row) => row.inviteCode === code)),
    findPendingByEmails: async (leagueId, emails) => leagueInvitations.where((row) =>
      row.leagueId === leagueId && row.email !== undefined && emails.includes(row.email) && row.status === InvitationStatus.PENDING),
    create: async (row) => leagueInvitations.insert({ ...row, status: LEAGUE_INVITATION_INITIAL_STATUS }),
    createMany: async (rows) => rows.map(({ id, ...row }) => leagueInvitations.insert({ ...row, status: LEAGUE_INVITATION_INITIAL_STATUS }, id)),
    revokePending: async (id) => leagueInvitations.get(id)?.status === InvitationStatus.PENDING
      ? leagueInvitations.patch(id, { status: InvitationStatus.REVOKED })
      : null,
    renewPending: unexercised('LeagueInvitationRepository.renewPending'),
    recordUse: async (seen, acceptance) => {
      const invitation = leagueInvitations.get(seen.id);
      if (!invitation || invitation.status !== InvitationStatus.PENDING) return null;
      const limited = invitation.maxUses > 0;
      if (limited && invitation.currentUses >= invitation.maxUses) return null;
      const currentUses = invitation.currentUses + 1;
      const lastUse = limited && currentUses >= invitation.maxUses;
      return leagueInvitations.patch(invitation.id, { ...(acceptance ?? {}), currentUses, ...(lastUse ? { status: InvitationStatus.ACCEPTED } : {}) });
    },
  };

  const ownerInvitationRepo: SquadOwnerInvitationRepository = {
    findById: async (id) => ownerInvitations.get(id),
    findByLeague: async (leagueId) => ownerInvitations.where((row) => row.leagueId === leagueId).sort(newestFirst),
    findByCode: async (code) => one(ownerInvitations.where((row) => row.inviteCode === code)),
    findPendingByLeagueAndEmail: async (leagueId, email) =>
      one(ownerInvitations.where((row) =>
        row.leagueId === leagueId && row.email === email && row.status === SquadOwnerInvitationStatus.PENDING)),
    revokePendingBySquad: async (squadId) => {
      const pending = ownerInvitations.where((row) => row.squadId === squadId && row.status === SquadOwnerInvitationStatus.PENDING);
      for (const row of pending) {
        ownerInvitations.patch(row.id, { status: SquadOwnerInvitationStatus.REVOKED });
      }
      return pending.length;
    },
    create: async (row) => ownerInvitations.insert(row),
    revokePending: async (id) => ownerInvitations.get(id)?.status === SquadOwnerInvitationStatus.PENDING
      ? ownerInvitations.patch(id, { status: SquadOwnerInvitationStatus.REVOKED })
      : null,
    acceptPending: async (id, acceptance) => ownerInvitations.get(id)?.status === SquadOwnerInvitationStatus.PENDING
      ? ownerInvitations.patch(id, { status: SquadOwnerInvitationStatus.ACCEPTED, ...acceptance })
      : null,
  };

  const transactionState = { open: 0, delegating: 0 };

  /** Refuses a write made while a transaction is open unless it came through a transaction view. */
  function outsideTransactionGuard<A extends unknown[], T>(
    label: string,
    write: (...args: A) => Promise<T>,
  ): (...args: A) => Promise<T> {
    return async (...args) => {
      if (transactionState.open > 0 && transactionState.delegating === 0) {
        throw new Error(`${label} wrote outside the open membership transaction`);
      }
      return write(...args);
    };
  }

  membershipRepo.create = outsideTransactionGuard('memberships.create', membershipRepo.create.bind(membershipRepo));
  membershipRepo.changeRole = outsideTransactionGuard('memberships.changeRole', membershipRepo.changeRole.bind(membershipRepo));
  membershipRepo.rejoinAsMember = outsideTransactionGuard('memberships.rejoinAsMember', membershipRepo.rejoinAsMember.bind(membershipRepo));
  membershipRepo.inactivate = outsideTransactionGuard('memberships.inactivate', membershipRepo.inactivate.bind(membershipRepo));
  squadRepo.create = outsideTransactionGuard('squads.create', squadRepo.create.bind(squadRepo));
  squadRepo.editDetails = outsideTransactionGuard('squads.editDetails', squadRepo.editDetails.bind(squadRepo));
  squadRepo.inactivateIfOwnerless = outsideTransactionGuard('squads.inactivateIfOwnerless', squadRepo.inactivateIfOwnerless.bind(squadRepo));
  squadRepo.activate = outsideTransactionGuard('squads.activate', squadRepo.activate.bind(squadRepo));
  squadMembershipRepo.create = outsideTransactionGuard('squadMemberships.create', squadMembershipRepo.create.bind(squadMembershipRepo));
  squadMembershipRepo.reactivate = outsideTransactionGuard('squadMemberships.reactivate', squadMembershipRepo.reactivate.bind(squadMembershipRepo));
  squadMembershipRepo.reseat = outsideTransactionGuard('squadMemberships.reseat', squadMembershipRepo.reseat.bind(squadMembershipRepo));
  squadMembershipRepo.inactivate = outsideTransactionGuard('squadMemberships.inactivate', squadMembershipRepo.inactivate.bind(squadMembershipRepo));
  ownerInvitationRepo.create = outsideTransactionGuard('ownerInvitations.create', ownerInvitationRepo.create.bind(ownerInvitationRepo));
  ownerInvitationRepo.revokePending = outsideTransactionGuard('ownerInvitations.revokePending', ownerInvitationRepo.revokePending.bind(ownerInvitationRepo));
  ownerInvitationRepo.acceptPending = outsideTransactionGuard('ownerInvitations.acceptPending', ownerInvitationRepo.acceptPending.bind(ownerInvitationRepo));
  ownerInvitationRepo.revokePendingBySquad = outsideTransactionGuard('ownerInvitations.revokePendingBySquad', ownerInvitationRepo.revokePendingBySquad.bind(ownerInvitationRepo));

  /**
   * The repository a transaction's work sees. Each call is looked up on the world's repository
   * when it is made, so a test's `jest.spyOn` on that repository still injects its failure here.
   */
  function transactionView<R extends object>(repo: R): R {
    return new Proxy(repo, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => Promise<unknown>;
        return async (...args: unknown[]): Promise<unknown> => {
          transactionState.delegating += 1;
          try {
            return await method.apply(target, args);
          } finally {
            transactionState.delegating -= 1;
          }
        };
      },
    });
  }

  /** The jobs each committed run's outcome set off (a join's, #3446), in the order written. */
  const queuedJobs: BackgroundJobRequest[] = [];

  const transaction: MembershipTransaction = {
    run: async (work, jobsOf) => {
      const restores = [users, leagues, memberships, squads, squadMemberships, leagueInvitations, ownerInvitations]
        .map((table) => table.snapshot());
      transactionState.open += 1;
      try {
        const result = await work({
          leagueMemberships: transactionView(membershipRepo),
          squads: transactionView(squadRepo),
          squadMemberships: transactionView(squadMembershipRepo),
          squadOwnerInvitations: transactionView(ownerInvitationRepo),
        });
        if (jobsOf) queuedJobs.push(...jobsOf(result));
        return result;
      } catch (error) {
        for (const restore of restores) restore();
        throw error;
      } finally {
        transactionState.open -= 1;
      }
    },
  };

  const joins: LeagueJoinTransaction = {
    run: async (work, jobsOf) => {
      const restores = [users, leagues, memberships, squads, squadMemberships, leagueInvitations, ownerInvitations]
        .map((table) => table.snapshot());
      transactionState.open += 1;
      try {
        const result = await work({
          leagues: transactionView(leagueRepo),
          leagueMemberships: transactionView(membershipRepo),
          squads: transactionView(squadRepo),
          squadMemberships: transactionView(squadMembershipRepo),
          leagueInvitations: transactionView(leagueInvitationRepo),
        });
        if (jobsOf) queuedJobs.push(...jobsOf(result));
        return result;
      } catch (error) {
        for (const restore of restores) restore();
        throw error;
      } finally {
        transactionState.open -= 1;
      }
    },
  };

  function invitationEmails(emails: Pick<EmailMessageRepository, 'recordMany'>): InvitationEmailTransaction {
    return {
      run: async (work) => {
        const restore = leagueInvitations.snapshot();
        transactionState.open += 1;
        try {
          return await work({ invitations: transactionView(leagueInvitationRepo), emails });
        } catch (error) {
          restore();
          throw error;
        } finally {
          transactionState.open -= 1;
        }
      },
    };
  }

  let userSequence = 0;
  let leagueSequence = 0;

  return {
    users: userRepo,
    leagues: leagueRepo,
    memberships: membershipRepo,
    squads: squadRepo,
    squadMemberships: squadMembershipRepo,
    leagueInvitations: leagueInvitationRepo,
    ownerInvitations: ownerInvitationRepo,
    transaction,
    joins,
    queuedJobs,
    invitationEmails,
    planChanges,
    planRenewalChanges,
    tables: { users, leagues, memberships, squads, squadMemberships, leagueInvitations, ownerInvitations },
    addUser(overrides = {}) {
      userSequence += 1;
      return users.insert({
        email: `player${userSequence}@example.com`,
        username: `player${userSequence}`,
        firstName: 'Player',
        lastName: `Number${userSequence}`,
        status: 'ACTIVE',
        ...overrides,
      });
    },
    addLeague(overrides = {}) {
      leagueSequence += 1;
      return leagues.insert({
        leagueCode: `LEAGUE${leagueSequence}`,
        name: `League ${leagueSequence}`,
        status: LEAGUE_INITIAL_STATUS,
        iconKey: LeagueIconKey.TROPHY,
        cupName: `League ${leagueSequence} Cup`,
        platformPointsProfileId: STANDARD_PROFILE.id,
        platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id,
        hallOfLameVisible: true,
        plan: LeaguePlan.PLATINUM,
        planRenewsAt: new Date('2027-04-24T12:00:00.000Z'),
        eventEmailDelivery: EventEmailDelivery.PER_EVENT,
        championshipSwitch: LeagueFeatureSwitch.ON,
        cupsSwitch: LeagueFeatureSwitch.ON,
        ...overrides,
      });
    },
    addMember({ league, user, role = LeagueRole.MEMBER, squadId }) {
      const membership = memberships.insert({
        leagueId: league.id,
        userId: user.id,
        role,
        status: LeagueMembershipStatus.ACTIVE,
        joinedAt: new Date('2026-09-01T00:00:00.000Z'),
      });
      const squad = squadId
        ? expectDefined(squads.get(squadId))
        : squads.insert({
          leagueId: league.id,
          createdBy: user.id,
          name: `${user.firstName} ${user.lastName}`,
          iconKey: TeamIconKey.CAPTAIN_SMILE_FIELD,
          status: SquadStatus.ACTIVE,
        });
      squadMemberships.insert({
        squadId: squad.id,
        leagueId: league.id,
        userId: user.id,
        status: SquadMembershipStatus.ACTIVE,
        joinedAt: new Date('2026-09-01T00:00:00.000Z'),
      });
      return { membership, squad };
    },
    membershipOf: (leagueId, userId) =>
      one(memberships.where((row) => row.leagueId === leagueId && row.userId === userId)),
    squadMembershipOf: (leagueId, userId) =>
      one(squadMemberships.where((row) => row.leagueId === leagueId && row.userId === userId)),
  };
}
