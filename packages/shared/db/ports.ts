/**
 * Repository port interfaces.
 *
 * These interfaces define the contract that all database adapters must implement.
 * Services depend on these ports — never on concrete adapter implementations.
 */

import type {
  ContestConfigurationWrite,
  EnterableFactsWrite,
  FedFactsWrite,
  ContestTiebreaker,
  ProviderCode,
  BackgroundJobRequest,
  Contest,
  ContestEntry,
  ContestEntrySlotStatus,
  ContestEntryRoundMatchPrediction,
  ContestEntryStatusMove,
  ContestStatusMove,
  League,
  LeaguePlan,
  LeagueInvitation,
  LeagueMembership,
  LeagueRole,
  SportLeagueParticipant,
  SportLeagueParticipantProviderMapping,
  ParticipantStatus,
  ParticipantType,
  CustomerUser,
  CustomerUserLeague,
  Squad,
  SquadStatus,
  LeagueStatus,
  SquadMembership,
  SquadOwnerInvitation,
  User, EventEmailDelivery, LeagueFeatureSwitch, TimeFormat, ColorScheme, UserStatus, UserStatusMove, PredictionVoidReason, ContestType,
  ContestReach,
  SlotFinishReach,
  ContestRow,
  SettledPick,
  ContestWithCoverage,
  ContestWithDraw,
  ContestWithSport,
  ContestStatusSource,
  ListedContest,
  OpenContestWindow,
  RunningContestShape,
  PersonNameFacts,
} from '../domain';

import type { ParticipantRanking, SportLeaguePageParticipant, ShownProviderId } from './sport-catalog-ports';

// --- Identity ---

/**
 * A profile edit (#3023): the account's address, names and, when it changes, username. Uniqueness
 * is the caller's check, via `findHolderOtherThan`. `passwordHash` is never here (the password
 * operations rotate it), nor `status` (`UserRepository.moveStatus`, #3020), nor the root admin
 * role (`setRootAdmin`).
 */
export interface UserProfileEdit {
  email: string;
  firstName: string;
  lastName: string;
  /** Left out when the username does not change. */
  username?: string;
}

/**
 * A display preferences edit (#3023): a preference left out is untouched, and one set to `null`
 * is cleared, a real operation the preferences surface offers.
 */
export interface UserPreferencesWrite {
  timezone?: string | null;
  locale?: string | null;
  timeFormat?: TimeFormat | null;
  colorScheme?: ColorScheme | null;
}

/** Why a write route holds its signed-in actor's account row (#3580). */
export type ActorHold = 'WRITE' | 'DELETE_OWN_ACCOUNT';

export interface UserRepository {
  /**
   * One account's own row, flat: no relation, no computed field, and never the password hash (only
   * the credentials port reads it). For a check on the account (status,
   * root admin), its name, email and display settings for a message to them, or proof it exists.
   * It must never grow: a caller that needs more than the account's own columns gets a named read.
   * Don't use for: several users (`findByIds`).
   */
  findById(id: string): Promise<User | null>;
  /**
   * The users with these ids, in one read (#1196); an id with no user is left out.
   * Don't use for: one user (`findById`), or a league's members (`findActiveByLeague`).
   */
  findByIds(ids: readonly string[]): Promise<User[]>;
  /**
   * The account holding this address, for an owner invitation to an address that may already have an
   * account.
   * Don't use for: a sign-in or a taken-name check, which match the username too
   * (`findByIdentifier`, `findHolderOtherThan`).
   */
  findByEmail(email: string): Promise<User | null>;
  /**
   * Holds the signed-in actor's account row for the rest of the open unit of work (#3580): for a
   * write, so the account's delete waits until the unit ends; for the account's own delete, as
   * strongly as the delete holds it, after the active root admins' rows as every delete takes
   * them, so the delete is the first to lock the row. Answers false
   * when the account is gone: the write route that asked refuses the request before it writes.
   */
  holdActor(id: string, purpose: ActorHold): Promise<boolean>;

  /**
   * The active root admins, who get the platform's own notices (#1313).
   * Don't use for: whether one user is a root admin (`findById` and its `isRootAdmin`).
   */
  findActiveRootAdmins(): Promise<User[]>;

  /**
   * Users holding an ACTIVE `LeagueMembership` in the given league, ordered by name.
   *
   * This is the **scoped** peer read that access rules A4 and A6 require: a league member
   * may read other members' user data, but only indirectly, through the league join. The
   * league is the scope, so it is a parameter rather than a filter — there is no way to
   * call this without one.
   *
   * A removed member's INACTIVE row is left out in SQL (#1182): every caller wants the
   * current members, and a league's removed members only grow over the years.
   * Don't use for: its commissioners alone (`findActiveCommissioners`), or the seats themselves, with their
   * roles and status (`LeagueMembershipRepository.findByLeague`).
   */
  findActiveByLeague(leagueId: string): Promise<User[]>;
  /**
   * The league's active commissioners whose own account is active, by name (#1336, #4003): whom a
   * commissioner-only email goes to.
   * Don't use for: a check on who may still commission the league
   * (`LeagueMembershipRepository.findCommissioners`), or an email the contest's entrants get too
   * (`findActiveCommissionersAnd`).
   */
  findActiveCommissioners(leagueId: string): Promise<User[]>;
  /**
   * Whom an email for a contest's commissioners and entrants goes to (#2413, #4003): the league's
   * active commissioners, and those of `userIds` (the owners of the contest's entries) who are its
   * active members, each once, by name. Only people whose own account is active. The one copy of
   * that rule.
   * Don't use for: only the named people. Use `findActiveMembersAmong`.
   */
  findActiveCommissionersAnd(leagueId: string, userIds: readonly string[]): Promise<User[]>;
  /**
   * Those of `userIds` who are active members of the league and whose own account is active, by name
   * (#4003): the entry owners an email goes to when it is for them alone.
   * Don't use for: an email the commissioners get too. Use `findActiveCommissionersAnd`.
   */
  findActiveMembersAmong(leagueId: string, userIds: readonly string[]): Promise<User[]>;

  /**
   * Resolves a user by an identifier that may be either their email or their username.
   *
   * Login accepts either, so "is this string taken" is one question rather than two. Each
   * column is `@unique` on its own, so one account's email and another's username can both
   * match (two renames racing make it); the account whose email it is wins (#1028), so login
   * and a reset reach the address's owner. Written out by hand in FOUR
   * places before #202: `auth-service`'s login, its registration collision check, and
   * `account/service`'s two near-identical email- and username-availability checks.
   * Don't use for: a rename's availability check, which must leave the renaming account out
   * (`findHolderOtherThan`), or an address alone (`findByEmail`).
   */
  findByIdentifier(identifier: string): Promise<User | null>;

  /**
   * A user other than `exceptUserId` holding `identifier` as their email or username: the
   * availability check for a rename. Not `findByIdentifier` and an id comparison, which can be
   * handed the subject's own row when another account also matches (#1012).
   * Don't use for: a sign-in or a registration (`findByIdentifier`).
   */
  findHolderOtherThan(identifier: string, exceptUserId: string): Promise<User | null>;

  /**
   * `credentials` is a second parameter rather than a field on `User` because the domain
   * `User` deliberately carries no `passwordHash` — it is a secret, and nothing that reads
   * a user should be handed one. Registration still has to set it, so the create operation
   * takes it separately. Omit it for a provider-authenticated account. An account is created
   * in `USER_INITIAL_STATUS`; its status moves only through `moveStatus`.
   */
  create(
    user: Omit<User, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
    credentials?: { passwordHash?: string },
  ): Promise<User>;

  /**
   * Writes the account's profile (`UserProfileEdit`), one change of its own (#3023). An email or
   * username another account took after the caller's check refuses the write with that key
   * (`takenKeyOf`, #3211), as `create` does, so the save answers its own refusal.
   */
  editProfile(id: string, profile: UserProfileEdit): Promise<User>;
  /** Writes the account's display preferences: one left out is untouched, one set to `null` cleared. */
  setPreferences(id: string, preferences: UserPreferencesWrite): Promise<User>;
  /** Gives or takes the root admin role; the last-root-admin check is the caller's, under its lock. */
  setRootAdmin(id: string, isRootAdmin: boolean): Promise<User>;

  /**
   * Moves the account from `from` to `to` in one write that matches only while it still has
   * status `from` (#3020): the user as moved, or null when another request moved it first.
   */
  moveStatus(id: string, move: UserStatusMove): Promise<User | null>;

  /**
   * Stamps when the user last started a session (#1882): signing in, signing up, or a session
   * issued for them. A refresh is not a sign-in and does not call this.
   */
  recordSignIn(id: string, at: Date): Promise<void>;

  /**
   * Puts `email` back as the account's address (#903 A5): false, with nothing written, when
   * another account holds that address now.
   */
  restoreEmail(id: string, email: string): Promise<boolean>;

  /**
   * Takes the member's row lock for the rest of the unit of work (#1264). A refresh-token
   * rotation, a session end, a move out of ACTIVE and an account delete each take it first, so
   * they run one after the other: a revoke sees the token a rotation ahead of it stored, and a
   * rotation behind a revoke finds its token revoked.
   */
  lockForSessionChange(id: string): Promise<void>;

  /**
   * Locks the active root admins' rows, in id order, for the rest of the unit of work, and
   * answers their ids (#2474). Every write that can take a root admin out of ACTIVE or out of the
   * role takes it first, so two such writes run one after the other and the second counts the
   * root admins the first left.
   */
  lockActiveRootAdmins(): Promise<string[]>;

  /**
   * Takes the account's row `FOR UPDATE` for the rest of the unit of work, before its delete
   * (#3048, #3561): HELD, or GONE when a delete that ran first already removed the account, or
   * STATUS_CHANGED when behind the lock it no longer has one of `whileStatusIn`. A join or a seat
   * inserts its row under a key-share lock on the account, which this lock waits for and then
   * blocks: what the leagues' and the squads' owners count for the account afterwards
   * (`countOfUser`, `countCreatedBy`) includes an insert that ran first, and one that comes after
   * waits for the delete and then finds the account gone. Taken after the active root admins' lock,
   * in the order every account write takes them.
   * Returns: the outcome, and nothing of the account.
   */
  holdForDelete(id: string, whileStatusIn: readonly UserStatus[]): Promise<UserDeleteHold>;

  /**
   * Deletes the account's own row, the last step of an account delete. The caller holds it first
   * with `holdForDelete`, refuses while any league or team row names it, and deletes its sessions
   * and reset links with their owner's `deleteAllOfUser`. Guarded on `whileStatusIn` as well, and
   * throws, writing nothing, should the account have left them.
   */
  deleteHeld(id: string, whileStatusIn: readonly UserStatus[]): Promise<void>;
  /**
   * Every account on the platform, by last name, first name and then email, for the root admin's
   * Customers grid of users, which loads every row and filters in the browser.
   * Returns: the columns the grid shows, with when it last signed in; the leagues it is in are the
   * leagues owner's (`LeagueMembershipRepository.findLeaguesOfActiveMembers`).
   * Don't use for: anything but that grid. A page names its accounts by id (`findByIds`).
   */
  findAllForCustomers(): Promise<CustomerAccount[]>;
}

/** What holding an account for its delete found behind the lock (`holdForDelete`). */
export type UserDeleteHold = 'HELD' | 'GONE' | 'STATUS_CHANGED';

/** One account as the root admin's Customers grid lists it, before the leagues it is in. */
export type CustomerAccount = Omit<CustomerUser, 'leagues'>;

// --- League ---

/** A league's details as the details form replaces them, all three in one write. */
export type LeagueDetails = Pick<League, 'name' | 'description' | 'iconKey'>;

/** A league's cup settings as the cup settings form replaces them, all four in one write. */
export type LeagueCupSettings = Pick<League, 'cupName' | 'platformPointsProfileId' | 'platformChampionshipProfileId' | 'hallOfLameVisible'>;

/**
 * The facts a league's setup guide is worked out from (#2705): the two guide timestamps on the
 * league, and whether rows that already exist are there, never how many (#4106). Nothing else
 * about the guide is stored.
 */
export interface LeagueSetupFacts {
  status: LeagueStatus;
  /** Whether the league has an active member beyond its first (its creator). */
  hasMemberBeyondFirst: boolean;
  /** Whether an email invitation was ever sent, whatever its state now. */
  hasEmailInvitation: boolean;
  /** Whether a join link was ever made, shared or not. */
  hasJoinLink: boolean;
  /** Whether the league has a favorite sport league (#2709) that is on; one turned off is kept but not counted (#4267). */
  hasFavorite: boolean;
  /** When a commissioner first saved the championship and cups switches (#2667). */
  championshipsChosenAt: Date | null;
  settingsReviewedAt: Date | null;
  dismissedAt: Date | null;
}

/** Reads and writes a league's setup guide (#2705). Each timestamp is written once. */
export interface LeagueSetupGuideRepository {
  /**
   * The league's setup facts, or null for a missing league. Whether it has a contest yet is the
   * contests owner's (`ContestRepository.hasAnyInLeague`).
   * Returns: the league's status and guide times, and whether it has a second member, an email
   * invitation, a join link and a favorite; no counts.
   */
  readFacts(leagueId: string): Promise<LeagueSetupFacts | null>;
  /** Records that a commissioner confirmed the settings; a league already confirmed keeps its first time. */
  markSettingsReviewed(leagueId: string, at: Date): Promise<void>;
  /** Records that a commissioner dismissed the guide; a guide already dismissed keeps its first time. */
  markDismissed(leagueId: string, at: Date): Promise<void>;
}

/** A league's championship and cups switches (#2667), saved together. */
export interface LeagueFeatureSwitches {
  championshipSwitch: LeagueFeatureSwitch;
  cupsSwitch: LeagueFeatureSwitch;
}

/** Writes a league's championship and cups switches (#2667). */
export interface LeagueFeatureSwitchRepository {
  /** Saves both switches and, the first time, when the setup guide's step was done; one transaction. */
  save(leagueId: string, switches: LeagueFeatureSwitches, chosenAt: Date): Promise<void>;
}

/**
 * A league's favorite sport leagues (#2709): never a restriction, only an order and the event
 * emails' targets. A league with none favors nothing and hears about every sport league. A favorite
 * whose sport league is turned off is kept but sleeps (#4267): no read answers it and no save drops
 * it, and it is a favorite again once the sport league is back on.
 */
export interface LeagueFavoriteSportLeagueRepository {
  /**
   * The league's favorites, in the platform's sport league order (its sport's place, then name).
   * Returns: the sport leagues' ids.
   * Don't use for: several leagues' favorites (`findByLeagues`).
   */
  findByLeague(leagueId: string): Promise<string[]>;
  /** Each league's favorite sport league ids, in one read; a league with none is left out. */
  findByLeagues(leagueIds: readonly string[]): Promise<Map<string, Set<string>>>;
  /**
   * Replaces the league's favorites among the sport leagues that are on, leaving those turned off as
   * they are, and sets how its commissioners hear about events, in one transaction.
   */
  saveEventEmailSettings(leagueId: string, settings: { favoriteSportLeagueIds: readonly string[]; eventEmailDelivery: EventEmailDelivery }): Promise<void>;
}

/** What a league is called. */
export type LeagueName = Pick<League, 'id' | 'leagueCode' | 'name'>;

export interface LeagueRepository {
  /**
   * One league's own row, flat: no relation, no computed field. For a status check (`isActiveLeague`),
   * its name and code for a message, its plan and switches for the plan gate, and its profile ids.
   * It must never grow: a caller that needs more than the league's own columns gets a named read.
   * Don't use for: several leagues (`findByIds`), a league by its code (`findByCode`), or an invite
   * code (`LeagueInvitationRepository.findByCode`).
   */
  findById(id: string): Promise<League | null>;
  /**
   * The leagues named, in no particular order; an id with no league is left out (#1255).
   * Don't use for: one league (`findById`), what leagues are called (`findNames`), or the user's
   * leagues (`findByUser`).
   */
  findByIds(ids: readonly string[]): Promise<League[]>;
  /**
   * What each league named is called, by its name and its code, in no particular order; an id with
   * no league is left out. For a list of rows from many leagues.
   * Called by: `SportEventContestService.listContests`, `SlotResettleService` (the root admins'
   * email), `ChampionshipYearAdminService.listYears`, `PaymentHistoryService.listForPayer`.
   * Don't use for: a league's status, plan or settings (`findByIds`).
   */
  findNames(ids: readonly string[]): Promise<LeagueName[]>;
  /**
   * The league holding this league code: create's taken-code check and opening a league by its code
   * (members only).
   * Don't use for: an invitation's code (`LeagueInvitationRepository.findByCode`), or a league
   * known by id (`findById`).
   */
  findByCode(code: string): Promise<League | null>;

  /**
   * One page of the leagues, active or not, in id order, for the commissioner notices that go to
   * each active league (#2825): at most `limit`, those after `afterLeagueId`, on the primary key.
   * The sweep reads a page a unit and keeps the active ones, so no read takes every league at once;
   * no screen calls it.
   *
   * Cases:
   * - first-page: with no league to start after, the first `limit` leagues
   * - after-league: the first `limit` leagues after `afterLeagueId`
   *
   * Don't use for: a screen, leagues known by id (`findByIds`), or the user's leagues
   * (`findByUser`).
   */
  findPage(afterLeagueId: string | null, limit: number): Promise<League[]>;

  /**
   * Leagues the user holds an ACTIVE `LeagueMembership` in — the scoped read access rule A2
   * requires, where a member sees only their own leagues. A removed member's INACTIVE row
   * does not count.
   *
   * Added in #202. `LeagueService.findByUser` already existed and did this join in
   * application code: `membershipRepo.findByUser` followed by a `findById` per membership,
   * which is N+1 and had to log and skip memberships whose league had vanished. One query
   * cannot produce that orphan case, because the join only returns rows that exist.
   * Don't use for: leagues known by id (`findByIds`), or a sweep over every league (`findPage`).
   */
  findByUser(userId: string): Promise<League[]>;

  /**
   * The points table starts STANDARD, the plan PREMIUM renewing six months from now and event
   * emails per event, from the database defaults.
   */
  create(league: Omit<League, 'id' | 'status' | 'createdAt' | 'updatedAt' | 'platformPointsProfileId' | 'platformChampionshipProfileId' | 'hallOfLameVisible' | 'plan' | 'planRenewsAt' | 'eventEmailDelivery' | 'championshipSwitch' | 'cupsSwitch'>): Promise<League>;
  /** Replaces the league's name, description and icon. Its code is its web address and never changes. */
  replaceDetails(id: string, details: LeagueDetails): Promise<League>;
  /**
   * Replaces the league's cup name, points and championship profiles and Hall of Lame switch
   * (#2035). A league's own custom points profile is made first, in the same unit of work, so a
   * failed league write leaves no profile nothing names.
   */
  replaceCupSettings(id: string, settings: LeagueCupSettings): Promise<League>;
  /**
   * Makes the league read-only (inactive), by the move ACTIVE to INACTIVE; null when it was not
   * ACTIVE when the write ran (another inactivation won, or it is gone).
   */
  inactivate(id: string): Promise<League | null>;
  /**
   * Takes the league's row lock, `FOR UPDATE`, for the rest of the unit of work, before its delete
   * (`LeagueDelete`): false, and nothing may be deleted, unless the league is INACTIVE behind the
   * lock, so an activation that commits first is never deleted under (#3024). The first lock of the
   * delete: league, then teams, then contests (`architecture-rules.md` §5).
   * Don't use for: the close of one of its years (`lockForYearClose`).
   */
  holdForDelete(id: string): Promise<boolean>;
  /**
   * Deletes the league's own rows, its invitations, its memberships and then itself: the last step
   * of its delete (`LeagueDelete`), once every other owner has deleted what it holds for the
   * league. The caller holds the league (`holdForDelete`). Throws, writing nothing, should it not
   * be INACTIVE.
   */
  deleteHeld(id: string): Promise<void>;
  /**
   * Every league on the platform, active or not, by name and then code, for the root admin's
   * Customers grid of leagues, which loads every row and filters in the browser.
   * Returns: each league's own columns.
   * Don't use for: a job that walks every league. Use `findPage`.
   */
  findAllForCustomers(): Promise<League[]>;
  /**
   * Takes the league's row lock, `FOR UPDATE`, until the unit of work it runs in ends, for the close
   * of one of its championship years (`ChampionshipYearCloseService.closeYear`, #4017), before the
   * close reads anything it saves: a Re-settle holds the league's key share while it writes, so the
   * close waits for it and copies what it wrote, and a Re-settle that comes behind waits for the
   * close and then finds the year frozen. False when the league is gone.
   * Don't use for: a write to the league itself. Each of those takes its own lock in its adapter.
   */
  lockForYearClose(id: string): Promise<boolean>;
  /**
   * Makes an inactive league active again, by the move INACTIVE to ACTIVE; null when it was not
   * INACTIVE when the write ran (another activation won, or it is gone).
   */
  activate(id: string): Promise<League | null>;

  /**
   * Moves the league to `change.toPlan` and logs who moved it from which plan (#945), in one
   * transaction, so the plan never changes without its log row. Returns null, changing and
   * logging nothing, when the league is no longer on `change.fromPlan`.
   */
  changePlan(leagueId: string, change: { fromPlan: LeaguePlan; toPlan: LeaguePlan; changedById: string }): Promise<League | null>;

  /**
   * Moves the league's renewal date out to `change.renewsAt` and logs who moved it from which
   * date (#986), in one transaction. A date already at or past `renewsAt` is left alone and no
   * date move is logged, so an extension never shortens a gift. A league below `giftPlan` moves up
   * to it either way, logged as a GIFT_RESTORED plan change by `changedById` (#1026, #2417); one at
   * or above it keeps its plan. Returns null for a missing league.
   */
  extendPlanRenewal(
    leagueId: string,
    change: { renewsAt: Date; changedById: string; giftPlan: LeaguePlan },
  ): Promise<League | null>;

  /**
   * The same for every league whose gift still runs at `change.now`: on `change.giftPlan`, with its
   * renewal date later (#2679). A league moved off the gift plan has no gift and is left alone. One
   * transaction; each one moved is logged. Returns how many moved.
   */
  extendRunningPlanRenewals(change: { renewsAt: Date; now: Date; changedById: string; giftPlan: LeaguePlan }): Promise<number>;

  /**
   * Every active league not on Free whose renewal date is after `after` and at or before
   * `through`, soonest first: the leagues whose commissioners hear their preview period is ending (#986).
   * For the sweep that starts each league's reminder job.
   * Due: a plan's renewal time comes within the window: the renewal reminder and renewal jobs act on it.
   * Don't use for: a sweep over every league (`findPage`), or one league's own reminder job
   * (`findWithPlanEndingBetween`).
   */
  findPlansEndingBetween(after: Date, through: Date): Promise<League[]>;

  /**
   * The league, when it is active, not on Free and its renewal date is after `after` and at or before
   * `through`, as `findPlansEndingBetween` finds it; null otherwise. For one league's reminder job,
   * which looks again before it sends (#2852).
   * Due: a plan's renewal time comes within the window: the renewal reminder job acts on it.
   * Don't use for: the sweep over every league (`findPlansEndingBetween`), or a league whatever its
   * plan (`findById`).
   */
  findWithPlanEndingBetween(id: string, after: Date, through: Date): Promise<League | null>;

  /**
   * Whether any league not on Free has a renewal date at or before `now` (#3415): the preview
   * notices sweep queues the move to Free only then. Active or not, as the move itself.
   *
   * Cases:
   * - one-ended: a league not on Free whose date has passed answers true
   * - none-ended: no such league (each on Free, or its date still ahead) answers false
   * Due: a plan's renewal time has passed: the MOVE_ENDED_PLANS_TO_FREE job moves it.
   */
  hasEndedPlans(now: Date): Promise<boolean>;

  /**
   * Moves every league not on Free whose renewal date is at or before `now` to Free (#986), each
   * logged as a plan change made by no one, in one transaction. Returns the leagues moved and the
   * plan each was on; run again, it finds none.
   */
  moveEndedPlansToFree(now: Date): Promise<Array<{ leagueId: string; fromPlan: LeaguePlan }>>;
}

/** How `LeagueMembershipRepository.findByLeagueAndUser` may be answered. */
export interface MembershipReadOptions {
  /** Read the database, not the task's membership cache: for a precondition that decides a write. */
  fresh?: boolean;
}

/** A league membership named by its id and its league's, whose row lock its status moves take (#3503). */
export type MembershipInLeague = Pick<LeagueMembership, 'id' | 'leagueId'>;

export interface LeagueMembershipRepository {
  /**
   * The league's ACTIVE memberships, whatever their role, earliest joiner first: its member list.
   * Don't use for: its commissioners alone (`findCommissioners`), the members' accounts
   * (`UserRepository.findActiveByLeague`), or one user's seat or a removed member's, since it reads
   * active seats only (`findByLeagueAndUser`).
   */
  findByLeague(leagueId: string): Promise<LeagueMembership[]>;
  /**
   * The league's ACTIVE commissioners, earliest joiner first: whom `requireCommissionerLeft` counts
   * before a write takes one away. Always read from the database, never the task's cache or the
   * request's memory: it is read under the league row lock (`lockLeague`), so it must see what the
   * writer before it committed.
   * Don't use for: whom an email goes to (`UserRepository.findActiveCommissioners`).
   */
  findCommissioners(leagueId: string): Promise<LeagueMembership[]>;
  /**
   * Takes the league's row lock until the open unit of work ends (#2409), so two writes that each
   * check the league's commissioners, or each seat one account, take turns. The request's
   * remembered memberships, teams and seats are forgotten once it is held: what was read before
   * the lock may have changed while this waited, so a read behind it is never one remembered
   * before it. Throws with no unit of work open, where the lock would be released at once.
   */
  lockLeague(leagueId: string): Promise<void>;
  /**
   * Every league seat the user holds, whatever its status: the leagues list for the signed-in user.
   * Don't use for: one league's seat (`findByLeagueAndUser`) or a league's members (`findByLeague`).
   */
  findByUser(userId: string): Promise<LeagueMembership[]>;

  /**
   * Active member counts for several leagues at once, keyed by league id. Leagues with no
   * active members are absent from the map rather than present with 0.
   * Called by: the member joined email, which says how many the league now has, and the root
   * admin's Customers grid (`CustomerService.listLeagues`).
   * Don't use for: a number on any other league list or page; a page shows no count of a list it
   * does not show (#4106), and the Customers grid is the one exception.
   */
  countActiveByLeagues(leagueIds: string[]): Promise<Map<string, number>>;
  /**
   * The user's membership of the league, of any status. An access check may be answered from
   * the task's short membership cache (#1438), which can be up to one TTL behind a removal made
   * on another task. A check that decides a write (is this user already a member?) passes
   * `{ fresh: true }` to read the database instead.
   * Don't use for: a league's members (`findByLeague`), or all of the user's leagues
   * (`findByUser`).
   */
  findByLeagueAndUser(leagueId: string, userId: string, options?: MembershipReadOptions): Promise<LeagueMembership | null>;
  /**
   * The memberships the listed users hold in one league, of any status, in no order, in one read:
   * the role a squad's owners hold in its league, on a team page and the team list. A user with
   * none is absent. Always read from the database, never the task's cache.
   * Don't use for: an access check, or one user's membership (`findByLeagueAndUser`).
   */
  findByLeagueAndUsers(leagueId: string, userIds: readonly string[]): Promise<LeagueMembership[]>;
  /**
   * How many league memberships name the user, whatever their status: a user with any is not
   * deleted. Counted behind the account's row lock (`UserRepository.holdForDelete`).
   * Don't use for: the user's leagues (`findByUser`).
   */
  countOfUser(userId: string): Promise<number>;
  /**
   * The ACTIVE commissioners of the listed leagues, by last name, first name and then user id, for
   * the root admin's Customers grid of leagues.
   * Returns: the league's and the user's id; the users' names are their owner's
   * (`UserRepository.findByIds`).
   * Don't use for: whether one league keeps a commissioner (`findCommissioners`).
   */
  findCommissionersOfLeagues(leagueIds: readonly string[]): Promise<LeagueUser[]>;
  /**
   * What one league's ACTIVE commissioners are called, earliest joiner first, for League settings
   * (#4390), in two statements however many there are.
   * Returns: each one's user id and the parts of their account a person is named from.
   * Don't use for: whether the league keeps a commissioner (`findCommissioners`), or whom an email
   * goes to (`UserRepository.findActiveCommissioners`).
   */
  findCommissionerNames(leagueId: string): Promise<NamedPerson[]>;
  /**
   * The leagues each of the listed users is an ACTIVE member of, by league name, for the root
   * admin's Customers grid of users.
   * Returns: one row for each membership: the user's id, and its league's id, code and name.
   * Don't use for: one user's own leagues (`LeagueRepository.findByUser`).
   */
  findLeaguesOfActiveMembers(userIds: readonly string[]): Promise<MemberLeague[]>;
  /**
   * Every league's ACTIVE MEMBER memberships that joined from `from` up to but not at `to`, in the
   * order they joined, then by id: the sweep finds each league with joins on a day (#903). A
   * commissioner's membership is no join.
   * Due: a closed window: yesterday's joins, whose next day email the sweep queues.
   * Don't use for: one league's joins (`findLeagueMembersJoinedBetween`).
   */
  findMembersJoinedBetween(window: { from: Date; to: Date }): Promise<LeagueMembership[]>;
  /**
   * One league's ACTIVE MEMBER memberships that joined from `from` up to but not at `to`, in the
   * order they joined, then by id: whom a day's "New member joined" email can list (#903).
   * Due: a closed window: the joins of the day the league's email is about.
   * Don't use for: the league's members (`findByLeague`), or every league's joins (`findMembersJoinedBetween`).
   */
  findLeagueMembersJoinedBetween(leagueId: string, window: { from: Date; to: Date }): Promise<LeagueMembership[]>;
  /**
   * How many ACTIVE MEMBER memberships of `join`'s league joined from `since` on and before it, by
   * when they joined, then by id: whether a join is one of its day's first few, who are told of at once.
   * Due: a since-window: the joins of the same day, which began at `since`.
   * Don't use for: who joined (`findLeagueMembersJoinedBetween`).
   */
  countMemberJoinsBefore(join: Pick<LeagueMembership, 'id' | 'leagueId' | 'joinedAt'>, since: Date): Promise<number>;
  /**
   * Creates the membership in `LEAGUE_MEMBERSHIP_INITIAL_STATUS` (ACTIVE). This, the role change
   * and the two status moves below take the league's membership lock (`lockLeague`) themselves before they write
   * (#3503), so no caller can skip it: a membership begun or ended and a seat taken for that
   * member take turns, and a writer that reads behind the lock sees what the other committed.
   * `jobs` are the follow-ups of the join (its commissioners' notice, #3446), written with it.
   */
  create(membership: Omit<LeagueMembership, 'id' | 'createdAt' | 'updatedAt' | 'status'>, jobs?: readonly BackgroundJobRequest[]): Promise<LeagueMembership>;
  /**
   * Gives an ACTIVE member a new role in the league, behind the league's membership lock as the
   * writers above (#3503). Null when the membership is not ACTIVE by then: a leave or removal won.
   */
  changeRole(membership: MembershipInLeague, role: LeagueRole): Promise<LeagueMembership | null>;
  /**
   * Brings a former member back as an ACTIVE MEMBER joined at `joinedAt`, in one write that
   * applies only while the membership is still INACTIVE. Null when it is not: another join won.
   * `jobs` are the join's follow-ups, written with it and only when it applied.
   */
  rejoinAsMember(membership: MembershipInLeague, joinedAt: Date, jobs?: readonly BackgroundJobRequest[]): Promise<LeagueMembership | null>;
  /** Ends an ACTIVE membership (INACTIVE), guarded as `rejoinAsMember` is. Null when it was not ACTIVE. */
  inactivate(membership: MembershipInLeague): Promise<LeagueMembership | null>;
}

/**
 * A squad with its active seats (#1165), in join order; one that ended is left out (#4390). Who sits in them,
 * and the role each holds in the league, are the users' and the leagues' owners'
 * (`squadDetailsOf`, `modules/squads/squad-details.ts`).
 */
export interface SquadWithSeats extends Squad {
  seats: SquadMembership[];
}

/** One league a user is an active member of, as the root admin's Customers grid of users names it. */
export interface MemberLeague {
  userId: string;
  league: CustomerUserLeague;
}

/** A person by id, with what `formatPersonName` names them from and nothing else of their account. */
export interface NamedPerson extends PersonNameFacts {
  id: string;
}

/** A person in a league. */
export interface LeagueUser {
  leagueId: string;
  userId: string;
}

/** A squad membership with its squad's name: the league context's squad edge (#1165). */
export interface SquadMembershipWithSquadName extends SquadMembership {
  squadName: string;
}

/** A squad's name and its active memberships, in join order. */
export interface SquadNameWithOwners {
  name: string;
  owners: SquadMembership[];
}

export interface SquadRepository {
  /**
   * One squad's own row, flat: no relation, no computed field. For its league (a scope check), its
   * status, or its name and icon for an invitation. It must never grow: a caller that needs more than
   * the squad's own columns gets a named read.
   * Don't use for: the squad with its owners (`findWithSeatsById`), or the league's squads
   * (`findAllOfLeague`).
   */
  findById(id: string): Promise<Squad | null>;
  /**
   * The squads with these ids, active or not, in no order (#4003): the teams a list names. An id
   * with no squad is left out.
   * Don't use for: a league's squads. Use `findAllOfLeague`.
   */
  findByIds(ids: readonly string[]): Promise<Squad[]>;
  /**
   * What the squads with these ids are called, active or not, by id: the teams of a contest's
   * entries on its boards, its entry list and its emails (#3995). An id with no squad is left out.
   * Called by: `EntriesWithSquads`.
   * Don't use for: one squad (`findById`, which a request reads once), or anything besides the name
   * (`findByIds`).
   */
  findNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * Every squad of the league, inactive ones too, oldest first: what the championship, the cups
   * and the history name a stored squad id by, and what a team picker offers, since a squad that has
   * gone inactive keeps its places.
   * Don't use for: how many squads are active (`countActiveByLeague`), the squads with their owners
   * (`findAllWithSeatsOfLeague`), one squad (`findById`), or the few squads a list
   * names (`findByIds`).
   */
  findAllOfLeague(leagueId: string): Promise<Squad[]>;
  /**
   * The league's active squads by name, each its id and what it is called: the teams a contest can
   * still wait on (#3437).
   * Called by: `SquadsYetToEnterReader`.
   * Don't use for: the squads named by id (`findNames`), or a league's whole team list, inactive ones
   * too (`findAllOfLeague`).
   */
  findActiveNames(leagueId: string): Promise<Pick<Squad, 'id' | 'name'>[]>;
  /**
   * What one squad is called and its active seats in join order, in one read: who an entry's receipt
   * names and goes to.
   * Called by: `PredictionService`, for a submit.
   * Don't use for: the squad's page (`findWithSeatsById`), one user's seat
   * (`SquadMembershipRepository.findBySquadAndUser`), or its owners alone
   * (`SquadMembershipRepository.findBySquad`).
   */
  findNameWithOwners(id: string): Promise<SquadNameWithOwners | null>;
  /**
   * One squad with its active seats, for the squad's page.
   * Returns: the squad's own columns and its active seats, in join order.
   * Don't use for: a check on the squad alone, its league or name (`findById`), or the Teams page
   * (`findAllWithSeatsOfLeague`).
   */
  findWithSeatsById(id: string): Promise<SquadWithSeats | null>;
  /**
   * Every squad in the league, active and inactive, oldest first, each with its active seats.
   * Returns: each squad's own columns and its active seats, in join order.
   * Don't use for: the squads alone, without seats (`findAllOfLeague`), or one squad's page
   * (`findWithSeatsById`).
   */
  findAllWithSeatsOfLeague(leagueId: string): Promise<SquadWithSeats[]>;
  /**
   * How many active squads the league has, one count, for the league page's team count.
   * Don't use for: the squads themselves (`findAllOfLeague`).
   */
  countActiveByLeague(leagueId: string): Promise<number>;
  /** Creates the squad in `SQUAD_INITIAL_STATUS` (ACTIVE). */
  create(squad: Omit<Squad, 'id' | 'createdAt' | 'updatedAt' | 'status'>): Promise<Squad>;
  /** Renames the squad or changes its icon: each given field is written, an omitted one kept. */
  editDetails(id: string, details: SquadDetailsEdit): Promise<Squad>;
  /**
   * An owner was seated on it: INACTIVE to ACTIVE, under the team's row lock (#3024). True when it
   * moved, false when it was not INACTIVE. Called by `seatOwner` only when the seat writer's lock
   * read the team INACTIVE.
   */
  activate(id: string): Promise<boolean>;
  /**
   * Its last owner may have left: ACTIVE to INACTIVE, under the team's row lock, only while no
   * seat on it is ACTIVE (#3024). True when it moved. A team handed on to a new owner keeps ACTIVE
   * because its caller does not ask.
   */
  inactivateIfOwnerless(id: string): Promise<boolean>;
  /**
   * How many squads the user created, active or not: a user who created any is not deleted. Counted
   * behind the account's row lock (`UserRepository.holdForDelete`).
   * Don't use for: the squads the user sits on (`SquadMembershipRepository.countOfUser`).
   */
  countCreatedBy(userId: string): Promise<number>;
  /**
   * Takes the squad's row lock, `FOR UPDATE`, for the rest of the unit of work, before its delete:
   * false, and nothing may be deleted, unless the squad is INACTIVE behind the lock, so one an
   * owner was seated on meanwhile is kept (#3024). It comes before the locks of the contests it
   * entered (`ContestDeletes.lockEnteredBySquad`), the one lock order (`architecture-rules.md` §5).
   * Don't use for: a league's delete (`lockAllOfLeagueForDelete`).
   */
  holdForDelete(id: string): Promise<boolean>;
  /**
   * Deletes the squad with its owner invitations and its seats, the last step of its delete, once
   * the contests owner has deleted its entries. The caller holds the squad (`holdForDelete`).
   * Throws, writing nothing, should it not be INACTIVE.
   */
  deleteHeld(id: string): Promise<void>;
  /**
   * Takes the row lock, `FOR UPDATE`, of every squad of a league under delete, in id order, after
   * the league's and before its contests' (#3556): a settlement holds its squads' key shares before
   * its contest, so taking the squads after the contests could deadlock with one.
   * Don't use for: one squad's delete (`holdForDelete`).
   */
  lockAllOfLeagueForDelete(leagueId: string): Promise<void>;
  /**
   * Deletes every squad of a league under delete with their owner invitations and seats, once the
   * saved history that names them is gone: a saved standing or finish keeps its squad (#4017). The
   * caller holds them (`lockAllOfLeagueForDelete`).
   */
  deleteAllOfLeague(leagueId: string): Promise<void>;
}

/** What a squad's details edit may change. */
export type SquadDetailsEdit = Partial<Pick<Squad, 'name' | 'iconKey'>>;

export interface SquadMembershipRepository {
  /**
   * The squad's active memberships, in join order.
   * Don't use for: several squads (`findBySquads`), or one user's seat, which may have ended
   * (`findBySquadAndUser`).
   */
  findBySquad(squadId: string): Promise<SquadMembership[]>;
  /**
   * The active memberships of several squads at once, join order then id. One grouped query instead
   * of one per squad — added in #324 so a selection room can resolve every entry's owner without a
   * query per entry.
   * Don't use for: one squad (`findBySquad`).
   */
  findBySquads(squadIds: readonly string[]): Promise<SquadMembership[]>;
  /**
   * The user's seat on this squad, whatever its status: permission on a squad in the path, and the
   * owner and invitation writes that check or reread a seat. Don't use for: the user's squad in a
   * league when the squad is not known (`findByLeagueAndUser`).
   */
  findBySquadAndUser(squadId: string, userId: string): Promise<SquadMembership | null>;
  /**
   * The user's seat in the league, whichever squad it is on, whatever its status; the caller checks
   * the status (the default squad reseats an ended seat from it). For their entry's squad, the default
   * squad, and the checks that a member owns a team. Don't use for: one named squad's seat
   * (`findBySquadAndUser`), or the squad's name too (`findByLeagueAndUserWithSquadName`).
   */
  findByLeagueAndUser(leagueId: string, userId: string): Promise<SquadMembership | null>;
  /**
   * `findByLeagueAndUser` with the squad's name, in the same read.
   * Don't use for: several people (`findByLeagueUsersWithSquadName`), or the seat alone
   * (`findByLeagueAndUser`).
   */
  findByLeagueAndUserWithSquadName(leagueId: string, userId: string): Promise<SquadMembershipWithSquadName | null>;
  /**
   * `findByLeagueAndUserWithSquadName` for several people, each in their league, in one read
   * (#1336): one row for each pair that has a squad, in no order.
   * Don't use for: one person (`findByLeagueAndUserWithSquadName`).
   */
  findByLeagueUsersWithSquadName(people: readonly LeagueUser[]): Promise<SquadMembershipWithSquadName[]>;
  /**
   * How many squad memberships name the user, whatever their status: a user with any is not
   * deleted. Counted behind the account's row lock (`UserRepository.holdForDelete`).
   * Don't use for: the squads the user created (`SquadRepository.countCreatedBy`).
   */
  countOfUser(userId: string): Promise<number>;
  /**
   * Every seat writer below takes the row lock of the team the seat is on afterwards first, and
   * answers the team's status as that lock read it (#3024): a team's seats and its status take
   * turns, so an active seat is only ever on an active team. Called only by `seatOwner` and
   * `endSeat` (`modules/squads/owner-membership.ts`), which move the team after the seat.
   *
   * Creates the membership in `SQUAD_MEMBERSHIP_INITIAL_STATUS` (ACTIVE).
   */
  create(
    membership: Omit<SquadMembership, 'id' | 'createdAt' | 'updatedAt' | 'status'>,
  ): Promise<SeatWritten>;
  /**
   * Seats an INACTIVE owner on their squad again, joined at `joinedAt`, in one write that applies
   * only while the membership is still INACTIVE and still on `seat.squadId`. A null seat when it is
   * not: another request won.
   */
  reactivate(seat: SeatOnSquad, joinedAt: Date): Promise<SeatMove>;
  /** `reactivate` on another squad of the league: the user's one membership there moves to `squadId`, whose lock it takes. */
  reseat(seat: Pick<SquadMembership, 'id'>, squadId: string, joinedAt: Date): Promise<SeatMove>;
  /** Ends an ACTIVE squad membership (INACTIVE), guarded as `reactivate` is. A null seat when it was not ACTIVE. */
  inactivate(seat: SeatOnSquad): Promise<SeatMove>;
}

/** A seat named with the team it sits on, so a writer locks that team and writes only a seat still on it. */
export type SeatOnSquad = Pick<SquadMembership, 'id' | 'squadId'>;

/** A seat just created, with its team's status as the team's row lock read it before the write. */
export interface SeatWritten {
  seat: SquadMembership;
  squadStatus: SquadStatus;
}

/**
 * A guarded seat move: the seat as written, or null when it no longer had the status the move
 * starts from; and the team's status as the team's row lock read it, null when there is no such team.
 */
export interface SeatMove {
  seat: SquadMembership | null;
  squadStatus: SquadStatus | null;
}

export interface SquadOwnerInvitationRepository {
  /**
   * One owner invitation, for its revoke and accept and rereading it after a guarded write.
   * Don't use for: an invitee following their link (`findByCode`).
   */
  findById(id: string): Promise<SquadOwnerInvitation | null>;
  /**
   * Every team's owner invitations in the league, whatever their status, newest first: what a
   * commissioner sees.
   * Don't use for: checking a duplicate invite (`findPendingByLeagueAndEmail`), or one team's
   * invitations (`findBySquad`).
   */
  findByLeague(leagueId: string): Promise<SquadOwnerInvitation[]>;
  /**
   * One team's owner invitations, whatever their status, newest first: what an owner sees of
   * their own team.
   * Don't use for: every team's in the league (`findByLeague`), or one invitation (`findById`).
   */
  findBySquad(squadId: string): Promise<SquadOwnerInvitation[]>;
  /**
   * The owner invitation behind an invite link, for its preview and accept.
   * Don't use for: an invitation the caller holds the id of (`findById`).
   */
  findByCode(inviteCode: string): Promise<SquadOwnerInvitation | null>;
  /** Marks the squad's PENDING invitations REVOKED in one write (#1182); answers how many. */
  revokePendingBySquad(squadId: string): Promise<number>;
  /**
   * The league's pending owner invitation to this address, if any: the duplicate check before a new
   * one is sent. Don't use for: the league's invitation list (`findByLeague`).
   */
  findPendingByLeagueAndEmail(
    leagueId: string,
    email: string,
  ): Promise<SquadOwnerInvitation | null>;
  /**
   * Writes a new owner invitation in `SQUAD_OWNER_INVITATION_INITIAL_STATUS` (PENDING), for sending an
   * invite or a replacement.
   */
  create(
    invitation: Omit<SquadOwnerInvitation, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'acceptedAt' | 'acceptedBy'>,
  ): Promise<SquadOwnerInvitation>;
  /**
   * Moves a PENDING invitation to REVOKED in one guarded write (#2981). Null when it is no longer
   * PENDING: an accept or revoke that committed after the caller's read won.
   */
  revokePending(id: string): Promise<SquadOwnerInvitation | null>;
  /** Moves a PENDING invitation to ACCEPTED by `acceptance.acceptedBy`, guarded as `revokePending` is. */
  acceptPending(id: string, acceptance: { acceptedBy: string; acceptedAt: Date }): Promise<SquadOwnerInvitation | null>;
}

/** A league invitation with who sent it, as the commissioner's invite answers name them; `sender` is null once that account is deleted. */
export interface SentLeagueInvitation extends LeagueInvitation {
  sender: NamedPerson | null;
}

export interface LeagueInvitationRepository {
  /**
   * One league invitation, for its resend, its welcome email and rereading it after a refused accept.
   * Don't use for: an invite link (`findByCode`), or the league's invitation list
   * (`findOutstandingByLeague`).
   */
  findById(id: string): Promise<LeagueInvitation | null>;
  /**
   * The league's outstanding invitations, newest first (#221, #1182): every PENDING invitation,
   * plus email invites that went EXPIRED unaccepted, filtered in SQL, each with its sender.
   * Don't use for: whether an address is already invited (`findPendingByEmails`), or one invitation
   * (`findById`).
   */
  findOutstandingByLeague(leagueId: string): Promise<SentLeagueInvitation[]>;
  /**
   * The league invitation behind an invite link, for its preview, its accept and revoking the link.
   * Don't use for: an invitation the caller holds the id of (`findById`), or a league's own code
   * (`LeagueRepository.findByCode`).
   */
  findByCode(inviteCode: string): Promise<LeagueInvitation | null>;
  /**
   * The league's PENDING invitations to any of the addresses, in one read (#1173).
   * Don't use for: the league's invitation list (`findOutstandingByLeague`).
   */
  findPendingByEmails(leagueId: string, emails: readonly string[]): Promise<LeagueInvitation[]>;
  /** Creates the invitation in `LEAGUE_INVITATION_INITIAL_STATUS` (PENDING), answered with its sender. */
  create(invitation: Omit<LeagueInvitation, 'id' | 'createdAt' | 'updatedAt' | 'status'>): Promise<SentLeagueInvitation>;
  /**
   * `create` for several invitations in one write (#1173), answered in the order given. Each
   * comes with its id, so its invite email can be worked out before either is written (#1357).
   */
  createMany(invitations: readonly Omit<LeagueInvitation, 'createdAt' | 'updatedAt' | 'status'>[]): Promise<SentLeagueInvitation[]>;
  /**
   * Moves a PENDING invitation to REVOKED in one guarded write (#2981). Null when it is no longer
   * PENDING: an acceptance or revoke that committed after the caller's read won.
   */
  revokePending(id: string): Promise<LeagueInvitation | null>;
  /** Gives a PENDING invitation a new code and expiry (a resend), guarded as `revokePending` is, and answers it with its first sender. */
  renewPending(id: string, terms: { inviteCode: string; expiresAt: Date }): Promise<SentLeagueInvitation | null>;
  /**
   * Counts one use of a PENDING invitation (#2405), in the database and only while it is under its
   * `maxUses` (0 is unlimited); its last use marks it ACCEPTED. `invitation` is the row as the
   * caller read it; the count is checked against the row as it stands. Null when it is no longer
   * PENDING or has no use left, so two people taking a one-use link at once seat one.
   * `acceptance` is written for a one-person emailed invite and is null for a shared link, which
   * keeps no acceptor (#2411).
   */
  recordUse(
    invitation: LeagueInvitation,
    acceptance: { acceptedBy: string; acceptedAt: Date } | null,
  ): Promise<LeagueInvitation | null>;
}

// --- Sport & Participant ---

/** What the root admin's participant edit may change that no feed writes: a write of its own, never decided against an override. */
export type ParticipantEdit = Partial<Pick<SportLeagueParticipant, 'shortName' | 'ranking'>>;

/**
 * A participant's own facts a feed writes and a root admin may correct (#3285): its name with its
 * first and last names, its nationality and its status. Each given one is written, an omitted one kept.
 */
export interface ParticipantFactValues {
  name?: string;
  /** Null clears it: a name with no first name. */
  firstName?: string | null;
  lastName?: string | null;
  /** Null clears it: a removed fill of a nationality the feed never stated. */
  nationality?: string | null;
  status?: ParticipantStatus;
}

/** A write of a participant's own facts, saying who writes them (#3285): a feed's carries what it did to the overrides it met. */
export interface ParticipantFactsWrite {
  participantId: string;
  values: ParticipantFactValues;
  enterableFacts: EnterableFactsWrite;
  /** What follows the facts changing (#3910): a new name moves the boards that show it. */
  jobs: readonly BackgroundJobRequest[];
}

/** A provider's id for a participant: the Provider row and the feed's own id (#2096). */
export interface ParticipantFeedId {
  providerId: string;
  externalId: string;
}

export interface SportLeagueParticipantRepository {
  /**
   * One participant's own row, for its root admin page and the fact entries and overrides on it.
   * Don't use for: several participants (`findByIds`) or a sport league's list (`findBySportLeague`).
   */
  findById(id: string): Promise<SportLeagueParticipant | null>;
  /**
   * The participants with these ids, in no set order, for naming the teams and players a field,
   * a board, a pick or an override shows, and the feed writes and tier reads that need their own
   * facts or rankings. An id with no row is left out.
   * Don't use for: one participant (`findById`), a sport league's list (`findBySportLeague`), or
   * only whether they are the league's (`findIdsInLeague`).
   */
  findByIds(ids: readonly string[]): Promise<SportLeagueParticipant[]>;
  /**
   * Which of these participants are the sport league's: what a list of teams sent for one league,
   * or a player whose stats are entered on one of its events, is checked by.
   * Called by: `WeekPollFillService`, `BoxScoreStatEntry`.
   * Don't use for: what the participants are called or hold (`findByIds`).
   */
  findIdsInLeague(sportLeagueId: string, ids: readonly string[]): Promise<Set<string>>;
  /**
   * These participants' names, by name, then id. One read; none for no ids. Called by:
   * `SeasonSlotSeatsReader`, for the Season's teams a bracket seat can take; `SportLeaguePageReader`,
   * for the field, rosters and champions the league pages show; `OfferingParticipantsReader`, for the
   * teams behind Create contest's Covers count (#3453).
   * Don't use for: anything else of a participant (`findByIds`).
   */
  findNamesInOrder(ids: readonly string[]): Promise<Array<{ id: string; name: string }>>;
  /**
   * A sport league's participants (#1853), loaded test data alike (#3871): best rank first,
   * unranked last, then by name. Never paged.
   * Don't use for: participants known by id (`findByIds`).
   */
  findBySportLeague(sportLeagueId: string): Promise<SportLeagueParticipant[]>;
  /**
   * The league's participants as its Participants page lists them (#1865), by name. One read.
   * Called by: `SportLeaguePageReader`.
   * Don't use for: the participants a member picks among, by ranking (`findBySportLeague`).
   */
  findForLeaguePage(sportLeagueId: string): Promise<Array<SportLeaguePageParticipant['participant']>>;
  /** Re-ranks participants of the sport league, all or none. */
  updateRankings(sportLeagueId: string, rankings: readonly ParticipantRanking[]): Promise<void>;
  /** Participants per sport league, for each id asked about (0 where none). */
  countBySportLeagues(sportLeagueIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * The root admin's edit of a participant's columns no feed writes: each given field is written, an
   * omitted one kept, with what follows the edit (#3910: a new short name moves the boards showing it).
   */
  edit(id: string, edit: ParticipantEdit, jobs: readonly BackgroundJobRequest[]): Promise<SportLeagueParticipant>;
  /**
   * Writes a participant's own facts as their source says (#3285), with what a feed's write did to
   * the standing overrides it met, in the caller's unit of work: a root admin's entry or the
   * removal of one, or the feed's held-out value written back.
   */
  writeFacts(write: ParticipantFactsWrite): Promise<void>;
  /**
   * Takes the row of a participant about to be deleted (#1400), in the caller's unit of work, so no
   * event field can add them between the caller's checks and the delete. False when no such
   * participant exists.
   * Called by: `ParticipantService.delete`.
   * Don't use for: a write of a participant's facts (`lockForFacts`).
   */
  lockForDelete(id: string): Promise<boolean>;
  /**
   * Deletes the participant and their provider identities (#1400). In the caller's unit of work,
   * which holds their row (`lockForDelete`) and has made sure that no event field holds them and
   * that no override stands on them: their keys refuse the delete otherwise.
   * Called by: `ParticipantService.delete`.
   */
  delete(id: string): Promise<void>;
  /**
   * Takes the rows of participants whose own facts the caller is about to write (#3285), in id
   * order in one statement, in the caller's unit of work.
   * Called by: `ProviderRemapService`, for the players a switch maps.
   * Don't use for: a write that decides against the standing overrides, which reads them under the
   * same lock (`AdminOverrideRepository.standingOverridesToWrite`), or a delete (`lockForDelete`).
   */
  lockForFacts(ids: readonly string[]): Promise<void>;
  /**
   * What a provider's feed says of participants it already maps (#1183, #1865): each changed
   * participant's values written, what the write did to the standing overrides of their own facts
   * (#3285), and every listed mapping seen at `seenAt`, in one statement for the mappings. In the
   * caller's unit of work.
   */
  refreshFedParticipants(refresh: FedParticipantsRefresh): Promise<void>;
  /**
   * The participants a provider's feed names for the first time in a sport league (#1850): each
   * created with its chosen id and its mapping to the Provider row, seen at `seenAt`, with the new
   * mappings' follow-up `jobs` (#2069). Each is mapped by its own id too at every other provider in
   * `ourKeysProviderIds`. In the caller's unit of work.
   */
  addFedParticipants(add: FedParticipantsAdd, jobs: readonly BackgroundJobRequest[]): Promise<void>;
}

/** The participant columns a provider's feed sets; a status only where the feed states one (#2356). */
export interface FedParticipantValues {
  name: string;
  firstName: string | null;
  lastName: string | null;
  nationality: string | null;
  abbreviation: string | null;
  status?: ParticipantStatus;
}

/** The columns of a participant one feed write changes: only those that differ and that no standing override holds out (#3285). */
export type FedParticipantChange = Partial<Pick<FedParticipantValues, 'name' | 'firstName' | 'lastName' | 'nationality' | 'abbreviation' | 'status'>>;

/** `SportLeagueParticipantRepository.refreshFedParticipants`'s write. */
export interface FedParticipantsRefresh {
  changed: ReadonlyArray<{ participantId: string; values: FedParticipantChange }>;
  /** The feed's write of participants' own facts, and what it did to their standing overrides (#3285). */
  enterableFacts: FedFactsWrite;
  seenMappingIds: readonly string[];
  seenAt: Date;
  /** What follows the changed values (#3910): a new name moves the boards that show it. */
  jobs: readonly BackgroundJobRequest[];
}

/** `SportLeagueParticipantRepository.addFedParticipants`'s write. */
export interface FedParticipantsAdd {
  sportLeague: { id: string; participantType: ParticipantType };
  participants: ReadonlyArray<{ participantId: string; providerRowId: string; externalId: string; values: FedParticipantValues }>;
  /** The Provider rows naming our own ids that the league reads (`SportLeagueSyncReader.findOurKeysProviderIds`). */
  ourKeysProviderIds: readonly string[];
  seenAt: Date;
}

/** A sport league's mapping of a feed participant (`findFedMappings`): which of ours a provider's id names. */
export interface FedParticipantMapping {
  id: string;
  participantId: string;
  /** The Provider row's id. */
  providerId: string;
  externalId: string;
}

/** Which of our participants one of a provider's identifiers names. */
export type ParticipantAtProvider = Pick<SportLeagueParticipantProviderMapping, 'participantId' | 'externalId'>;

/** A participant and a provider (Provider row id) it holds no id at (#3288). */
export interface ParticipantWithoutProviderId {
  participantId: string;
  participantType: ParticipantType;
  providerId: string;
}

/** A participant's id at a provider, to add where the participant has none there (#3288). */
export interface ParticipantProviderIdRow extends ParticipantWithoutProviderId {
  externalId: string;
}

export interface SportLeagueParticipantProviderMappingRepository {
  /**
   * The provider id shown for each participant of the league, by the participant's id: of two
   * providers' ids the latest made; a participant with none is absent. One read.
   * Called by: `SportLeaguePageReader`, for the Participants page.
   * Don't use for: some of them (`findShownIds`); the id at one provider (`findByProviderAndSportLeague`).
   */
  findShownIdsOfLeague(sportLeagueId: string): Promise<ReadonlyMap<string, ShownProviderId>>;
  /**
   * `findShownIdsOfLeague` for these participants of the league alone. One read.
   * Called by: `SportLeaguePageReader`, for an event's field.
   * Don't use for: every participant of a league (`findShownIdsOfLeague`).
   */
  findShownIds(sportLeagueId: string, participantIds: readonly string[]): Promise<ReadonlyMap<string, ShownProviderId>>;
  /**
   * The league's participants holding no id at one of these providers, one row for each provider
   * missing, by participant id: one a provider made from its own document holds that id there and
   * is not answered for it. One read however many providers.
   * Called by: `ProviderIdentityMappingService`.
   * Don't use for: the ids held (`findByProviderAndSportLeague`, `findByParticipant`).
   */
  findWithoutIdAtProviders(sportLeagueId: string, providerIds: readonly string[]): Promise<ParticipantWithoutProviderId[]>;
  /**
   * Adds each of these ids in the league where the provider's id is not mapped yet, in one write,
   * and answers how many it added. The caller names only participants holding no id at the
   * provider (`findWithoutIdAtProviders`).
   * Called by: `ProviderIdentityMappingService`, `ProviderRemapRows`.
   * Don't use for: a root admin's or a sync's mapping of one participant (`bind`).
   */
  addMissingProviderIds(sportLeagueId: string, rows: readonly ParticipantProviderIdRow[]): Promise<number>;
  /**
   * Whether any provider knows the participant (#3285): whether a feed writes its facts.
   * Called by: `ParticipantFactEntries`.
   * Don't use for: which providers do (`findByParticipant`).
   */
  hasMapping(participantId: string): Promise<boolean>;
  /**
   * Each of these teams' id at the provider one of its league's provider mappings is to, by the
   * team's participant id: what that provider's seeds and games name it by. No constraint holds a
   * team to one id per provider (the unique key is the id per league), so a team mapped twice takes
   * its lowest, as the sync's unlisted-team report does; a seed naming the other leaves its seat
   * empty for review. A team with none is not in the answer. One read. Called by:
   * `SeasonSlotSeatsReader`.
   * Don't use for: the participant an id names (`findFedMappings`).
   */
  findTeamFeedIds(participantIds: readonly string[], sportLeagueProviderMappingId: string): Promise<ReadonlyMap<string, string>>;
  /**
   * Every id these teams have at that provider, each with its team: a team mapped twice has both,
   * since a feed's game may name either. One read. Called by: `SyncSlotsReader`, telling a
   * conference's games from another's (#2052).
   * Don't use for: the one id a team is shown or seated by (`findTeamFeedIds`).
   */
  findEveryTeamFeedId(participantIds: readonly string[], sportLeagueProviderMappingId: string): Promise<Array<{ participantId: string; externalId: string }>>;
  /**
   * Every id a provider, by its code, gives those of these competitors that are the sport league's
   * own. One read; none for no competitors.
   * Returns: each id with its competitor, by id; a competitor of another league left out.
   * Called by: the events owner, for the teams on several events' fields as the provider names them.
   * Don't use for: the ids at one league's mapping (`findEveryTeamFeedId`, `findTeamFeedIds`).
   */
  findFeedIdsInLeague(providerCode: ProviderCode, sportLeagueId: string, participantIds: readonly string[]): Promise<Array<{ participantId: string; externalId: string }>>;
  /**
   * The id a provider, by its code, gives each of these competitors, whichever league each is in: one
   * with two takes its lowest, as `findTeamFeedIds` does. One read; none for no competitors.
   * Returns: the id by its competitor's, one with none left out.
   * Called by: the events owner, to name the teams a feed left off an event's field.
   * Don't use for: the id at one league's mapping (`findTeamFeedIds`), or every id (`findFeedIdsInLeague`).
   */
  findFeedIdOfEach(providerCode: ProviderCode, participantIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The teams these ids name at the provider one of a league's provider mappings is to, each with
   * its name. An id that names no team of the league is not in the answer. One read; none for no
   * ids. Called by: `SeasonSlotGamesService`, naming the teams of the feed games it lists.
   * Don't use for: a sync's match of a feed's ids (`findFedMappings`), or a team's id (`findTeamFeedIds`).
   */
  findTeamsOfFeedIds(at: { sportLeagueId: string; sportLeagueProviderMappingId: string }, externalIds: readonly string[]): Promise<Array<{ externalId: string; participantId: string; name: string }>>;
  /**
   * The participant's provider ids, for its root admin page.
   * Don't use for: matching a feed's ids during a sync (`findByExternalIdsOnEvent`).
   */
  findByParticipant(participantId: string): Promise<SportLeagueParticipantProviderMapping[]>;
  /**
   * Which participants of one kind these ids of a provider name in the sport league, by the
   * provider's id: a team league's rostered players as well as its teams (#2025). An id nothing of
   * the kind is mapped from is left out. One read however many ids, and no ids read nothing.
   * Returns: one participant id a feed id.
   * Called by: `GamePlayerStatWriter`, for the players and the teams a box score's lines name.
   * Don't use for: a league's own competitors alone (`findByExternalIdsInLeague`,
   * `findByExternalIdsOnEvent`).
   */
  findOfKindInLeague(asked: { sportLeagueId: string; providerCode: ProviderCode; participantType: ParticipantType; externalIds: readonly string[] }): Promise<ReadonlyMap<string, string>>;
  /**
   * Which participants these identifiers of a provider name in the sport league of the event being
   * synced (#1853): a feed id names one participant per sport league. The provider is named by its
   * Provider code, as a sync knows it from the adapter (#2040). Only the league's own competitors, of
   * its participant type: a team league's rostered players are left out (#2025). For a sync or a
   * read of one event's feed: its games, runners and rounds.
   * Don't use for: a read of a whole Season's feed, which has the league and may run before the event
   * is made (`findByExternalIdsInLeague`); one participant's ids (`findByParticipant`); or every
   * mapping of the league (`findByProviderAndSportLeague`).
   */
  findByExternalIdsOnEvent(sportEventId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<ParticipantAtProvider[]>;
  /**
   * As `findByExternalIdsOnEvent`, in the sport league named: a week's poll, which the events sync
   * stores on the run that makes the week's event (#2165).
   * Don't use for: one event's feed (`findByExternalIdsOnEvent`), or every mapping of the league
   * (`findByProviderAndSportLeague`).
   */
  findByExternalIdsInLeague(sportLeagueId: string, providerCode: ProviderCode, externalIds: readonly string[]): Promise<ParticipantAtProvider[]>;
  /**
   * Every mapping a provider has for the participants of one sport league, in one read. Never paged.
   * Don't use for: one participant's ids (`findByParticipant`), or matching a sync's feed ids,
   * which reads only those (`findByExternalIdsOnEvent`).
   */
  findByProviderAndSportLeague(providerId: string, sportLeagueId: string): Promise<SportLeagueParticipantProviderMapping[]>;
  /**
   * Binds a provider identity to a participant. A provider identity maps to one participant per
   * sport league and kind, so an identity already bound to another of the league's participants
   * moves here. Null when `providerId` names no Provider row. `jobs`, the mapping's follow-ups
   * (#2069), are written in the caller's unit of work with it.
   */
  bind(mapping: Omit<SportLeagueParticipantProviderMapping, 'id' | 'createdAt' | 'updatedAt'>, jobs?: readonly BackgroundJobRequest[]): Promise<SportLeagueParticipantProviderMapping | null>;
  /**
   * The sport league's mappings of these feed ids, by the Provider row that names each (#2040),
   * of the league's participant type only (a team league's rostered players carry feed ids too,
   * #2025), in one read.
   * Called by: `IngestionPersistence`, for the participants a feed lists.
   */
  findFedMappings(sportLeague: { id: string; participantType: ParticipantType }, externalIdsByProviderId: ReadonlyMap<string, readonly string[]>): Promise<FedParticipantMapping[]>;
}

// --- Contest ---

/**
 * The one port for `Contest` (#247 merged the contest-management copy into it). `create` is
 * called by the one creation path, `ContestManagementService.createContest` (#245).
 */
/** A Season slot named with its Season: the pair a contest's slot rows are indexed by. */
export interface SeasonSlotOfSeason {
  seasonSlotId: string;
  sportLeagueSeasonId: string;
}

/** What one contest's leaderboard is computed from, as versions (`ContestRepository.findLeaderboardInputVersions`). */
export interface ContestLeaderboardInputVersions {
  contestId: string;
  contestUpdatedAt: Date;
  /** How many entries it holds: a removed entry changes the board though no row's time moves. */
  entryCount: number;
  /** The latest `updatedAt` of the contest's entries; null while it has none. */
  latestEntryUpdatedAt: Date | null;
  /** The latest `updatedAt` of its entries' slot rows (a week submitted or sent back to draft); null while none. */
  latestEntrySlotUpdatedAt: Date | null;
  /** The latest `updatedAt` of the standings settlement froze, by slot or for the contest; null while none. */
  latestStandingUpdatedAt: Date | null;
  /**
   * The latest `updatedAt` of the teams entered in it (#3910): a board shows each entry's team
   * name, and a rename moves the team's row alone. Read over the teams of its league entered in any
   * contest the read asks for, so a read of several contests of one league can see a team entered
   * in another of them: that only computes a board again, never keeps a stale one. Null while none.
   */
  latestTeamUpdatedAt: Date | null;
  /**
   * Its sport league's `updatedAt` (#3914): a week of an event that stores no name is worded from
   * its league's name ("NFL Week 15"), and a root admin's edit is the only writer of the league's
   * row (its settings, its switch, its current Season at a Season's turn), so the time moves only on
   * those rare edits, never on a sync.
   */
  sportLeagueUpdatedAt: Date;
  /**
   * The events its covered slots are played in, each with its results version, its schedule
   * version (#3114: a kickoff, start or lock that moved, which can move when picks are revealed; and since #3910 and #3914 a name a board shows: a
   * participant on its field, raised by the RAISE_PARTICIPANT_EVENT_VERSIONS job, the event's own, or
   * a seed group's this Season), and its field version (#3910: a tier or price, #3688).
   * No participant is read: the read is one row per event however big its field.
   */
  events: { sportEventId: string; resultsVersion: number; scheduleVersion: number; fieldVersion: number }[];
}

/** A squares contest and the Game it is played on, by their ids (`ContestRepository.findSquaresOnGames`). */
export interface SquaresContestOnGame {
  id: string;
  sportEventRoundMatchGameId: string;
}

/** A ranked pick'em contest of a sport league not yet final (set up, open or live), as the provider switch gate names it (#2567). */
export interface UnfinishedRankedContest {
  id: string;
  name: string;
  rankedTopN: number;
}

/** A Season slot as its settle job names it to the contests it is due on (#4553). */
export interface SeasonSlotDue {
  seasonSlotId: string;
  /** The revision the slot's results must be settled at, read by the caller before this. */
  resultsRevision: number;
  /** Whether the slot is COMPLETED or CANCELLED: a slot still being played is due only where it was taken in before. */
  finished: boolean;
}

export interface ContestRepository {
  /**
   * The contest's own columns, joining nothing and remembered for the request; null when there is
   * none (#3986, #2089): for whose league it is in, its name, type or status.
   * Don't use for: its slots or events (`findWithCoverageById`).
   */
  findRowById(id: string): Promise<ContestRow | null>;
  /**
   * The contest's own row and the Season slots it covers, in play order, with the events they are
   * played in (#3986); null when there is none: for settling it or naming one of its slots.
   * Don't use for: a check of its row alone (`findRowById`), or whether it takes or shows picks
   * (`findWithDrawById`).
   */
  findWithCoverageById(id: string): Promise<ContestWithCoverage | null>;
  /**
   * The contest with its coverage, its league's status, its draw and its squares Game, remembered
   * for the request; null when there is none (#3986): for whether it takes entries and picks,
   * whether it shows them, and when it closes. The pick rooms, the boards and opening it read it.
   * Don't use for: a check of its row (`findRowById`) or of its slots alone (`findWithCoverageById`),
   * or a contest page, which also names its sport (`findWithSportById`).
   */
  findWithDrawById(id: string): Promise<ContestWithDraw | null>;
  /**
   * The contest as its page shows it, with its draw and its Season's sport; null when there is none
   * (#3986). One statement, joined.
   * Don't use for: anything but answering a contest on its page (`findWithDrawById`).
   */
  findWithSportById(id: string): Promise<ContestWithSport | null>;
  /**
   * What the contest status check works out a contest's times from (#4095): its draw, and its covered
   * slots' statuses and times in play order, which its lock is worked out from; null when there is
   * none. One statement, joined. An open contest page asks it, about once a half minute near the lock.
   * Don't use for: loading a contest (`findWithSportById`), its status or last change (`findRowById`), or
   * whether it takes entries or picks (`findWithDrawById`).
   * Returns: the contest's type, draw, squares Game and its covered slots' statuses and times; no event, no slot's name and no entry.
   */
  findStatusSourceById(id: string): Promise<ContestStatusSource | null>;
  /**
   * The teams holding an entry in the contest, by squad id, each with whether one of its entries has
   * entered (#3437): entered is what its type says (`ContestTypeDefinition.enteredBy`), the rule the entry list
   * counts entered teams by (#4151). Two reads, however many entries; empty for a contest that is gone.
   * Called by: `SquadsYetToEnterReader`, which names the teams still to enter.
   * Don't use for: the entries themselves (`ContestEntryRepository.findListedTo`).
   */
  findSquadsHoldingEntries(contest: Pick<ContestRow, 'id' | 'typeDefinition'>): Promise<ReadonlyMap<string, { hasEntered: boolean }>>;
  /**
   * `findRowById` for several contests in one read, missing ones left out (#1315, #3986): for the
   * payment history, which names the contest each expansion was for.
   * Don't use for: computing their boards (`findWithDrawByIds`).
   */
  findRowsByIds(ids: readonly string[]): Promise<ContestRow[]>;
  /**
   * `findWithDrawById` for several contests in one read, missing ones left out (#1315, #3986): for
   * the boards computed together, each of which reads its own contest.
   * Don't use for: their names, types or statuses alone (`findRowsByIds`).
   */
  findWithDrawByIds(ids: readonly string[]): Promise<ContestWithDraw[]>;
  /**
   * What each contest's leaderboard is computed from, as versions (#3114): the contest's own
   * `updatedAt`, its latest entry's, and each covered event with its results version
   * (`SportEvent.resultsVersion`). One statement however many contests; a contest that is gone is
   * left out. The leaderboard cache's key read, and nothing else.
   */
  findLeaderboardInputVersions(contestIds: readonly string[]): Promise<ContestLeaderboardInputVersions[]>;
  /**
   * The league's OPEN contests, newest first, each with its name and what decides whether it still
   * takes entries (#3978). Called by the plan usage (`ContestService.listOpenContestUsage`).
   * Returns: the contest's own name, type and status, its league's status and its draw time; no
   * preset, Season or event.
   * Loads: its covered slots' statuses and locks, and a squares contest's Game, because entries
   * close at the first of those locks and no status says so.
   * Don't use for: their names alone (`findOpenByLeague`), or the league's contest list
   * (`findCurrentByLeague`).
   */
  findOpenWindowsByLeague(leagueId: string): Promise<OpenContestWindow[]>;
  /**
   * The OPEN and ACTIVE contests the team holds an entry in, newest first, each as its pick
   * windows read it (#3978, #3980). Called by the viewer's entries
   * (`ContestService.listMyLeagueEntries`), which says of each entry whether its picks are in on
   * the contest's current slot and, in a live contest picked slot by slot, which slot waits for them.
   * Returns: the contest's own row, its league's status and its draw, which a pick window turns
   * on; no name is shown from it.
   * Loads: its covered slots with their statuses, locks and events, because the current slot and
   * the slot taking picks are worked out from them; a squares contest's Game.
   * Don't use for: the contests a league runs, entered or not (`findCurrentByLeague`).
   */
  findCurrentEnteredBySquad(squadId: string): Promise<ContestWithDraw[]>;
  /**
   * How many of each league's contests are in a status a league counts as active
   * (`ACTIVE_LEAGUE_CONTEST_STATUSES`), in one read, for the root admin's Customers grid.
   * Returns: a count per league id; a league with none is absent from the map.
   * Called by: `CustomerService.listLeagues`.
   * Don't use for: whether a league has any contest (`hasAnyInLeague`).
   */
  countActiveByLeagues(leagueIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Whether the league has any contest at all, a Set up draft included: its setup guide's last step,
   * and a contest list with nothing in it saying whether the league is new to contests
   * (`ContestService.listCurrentContests`).
   * Don't use for: how many are active (`countActiveByLeagues`).
   */
  hasAnyInLeague(leagueId: string): Promise<boolean>;
  /**
   * The league's current contests (#1161), newest first: DRAFT, OPEN and ACTIVE, less any DRAFT
   * that can never open (#1217): one with an event COMPLETED or CANCELLED, and one with a covered
   * slot whose lock has passed by `now` (#3078). A DRAFT with no events stays, and so does a
   * squares draft with its game, which closes later. Called by the league's contest list
   * (`ContestService.listCurrentContests`).
   * Returns: what a list row shows of the contest, its sport, its Season's and sport league's
   * names, its league's status, its draw and a squares contest's Game; not its presets or dates.
   * Loads: every slot each contest covers, in play order, with its event, status, lock, start, kind
   * and week alone, because which event is a contest's first is decided by the play order of them
   * all, and an OPEN contest takes entries only while every event's slots have their lock. A Season
   * slot is read once however many of the contests cover it (#4146).
   * Don't use for: what already runs on a set of slots (`findRunningShapesByLeague`), or one
   * contest (`findWithSportById`).
   *
   * Due: a draft's covered slot lock passes: the lock is a time no status holds, and the draft leaves the current list then.
   */
  findCurrentByLeague(leagueId: string, now: Date): Promise<ListedContest[]>;
  /**
   * The league's current contests as `findCurrentByLeague` counts them, each as the
   * one-contest-per-format rule reads it (`contestsRunningOnSlots`, #3986): id, type, preset,
   * covered Season slots and Game, newest first. For a check of what the league already runs.
   * Don't use for: listing contests on a page (`findCurrentByLeague`).
   *
   * Due: a draft stops counting as current once its covered slot's lock time passes, as in `findCurrentByLeague`.
   */
  findRunningShapesByLeague(leagueId: string, now: Date): Promise<RunningContestShape[]>;
  /**
   * The league's contests open for entries, oldest first, by id and name only: the welcome email lists them (#903).
   * Don't use for: what decides whether each still takes entries (`findOpenWindowsByLeague`), or the
   * league's contest list (`findCurrentByLeague`).
   */
  findOpenByLeague(leagueId: string): Promise<Array<Pick<Contest, 'id' | 'name'>>>;
  /**
   * The different sports leagues of the league's contests of one championship year (#947), drafts
   * included (a deleted contest is gone, so it no longer counts): what the plan's sports leagues a
   * year counts.
   */
  findSportLeagueIdsByYear(leagueId: string, championshipYear: number): Promise<string[]>;
  /** The same for every championship year the league has a contest in, by year. */
  findSportLeagueIdsOfEveryYear(leagueId: string): Promise<ReadonlyMap<number, string[]>>;
  /**
   * The event's contests in any of these statuses, with their draws, oldest first: for which of
   * them close now or at a moved lock.
   * Don't use for: whom a change of the event is told (`findCoveringEvent`), or the live contests a
   * standings email may go to (`findLiveIdsOnEvent`).
   */
  findBySportEvent(sportEventId: string, statuses: readonly Contest['status'][]): Promise<ContestWithDraw[]>;
  /**
   * The event's contests in any of these statuses, with the slots each covers, oldest first: whom a
   * change of the event, or of one of its slots' tiebreaker games, is told.
   * Don't use for: when a contest's picks close, which its draw and squares Game decide
   * (`findBySportEvent`), or one email's live contests (`findLiveIdsOnEvent`).
   */
  findCoveringEvent(sportEventId: string, statuses: readonly Contest['status'][]): Promise<ContestWithCoverage[]>;
  /**
   * The ids of the event's ACTIVE contests of any of these contest types, oldest first (#3986,
   * #4003): which contests' standings emails a results write may owe, each then checked in a job of
   * its own.
   * Don't use for: anything else of the event's contests (`findBySportEvent`).
   */
  findLiveIdsOnEvent(sportEventId: string, contestTypes: readonly ContestType[]): Promise<string[]>;
  /**
   * The squares contests in any of these statuses played on any of these Games (#2019), oldest
   * first, each by its id with its Game, in one read however many Games: a decided Game's settle
   * job and a score correction's check read them.
   * Don't use for: a squares contest's own details (`findWithDrawById`).
   */
  findSquaresOnGames(gameIds: readonly string[], statuses: readonly Contest['status'][]): Promise<SquaresContestOnGame[]>;
  /**
   * What calling a single game off reaches (#3284, #3830): the standing (not voided) picks on its
   * match and the contests they are in, since a pick on it then counts for nothing, and the squares
   * contests in any of `squaresStatuses` on its Game 1, which the cancellation ends. One read,
   * whatever the number of picks: an entry holds at most one pick on a match. The one statement
   * answers a row per contest reached, so its payload grows with the contests on a popular game;
   * Prisma cannot give the three counts in one statement without raw SQL, so if that payload ever
   * shows in a profile, the trade is back to two count statements.
   *
   * Cases:
   * - with-game-one: the picks on the match, and the squares contests on its Game 1
   * - no-game-one: the picks on the match alone, for a match with no Game 1
   */
  countCancellationReach(input: { sportEventRoundMatchId: string; gameOneId: string | null; squaresStatuses: readonly Contest['status'][] }): Promise<{ pickContestCount: number; pickCount: number; squaresContestCount: number }>;
  /**
   * The contests one Season slot is due on (#4553), oldest first, each by id with its name, in one
   * read however many cover it: every contest past DRAFT covering the slot that last took it in at
   * a revision below `resultsRevision`, and, once the slot is `finished`, every one that never took
   * it in, but a contest played on one Game (squares), whose first settle is its Game's. The slot's
   * settle job lists them as its items. None for a slot that does not exist.
   * Called by: `ContestSettlementService.contestsDueOnSlot`.
   * Don't use for: how many there are (`countDueOnSeasonSlot`), or every contest a slot runs
   * (`countCoveringSeasonSlot`).
   * Cases:
   * - finished: taken in at a lower revision, or never taken in
   * - in-play: taken in at a lower revision only
   */
  findDueOnSeasonSlot(slot: SeasonSlotDue): Promise<{ id: string; name: string }[]>;
  /**
   * How many contests `findDueOnSeasonSlot` lists for the slot: what the settle job's close asks
   * before it resolves the slot's correction findings. One count.
   * Called by: `ContestSettlementService.countDueOnSlot`.
   * Cases:
   * - finished: taken in at a lower revision, or never taken in
   * - in-play: taken in at a lower revision only
   */
  countDueOnSeasonSlot(slot: SeasonSlotDue): Promise<number>;
  /**
   * How many contests in any of these statuses one Season slot runs (those covering it, but a
   * contest played on one Game), and how many leagues they are in: what a root admin is told a slot's start takes live (#3300). One count,
   * however many cover it.
   * Don't use for: the boards a field row's change moves (`countOnEvent`).
   */
  countCoveringSeasonSlot(seasonSlotId: string, statuses: readonly Contest['status'][]): Promise<ContestReach>;
  /**
   * How many contests in one of `statuses` cover a slot the event is played in, and how many
   * leagues they are in: the boards a field row's change moves (#3300, #3114). One count.
   * Don't use for: what a slot's start takes live (`countCoveringSeasonSlot`).
   */
  countOnEvent(sportEventId: string, statuses: readonly Contest['status'][]): Promise<ContestReach>;
  /**
   * What finishing the slot reaches (#3300): `settles`, the contests `countCoveringSeasonSlot`
   * counts for it and the leagues they are in, and `finishes`, those of them whose every other
   * covered slot is already over, so they go final with it. Two counts, however many cover it.
   */
  countFinishingWithSeasonSlot(seasonSlotId: string, statuses: readonly Contest['status'][]): Promise<SlotFinishReach>;
  /**
   * The contests on any of the events, each once with its coverage, oldest first (#1255): for the
   * commissioner notices sweep, which leagues already run a contest on a set of slots.
   * Don't use for: one league's notices job (`findLeagueContestsOnSportEvents`).
   */
  findBySportEvents(sportEventIds: readonly string[]): Promise<ContestWithCoverage[]>;
  /**
   * One league's contests on any of the events, each once with its coverage, oldest first (#2850):
   * a league's commissioner notices job reads only its own league's.
   * Don't use for: every league's contests on the events (`findBySportEvents`), or a league's
   * completed one-event contests (`findLeagueCompletedOneEventContests`).
   */
  findLeagueContestsOnSportEvents(leagueId: string, sportEventIds: readonly string[]): Promise<ContestWithCoverage[]>;
  /**
   * One league's completed contests that cover one of these events and no other (#3955), each as
   * its id and name, oldest first: the contests a C1 or C2 names last year's winners of, on the
   * event's previous edition. A season contest that included the edition made no one its winner.
   * Don't use for: a league's contests on the events, any status or coverage
   * (`findLeagueContestsOnSportEvents`).
   */
  findLeagueCompletedOneEventContests(leagueId: string, sportEventIds: readonly string[]): Promise<Array<Pick<Contest, 'id' | 'name'>>>;
  /**
   * The draft contests created by `createdBy` covering a Season slot, not cancelled, whose stored
   * lock falls after `locksAfter` and by `locksBy` (#1170, #2694, #3078), oldest first, across
   * leagues: never a start or the feed's status. The "contest not open" sweep reads them, never
   * every draft; a draft on a later slot of an event already under way is read by that slot.
   * Don't use for: one league's drafts (`findLeagueDraftsLockingBy`).
   * Due: a draft whose covered slot locks within the window: the draft-event notice tells its commissioner.
   */
  findDraftsLockingBy(query: { locksAfter: Date; locksBy: Date; createdBy: Date }): Promise<ContestWithDraw[]>;
  /**
   * The same drafts of one league (#2850): a league's commissioner notices job reads only its own.
   * Don't use for: every league's drafts, as the sweep asks (`findDraftsLockingBy`).
   * Due: a draft whose covered slot locks within the window: the draft-event notice tells its commissioner.
   */
  findLeagueDraftsLockingBy(leagueId: string, query: { locksAfter: Date; locksBy: Date; createdBy: Date }): Promise<ContestWithDraw[]>;
  /**
   * The ids of the open or live Sweepstakes (random draw) contests still undrawn, with an entry,
   * a covered slot of which (not cancelled) locked by `now` (#2700, #3078), however long ago
   * (#3107): one the worker missed or a short field held up is drawn whenever it can be. The
   * automatic draw sweep reads only these; its job works out each contest's own cutoff again
   * before it draws.
   * Due: a sweepstakes whose covered slot's lock has passed and that is still undrawn: the draw runs.
   */
  findSweepstakesDueForDraw(now: Date): Promise<string[]>;
  /**
   * The ids of the contests whose next reminder check has come (#1170), any status, oldest check
   * first: the entry reminder sweep reads only these, and queues one job per contest (#2848).
   * Due: a contest's next reminder check has come: the reminder job runs it.
   */
  findReminderCheckIdsDue(now: Date): Promise<string[]>;
  /**
   * The contest, when its next reminder check has come by `now` (#2848): what one contest's
   * reminder job reads. Null when the contest is gone, or its check is cleared or still ahead, as
   * when another try has already checked it. A contest no longer OPEN or ACTIVE is answered once,
   * so the job clears its check.
   * Don't use for: which contests are due (`findReminderCheckIdsDue`), or a contest whatever its
   * reminder check (`findWithDrawById`).
   * Due: a contest's next reminder check has come: the reminder job runs it.
   */
  findReminderCheckDue(contestId: string, now: Date): Promise<ContestWithDraw | null>;
  /**
   * Sets when one contest's reminders are next checked, or clears it with null (#1170), when its
   * check is still at or before `sweptAt`, the time its job read it: a recheck made while the job
   * ran is kept, so the next sweep looks with the new time.
   * Due: a contest's next reminder check has come: the sweep that schedules the next one claims it.
   */
  scheduleReminderCheck(check: ReminderCheck, sweptAt: Date): Promise<void>;
  /**
   * Has the entry reminder sweep look again at `at` at the OPEN and ACTIVE contests on the event,
   * because its games or times changed (#1170). A contest already set to look at `at` is left as it
   * is, so a retry writes nothing. One write.
   * Don't use for: a change that reaches every contest (`recheckRemindersOfOpenContests`).
   */
  recheckRemindersOnEvent(sportEventId: string, at: Date): Promise<void>;
  /**
   * Has the entry reminder sweep look again at `at` at every OPEN and ACTIVE contest, because the
   * reminder hours changed (#1366). A contest already set to look at `at` is left as it is, so a
   * retry writes nothing. One write.
   * Don't use for: a change to one event (`recheckRemindersOnEvent`).
   */
  recheckRemindersOfOpenContests(at: Date): Promise<void>;
  /**
   * Creates the contest unless the league's plan has no room for its sports league in its season
   * (#947), or the league already runs it (#3460, #3468): under the league's row lock, the championship
   * year's sports leagues are counted as `findSportLeagueIdsByYear` does, and the league's current
   * contests as `findCurrentByLeague` reads them as of `now` are matched by `contestsRunningOnSlots`,
   * so two contests racing for the last sports league, or for the same slots, cannot both be made.
   * A contest of the same preset there answers `alreadyRunning`; one of another preset that is not
   * in `confirmedSameFormatContestIds` answers `sameFormatRunning`.
   * Due: a draft stops counting as running once its covered slot's lock time passes, which no
   * status records, as in `findCurrentByLeague`.
   */
  create(contest: ContestCreate, limits: ContestYearLimits, now: Date, confirmedSameFormatContestIds: readonly string[]): Promise<ContestCreateResult>;
  /**
   * Sets the Season slots the contest covers to `seasonSlotIds` (#2014), resolved again as at
   * creation, but only while the contest is in one of the `whileIn` statuses. In one transaction
   * under the contest row lock, which every entry write takes and opening's status write waits on: the
   * status is read under the lock, and each entry gets a DRAFT status row for every added event
   * and loses its status row and its picks (roster and game picks) on every event it no longer
   * covers. `leagueId` is the contest's league, whose row lock is taken first, as create takes it
   * (an id of another league's contest is refused, changing nothing), so the new slots are matched
   * against the league's other current contests (`contestsRunningOnSlots`, #3460, #3468, as of `now`)
   * with none made or moved meanwhile. Answers `replaced`; `notInStatus`, changing nothing, for a
   * contest that had moved out of `whileIn`; `alreadyRunning` with the league's contest of the same
   * preset on them; or `sameFormatRunning` with its contests of other presets there that are not in
   * `confirmedSameFormatContestIds`.
   * Due: a draft stops counting as running once its covered slot's lock time passes, which no
   * status records, as in `findCurrentByLeague`.
   */
  replaceCoveredSlots(id: string, leagueId: string, seasonSlotIds: readonly string[], whileIn: readonly Contest['status'][], now: Date, confirmedSameFormatContestIds: readonly string[]): Promise<CoveredSlotsReplaceResult>;
  /**
   * The one write of a contest's status (#3160): moves every one of `ids` still in one of the
   * move's `from` statuses to its `to` (with its start or end time), in one guarded write (#1199).
   * Answers the ids this call moved, so two runs of the same move (a provider re-sending an event)
   * cannot both apply it. The move is a declared one of `CONTEST_STATUS_MOVES`: any other does not
   * compile. `ContestLifecycle` is its one caller.
   */
  moveStatus(ids: readonly string[], move: ContestStatusMoveWrite): Promise<string[]>;
  /** Deletes a contest with its entries, picks, selection state, configuration and rules. */
  delete(id: string): Promise<void>;
  /**
   * Deletes up to `limit` abandoned drafts (#1195, #2976): DRAFT contests covering at least one
   * Season slot, every one of which started before `lastSlotStartedBefore` (a synced slot by its
   * own start, a test slot by its event's), never by the event's start. Each goes as `delete`
   * takes one, with its configuration and rules, in a few set-based deletes under the drafts' row
   * locks, so a draft opened or given a later slot meanwhile is kept. Resolves to the drafts deleted.
   * Due: retention: a draft whose last covered slot started before the cutoff can no longer open and is deleted.
   */
  deleteAbandonedDraftsBatch(lastSlotStartedBefore: Date, limit: number): Promise<DeletedDraftContest[]>;
  /**
   * The sport league's pick'em contests not yet final (set up, open or live) that count only ranked
   * games (`rankedTopN` set), each with its top N, by name (#2567): the contests whose weeks wait on
   * the league's poll. A set up one counts too: opening it does not check its top N again. One read.
   * Called by: the provider switch gate, which refuses a switch to a feed whose poll ranks fewer
   * teams than one of these asks for.
   * Don't use for: any other list of a league's contests; it answers only ranked pick'ems, and
   * only their id, name and top N.
   */
  findUnfinishedRankedContests(sportLeagueId: string): Promise<UnfinishedRankedContest[]>;
  /**
   * Which of these Season slots a ranked pick'em (`rankedTopN` set) runs on that has locked by
   * `now` or holds an entry (#3898): a week whose poll its contests have been played or picked on.
   * One read, by each week's Season and slot, the keys a contest's covered slot is indexed by.
   * Called by: a root admin's poll fill, which can no longer be removed on such a week.
   * Don't use for: whether a week has a poll (`WeekPollReader.findPolledSeasonSlotIds`), or which
   * contests run on a slot (`findRunningOnSlots`).
   * Due: a ranked contest's covered slot lock passes (#3078): the lock is a time no status holds, and the week's poll fill stops being removable then.
   */
  findRankedWeeksPastRemoval(weeks: ReadonlyArray<{ sportLeagueSeasonId: string; seasonSlotId: string }>, now: Date): Promise<Set<string>>;
  /**
   * Takes the rows of the ranked pick'ems (`rankedTopN` set) the week runs on, in id order (#3908):
   * the lock a new entry takes on its contest, so a removed poll fill's clear and a first entry on
   * the week wait for each other. Taken after the Season's, in the lock order (`architecture-rules.md` §5).
   * Called by: a root admin's poll fill removal, before it reads `findRankedWeeksPastRemoval`.
   * Don't use for: locking one contest for a write of its own; its writer takes that lock itself.
   */
  lockRankedContestsOfWeek(week: { sportLeagueSeasonId: string; seasonSlotId: string }): Promise<void>;
}

/** When the entry reminder sweep next looks at a contest (#1170); null when no reminder is left. */
export interface ReminderCheck {
  contestId: string;
  at: Date | null;
}

/** The moments a contest's status move sets with it. */
export interface ContestStatusMoveTimes {
  openedAt?: Date;
  /** When the entry reminder sweep first looks at the contest (#1170): set as it opens. */
  nextReminderAt?: Date;
  endsAt?: Date;
  /** When settlement completed the contest (18.B): set with its move to COMPLETED. */
  settledAt?: Date;
  /** The contest's own covered slot it ended early on (#4625): set by settlement with its move to COMPLETED, left out when it ran its whole coverage. */
  endedEarlyOnContestSeasonSlotId?: string;
}

/** A declared move of a contest's status, as `moveStatus` writes it: its moments and the jobs it causes. */
export type ContestStatusMoveWrite = ContestStatusMove & ContestStatusMoveTimes & {
  /**
   * The background jobs the move causes, written in its transaction (#1387): given the contests
   * that moved, so a contest already moved by someone else queues nothing.
   */
  jobs?: (movedContestIds: readonly string[]) => readonly BackgroundJobRequest[];
};

/**
 * A new contest in its Season, with the Season slots it covers (#2014), resolved once by
 * `resolveCoveredSeasonSlots`. `championshipYear` is that Season's year, which the plan's cap counts by.
 * It names no status: a contest is created in `CONTEST_INITIAL_STATUS` (#3160).
 */
export type ContestCreate = Pick<
  Contest,
  'leagueId' | 'name' | 'contestType' | 'sportLeagueSeasonId' | 'championshipYear'
> & {
  seasonSlotIds: readonly string[];
  /** A squares contest's Game (#2050), one of a covered slot's. */
  squaresGameId?: string;
  /**
   * The composite its picks are scored by (#2027): its sport league's scoring profile, copied when
   * a contest picking players is made, so a later change of the league's profile leaves it be.
   * Absent or null for a contest type that scores no composite.
   */
  platformScoringProfileId?: string | null;
  /**
   * Its configuration, with its own scoring and rules rows and its template's tiebreaker copied
   * (#2018), written with the contest in one transaction: a contest never exists without one.
   */
  configuration: Omit<ContestConfigurationWrite, 'contestId'> & { tiebreaker: ContestTiebreaker | null };
};

/**
 * The plan's sports leagues a year (#947) for a contest's championship year, with the contest's own
 * sports league, which the year may already use; null is no limit.
 */
export type ContestYearLimits =
  | { sportLeaguesPerYear: null }
  | { sportLeaguesPerYear: number; sportLeagueId: string };

/** A championship year without room: its cap, and how many sports leagues its contests already use. */
export interface ContestYearFull {
  status: 'sportsLeagueLimitReached';
  sportLeaguesPerYear: number;
  sportLeagueCount: number;
}

/** A contest a new or moved one runs into (#3460): its id, and its name and type, which the refusal names it by. */
export type RunningContestNamed = Pick<Contest, 'id' | 'name' | 'contestType'>;

/**
 * The league's current contest a new or moved contest would duplicate (#3460, #3468): the same
 * contest type and preset on the same slots (`contestsRunningOnSlots`).
 */
export interface ContestAlreadyRunning {
  status: 'alreadyRunning';
  contest: RunningContestNamed;
}

/**
 * The league's current contests of the same contest type from other presets on the same slots
 * that the commissioner has not confirmed (#3468, `unconfirmedOtherPresets`), oldest first.
 */
export interface ContestSameFormatRunning {
  status: 'sameFormatRunning';
  contests: [RunningContestNamed, ...RunningContestNamed[]];
}

export type ContestCreateResult =
  | { status: 'created'; contest: ContestRow }
  | ContestYearFull
  | ContestAlreadyRunning
  | ContestSameFormatRunning;

/** What `replaceCoveredSlots` did: changed the coverage, or refused for the contest's status, a duplicate or an unconfirmed second preset. */
export type CoveredSlotsReplaceResult =
  | { status: 'replaced' }
  | { status: 'notInStatus' }
  | ContestAlreadyRunning
  | ContestSameFormatRunning;

/** A draft contest the nightly cleanup deleted (#1195), with its league for the run's log line. */
export interface DeletedDraftContest {
  id: string;
  leagueId: string;
}

/**
 * A new entry; it is born a DRAFT in each covered slot it has a row for (`entrySlotIdsOf`, #2016).
 * A roster contest's tiebreaker, when given, is kept on its one row.
 */
export interface ContestEntryCreate extends Pick<ContestEntry, 'contestId' | 'squadId'> {
  /**
   * The entry's name from its number, which the adapter gives it under the contest's lock: past
   * the highest the team holds in the contest, so two entries pressed at once never share one.
   */
  nameOf: (entryNumber: number) => string;
  /** The covered slots to give the entry a row for: `entrySlotIdsOf` its contest. */
  contestSeasonSlotIds: readonly string[];
  tiebreakerValue?: number | null;
}

/** An entry edit; undefined leaves a field alone. A roster contest's tiebreaker is kept on the entry's one slot row (#2016), and changed, never cleared (#4323). */
export interface ContestEntryEdit {
  name?: string;
  tiebreakerValue?: number;
}

// --- Entries & Picks ---

/** An entry with its slot rows and its squad's name, for a read that shows both. */
export interface ContestEntryWithSquad extends ContestEntry {
  squadName: string;
}

/**
 * The row of a contest's entry list (`ContestEntrySummaryDto`, #4085): an entry's id and name, and
 * the id and name of the team that made it. None of its slots or picks.
 */
export interface ContestEntrySummaryRow {
  id: string;
  name: string;
  squadId: string;
  squadName: string;
}

/** An entry with whether it has entered: one of its slots is submitted (#481), or in a squares contest it holds a box (#4108). */
export type ListedEntryRow = Pick<ContestEntry, 'id' | 'name' | 'squadId'> & { hasEntered: boolean };

/** A listed entry with its team's name. */
export interface ListedContestEntryRow extends ContestEntrySummaryRow {
  hasEntered: boolean;
}

/**
 * An entry write the contest's draw may have closed (#644). Creating and deleting an entry take
 * the contest row lock, as recording a draw does, so a write and a draw never interleave: the
 * one that runs second sees the other.
 */
export type ContestEntryCreateResult =
  | { status: 'created'; entry: ContestEntry }
  | { status: 'contestDrawn' }
  /** The contest already holds its most entries (#947), drafts included: the cap that applied. */
  | { status: 'contestFull'; entriesPerContest: number }
  /** The team already holds the most entries the contest allows a team, drafts included. */
  | { status: 'squadLimitReached'; entriesPerSquad: number }
  /** The team was deleted while the entry waited on its row (#3532): no entry is written. */
  | { status: 'squadGone' };

/** What an entry write is checked against besides the draw: the contest's entry cap (#947, #980). */
export interface ContestEntryCreateLimits {
  /**
   * The most entries the contest may hold, drafts included, or null for no limit, given the
   * contest's expansion (its highest band, or null for none). The adapter reads the expansion
   * under the contest's lock and asks this, so an expansion landing meanwhile is never missed.
   */
  entriesPerContest: (expandedTo: number | null) => number | null;
  /** The most entries one team may hold in the contest (its configuration's), or null for no limit; counted under the contest's lock. */
  entriesPerSquad: number | null;
}
export type ContestEntryDeleteResult = { status: 'deleted' } | { status: 'contestDrawn' };

/** An entry named by its id and the team it belongs to: whose entry it is, and nothing it holds. */
export type EntryOfSquad = Pick<ContestEntry, 'id' | 'squadId'>;

/** An entry by its number, name and team id: no slot row, and no squad row. */
export type EntryName = Pick<ContestEntry, 'id' | 'squadId' | 'entryNumber' | 'name'>;

/** An entry by its number and name, with its team's name. */
export type EntryNameWithSquad = EntryName & { squadName: string };

/** What a reminder reads of an entry: whose it is, and its status on each slot. */
export type EntryToRemind = EntryOfSquad & { slots: Pick<ContestEntry['slots'][number], 'contestSeasonSlotId' | 'status'>[] };

export interface ContestEntryRepository {
  /**
   * One entry with its slot rows (its status per covered slot), and no squad: what a pick change is
   * checked against (#3973), and what a game pick screen, a pick save and a voided week's reopen
   * read (#3989).
   * Don't use for: anything that names whose entry it is. Use `EntriesWithSquads.findByIdWithSquad`.
   */
  findById(id: string): Promise<ContestEntry | null>;
  /**
   * The contest's entries with their slot rows and no squad, in creation order, then id: the
   * selection room, which lists entries in this order (#324) and names no team.
   * Don't use for: anything else that reads a contest's entries. Each has its own read: a roster
   * board (`findOnRosterBoards`), a draw (`findToDeal`), a reminder (`findToRemind`), the entries
   * that submitted (`findSubmitted`, `findSubmittedOfSlot`), or entries by name (`findNamesByContest`).
   */
  findByContest(contestId: string): Promise<ContestEntry[]>;
  /**
   * The contest's entries with their slot rows and no squad (#3973), in no order: what a random
   * draw deals to and submits. One statement.
   * Don't use for: anything that shows whose entry it is (`EntriesWithSquads`), or the
   * selection room, which lists entries in order (`findByContest`).
   */
  findToDeal(contestId: string): Promise<ContestEntry[]>;
  /**
   * Every entry of the contest, submitted or not, with its team and its status on each slot, in no
   * order: whom an entry reminder tells, and how many are in (#3990). No name, guess or squad row.
   * Don't use for: the entries that are in (`findEntrants`, `findEntrantsOfSlot`), or anything that
   * names an entry (`findNamesByContest`).
   */
  findToRemind(contestId: string): Promise<EntryToRemind[]>;
  /**
   * The entries on the boards of the roster contests named: the ones that submitted, and the ones
   * a settle has saved a result for, whatever their status now (a later event's pick change sends an
   * entry back to a draft, and it keeps its settled events). By contest, then in entry-number order,
   * then creation order.
   * Returns: each entry with its slot rows and its team's id. An entry that never submitted, and so
   * is on no board, is left out. One statement for the entries and one for their slots, however many
   * contests.
   * Called by: `EntriesWithSquads`, which names the teams.
   * Don't use for: a pick'em, survivor or bracket board, whose saved results are of submitted
   * entries alone (`findSubmitted`, `findSubmittedOfSlot`).
   */
  findOnRosterBoards(contestIds: readonly string[]): Promise<ContestEntry[]>;
  /**
   * The entries that submitted at least one slot of the contest, with their slot rows, in
   * entry-number order, then creation order: what a settle of a pick'em or a survivor contest scores
   * week by week (#3990), and the entries on such a contest's board. An entry that never submitted a
   * week counts in none.
   * Called by: `ContestSettlementService`, and `EntriesWithSquads`, which names the teams for a board.
   * Don't use for: who is in and nothing more (`findEntrants`), one covered slot
   * (`findSubmittedOfSlot`), or several contests (`findSubmittedOfContests`).
   */
  findSubmitted(contestId: string): Promise<ContestEntry[]>;
  /**
   * The entries that submitted this one covered slot of the contest (#481, #2016), with their slot
   * rows, in entry-number order, then creation order: what a settle of a bracket or a roster contest,
   * whose entries hold one row, scores and freezes (#3990), and the entries on a bracket's board.
   * Called by: `ContestSettlementService`, and `EntriesWithSquads`, which names the teams for a board.
   * Don't use for: who is in and nothing more (`findEntrantsOfSlot`), or a contest played week by
   * week (`findSubmitted`).
   */
  findSubmittedOfSlot(contestId: string, contestSeasonSlotId: string): Promise<ContestEntry[]>;
  /**
   * The entries of each contest that submitted at least one of its slots, in one read (#3990): by
   * contest, then in `findSubmitted`'s order. The pick'em, survivor and bracket boards worked out
   * together.
   * Called by: `EntriesWithSquads`, which names the teams.
   * Don't use for: one contest (`findSubmitted`), or roster contests' boards (`findOnRosterBoards`).
   */
  findSubmittedOfContests(contestIds: readonly string[]): Promise<ContestEntry[]>;
  /**
   * Every entry of the contest by its number, name and team id, in entry-number order, then creation
   * order, and nothing it holds: a settle's totals and final places, the squares grid (#3990), and the entry list of a contest whose
   * members make no picks (#4108).
   * Don't use for: anything that shows the team's name (`EntriesWithSquads`), or that asks
   * what an entry submitted.
   */
  findNamesByContest(contestId: string): Promise<EntryName[]>;
  /**
   * One entry of the contest by its number, name and team id, null when the contest has no such
   * entry: whose squares box is being claimed or cleared (#3989). One statement.
   * Don't use for: every entry of a contest (`findNamesByContest`), or what the entry submitted
   * (`findById`).
   */
  findNameInContest(contestId: string, entryId: string): Promise<EntryName | null>;
  /**
   * The entries a viewer sees listed on the contest's page before its leaderboard shows (#4084):
   * every entry that submitted at least one slot, and the drafts of the viewer's own squad, in
   * entry-number order, then creation order.
   * Returns: each entry's id, name and team id, and whether it has entered (`ListedEntryRow`). No slot
   * rows and no picks. One statement.
   * Called by: `EntriesWithSquads`, which names the teams.
   * Cases:
   * - with-squad: submitted entries, and the viewer's squad's drafts
   * - no-squad: submitted entries only, for a viewer with no squad in the league
   *
   * Don't use for: a contest whose members make no picks, where every entry is listed to everyone
   * (`findNamesByContest`), or a squares contest, whose entries are submitted only at its draw
   * (`findListedOnGrid`); an entry's status, picks or pick count (`findById` and the pick reads,
   * one entry at a time), or a board (`findSubmitted`, `findSubmittedOfSlot`; a roster contest's,
   * `findOnRosterBoards`).
   */
  findListedTo(contestId: string, viewerSquadId: string | null): Promise<ListedEntryRow[]>;
  /**
   * The entries of a squares contest a viewer sees listed (#4108): every entry holding a box, and the
   * viewer's own squad's entries, in entry-number order, then creation order. A squares entry is
   * submitted only when the grid is drawn, so holding a box is having entered, the rule the entry
   * reminder goes by.
   * Returns: each entry's id, name and team id, and whether it holds a box (`ListedEntryRow`). The
   * boxes are counted inside the one statement, so none is read.
   * Called by: `EntriesWithSquads`, which names the teams.
   * Cases:
   * - with-squad: entries holding a box, and the viewer's squad's entries without one
   * - no-squad: entries holding a box only, for a viewer with no squad in the league
   *
   * Don't use for: any other contest type (`findListedTo`, `findNamesByContest`), or who holds
   * which box (`ContestSquaresRepository.findSquares`).
   */
  findListedOnGrid(contestId: string, viewerSquadId: string | null): Promise<ListedEntryRow[]>;
  /**
   * The entries that submitted at least one slot of the contest, in no order: whom a contest
   * notice counts as its entrants (#481).
   * Don't use for: the entrants of one slot (`findEntrantsOfSlot`), or what an entry holds.
   */
  findEntrants(contestId: string): Promise<EntryOfSquad[]>;
  /**
   * The entries that submitted this one covered slot, in no order: who is in as the slot starts,
   * and how many. A slot belongs to one contest, so its id names the contest too.
   * Don't use for: an entry's name, slots or picks.
   */
  findEntrantsOfSlot(contestSeasonSlotId: string): Promise<EntryOfSquad[]>;
  /**
   * The entries with a tiebreaker guess on this one covered slot, submitted or not, in no order:
   * who is told that the slot's tiebreaker game changed.
   * Don't use for: the guesses themselves, which are secret until the slot locks.
   */
  findWithTiebreakerGuessOnSlot(contestSeasonSlotId: string): Promise<EntryOfSquad[]>;
  /**
   * Whether this entry is this squad's in this contest, a draft or submitted: what a change to one
   * of the squad's entries asks first (#4195).
   * Don't use for: the squad's entries themselves (`findIdsByContestAndSquad`).
   */
  isEntryOfSquad(entryId: string, contestId: string, squadId: string): Promise<boolean>;
  /**
   * Whether this entry holds a box of its squares contest, which is what enters one (#4263): asked
   * before the entry is shown to another team. One statement, and no box is read.
   * Don't use for: a contest's entries (`findListedOnGrid`), or which boxes an entry holds
   * (`ContestSquaresRepository.findSquares`).
   */
  holdsABox(entryId: string): Promise<boolean>;
  /**
   * The ids alone of the squad's entries in one contest, drafts included, in entry-number order (#1197).
   * Don't use for: whether one named entry is among them (`isEntryOfSquad`).
   */
  findIdsByContestAndSquad(contestId: string, squadId: string): Promise<string[]>;
  /**
   * The squad's entries in the contests, drafts included, in entry-number order within each
   * contest (#1197): one read for a squad's entries across a league's current contests, or in the one contest
   * whose entry list says where the reader's own stand (#4593). Every row is the asked squad's, so
   * none names it.
   * Don't use for: every squad's entries (`findOnRosterBoards`, `findSubmittedOfContests`), or one
   * entry (`findById`).
   */
  findBySquadAndContests(squadId: string, contestIds: readonly string[]): Promise<ContestEntry[]>;
  /**
   * How many entries one contest holds, drafts included, which is what its entry cap counts (#3997).
   * Returns: the number alone; 0 for a contest with none or that is gone.
   * Called by: `ContestExpansionService`, for the contest's expansion page.
   * Don't use for: the number of entries shown for a contest, which leaves drafts out, or its
   * entered teams (`findListedTo`); several contests (`countByContests`).
   */
  countAllOfContest(contestId: string): Promise<number>;
  /**
   * How many entries of the contest never submitted any of its slots (#4625): entered, and in none
   * of its weeks.
   * Returns: the number alone; 0 when every entry submitted one, or the contest has none or is gone.
   * Called by: `ContestSettlementService`, for whether a survivor contest still has an entry left
   * that `findSubmitted` does not answer.
   * Don't use for: every entry (`countAllOfContest`), or whom to remind (`findToRemind`).
   */
  countNeverSubmitted(contestId: string): Promise<number>;
  /**
   * Every entry each contest holds, drafts included, by contest id (#972); 0 for one with none.
   * Don't use for: one contest's own number (`countAllOfContest`), or how many teams have entered a
   * contest, which its entry list answers from its own rows (`findListedTo`).
   */
  countByContests(contestIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Creates the entry with a DRAFT status row for each slot in `contestSeasonSlotIds` (#2016). The
   * contest's entries are counted under its row lock (#947), so two entries taking the last place
   * at once cannot both get in. Throws a taken `CONTEST_ENTRY_NAME` key when the new entry's name is
   * one the team already gave another entry of the contest (#3151).
   */
  create(entry: ContestEntryCreate, limits: ContestEntryCreateLimits): Promise<ContestEntryCreateResult>;
  /**
   * Takes the key-share locks of the contest's league, then of the teams with an entry in the
   * contest in id order, until the transaction it runs in ends (#3547, #3556): the rows a
   * settlement's finishes name, in the one lock order. A settlement takes them before it reads or writes the
   * contest's entries: a team deleted while it waited is gone with its entries, and a delete that
   * comes later waits for the settlement. False when the contest is gone, or its league was deleted
   * while this waited (the contest went with it, #3574): there is nothing left to settle.
   */
  lockLeagueAndEnteredTeams(contestId: string): Promise<boolean>;
  /**
   * Throws a taken `CONTEST_ENTRY_NAME` key when a rename takes a name another of the team's entries
   * in the contest holds, case ignored: the database's unique key decides it (#3151).
   */
  edit(id: string, edit: ContestEntryEdit): Promise<ContestEntry>;
  /**
   * Withdraws an entry with its picks, under the contest's lock: refused, writing nothing, once the
   * contest is drawn. For the member's or commissioner's entry delete.
   */
  delete(id: string): Promise<ContestEntryDeleteResult>;
}

/** An entry's place in a live standings email (#877); null for an entry not ranked yet. */
export interface StandingsEmailPosition {
  contestEntryId: string;
  position: number | null;
}

/**
 * Each entry's place in the last live standings email of its contest (#877), which the next
 * one's movement is measured from.
 */
export interface StandingsEmailPositionRepository {
  /** By entry id: the entries of the contest that have a recorded place. */
  findByContest(contestId: string): Promise<Map<string, number>>;
  /**
   * Replaces each named entry's place with the one the live standings email just sent: what the next
   * email measures movement from. Live standings only.
   */
  record(positions: readonly StandingsEmailPosition[]): Promise<void>;
}

/** One game's pick as it is saved (#716): replaces the entry's pick on that game, if any. */
export interface ContestEntryRoundMatchPredictionWrite {
  sportEventRoundMatchId: string;
  /** The field row of the team picked to win; null for a pick of a play-in-fed seat. */
  sportEventParticipantId: string | null;
  /** The play-in-fed Season seat picked (10h.2f.2); null for a team pick. Exactly one is set. */
  fedSeasonSeatId: string | null;
  confidence: number | null;
}

/**
 * One game's pick as the change writes it: with the number of the match side it picks (#2046),
 * the side its team plays or, in a bracket's later game, the side the entry's earlier picks put
 * the team on.
 */
export type ContestEntryRoundMatchPredictionSidedWrite = ContestEntryRoundMatchPredictionWrite & { sideNumber: number };

/** An entry's picks and its row for one covered slot, as a change reads them under the entry's lock (#1268, #2016). */
export interface LockedPredictionWeek {
  /** Its picks on the event's games, in game order. */
  predictions: readonly ContestEntryRoundMatchPrediction[];
  /** Its status and tiebreaker for the slot; null while it has no row for the slot. */
  slot: ContestEntrySlotStatus | null;
  /**
   * The entry's other weeks as they stand under its lock (#1326), when the save asked for them
   * (`season`): every row of its slots, and its picks on the season's events, so a
   * survivor week is judged against the teams its other weeks used as they are now. Null when not
   * asked for.
   */
  season: LockedPredictionSeason | null;
}

/** An entry's slots and season picks, read under its lock (#1326). */
export interface LockedPredictionSeason {
  slots: readonly ContestEntrySlotStatus[];
  predictions: readonly ContestEntrySeasonPrediction[];
}

/** What one change writes to an entry's picks for one event's games. */
export interface ContestEntryRoundMatchPredictionChange {
  saves: readonly ContestEntryRoundMatchPredictionSidedWrite[];
  /** Games whose pick is removed. */
  clearedMatchIds: readonly string[];
  /** The move of the entry's status for the slot, when it changes (#3160): `submittedAt` is `at` for SUBMITTED, cleared for DRAFT. */
  slotStatus: ContestEntryStatusMove | null;
  /** The entry's tiebreaker guess after the change, when it changes (#717): kept on its row for the slot. */
  tiebreakerValue?: number | null;
  /** Background jobs the change causes (#1466), written with it. */
  jobs?: readonly BackgroundJobRequest[];
}

/**
 * A change to an entry's picks for one event's games, written all or none. `decide` is handed
 * the week as it stands once the entry is locked, and answers with the change, or null when
 * there is nothing to write, so a change that committed while this one waited is judged too
 * (#1268). It may throw to refuse; nothing is written then.
 */
export interface ContestEntryRoundMatchPredictionSave {
  contestEntryId: string;
  /** The event whose games' picks are read. */
  sportEventId: string;
  /** The covered slot whose entry row holds the status and tiebreaker (#2016). */
  contestSeasonSlotId: string;
  /**
   * For a week judged against its other weeks (survivor, #1326): the events of the entry's season,
   * whose picks and the entry's slots are read under the lock too, and its picks there as the caller
   * read them before, whose games and teams are not asked for again. Left out, none are read.
   */
  season?: { sportEventIds: readonly string[]; picksRead: readonly ContestEntrySeasonPrediction[] };
  at: Date;
  decide: (week: LockedPredictionWeek) => ContestEntryRoundMatchPredictionChange | null;
}

/** What a save did: the change `decide` answered with, null when none, and the week it left. */
export interface ContestEntryRoundMatchPredictionSaveResult {
  written: ContestEntryRoundMatchPredictionChange | null;
  week: LockedPredictionWeek;
}

/**
 * A pick read across several events (#719): which event its game is in, and the participant its
 * field row stands for; null for a bracket's pick of a play-in-fed seat, which a survivor or
 * pick'em pool, the readers of this, never holds.
 */
export type ContestEntrySeasonPrediction = ContestEntryRoundMatchPrediction & {
  sportEventId: string;
  /** The Season slot its game is played in: the week it is a pick of (#4052). */
  seasonSlotId: string;
  participantId: string | null;
};

/** Which of an entry's slots and picks a change to them is judged by, read as its lock is taken. */
export interface GamePickLock {
  contestEntryId: string;
  /** The events whose games' picks are read. */
  sportEventIds: readonly string[];
  /** The one covered slot whose row is read; null reads every row the entry holds. */
  contestSeasonSlotId: string | null;
  at: Date;
}

/** An entry's slots and picks as they stand under its lock (#1268), the picks in game order within an event. */
export interface LockedGamePicks {
  contestId: string;
  slots: ContestEntrySlotStatus[];
  predictions: ContestEntryRoundMatchPrediction[];
}

/** What a change writes to an entry's picks and its row for one covered slot. */
export interface GamePickChangeWrite {
  contestEntryId: string;
  contestId: string;
  contestSeasonSlotId: string;
  /** The entry's row for the slot, as read under its lock; null while it has none. */
  slot: ContestEntrySlotStatus | null;
  /** The games whose pick goes: those cleared, and those picked again. */
  removedMatchIds: readonly string[];
  /** The new picks, each with the match side it picks (#2046). */
  picks: readonly (ContestEntryRoundMatchPredictionWrite & { sportEventRoundMatchSideId: string })[];
  slotStatus: ContestEntryStatusMove | null;
  /** Undefined leaves the guess as it is. */
  tiebreakerValue: number | null | undefined;
  jobs: readonly BackgroundJobRequest[];
  at: Date;
}

/** The picks a change wrote, and the entry's row for the slot after it. */
export interface GamePickChangeWritten {
  created: ContestEntryRoundMatchPrediction[];
  slot: ContestEntrySlotStatus | null;
}

/** A game whose picks are void, and why (#2016). */
export interface GamePickVoid {
  sportEventRoundMatchId: string;
  reason: PredictionVoidReason;
}

/** A pick a void reached: its contest, its entry and its game. */
export interface VoidedGamePick {
  contestId: string;
  contestEntryId: string;
  sportEventRoundMatchId: string;
}

/** A settle's saved pick results on some of a contest's games (#3969). */
export interface SettledPicksWrite {
  contestId: string;
  /** The games settled: each pick of the contest's entries on them not named in `picks` is cleared. */
  sportEventRoundMatchIds: readonly string[];
  picks: readonly { predictionId: string; settled: SettledPick }[];
}

export interface ContestEntryRoundMatchPredictionRepository {
  /**
   * The entry's picks on the event's games.
   * Don't use for: several entries, such as a leaderboard or settlement (`findByEntriesAndEvent`).
   */
  findByEntryAndEvent(contestEntryId: string, sportEventId: string): Promise<ContestEntryRoundMatchPrediction[]>;
  /**
   * Several entries' picks on the event's games, by entry, each in game order: a leaderboard's or settlement's read.
   * Don't use for: one entry's pick sheet (`findByEntryAndEvent`).
   */
  findByEntriesAndEvent(contestEntryIds: readonly string[], sportEventId: string): Promise<ContestEntryRoundMatchPrediction[]>;
  /**
   * Several entries' picks on several events' games, by entry, each in game order. The games' events
   * and weeks and the teams picked are the events owner's: `GamePicks` joins them.
   * Called by: `GamePicks.findByEntriesAndEvents`.
   * Don't use for: named weeks (`findPicksInSeasonSlots`).
   */
  findPicksInEvents(contestEntryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryRoundMatchPrediction[]>;
  /**
   * Several entries' picks on the games of the named Season slots (#4052), by entry, each in game
   * order, with what settlement saved on each.
   * Called by: `GamePicks.findInSeasonSlots`, and `openPickSlots`, which reads the games itself.
   * Don't use for: a whole survivor season (`findPicksInEvents`), or a bracket (`findByEntriesAndEvent`).
   */
  findPicksInSeasonSlots(contestEntryIds: readonly string[], seasonSlotIds: readonly string[]): Promise<ContestEntryRoundMatchPrediction[]>;
  /**
   * The contests of the given types with a standing (not voided) pick on the games (#2916): the
   * contests a void of them would reach. One read.
   */
  findContestsToVoid(sportEventRoundMatchIds: readonly string[], contestTypes: readonly ContestType[]): Promise<string[]>;
  /**
   * Voids the standing picks on the games, each with its reason, of entries in the given contests
   * (#2016, #2916), all stamped `at`. A pick already voided keeps its first void, and a pick of a
   * contest not given is left standing, so every contest voided in is one the caller queued a
   * reopen for (a pick saved after `findContestsToVoid` read the contests waits for the next void
   * run). Answers each pick voided now. `jobsFor` is given the contests a pick was voided in, and
   * the jobs it answers (each contest's reopen) are written in the same
   * transaction, only when a pick was voided.
   */
  voidOnMatches(
    voids: readonly GamePickVoid[],
    contestIds: readonly string[],
    at: Date,
    jobsFor: (voidedContestIds: readonly string[]) => readonly BackgroundJobRequest[],
  ): Promise<VoidedGamePick[]>;
  /**
   * Every voided pick of the contest on the games, whenever it was voided (#2691, #2916): the
   * weeks a void reached, for a reopen run that finishes an earlier try's reopens.
   */
  findVoidedOnMatches(sportEventRoundMatchIds: readonly string[], contestId: string): Promise<VoidedGamePick[]>;
  /** Whether any entry, in any contest, has a pick on the game: its spread is then fixed (#720). */
  hasAnyOnMatch(sportEventRoundMatchId: string): Promise<boolean>;
  /**
   * Saves how the picks of a contest's settled games settled (#3969): every pick of the contest's
   * entries on `write.sportEventRoundMatchIds` is written, each named in `write.picks` with its
   * result, points and settled team and every other one cleared, so a Re-settle replaces the
   * games' saved results whole. Settlement is the one writer. One statement per distinct saved
   * value (result, points and team), in batches of a fixed number of ids, and one to clear the
   * games; picks of other contests and other games are left alone. The statement count grows with
   * the distinct values and the batches, never per pick, so the largest contest settles (a bind
   * list stays under PostgreSQL's 32,767 limit).
   * Don't use for: a member's pick (`writeChange`), or voiding a pick (its void reason, never a result).
   */
  saveSettled(write: SettledPicksWrite): Promise<void>;
  /**
   * Takes the entry's row lock and reads the slots and picks a change to it is judged by, under it.
   * Called by: `GamePicks.save`, inside the caller's unit of work, which holds the lock until it ends.
   * Don't use for: showing picks (`findByEntryAndEvent`): it writes the entry's row.
   */
  lockForChange(lock: GamePickLock): Promise<LockedGamePicks>;
  /**
   * Writes a change judged under the entry's lock: the picks that go in one delete, the new ones in
   * one insert, then the slot's tiebreaker and status and the jobs that follow. The write costs the
   * same for one game as for a full slate (#1254).
   * Called by: `GamePicks.save`, after `lockForChange` in the same unit of work.
   * Don't use for: a change not judged under the lock.
   */
  writeChange(change: GamePickChangeWrite): Promise<GamePickChangeWritten>;
}

